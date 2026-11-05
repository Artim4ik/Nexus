/**
 * STEP 0 closed-loop harness tests (script-driven fake agents, real SQLite,
 * real git worktrees):
 *   - dependency handoff: dependent prompts carry the dependency's result
 *   - QA runs inside the implementation's worktree
 *   - QA FAIL → automatic fix round reusing the same worktree, with the
 *     failure list injected; bounded rounds then escalate to a human
 *   - QA PASS → merge candidates → merge lands the worktree on main checkout
 *   - transient failures auto-retry with backoff; the CLI session id is
 *     persisted and passed to the resumed run
 *   - global stop/resume pauses the queue
 *   - orchestrator agent: request → validated task DAG (planner)
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { openDatabase, type DbBundle } from '../electron/db/index.js'
import { AgentRegistry } from '../electron/agents/registry.js'
import { ScriptAdapter } from '../electron/agents/script-adapter.js'
import { Orchestrator, FIX_ROUND_MARKER, NO_ISOLATE_MARKER } from '../electron/orchestrator/engine.js'
import type { OrchestratorPolicies } from '../electron/orchestrator/policies.js'
import { execCapture } from '../electron/agents/types.js'
import { settings } from '../electron/db/schema.js'

let tmp: string
let bundle: DbBundle
let repoRoot: string

/** Role-aware agent: QA emits a verdict block (FAIL only when told FORCE_FAIL). */
const ROLE_SCRIPT = [
  "const spec = JSON.parse(process.env.NEXUS_SPEC || '{}')",
  "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
  "out({ type: 'started', ts: 1 })",
  "const role = spec.prompt.includes('NEXUS/Research') ? 'research' : spec.prompt.includes('NEXUS/Implementation') ? 'implementation' : spec.prompt.includes('NEXUS/QA') ? 'qa' : 'other'",
  "const v = spec.prompt.includes('FORCE_FAIL')",
  "  ? { verdict: 'FAIL', passed: [], failed: ['drop still present'], repro: ['repro steps'] }",
  "  : { verdict: 'PASS', passed: ['x'], failed: [], repro: [] }",
  "const resultText = role === 'qa' ? 'qa verdict cwd=' + spec.cwd",
  "  : role === 'implementation' ? 'impl done handoff=' + (spec.prompt.includes('RESULTS OF PREVIOUS TASKS') ? 'yes' : 'no') + ' saw=' + (spec.prompt.includes('research done') ? 'dep-result' : 'none')",
  "  : role === 'research' ? 'research done'",
  "  : 'cwd=' + spec.cwd",
  "if (role === 'implementation' && spec.sandbox === 'workspace-write') {",
  "  const f = await import('node:fs'); const p = await import('node:path')",
  "  f.writeFileSync(p.join(spec.cwd, 'fix-applied.txt'), 'fix')",
  "}",
  "if (role === 'qa') {",
  "  out({ type: 'finished', ok: true, exitCode: 0, resultText: resultText + '\\n\\n```json\\n' + JSON.stringify(v) + '\\n```', ts: 3 })",
  "} else {",
  "  out({ type: 'finished', ok: true, exitCode: 0, resultText, ts: 3 })",
  "}",
  '',
].join('\n')

/** QA agent that always returns FAIL (escalation path). */
const QA_ALWAYS_FAIL = [
  "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
  "out({ type: 'started', ts: 1 })",
  "out({ type: 'finished', ok: true, exitCode: 0, resultText: 'qa fail\\n\\n```json\\n' + JSON.stringify({ verdict: 'FAIL', passed: [], failed: ['still broken'], repro: ['r1'] }) + '\\n```', ts: 2 })",
  '',
].join('\n')

/** Fails once with a transient error, then succeeds and echoes the resumed session id. */
const FLAKY_SCRIPT = [
  "const spec = JSON.parse(process.env.NEXUS_SPEC || '{}')",
  "const f = await import('node:fs'); const p = await import('node:path')",
  "const marker = p.join(process.env.NEXUS_TEST_TMP || '.', 'flaky-' + process.env.NEXUS_SUBAGENT + '.ran')",
  "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
  "if (f.existsSync(marker)) {",
  "  out({ type: 'started', ts: 1 })",
  "  out({ type: 'finished', ok: true, exitCode: 0, resultText: 'flaky-ok resume=' + (spec.resumeSessionId ?? 'none'), ts: 2 })",
  "} else {",
  "  f.writeFileSync(marker, '1')",
  "  out({ type: 'started', sessionId: 'sess-123', ts: 1 })",
  "  out({ type: 'error', message: 'rate limit exceeded (429), back off', ts: 2 })",
  "  out({ type: 'finished', ok: false, exitCode: 1, ts: 3 })",
  "}",
  '',
].join('\n')

