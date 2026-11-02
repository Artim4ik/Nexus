import { describe, expect, it } from 'vitest'
import { AgentRegistry } from '../electron/agents/registry'
import type { AgentAdapter } from '../electron/agents/types'
import { Orchestrator } from '../electron/orchestrator/engine'
import { DEFAULT_POLICIES } from '../electron/orchestrator/policies'

function plannerWith(run: AgentAdapter['run']) {
  const adapter: AgentAdapter = {
    kind: 'watchdog-fixture',
    discover: async () => ({
      kind: 'custom-cli', label: 'Watchdog fixture', command: 'none',
      installed: true, authenticated: true, capabilities: [], notes: [],
    }),
    run,
  }
  const registry = new AgentRegistry([adapter])
  const orchestrator = new Orchestrator({
    dbBundle: { raw: { open: false } } as unknown as ConstructorParameters<typeof Orchestrator>[0]['dbBundle'],
    registry,
  }, { timeoutMs: { ...DEFAULT_POLICIES.timeoutMs, orchestrator: 10 } })
  Object.assign(orchestrator, { pickAgent: async () => 'watchdog-fixture' })
  return { registry, orchestrator }
}

describe('Planner CLI completion watchdog', () => {
  it('does not leak an event listener or echo provider secrets when CLI launch fails', async () => {
    const { registry, orchestrator } = plannerWith(async () => {
      throw new Error('provider failed with SECRET=DO_NOT_ECHO')
    })
    const baseline = registry.listenerCount('agent-event')
    try {
      await expect(orchestrator.planFromRequest({
        request: 'Plan a Roblox project', projectRoot: '.',
      })).rejects.toThrow('Planner CLI failed to start')
      expect(registry.listenerCount('agent-event')).toBe(baseline)
      await expect(orchestrator.planFromRequest({
        request: 'Retry the project', projectRoot: '.',
      })).rejects.not.toThrow('DO_NOT_ECHO')
      expect(registry.listenerCount('agent-event')).toBe(baseline)
    } finally {
      orchestrator.dispose()
    }
  })

  it('bounds a missing finished event, cancels the stuck task, and releases its listener', async () => {
    let cancelled = 0
    const { registry, orchestrator } = plannerWith(async taskId => ({
      taskId, cancel: async () => { cancelled++ },
    }))
    const baseline = registry.listenerCount('agent-event')
    try {
      await expect(orchestrator.planFromRequest({
        request: 'Plan Blender work', projectRoot: '.',
      })).rejects.toThrow('did not report completion before its deadline')
      expect(cancelled).toBe(1)
      expect(registry.listenerCount('agent-event')).toBe(baseline)
    } finally {
      orchestrator.dispose()
    }
  })
})
