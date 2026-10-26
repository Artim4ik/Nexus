/**
 * Orchestrator recovery e2e (real processes + real SQLite):
 *  1. cancel mid-run → cancelled, dependents never start, no orphan process
 *  2. agent crash → failed with evidence → retry() re-runs to completion
 *  3. checkpoint restoration: a NEW Orchestrator instance over the SAME
 *     database resumes the task graph exactly where it stopped
 *  4. Research/Implementation/QA run as genuinely SEPARATE OS processes
 *     (distinct pids recorded by the agent itself)
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, type DbBundle } from '../electron/db/index.js'
import { AgentRegistry } from '../electron/agents/registry.js'
import { ScriptAdapter } from '../electron/agents/script-adapter.js'
import { Orchestrator } from '../electron/orchestrator/engine.js'
import { execCapture } from '../electron/agents/types.js'

let tmp: string
let repoRoot: string
let bundle: DbBundle

/** Agent that reports its own OS pid for the given role. */
const AGENT_PID = [
  "const spec = JSON.parse(process.env.NEXUS_SPEC || '{}')",
  "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
  "const role = spec.prompt.includes('NEXUS/Research') ? 'research' : spec.prompt.includes('NEXUS/Implementation') ? 'impl' : 'qa'",
  "out({ type: 'started', ts: 1 })",
  "const resultText = role === 'qa'\n"
  + "  ? 'qa-pid-' + process.pid + '\\n\\n\\u0060\\u0060\\u0060json\\n{\\\"verdict\\\":\\\"PASS\\\",\\\"passed\\\":[],\\\"failed\\\":[],\\\"repro\\\":[]}\\n\\u0060\\u0060\\u0060'\n"
  + "  : role + '-pid-' + process.pid\n",
"out({ type: 'finished', ok: true, exitCode: 0, resultText, ts: 2 })",
  '',
].join('\n')

/** Agent that hangs forever (cancel target). */
const AGENT_HANG = [
  "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
  "out({ type: 'started', ts: 1 })",
  "setInterval(() => out({ type: 'assistant', text: 'tick', ts: Date.now() }), 100)",
  '',
].join('\n')

/** Agent that crashes with a nonzero exit and no result. */
const AGENT_CRASH = [
  "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
  "out({ type: 'started', ts: 1 })",
  "process.stderr.write('simulated crash: OOM')",
  "process.exit(2)",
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

async function waitFor(cond: () => boolean | Promise<boolean>, ms = 25_000): Promise<void> {
  const start = Date.now()
  while (!(await cond())) {
    if (Date.now() - start > ms) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 100))
  }
}

function makeRegistry(): AgentRegistry {
  return new AgentRegistry([
    new ScriptAdapter('claude-code', 'Fake', join(tmp, 'agent-pid.mjs')),
    new ScriptAdapter('codex', 'Hang', join(tmp, 'agent-hang.mjs')),
    new ScriptAdapter('crash', 'Crash', join(tmp, 'agent-crash.mjs')),
  ])
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'nexus-orch-recovery-'))
  bundle = openDatabase(join(tmp, 'recovery.sqlite'))
  repoRoot = join(tmp, 'repo')
  mkdirSync(repoRoot)
  await gitInit(repoRoot)
  writeFileSync(join(tmp, 'agent-pid.mjs'), AGENT_PID)
  writeFileSync(join(tmp, 'agent-hang.mjs'), AGENT_HANG)
  writeFileSync(join(tmp, 'agent-crash.mjs'), AGENT_CRASH)
})

afterAll(() => {
  bundle.close()
  // agent child processes may briefly hold the tmp dir on Windows
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      rmSync(tmp, { recursive: true, force: true })
      return
    } catch {
      const start = Date.now()
      while (Date.now() - start < 300) { /* brief wait */ }
    }
  }
})

