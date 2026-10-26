/**
 * Orchestrator tests: full task lifecycle against a temp SQLite DB and
 * script-driven fake agents, including worktree isolation, approval gates
 * and the structured QA verdict contract.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, type DbBundle } from '../electron/db/index.js'
import { AgentRegistry } from '../electron/agents/registry.js'
import { ScriptAdapter } from '../electron/agents/script-adapter.js'
import { Orchestrator } from '../electron/orchestrator/engine.js'
import { execCapture } from '../electron/agents/types.js'

let bundle: DbBundle
let repoRoot: string
let tmp: string

// The QA role must end its output with the structured verdict block —
// the engine parses it and a missing block counts as FAIL.
const AGENT_SCRIPT = /* js */ `
const spec = JSON.parse(process.env.NEXUS_SPEC || '{}')
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'started', ts: 1 })
const role = spec.prompt.includes('NEXUS/Research') ? 'research'
  : spec.prompt.includes('NEXUS/Implementation') ? 'implementation'
  : spec.prompt.includes('NEXUS/QA') ? 'qa' : 'other'
out({ type: 'assistant', text: 'report for role=' + role + ' cwd=' + spec.cwd, ts: 2 })
if (role === 'implementation' && spec.sandbox === 'workspace-write') {
  const f = await import('node:fs')
  const p = await import('node:path')
  f.writeFileSync(p.join(spec.cwd, 'fix-applied.txt'), 'fix')
}
const resultText = role === 'qa'
  ? 'qa done\\n\\n\\u0060\\u0060\\u0060json\\n{"verdict":"PASS","passed":["criteria"],"failed":[],"repro":[]}\\n\\u0060\\u0060\\u0060'
  : role + ' done'
out({ type: 'finished', ok: true, exitCode: 0, resultText, ts: 3 })
`

async function gitInit(dir: string): Promise<void> {
  await execCapture('git', ['init', '-q'], { cwd: dir })
  await execCapture('git', ['config', 'user.email', 't@t'], { cwd: dir })
  await execCapture('git', ['config', 'user.name', 't'], { cwd: dir })
  writeFileSync(join(dir, 'main.luau'), 'print("hello")\n')
  await execCapture('git', ['add', '-A'], { cwd: dir })
  await execCapture('git', ['commit', '-q', '-m', 'init'], { cwd: dir })
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'nexus-orch-'))
  bundle = openDatabase(join(tmp, 'test.sqlite'))
  repoRoot = join(tmp, 'repo')
  mkdirSync(repoRoot)
  await gitInit(repoRoot)
})

afterAll(() => {
  bundle.close()
  rmSync(tmp, { recursive: true, force: true })
})

async function waitFor(cond: () => boolean | Promise<boolean>, ms = 20_000): Promise<void> {
  const start = Date.now()
  while (!(await cond())) {
    if (Date.now() - start > ms) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 100))
  }
}

function makeOrchestrator(): Orchestrator {
  const script = join(tmp, 'agent.mjs')
  writeFileSync(script, AGENT_SCRIPT)
  const registry = new AgentRegistry([new ScriptAdapter('claude-code', 'Fake Claude', script)])
  return new Orchestrator({ dbBundle: bundle, registry })
}

describe('Orchestrator', () => {
  it('runs a dependent task chain research → implementation (approval-gated) → qa, QA returns a verdict', async () => {
    const orch = makeOrchestrator()
    const { research, implementation, qa } = await orch.createInvestigationTasks({
      title: 'Tutorial step 4 drop-off',
      funnelContext: 'step4 drop rate 62% (n=400)',
      eventId: 'tutorial_step',
      relatedNodes: [{ name: 'TutorialController', kind: 'localscript', instancePath: 'StarterPlayerScripts.Tutorial' }],
      projectRoot: repoRoot,
      approvalGate: true,
    })

    // research runs immediately
    await waitFor(async () => (await orch.getTask(research.id))?.status === 'done')
    expect((await orch.getTask(research.id))?.resultText).toContain('research done')

    // implementation waits at the approval gate
    await waitFor(async () => (await orch.getTask(implementation.id))?.status === 'awaiting_approval', 30_000)
    await orch.approve(implementation.id)
    await waitFor(async () => (await orch.getTask(implementation.id))?.status === 'done', 25_000)

    // implementation ran inside an isolated worktree, wrote its file there
    const wt = orch.worktreePathFor(repoRoot, implementation.id)
    const fs = await import('node:fs')
    expect(fs.existsSync(join(wt, 'fix-applied.txt'))).toBe(true)
    // main checkout untouched
    expect(fs.existsSync(join(repoRoot, 'fix-applied.txt'))).toBe(false)

    // qa runs after implementation completes, parses a PASS verdict
    await waitFor(async () => (await orch.getTask(qa.id))?.status === 'done')
    expect((await orch.getTask(qa.id))?.resultText).toContain('qa done')
    expect((await orch.getTask(qa.id))?.verdict?.verdict).toBe('PASS')

    // a QA-approved implementation chain is a merge candidate (merge flow)
    const candidates = await orch.mergeCandidates()
    expect(candidates.map((t) => t.id)).toContain(implementation.id)
  }, 60_000)

  it('reject() cascades: dependents of a rejected task are auto-cancelled', async () => {
    const orch = makeOrchestrator()
    const a = await orch.createTask({ title: 'gate', role: 'research', cwd: repoRoot, prompt: 'x', needsApproval: true })
    const b = await orch.createTask({ title: 'follower', role: 'qa', cwd: repoRoot, prompt: 'y', dependsOn: [a.id] })
    await orch.tick()
    await waitFor(async () => (await orch.getTask(a.id))?.status === 'awaiting_approval')
    await orch.reject(a.id)
    // rejected work is not a satisfied dependency: the follower is cancelled
    const follower = await orch.getTask(b.id)
    expect(follower?.status).toBe('cancelled')
    expect((await orch.taskEventLog(b.id)).map((e) => e.text).join(' | ')).toMatch(/rejected/)
  }, 30_000)
})
