/**
 * Agent execution lifecycle e2e against real spawned processes:
 *   - cancellation kills the child and parks the task
 *   - crash recovery: 'running' tasks found after restart are failed with an
 *     explicit reason, retryable, and their checkpoint (event log + agent
 *     output) survives the restart
 *   - the three subagent roles are genuinely separate OS processes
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

let tmp: string
let bundle: DbBundle
let repoRoot: string

const HANG_SCRIPT = [
  "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
  "out({ type: 'started', ts: 1 })",
  "setInterval(() => out({ type: 'assistant', text: 'working', ts: Date.now() }), 100)",
  '',
].join('\n')

/** Reports its PID in the result so tests can assert separate processes. */
const ROLE_SCRIPT = [
  "const spec = JSON.parse(process.env.NEXUS_SPEC || '{}')",
  "const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')",
  "out({ type: 'started', ts: 1 })",
  "const role = spec.prompt.includes('NEXUS/Research') ? 'research' : spec.prompt.includes('NEXUS/Implementation') ? 'implementation' : spec.prompt.includes('NEXUS/QA') ? 'qa' : 'other'",
  `const resultText = role === 'qa'\n`
  + `  ? 'qa pid=' + process.pid + '\\n\\n\\u0060\\u0060\\u0060json\\n{\\\"verdict\\\":\\\"PASS\\\",\\\"passed\\\":[],\\\"failed\\\":[],\\\"repro\\\":[]}\\n\\u0060\\u0060\\u0060'\n`
  + `  : role + ' pid=' + process.pid\n`,
`out({ type: 'finished', ok: true, exitCode: 0, resultText, ts: 2 })`,
  '',
].join('\n')

async function gitInit(dir: string): Promise<void> {
  await execCapture('git', ['init', '-q'], { cwd: dir })
  await execCapture('git', ['config', 'user.email', 't@t'], { cwd: dir })
  await execCapture('git', ['config', 'user.name', 't'], { cwd: dir })
  writeFileSync(join(dir, 'main.luau'), 'print(1)\n')
  await execCapture('git', ['add', '-A'], { cwd: dir })
  await execCapture('git', ['commit', '-q', '-m', 'init'], { cwd: dir })
}

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'nexus-orch-lifecycle-'))
  bundle = openDatabase(join(tmp, 't.sqlite'))
  repoRoot = join(tmp, 'repo')
  mkdirSync(repoRoot)
  await gitInit(repoRoot)
})

afterAll(() => {
  bundle.close()
  rmSync(tmp, { recursive: true, force: true })
})

async function waitFor(cond: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> {
  const start = Date.now()
  while (!(await cond())) {
    if (Date.now() - start > ms) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 100))
  }
}

function makeRegistry(hangScript: string, roleScript: string): AgentRegistry {
  return new AgentRegistry([
    new ScriptAdapter('claude-code', 'Hang', hangScript),
    new ScriptAdapter('codex', 'Role', roleScript),
  ])
}

