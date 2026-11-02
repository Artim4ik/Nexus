import { describe, expect, it } from 'vitest'
import { AgentRegistry } from '../electron/agents/registry'
import type { AgentAdapter, AgentRunHandle } from '../electron/agents/types'
import type { AgentEvent, AgentTaskSpec } from '@nexus/shared'

const spec: AgentTaskSpec = {
  prompt: 'Test', cwd: '.', images: [], timeoutMs: 1000,
  extraArgs: [], sandbox: 'read-only',
}
const finished = (): AgentEvent => ({
  type: 'finished', ok: true, exitCode: 0, ts: Date.now(),
})

function adapter(run: AgentAdapter['run']): AgentAdapter {
  return {
    kind: 'codex',
    discover: async () => ({
      kind: 'codex', label: 'Race test', command: 'fake',
      installed: true, authenticated: true,
      capabilities: [], notes: [],
    }),
    run,
  }
}
function handle(taskId: string): AgentRunHandle {
  return {taskId, cancel: async () => {}}
}

describe('Harness V2 agent completion lifecycle', () => {
  it('does not resurrect a task that finishes synchronously during adapter.run', async () => {
    const registry = new AgentRegistry([adapter(async (id, _spec, emit) => {
      emit({type: 'started', ts: Date.now()})
      emit(finished())
      return handle(id)
    })])
    const events: AgentEvent[] = []
    registry.on('agent-event', (payload: {ev: AgentEvent}) => events.push(payload.ev))
    await registry.run('codex', 'fast-agent', spec)
    expect(registry.isRunning('fast-agent')).toBe(false)
    expect(registry.result('fast-agent')).toMatchObject({type:'finished', ok:true})
    expect(events.map(e => e.type)).toEqual(['started','finished'])
  })

  it('tracks running tasks and cleans them on later finish', async () => {
    let emit!: (event: AgentEvent) => void
    const registry = new AgentRegistry([adapter(async (id, _spec, cb) => {
      emit = cb
      return handle(id)
    })])
    await registry.run('codex', 'slow-agent', spec)
    expect(registry.isRunning('slow-agent')).toBe(true)
    expect(registry.result('slow-agent')).toBeNull()
    emit(finished())
    expect(registry.isRunning('slow-agent')).toBe(false)
    expect(registry.result('slow-agent')).toMatchObject({type:'finished'})
  })

  it('clears previous completion on retry and ignores duplicate finishes', async () => {
    let emit!: (event: AgentEvent) => void
    let instant = true
    const registry = new AgentRegistry([adapter(async (id, _spec, cb) => {
      emit = cb
      if (instant) cb(finished())
      return handle(id)
    })])
    await registry.run('codex', 'retry-agent', spec)
    expect(registry.result('retry-agent')).toMatchObject({type:'finished'})
    instant = false
    await registry.run('codex', 'retry-agent', spec)
    expect(registry.result('retry-agent')).toBeNull()
    expect(registry.isRunning('retry-agent')).toBe(true)
    let count = 0
    registry.on('agent-event', (payload: {ev: AgentEvent}) => {
      if (payload.ev.type === 'finished') count++
    })
    emit(finished())
    emit(finished())
    expect(count).toBe(1)
    expect(registry.isRunning('retry-agent')).toBe(false)
  })

  it('does not register a running task if adapter startup fails', async () => {
    const registry = new AgentRegistry([adapter(async () => {
      throw new Error('launch failed')
    })])
    await expect(registry.run('codex','failed-start',spec)).rejects.toThrow('launch failed')
    expect(registry.isRunning('failed-start')).toBe(false)
    expect(registry.result('failed-start')).toBeNull()
  })
})
