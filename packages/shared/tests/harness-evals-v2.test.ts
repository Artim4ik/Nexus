import { describe, expect, it } from 'vitest'
import {
  evaluateHarnessEvidence,
  type HarnessAcceptanceCheck,
  type HarnessEvidenceReceipt,
} from '../src/harness-evals-v2'

const a = 'a'.repeat(64)
const b = 'b'.repeat(64)

const check = (
  id: string, kind: HarnessAcceptanceCheck['kind'], weight: number,
  evidenceIds: string[], critical = false,
): HarnessAcceptanceCheck => ({ id, label: id, kind, weight, evidenceIds, critical })

const receipt = (
  id: string, kind: HarnessEvidenceReceipt['kind'],
  patch: Partial<HarnessEvidenceReceipt> = {},
): HarnessEvidenceReceipt => ({
  id, kind, provenance: 'trusted_runner', reference: 'ci://run/123/' + id, ...patch,
})

describe('Harness V2 deterministic evidence evaluator', () => {
  it('awards 100 points only for independently grounded acceptance evidence', () => {
    const checks = [
      check('unit tests', 'test', 40, ['ci'], true),
      check('artifact hash', 'hash', 30, ['hash'], true),
      check('human review', 'render', 30, ['render'], true),
    ]
    const receipts = [
      receipt('ci', 'test', { exitCode: 0 }),
      receipt('hash', 'hash', { expectedSha256: a, actualSha256: a.toUpperCase() }),
      receipt('render', 'render', {
        provenance: 'human_review', reference: 'review://person/42', outcome: 'PASS',
        inspected: true, reviewerId: 'reviewer-42', artifactSha256: b,
      }),
    ]
    const result = evaluateHarnessEvidence(checks, receipts)
    expect(result.verdict).toBe('PASS')
    expect(result.score).toBe(100)
    expect(result.passedWeight).toBe(100)
    expect(result.checks.map((x) => x.verdict)).toEqual(['PASS', 'PASS', 'PASS'])
    expect(result.evidenceReferences).toHaveLength(3)
    expect(result.evidenceReferences[2]?.reference).toBe('review://person/42')
  })

  it('never accepts an uninspected screenshot as proof of visual quality', () => {
    const checks = [
      check('tests', 'test', 70, ['ci']),
      check('render resemblance', 'render', 30, ['image'], true),
    ]
    const receipts = [
      receipt('ci', 'test', { exitCode: 0 }),
      receipt('image', 'render', {
        provenance: 'human_review', reference: 'artifact://render.png',
        artifactSha256: a, outcome: 'PASS', inspected: false, reviewerId: 'person',
      }),
    ]
    const result = evaluateHarnessEvidence(checks, receipts)
    expect(result.verdict).toBe('UNVERIFIED')
    expect(result.score).toBe(70)
    expect(result.checks[1]?.verdict).toBe('UNVERIFIED')
  })

  it('fails on a nonzero test exit, then passes with a new successful receipt', () => {
    const checks = [check('regression', 'test', 100, ['retry'], true)]
    const failed = evaluateHarnessEvidence(checks, [receipt('retry', 'test', { exitCode: 1 })])
    expect(failed.verdict).toBe('FAIL')
    expect(failed.score).toBe(0)
    const retried = evaluateHarnessEvidence(checks, [receipt('retry', 'test', { exitCode: 0 })])
    expect(retried.verdict).toBe('PASS')
    expect(retried.score).toBe(100)
  })

  it('treats an agent claiming success as UNVERIFIED, not PASS', () => {
    const checks = [check('tests', 'test', 100, ['claimed'])]
    const result = evaluateHarnessEvidence(checks, [
      receipt('claimed', 'test', { provenance: 'agent_claim', exitCode: 0, outcome: 'PASS' }),
    ])
    expect(result.verdict).toBe('UNVERIFIED')
    expect(result.score).toBe(0)
  })

  it('grounds file existence and hash mismatch in trusted runner observations', () => {
    const checks = [
      check('file', 'file', 20, ['file']),
      check('checksum', 'hash', 80, ['hash'], true),
    ]
    const result = evaluateHarnessEvidence(checks, [
      receipt('file', 'file', { exists: true }),
      receipt('hash', 'hash', { expectedSha256: a, actualSha256: b }),
    ])
    expect(result.verdict).toBe('FAIL')
    expect(result.score).toBe(20)
    expect(result.checks[1]?.verdict).toBe('FAIL')
  })

  it('permits a noncritical failure only when the explicit score threshold is met', () => {
    const checks = [
      check('critical', 'test', 90, ['pass'], true),
      check('optional', 'manual', 10, ['fail']),
    ]
    const receipts = [
      receipt('pass', 'test', { exitCode: 0 }),
      receipt('fail', 'manual', {
        provenance: 'human_review', reviewerId: 'reviewer', outcome: 'FAIL',
      }),
    ]
    expect(evaluateHarnessEvidence(checks, receipts).verdict).toBe('FAIL')
    const relaxed = evaluateHarnessEvidence(checks, receipts, { minScore: 90 })
    expect(relaxed.verdict).toBe('PASS')
    expect(relaxed.score).toBe(90)
  })

  it('does not let untrusted or mismatched evidence satisfy a critical gate', () => {
    const checks = [check('review', 'render', 100, ['test-output'], true)]
    const result = evaluateHarnessEvidence(checks, [
      receipt('test-output', 'test', { exitCode: 0 }),
    ])
    expect(result.verdict).toBe('UNVERIFIED')
    expect(result.checks[0]?.reason).toMatch(/untrusted evidence/)
  })

  it('rejects invalid weights, references, thresholds and duplicate identities', () => {
    const good = check('test', 'test', 100, ['ci'])
    const ci = receipt('ci', 'test', { exitCode: 0 })
    expect(() => evaluateHarnessEvidence([], [])).toThrow(/At least one/)
    expect(() => evaluateHarnessEvidence([{ ...good, weight: 0 }], [ci])).toThrow(/weight/)
    expect(() => evaluateHarnessEvidence([good, good], [ci])).toThrow(/duplicate check/)
    expect(() => evaluateHarnessEvidence([good], [ci, ci])).toThrow(/duplicate evidence/)
    expect(() => evaluateHarnessEvidence([{ ...good, evidenceIds: ['absent'] }], [ci])).toThrow(/Unknown evidence/)
    expect(() => evaluateHarnessEvidence([{ ...good, evidenceIds: ['ci', 'ci'] }], [ci])).toThrow(/Duplicate evidence reference/)
    expect(() => evaluateHarnessEvidence([good], [ci], { minScore: 101 })).toThrow(/minScore/)
    expect(() => evaluateHarnessEvidence([good], [ci], { minScore: 0 })).toThrow(/minScore/)
  })

  it('never rounds a near-100 score into a false PASS', () => {
    const result = evaluateHarnessEvidence([
      check('large pass', 'test', 99999, ['pass']),
      check('tiny failure', 'test', 1, ['fail']),
    ], [
      receipt('pass', 'test', { exitCode: 0 }),
      receipt('fail', 'test', { exitCode: 1 }),
    ])
    expect(result.score).toBe(100) // display precision only
    expect(result.verdict).toBe('FAIL') // decision uses unrounded weight
  })

  it('returns frozen evidence pointers detached from mutable input records', () => {
    const original = { ...receipt('ci', 'test', { exitCode: 0 }) }
    const result = evaluateHarnessEvidence([check('test', 'test', 100, ['ci'])], [original])
    original.reference = 'ci://tampered'
    expect(result.evidenceReferences[0]?.reference).toBe('ci://run/123/ci')
    expect(Object.isFrozen(result)).toBe(true)
    expect(Object.isFrozen(result.checks)).toBe(true)
    expect(Object.isFrozen(result.evidenceReferences[0])).toBe(true)
  })
})
