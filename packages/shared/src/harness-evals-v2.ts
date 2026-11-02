/**
 * Harness V2 evidence-first acceptance evaluator.
 *
 * Trust boundary: provenance is assigned by a trusted host adapter after
 * verifying runner receipts or human reviews. Agent-authored text must always
 * enter as "agent_claim"; this pure function does not authenticate a runner.
 * It never reads files, runs commands, or accepts screenshots as visual proof.
 */
export type EvidenceKind = 'test' | 'file' | 'hash' | 'render' | 'manual'
export type EvidenceVerdict = 'PASS' | 'FAIL' | 'UNVERIFIED'
export type EvidenceProvenance = 'trusted_runner' | 'human_review' | 'agent_claim'

export interface HarnessAcceptanceCheck {
  readonly id: string
  readonly label: string
  readonly kind: EvidenceKind
  /** Positive finite weight; the evaluator normalizes all weights to 100. */
  readonly weight: number
  readonly critical?: boolean
  readonly evidenceIds: readonly string[]
}

export interface HarnessEvidenceReceipt {
  readonly id: string
  readonly kind: EvidenceKind
  readonly provenance: EvidenceProvenance
  /** Stable reference to a runner log, artifact or human review, not free-form agent prose. */
  readonly reference: string
  readonly outcome?: 'PASS' | 'FAIL'
  /** Trusted runner fields. A zero exit code passes, nonzero fails. */
  readonly exitCode?: number
  readonly exists?: boolean
  readonly expectedSha256?: string
  readonly actualSha256?: string
  /** Human review fields. A render is unverified without actual inspection. */
  readonly inspected?: boolean
  readonly reviewerId?: string
  readonly artifactSha256?: string
}

export interface HarnessEvaluationOptions {
  /** Minimum grounded score for PASS, >0..100. Default: 100. */
  readonly minScore?: number
}

export interface HarnessCheckResult {
  readonly id: string
  readonly label: string
  readonly kind: EvidenceKind
  readonly weight: number
  readonly critical: boolean
  readonly verdict: EvidenceVerdict
  readonly evidenceIds: readonly string[]
  readonly reason: string
}

export interface HarnessEvaluation {
  readonly verdict: EvidenceVerdict
  /** 0..100, derived only from grounded PASS checks. */
  readonly score: number
  readonly minScore: number
  readonly passedWeight: number
  readonly failedWeight: number
  readonly unverifiedWeight: number
  readonly checks: readonly HarnessCheckResult[]
  /** Immutable, provenance-preserving pointers; never a claim of authenticated data. */
  readonly evidenceReferences: readonly Readonly<Pick<HarnessEvidenceReceipt, 'id' | 'kind' | 'provenance' | 'reference'>>[]
}

const sha256 = /^[a-f0-9]{64}$/i
const isNonempty = (value: string | undefined): boolean => !!value?.trim()

function receiptVerdict(receipt: HarnessEvidenceReceipt): EvidenceVerdict {
  if (receipt.provenance === 'agent_claim' || !isNonempty(receipt.reference)) return 'UNVERIFIED'
  switch (receipt.kind) {
    case 'test':
      if (receipt.provenance !== 'trusted_runner' ||
          !Number.isSafeInteger(receipt.exitCode) || (receipt.exitCode ?? -1) < 0) return 'UNVERIFIED'
      return receipt.exitCode === 0 ? 'PASS' : 'FAIL'
    case 'file':
      if (receipt.provenance !== 'trusted_runner' || typeof receipt.exists !== 'boolean') return 'UNVERIFIED'
      return receipt.exists ? 'PASS' : 'FAIL'
    case 'hash':
      if (receipt.provenance !== 'trusted_runner' ||
          !sha256.test(receipt.expectedSha256 ?? '') || !sha256.test(receipt.actualSha256 ?? '')) return 'UNVERIFIED'
      return receipt.expectedSha256!.toLowerCase() === receipt.actualSha256!.toLowerCase() ? 'PASS' : 'FAIL'
    case 'render':
      if (receipt.provenance !== 'human_review' || receipt.inspected !== true ||
          !isNonempty(receipt.reviewerId) || !sha256.test(receipt.artifactSha256 ?? '')) return 'UNVERIFIED'
      return receipt.outcome === 'PASS' || receipt.outcome === 'FAIL' ? receipt.outcome : 'UNVERIFIED'
    case 'manual':
      if (receipt.provenance !== 'human_review' || !isNonempty(receipt.reviewerId)) return 'UNVERIFIED'
      return receipt.outcome === 'PASS' || receipt.outcome === 'FAIL' ? receipt.outcome : 'UNVERIFIED'
    default:
      return 'UNVERIFIED'
  }
}

