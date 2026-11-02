/**
 * Agent layer tests: drive the real spawn/parse pipeline through a
 * script that mimics the Claude Code stream-JSON protocol.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentRegistry } from '../electron/agents/registry.js'
import { ScriptAdapter } from '../electron/agents/script-adapter.js'
import { ClaudeCodeAdapter } from '../electron/agents/claude-code.js'
import type { AgentEvent } from '@nexus/shared'

let tmp: string

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'nexus-agents-'))
})

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true })
})

describe('ScriptAdapter end-to-end (spawn + parse + events)', () => {
  it('streams agent events and finishes ok', async () => {
    const script = join(tmp, 'fake-agent.mjs')
    writeFileSync(
      script,
      `const spec = JSON.parse(process.env.NEXUS_SPEC || '{}')
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'started', sessionId: 'sess-1', ts: 1 })
out({ type: 'assistant', text: 'Working on: ' + spec.prompt.slice(0, 8), ts: 2 })
out({ type: 'tool', tool: 'Read', input: 'src/main.luau', ts: 3 })
if (spec.sandbox === 'workspace-write') {
  out({ type: 'assistant', text: 'I would patch the tutorial step guard.', ts: 4 })
}
out({ type: 'finished', ok: true, exitCode: 0, resultText: 'done summary', ts: 5 })
`,
    )
    const registry = new AgentRegistry([new ScriptAdapter('fake', 'Fake', script)])
    const events: AgentEvent[] = []
    registry.on('agent-event', (p: { taskId: string; ev: AgentEvent }) => events.push(p.ev))

    const handle = await registry.run('fake', 't1', {
      prompt: 'Diagnose tutorial drop-off',
      cwd: tmp,
      images: [],
      timeoutMs: 20_000,
      extraArgs: [],
      sandbox: 'workspace-write',
    })
    expect(handle.taskId).toBe('t1')

    // wait for finished event
    await viWaitFor(() => events.some((e) => e.type === 'finished'))
    const finished = events.find((e) => e.type === 'finished') as Extract<AgentEvent, { type: 'finished' }>
    expect(finished.ok).toBe(true)
    expect(finished.resultText).toBe('done summary')
    expect(events.some((e) => e.type === 'assistant' && e.text.includes('patch'))).toBe(true)
    expect(registry.result('t1')?.type).toBe('finished')
  })

  it('cancel kills the process', async () => {
    const tmp2 = mkdtempSync(join(tmpdir(), 'nexus-agents2-'))
    const script = join(tmp2, 'slow-agent.mjs')
    writeFileSync(
      script,
      `const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
out({ type: 'started', ts: 1 })
setInterval(() => out({ type: 'assistant', text: 'tick', ts: Date.now() }), 100)
`,
    )
    const registry = new AgentRegistry([new ScriptAdapter('slow', 'Slow', script)])
    const events: AgentEvent[] = []
    registry.on('agent-event', (p: { taskId: string; ev: AgentEvent }) => events.push(p.ev))
    const spec = {
      prompt: 'x',
      cwd: tmp,
      images: [],
      timeoutMs: 10_000,
      extraArgs: [],
      sandbox: 'read-only' as const,
    }
    await registry.run('slow', 't2', { ...spec, cwd: tmp2 })
    await viWaitFor(() => events.length >= 3)
    await registry.cancel('t2')
    await viWaitFor(() => events.some((e) => e.type === 'finished'))
  })
})

describe('ClaudeCodeAdapter stream-JSON parsing (unit)', () => {
  it('maps claude stream-json lines to AgentEvents', async () => {
    const adapter = new ClaudeCodeAdapter()
    // access private method through a typed cast — parsing is pure
    const handleLine = (adapter as unknown as {
      handleLine: (line: string, emit: (ev: AgentEvent) => void, s: (x: string) => void, c: (t: string) => void) => void
    }).handleLine.bind(adapter)

    const events: AgentEvent[] = []
    let session = ''
    let assistant = ''
    const emit = (ev: AgentEvent) => events.push(ev)

    handleLine('{"type":"system","subtype":"init","session_id":"abc"}', emit, (s) => (session = s), () => {})
    expect(session).toBe('abc')

    handleLine(
      '{"type":"assistant","message":{"content":[{"type":"text","text":"hello"},{"type":"tool_use","name":"Read","input":{"file_path":"x.luau"}}]}}',
      emit, () => {}, (t) => (assistant = t),
    )
    expect(assistant).toBe('hello')

    handleLine('not json at all', emit, () => {}, () => {})
    handleLine('{"type":"result","subtype":"success","result":"final answer"}', emit, () => {}, (t) => (assistant = t))
    expect(assistant).toBe('final answer')

    const types = events.map((e) => e.type)
    expect(types).toContain('started')
    expect(types).toContain('assistant')
    expect(types).toContain('tool')
    expect(types).toContain('stdout')
  })
})

describe('real CLI discovery (informational)', () => {
  it('discovers what is actually installed on this machine', async () => {
    const registry = new AgentRegistry()
    const infos = await registry.discover()
    for (const info of infos) {
      console.log(`[discovery] ${info.label}: installed=${info.installed} version=${info.version ?? '?'} caps=${info.capabilities.join(',')}`)
    }
    // CI runners are not the user's Windows machine and do not install or
    // authenticate paid provider CLIs. Discovery must report actual status,
    // not falsely require them or mark unavailable binaries as installed.
    const claude = infos.find((i) => i.kind === 'claude-code')
    const codex = infos.find((i) => i.kind === 'codex')
    expect(typeof claude?.installed).toBe('boolean')
    expect(typeof codex?.installed).toBe('boolean')
    expect(claude?.kind).toBe('claude-code')
    expect(codex?.kind).toBe('codex')
    for (const info of [claude, codex]) {
      if (!info?.installed) expect(info?.authenticated).not.toBe(true)
    }
  }, 60_000)
})

/** tiny waitFor helper (vitest 5 exposes expect.poll; keep it simple here) */
async function viWaitFor(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const start = Date.now()
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 50))
  }
}
