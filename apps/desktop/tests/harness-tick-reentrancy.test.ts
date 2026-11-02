import { describe, expect, it } from 'vitest'
import { Orchestrator } from '../electron/orchestrator/engine'

describe('Harness V2 scheduler completion races', () => {
  it('coalesces a tick requested during dispatch and runs it afterward', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let reads = 0
    // Pure tick harness: no database, agent, or Windows process is launched.
    // The first task snapshot is held open to model a finish event arriving
    // during a scheduler pass.
    const orchestrator = Object.create(Orchestrator.prototype) as Orchestrator
    Object.assign(orchestrator, {
      scheduling: false,
      rerunScheduling: false,
      stopped: false,
      policies: { maxConcurrent: 0 },
      listTasks: async () => {
        reads++
        if (reads === 1) await gate
        return []
      },
      cancelDependentsOfRejected: async () => {},
    })

    const firstTick = orchestrator.tick()
    await Promise.resolve()
    await orchestrator.tick()
    release()
    await firstTick
    // The coalesced pass runs on the microtask queue after the first releases
    // the scheduling guard.
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(reads).toBe(2)
  })
})