function assertUniqueId(id: string, seen: Set<string>, label: string): void {
  if (!isNonempty(id) || seen.has(id)) throw new Error('Missing or duplicate ' + label + ' id: ' + id)
  seen.add(id)
}

/**
 * Deterministic, side-effect-free evaluation. A screenshot file alone is not
 * a visual review; an agent saying "tests pass" is never trusted evidence.
 * A FAIL on a critical check fails the evaluation regardless of total score.
 * Any remaining unverified check prevents a final PASS.
 */
export function evaluateHarnessEvidence(
  checks: readonly HarnessAcceptanceCheck[],
  receipts: readonly HarnessEvidenceReceipt[],
  options: HarnessEvaluationOptions = {},
): HarnessEvaluation {
  const minScore = options.minScore ?? 100
  if (!Number.isFinite(minScore) || minScore <= 0 || minScore > 100) {
    throw new Error('minScore must be greater than 0 and at most 100')
  }
  if (checks.length === 0) throw new Error('At least one acceptance check is required')
  const checkIds = new Set<string>()
  const receiptIds = new Set<string>()
  const receiptMap = new Map<string, HarnessEvidenceReceipt>()
  for (const receipt of receipts) {
    assertUniqueId(receipt.id, receiptIds, 'evidence')
    receiptMap.set(receipt.id, receipt)
  }

  let totalWeight = 0
  const results: HarnessCheckResult[] = []
  let passedWeight = 0
  let failedWeight = 0
  let unverifiedWeight = 0
  for (const check of checks) {
    assertUniqueId(check.id, checkIds, 'check')
    if (!isNonempty(check.label) || !Number.isFinite(check.weight) || check.weight <= 0) {
      throw new Error('Invalid acceptance check label or weight: ' + check.id)
    }
    totalWeight += check.weight
    const used = new Set<string>()
    const evidenceVerdicts: EvidenceVerdict[] = []
    for (const id of check.evidenceIds) {
      if (used.has(id)) throw new Error('Duplicate evidence reference in check: ' + check.id)
      used.add(id)
      const receipt = receiptMap.get(id)
      if (!receipt) throw new Error('Unknown evidence id: ' + id)
      evidenceVerdicts.push(receipt.kind === check.kind ? receiptVerdict(receipt) : 'UNVERIFIED')
    }
    const verdict: EvidenceVerdict = evidenceVerdicts.includes('FAIL') ? 'FAIL'
      : evidenceVerdicts.includes('PASS') ? 'PASS' : 'UNVERIFIED'
    if (verdict === 'PASS') passedWeight += check.weight
    else if (verdict === 'FAIL') failedWeight += check.weight
    else unverifiedWeight += check.weight
    results.push(Object.freeze({
      id: check.id, label: check.label, kind: check.kind, weight: check.weight,
      critical: check.critical === true, verdict,
      evidenceIds: Object.freeze([...check.evidenceIds]),
      reason: verdict === 'PASS' ? 'Grounded evidence passed'
        : verdict === 'FAIL' ? 'Grounded evidence failed'
        : 'Missing, mismatched or untrusted evidence',
    }))
  }

  const exactScore = (passedWeight / totalWeight) * 100
  const exactPossibleScore = ((passedWeight + unverifiedWeight) / totalWeight) * 100
  const score = Math.round(exactScore * 100) / 100
  const criticalFailure = results.some((check) => check.critical && check.verdict === 'FAIL')
  const hasUnverified = results.some((check) => check.verdict === 'UNVERIFIED')
  const verdict: EvidenceVerdict = criticalFailure || exactPossibleScore < minScore ? 'FAIL'
    : hasUnverified ? 'UNVERIFIED'
    : exactScore >= minScore ? 'PASS' : 'FAIL'
  return Object.freeze({
    verdict, score, minScore, passedWeight, failedWeight, unverifiedWeight,
    checks: Object.freeze(results),
    evidenceReferences: Object.freeze(receipts.map((receipt) => Object.freeze({
      id: receipt.id, kind: receipt.kind, provenance: receipt.provenance, reference: receipt.reference,
    }))),
  })
}