/** Hangs when the prompt contains HOLD, otherwise completes. */
const HANG_SCRIPT = [
  "const spec = JSON.parse(process.env.NEXUS_SPEC || '{}')",
  "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
  "out({ type: 'started', ts: 1 })",
  "if (spec.prompt.includes('HOLD')) { setInterval(() => out({ type: 'assistant', text: 'tick', ts: Date.now() }), 100) }",
  "else { out({ type: 'finished', ok: true, exitCode: 0, resultText: 'finished', ts: 2 }) }",
  '',
].join('\n')

/** Planner agent: returns a two-task DAG json block. */
const PLANNER_SCRIPT = [
  "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
  "out({ type: 'started', ts: 1 })",
  "const plan = { tasks: [",
  "  { title: '[Research] plan item', role: 'research', prompt: 'investigate P1', dependsOn: [], acceptanceCriteria: ['cites files'], needsApproval: false },",
  "  { title: '[QA] plan item', role: 'qa', prompt: 'validate P1', dependsOn: [0], acceptanceCriteria: ['reproduce P1 and report pass/fail'], needsApproval: false } ] }",
  "out({ type: 'finished', ok: true, exitCode: 0, resultText: 'here\\n\\n```json\\n' + JSON.stringify(plan) + '\\n```', ts: 2 })",
  '',
].join('\n')

async function gitInit(dir: string): Promise<void> {
  await execCapture('git', ['init', '-q'], { cwd: dir })
  await execCapture('git', ['config', 'user.email', 't@t'], { cwd: dir })
  await execCapture('git', ['config', 'user.name', 't'], { cwd: dir })
  writeFileSync(join(dir, 'main.luau'), 'print("v1")\n')
  await execCapture('git', ['add', '-A'], { cwd: dir })
  await execCapture('git', ['commit', '-q', '-m', 'init'], { cwd: dir })
}

async function setAgentRole(role: string, kind: string | null): Promise<void> {
  if (kind === null) {
    await bundle.db.delete(settings).where(eq(settings.key, `agent.${role}`))
    return
  }
  await bundle.db
    .insert(settings)
    .values({ key: `agent.${role}`, value: kind })
    .onConflictDoUpdate({ target: settings.key, set: { value: kind } })
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'nexus-orch-step0-'))
  process.env.NEXUS_TEST_TMP = tmp
  bundle = openDatabase(join(tmp, 'step0.sqlite'))
  repoRoot = join(tmp, 'repo')
  mkdirSync(repoRoot)
  await gitInit(repoRoot)
  writeFileSync(join(tmp, 'role.mjs'), ROLE_SCRIPT)
  writeFileSync(join(tmp, 'qa-fail.mjs'), QA_ALWAYS_FAIL)
  writeFileSync(join(tmp, 'flaky.mjs'), FLAKY_SCRIPT)
  writeFileSync(join(tmp, 'hang.mjs'), HANG_SCRIPT)
  writeFileSync(join(tmp, 'planner.mjs'), PLANNER_SCRIPT)
})

afterAll(() => {
  bundle.close()
  delete process.env.NEXUS_TEST_TMP
  rmSync(tmp, { recursive: true, force: true })
})

async function waitFor(cond: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> {
  const start = Date.now()
  while (!(await cond())) {
    if (Date.now() - start > ms) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 100))
  }
}

function makeRegistry(): AgentRegistry {
  return new AgentRegistry([
    new ScriptAdapter('claude-code', 'Role', join(tmp, 'role.mjs')),
    new ScriptAdapter('qa-fail', 'QA always fail', join(tmp, 'qa-fail.mjs')),
    new ScriptAdapter('flaky', 'Flaky', join(tmp, 'flaky.mjs')),
    new ScriptAdapter('hang', 'Hang', join(tmp, 'hang.mjs')),
    new ScriptAdapter('planner', 'Planner', join(tmp, 'planner.mjs')),
  ])
}

function makeOrchestrator(policies: Partial<OrchestratorPolicies> = {}): Orchestrator {
  return new Orchestrator({ dbBundle: bundle, registry: makeRegistry() }, policies)
}