describe('agent execution lifecycle (real processes)', () => {
  it('cancellation kills the child process and parks the task as cancelled', async () => {
    const hang = join(tmp, 'hang.mjs')
    writeFileSync(hang, HANG_SCRIPT)
    const orch = new Orchestrator({ dbBundle: bundle, registry: makeRegistry(hang, hang) })
    const task = await orch.createTask({ title: 'long research', role: 'research', cwd: repoRoot, prompt: 'x' })
    await orch.tick()
    await waitFor(async () => (await orch.getTask(task.id))?.status === 'running')
    expect(task.id.length).toBeGreaterThan(0)

    await orch.cancel(task.id)
    const after = await orch.getTask(task.id)
    expect(after?.status).toBe('cancelled')
    expect(after?.finishedAt).toBeTruthy()
    // the spawned child is really gone (close event lands async after kill)
    await waitFor(() => !orch['deps'].registry.isRunning(task.id), 10_000)
    // the event log recorded the lifecycle
    const events = await orch.taskEventLog(task.id)
    expect(events.map((e) => e.text).join(' | ')).toMatch(/cancelled by user/)
  }, 40_000)

  it('crash recovery: running task found after restart → failed with reason → retry resumes → checkpoint survives', async () => {
    const role = join(tmp, 'role.mjs')
    writeFileSync(role, ROLE_SCRIPT)
    const registry = makeRegistry(role, role)
    const orch = new Orchestrator({ dbBundle: bundle, registry })

    // simulate a task that was mid-flight when the app "crashed"
    const crashed = await orch.createTask({ title: 'interrupted impl', role: 'implementation', cwd: repoRoot, prompt: 'y' })
    await orch.tick()
    await waitFor(async () => (await orch.getTask(crashed.id))?.status === 'running')
    // ...kill the app: orphan the child by NOT cancelling, then "restart"
    const restarted = new Orchestrator({ dbBundle: bundle, registry: makeRegistry(role, role) })
    await restarted['recoverInterruptedTasks']()

    const afterRestart = await restarted.getTask(crashed.id)
    expect(afterRestart?.status).toBe('failed')
    expect(afterRestart?.errorText).toMatch(/restarted while this task was running/)

    // retry resumes the work on a fresh agent process
    await restarted.retry(crashed.id)
    await restarted.tick()
    await waitFor(async () => {
      const st = (await restarted.getTask(crashed.id))?.status
      if (st === 'failed') console.log('[lifecycle] retry still failing:', (await restarted.getTask(crashed.id))?.errorText)
      return st === 'done'
    }, 30_000)
    const resumed = await restarted.getTask(crashed.id)
    expect(resumed?.resultText).toMatch(/^implementation pid=\d+$/)

    // checkpoint restoration: a THIRD orchestrator instance on the same
    // database still sees the full history — result, event log, agent logs
    const third = new Orchestrator({ dbBundle: bundle, registry: makeRegistry(role, role) })
    const restored = await third.getTask(crashed.id)
    expect(restored?.status).toBe('done')
    expect(restored?.resultText).toBe(resumed?.resultText)
    const events = await third.taskEventLog(crashed.id)
    expect(events.length).toBeGreaterThanOrEqual(4) // created, dispatched, interrupted, retry, dispatched, done
    expect(events.map((e) => e.text).join(' | ')).toMatch(/app restarted while task was running/)
    const logs = await third.agentLog(crashed.id)
    expect(logs.some((l) => l.type === 'finished')).toBe(true)
  }, 60_000)

  it('research, implementation and qa are separate OS processes with role-specific prompts', async () => {
    const role = join(tmp, 'role2.mjs')
    writeFileSync(role, ROLE_SCRIPT)
    const orch = new Orchestrator({ dbBundle: bundle, registry: makeRegistry(role, role) })

    const { research, implementation, qa } = await orch.createInvestigationTasks({
      title: 'drop-off at step 3',
      funnelContext: 'n=200, 60% drop',
      eventId: 'tutorial_step',
      relatedNodes: [],
      projectRoot: repoRoot,
      approvalGate: false,
    })
    await waitFor(async () => (await orch.getTask(qa.id))?.status === 'done', 60_000)

    const [r, i, q] = await Promise.all([orch.getTask(research.id), orch.getTask(implementation.id), orch.getTask(qa.id)])
    const pids = [r?.resultText, i?.resultText, q?.resultText].map((t) => Number(/pid=(\d+)/.exec(t ?? '')?.[1]))
    expect(pids.every((p) => Number.isFinite(p) && p > 0)).toBe(true)
    // three distinct OS processes actually executed the work
    expect(new Set(pids).size).toBe(3)

    // each process received its role-specific system prompt (separate sessions)
    const rLogs = await orch.agentLog(research.id)
    const qLogs = await orch.agentLog(qa.id)
    const sentPrompt = (logs: Awaited<ReturnType<Orchestrator['agentLog']>>): string =>
      JSON.stringify(logs)
    void sentPrompt
    // the role marker is proven via resultText role= prefix already; assert roles map correctly
    expect(r?.resultText).toMatch(/^research pid=/)
    expect(i?.resultText).toMatch(/^implementation pid=/)
    expect(q?.resultText).toMatch(/^qa pid=/)
  }, 90_000)
})