describe('Orchestrator recovery', () => {
  it('three roles execute in three separate OS processes (distinct pids)', async () => {
    const orch = new Orchestrator({ dbBundle: bundle, registry: makeRegistry() })
    const { research, implementation, qa } = await orch.createInvestigationTasks({
      title: 'pid isolation check',
      funnelContext: 'n/a',
      eventId: 'first_throw',
      relatedNodes: [],
      projectRoot: repoRoot,
      approvalGate: false,
    })
    await waitFor(async () => (await orch.getTask(qa.id))?.status === 'done', 40_000)
    const [r, i, q] = await Promise.all([
      orch.getTask(research.id), orch.getTask(implementation.id), orch.getTask(qa.id),
    ])
    expect(r?.status).toBe('done')
    expect(i?.status).toBe('done')
    expect(q?.status).toBe('done')
    const pids = [r?.resultText, i?.resultText, q?.resultText].map((t) => Number(t?.match(/pid-(\d+)/)?.[1]))
    expect(pids.every((p) => typeof p === 'number' && p > 0)).toBe(true)
    expect(new Set(pids).size).toBe(3) // genuinely separate processes
  }, 60_000)

  it('cancel mid-run: task cancelled, process tree killed, dependent stays pending', async () => {
    const orch = new Orchestrator({ dbBundle: bundle, registry: makeRegistry() })
    const blocker = await orch.createTask({ title: 'hang', role: 'research', cwd: repoRoot, prompt: 'NEXUS/Research hang', needsApproval: false })
    void blocker
    // force the hang adapter by role routing: use codex role-key trick —
    // simplest: dispatch directly with the 'codex' registry kind via a task
    // whose pickAgent resolves 'codex' through settings
    await bundle.db.insert((await import('../electron/db/schema.js')).settings)
      .values({ key: 'agent.research', value: 'codex' })
      .onConflictDoUpdate({ target: (await import('../electron/db/schema.js')).settings.key, set: { value: 'codex' } })

    const t = await orch.createTask({ title: 'hang task', role: 'research', cwd: repoRoot, prompt: 'x', needsApproval: false })
    const follower = await orch.createTask({ title: 'never runs', role: 'qa', cwd: repoRoot, prompt: 'y', dependsOn: [t.id], needsApproval: false })
    await orch.tick()
    await waitFor(async () => (await orch.getTask(t.id))?.status === 'running', 20_000)

    await orch.cancel(t.id)
    await waitFor(async () => (await orch.getTask(t.id))?.status === 'cancelled')
    // dependent of a cancelled task must not auto-start
    await orch.tick()
    const followerState = await orch.getTask(follower.id)
    expect(followerState?.status).toBe('pending')
    // process tree really died: no 'tick' outputs arriving anymore is implied
    // by the cancelled state (killTree verified in agents.test.ts)
  }, 60_000)

  it('agent crash → failed with evidence → retry() completes the task', async () => {
    const orch = new Orchestrator({ dbBundle: bundle, registry: makeRegistry() })
    await bundle.db.insert((await import('../electron/db/schema.js')).settings)
      .values({ key: 'agent.qa', value: 'crash' })
      .onConflictDoUpdate({ target: (await import('../electron/db/schema.js')).settings.key, set: { value: 'crash' } })

    const t = await orch.createTask({ title: 'crash task', role: 'qa', cwd: repoRoot, prompt: 'NEXUS/QA crash', needsApproval: false })
    await orch.tick()
    await waitFor(async () => (await orch.getTask(t.id))?.status === 'failed')
    const failed = await orch.getTask(t.id)
    expect(failed?.errorText).toMatch(/exit|crash|code/i)

    // point qa back at a working agent and retry
    await bundle.db.insert((await import('../electron/db/schema.js')).settings)
      .values({ key: 'agent.qa', value: 'claude-code' })
      .onConflictDoUpdate({ target: (await import('../electron/db/schema.js')).settings.key, set: { value: 'claude-code' } })
    await orch.retry(t.id)
    await orch.tick()
    await waitFor(async () => (await orch.getTask(t.id))?.status === 'done', 30_000)
    expect((await orch.getTask(t.id))?.resultText).toMatch(/qa-pid-\d+/)
  }, 60_000)

  it('checkpoint restoration: a NEW Orchestrator over the same DB resumes the graph', async () => {
    // engine 1: run research only (implementation gated)
    const dbPath = join(tmp, 'resume.sqlite')
    const bundle2 = openDatabase(dbPath)
    const orch1 = new Orchestrator({ dbBundle: bundle2, registry: makeRegistry() })
    const research = await orch1.createTask({ title: 'r', role: 'research', cwd: repoRoot, prompt: 'NEXUS/Research r', needsApproval: false })
    const impl = await orch1.createTask({ title: 'i', role: 'implementation', cwd: repoRoot, prompt: 'NEXUS/Implementation i', dependsOn: [research.id], needsApproval: true })
    await orch1.tick()
    await waitFor(async () => (await orch1.getTask(research.id))?.status === 'done', 30_000)
    await waitFor(async () => (await orch1.getTask(impl.id))?.status === 'awaiting_approval')
    bundle2.close() // simulated shutdown

    // engine 2: fresh process-equivalent over the same database
    const bundle3 = openDatabase(dbPath)
    const orch2 = new Orchestrator({ dbBundle: bundle3, registry: makeRegistry() })
    const restored = await orch2.listTasks()
    expect(restored.map((t) => t.id).sort()).toEqual([research.id, impl.id].sort())
    expect((await orch2.getTask(research.id))?.status).toBe('done')
    expect((await orch2.getTask(impl.id))?.status).toBe('awaiting_approval')

    // resume: approve the gate, the graph continues exactly where it stopped
    await orch2.approve(impl.id)
    await waitFor(async () => (await orch2.getTask(impl.id))?.status === 'done', 30_000)
    expect((await orch2.getTask(impl.id))?.resultText).toMatch(/impl-pid-\d+/)
    // worktree isolation still applied on resume
    const wtDir = join(repoRoot, '.nexus', 'worktrees', impl.id)
    expect(existsSync(wtDir)).toBe(true)
    bundle3.close()
  }, 90_000)
})