describe('STEP 0 closed loop', () => {
  it('handoff: the dependent task prompt carries the dependency result', async () => {
    const orch = makeOrchestrator()
    const research = await orch.createTask({ title: '[Research] H', role: 'research', cwd: repoRoot, prompt: 'find why R1 drops' })
    const impl = await orch.createTask({ title: '[Implement] H', role: 'implementation', cwd: repoRoot, prompt: 'fix R1', dependsOn: [research.id] })
    await orch.tick()
    await waitFor(async () => (await orch.getTask(impl.id))?.status === 'done', 30_000)
    // the fake implementation agent reports what it saw in its prompt
    expect((await orch.getTask(impl.id))?.resultText).toContain('handoff=yes')
    expect((await orch.getTask(impl.id))?.resultText).toContain('saw=dep-result')
    // handoff injection is auditable in the event log
    expect((await orch.taskEventLog(impl.id)).map((e) => e.text).join(' | ')).toMatch(/handoff injected/)
  }, 45_000)

  it('QA runs inside the implementation worktree and inherits its path', async () => {
    const orch = makeOrchestrator()
    const impl = await orch.createTask({ title: '[Implement] WT', role: 'implementation', cwd: repoRoot, prompt: 'change something' })
    const qa = await orch.createTask({ title: '[QA] WT', role: 'qa', cwd: repoRoot, prompt: 'validate', dependsOn: [impl.id] })
    await orch.tick()
    await waitFor(async () => (await orch.getTask(qa.id))?.status === 'done', 30_000)
    const implAfter = await orch.getTask(impl.id)
    const qaAfter = await orch.getTask(qa.id)
    expect(implAfter?.worktree).toBeTruthy()
    expect(qaAfter?.worktree).toBe(implAfter?.worktree)
    // the fake QA agent echoes its cwd — it really ran in the worktree
    expect(qaAfter?.resultText).toContain('.nexus')
    expect(qaAfter?.resultText).toContain('worktrees')
  }, 45_000)

  it('QA FAIL spawns a fix round in the SAME worktree with the failure list; PASS completes', async () => {
    const orch = makeOrchestrator({ maxQaIterations: 2 })
    const impl = await orch.createTask({ title: '[Implement] LOOP', role: 'implementation', cwd: repoRoot, prompt: 'attempt 1' })
    const qa = await orch.createTask({ title: '[QA] LOOP', role: 'qa', cwd: repoRoot, prompt: 'validate FORCE_FAIL', dependsOn: [impl.id] })
    await orch.tick()
    await waitFor(async () => (await orch.getTask(qa.id))?.verdict?.verdict === 'FAIL', 30_000)
    expect((await orch.getTask(qa.id))?.verdict?.failed).toContain('drop still present')

    // fix round 1 spawned automatically, depends on the failed QA task
    await waitFor(async () => (await orch.listTasks()).some((t) => t.title.includes('(fix round 1)') && t.role === 'implementation'), 15_000)
    const all = await orch.listTasks()
    const fix = all.find((t) => t.title === '[Implement] LOOP (fix round 1)')!
    const fixQa = all.find((t) => t.title === '[QA] LOOP (fix round 1)')!
    expect(fix.dependsOn).toEqual([qa.id])
    expect(fix.description).toBe(FIX_ROUND_MARKER + impl.id)
    // the failure list is injected into the fix prompt
    expect(fix.prompt).toContain('drop still present')
    expect(fix.prompt).toContain('repro steps')
    // the fix task reuses the chain's worktree (no fresh tree off HEAD)
    expect(fix.cwd).toBe((await orch.getTask(impl.id))?.worktree)

    // the fix-round QA does not demand FAIL → PASS → fix impl is a merge candidate
    await waitFor(async () => (await orch.getTask(fixQa.id))?.status === 'done', 30_000)
    expect((await orch.getTask(fixQa.id))?.verdict?.verdict).toBe('PASS')
    expect((await orch.mergeCandidates()).map((t) => t.id)).toContain(fix.id)
  }, 60_000)

  it('QA FAIL beyond maxQaIterations escalates to a human instead of looping forever', async () => {
    await setAgentRole('qa', 'qa-fail')
    const orch = makeOrchestrator({ maxQaIterations: 1 })
    try {
      const impl = await orch.createTask({ title: '[Implement] ESC', role: 'implementation', cwd: repoRoot, prompt: 'attempt 1' })
      const qa = await orch.createTask({ title: '[QA] ESC', role: 'qa', cwd: repoRoot, prompt: 'validate', dependsOn: [impl.id] })
      void qa
      await orch.tick()
      // round 1 runs, still fails → escalation, no round 2
      await waitFor(async () => (await orch.listTasks()).some((t) => t.title === '[QA] ESC (fix round 1)'), 30_000)
      const fixQa = (await orch.listTasks()).find((t) => t.title === '[QA] ESC (fix round 1)')!
      await waitFor(
        async () =>
          (await orch.taskEventLog(fixQa.id)).map((e) => e.text).join(' | ').includes('escalating to a human'),
        30_000,
      )
      expect((await orch.listTasks()).some((t) => t.title.includes('(fix round 2)'))).toBe(false)
    } finally {
      await setAgentRole('qa', null)
    }
  }, 60_000)

  it('merge: QA-approved worktree is committed, merged, and lands on the main checkout', async () => {
    const orch = makeOrchestrator()
    const impl = await orch.createTask({ title: '[Implement] MERGE', role: 'implementation', cwd: repoRoot, prompt: 'write fix-applied.txt' })
    const qa = await orch.createTask({ title: '[QA] MERGE', role: 'qa', cwd: repoRoot, prompt: 'validate', dependsOn: [impl.id] })
    await orch.tick()
    await waitFor(async () => (await orch.getTask(qa.id))?.verdict?.verdict === 'PASS', 30_000)
    expect(existsSync(join(repoRoot, 'fix-applied.txt'))).toBe(false) // still isolated
    const candidates = await orch.mergeCandidates()
    expect(candidates.map((t) => t.id)).toContain(impl.id)
    const res = await orch.merge(impl.id)
    expect(res.merged).toBe(true)
    expect(existsSync(join(repoRoot, 'fix-applied.txt'))).toBe(true) // merged to main checkout
  }, 60_000)

  it('transient failures retry automatically and the CLI session id is resumed', async () => {
    await setAgentRole('research', 'flaky')
    try {
      const orch = makeOrchestrator({ retryBackoffMs: 100, maxTransientRetries: 2 })
      const t = await orch.createTask({ title: 'flaky research', role: 'research', cwd: repoRoot, prompt: 'x' })
      await orch.tick()
      await waitFor(async () => (await orch.getTask(t.id))?.status === 'done', 30_000)
      const after = await orch.getTask(t.id)
      expect(after?.attempt).toBe(1) // one automatic retry
      expect(after?.sessionId).toBe('sess-123') // captured from the first attempt
      expect(after?.resultText).toContain('resume=sess-123') // resumed session reached the agent
      expect((await orch.taskEventLog(t.id)).map((e) => e.text).join(' | ')).toMatch(/transient failure/)
    } finally {
      await setAgentRole('research', null)
    }
  }, 45_000)

  it('an unrelated scheduler tick cannot bypass transient retry backoff', async () => {
    await setAgentRole('research', 'flaky')
    const orch = makeOrchestrator({ retryBackoffMs: 2_500, maxTransientRetries: 2 })
    try {
      const task = await orch.createTask({
        title: 'hold retry', role: 'research', cwd: repoRoot, prompt: 'rate limit then recover',
      })
      await orch.tick()
      await waitFor(async () => {
        const current = await orch.getTask(task.id)
        return current?.status === 'ready' && current.attempt === 1
      }, 30_000)
      const dispatched = async () =>
        (await orch.taskEventLog(task.id)).filter(ev => ev.text.includes('dispatched to flaky')).length
      expect(await dispatched()).toBe(1)

      // UI refresh / another task finishing can call tick() during backoff.
      await orch.tick()
      await orch.tick()
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(await dispatched()).toBe(1)
      expect((await orch.getTask(task.id))?.status).toBe('ready')

      await waitFor(async () => (await orch.getTask(task.id))?.status === 'done', 30_000)
      expect(await dispatched()).toBe(2)
    } finally {
      orch.dispose()
      await setAgentRole('research', null)
    }
  }, 45_000)

  it('stopAll cancels running tasks and pauses the queue until resume()', async () => {
    await setAgentRole('research', 'hang')
    try {
      const orch = makeOrchestrator()
      const t1 = await orch.createTask({ title: 'hang HOLD', role: 'research', cwd: repoRoot, prompt: 'HOLD forever' })
      await orch.tick()
      await waitFor(async () => (await orch.getTask(t1.id))?.status === 'running', 20_000)
      const cancelled = await orch.stopAll()
      expect(cancelled).toBe(1)
      expect(orch.isStopped()).toBe(true)
      await waitFor(async () => (await orch.getTask(t1.id))?.status === 'cancelled')

      const t2 = await orch.createTask({ title: 'queued task', role: 'research', cwd: repoRoot, prompt: 'finish please' })
      await orch.tick()
      expect((await orch.getTask(t2.id))?.status).toBe('pending') // queue paused

      orch.resume()
      await waitFor(async () => (await orch.getTask(t2.id))?.status === 'done', 20_000)
    } finally {
      await setAgentRole('research', null)
    }
  }, 45_000)

  it('planner: request → validated pending DAG, nothing runs until tick', async () => {
    await setAgentRole('orchestrator', 'planner')
    try {
      const orch = makeOrchestrator()
      const { tasks: planned } = await orch.planFromRequest({ request: 'fix P1', projectRoot: repoRoot })
      expect(planned).toHaveLength(2)
      const [research, qa] = planned
      expect(research?.role).toBe('research')
      expect(research?.status).toBe('pending')
      expect(research?.acceptanceCriteria).toEqual(['cites files'])
      expect(qa?.dependsOn).toEqual([research!.id])
      // the plan is only created, not dispatched
      expect((await orch.getTask(research!.id))?.status).toBe('pending')
      expect((await orch.getTask(qa!.id))?.status).toBe('pending')
    } finally {
      await setAgentRole('orchestrator', null)
    }
  }, 45_000)

  it('merge-conflict resolution tasks opt out of worktree isolation', async () => {
    const orch = makeOrchestrator()
    const task = await orch.createTask({
      title: '[Implement] resolve conflicts',
      role: 'implementation',
      cwd: repoRoot,
      prompt: 'resolve',
      needsApproval: true,
      description: NO_ISOLATE_MARKER,
    })
    await orch.tick()
    await waitFor(async () => (await orch.getTask(task.id))?.status === 'awaiting_approval')
    await orch.approve(task.id)
    await waitFor(async () => (await orch.getTask(task.id))?.status === 'done', 30_000)
    // ran directly on the main checkout — no worktree was created for it
    expect((await orch.getTask(task.id))?.worktree).toBeUndefined()
    expect((await orch.getTask(task.id))?.cwd).toBe(repoRoot)
  }, 45_000)
  it('refuses an implementation merge before any QA has approved it', async () => {
    const orch = makeOrchestrator()
    const impl = await orch.createTask({ title: '[Implement] unreviewed', role: 'implementation', cwd: repoRoot, prompt: 'write unreviewed changes' })
    await orch.tick()
    await waitFor(async () => (await orch.getTask(impl.id))?.status === 'done', 30_000)
    expect((await orch.getTask(impl.id))?.worktree).toBeTruthy()
    const mainBefore = (await execCapture('git', ['rev-parse', 'HEAD'], { cwd: repoRoot })).stdout.trim()
    await expect(orch.merge(impl.id)).rejects.toThrow(/QA PASS is required/)
    const mainAfter = (await execCapture('git', ['rev-parse', 'HEAD'], { cwd: repoRoot })).stdout.trim()
    expect(mainAfter).toBe(mainBefore)
  }, 45_000)

  it('refuses a merge while QA is waiting for human approval', async () => {
    const orch = makeOrchestrator()
    const impl = await orch.createTask({ title: '[Implement] pending QA', role: 'implementation', cwd: repoRoot, prompt: 'write pending changes' })
    const qa = await orch.createTask({ title: '[QA] pending QA', role: 'qa', cwd: repoRoot, prompt: 'validate changes', dependsOn: [impl.id], needsApproval: true })
    await orch.tick()
    await waitFor(async () => (await orch.getTask(qa.id))?.status === 'awaiting_approval', 30_000)
    expect((await orch.getTask(impl.id))?.status).toBe('done')
    await expect(orch.merge(impl.id)).rejects.toThrow(/QA PASS is required/)
  }, 45_000)

  it('refuses a merge after an explicit QA FAIL verdict', async () => {
    const orch = makeOrchestrator({ maxQaIterations: 0 })
    const impl = await orch.createTask({ title: '[Implement] failed QA', role: 'implementation', cwd: repoRoot, prompt: 'write risky changes' })
    const qa = await orch.createTask({ title: '[QA] failed QA', role: 'qa', cwd: repoRoot, prompt: 'validate FORCE_FAIL', dependsOn: [impl.id] })
    await orch.tick()
    await waitFor(async () => (await orch.getTask(qa.id))?.verdict?.verdict === 'FAIL', 30_000)
    await expect(orch.merge(impl.id)).rejects.toThrow(/QA PASS is required/)
  }, 45_000)

})
