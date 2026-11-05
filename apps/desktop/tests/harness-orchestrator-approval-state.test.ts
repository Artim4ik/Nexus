import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { openDatabase, type DbBundle } from '../electron/db/index'
import { tasks } from '../electron/db/schema'
import { AgentRegistry } from '../electron/agents/registry'
import { Orchestrator } from '../electron/orchestrator/engine'

let tmp: string
let bundle: DbBundle
let orch: Orchestrator

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'nexus-approval-state-'))
  bundle = openDatabase(join(tmp, 'approval.sqlite'))
  orch = new Orchestrator({ dbBundle: bundle, registry: new AgentRegistry() })
})

afterEach(() => {
  orch.dispose()
  bundle.close()
  rmSync(tmp, { recursive: true, force: true })
})

describe('orchestrator approval state transitions', () => {
  it('cannot approve a task that did not request a human gate', async () => {
    const task = await orch.createTask({ title: 'ungated', role: 'research', prompt: 'read only', needsApproval: false })
    await expect(orch.approve(task.id)).rejects.toThrow(/not awaiting human approval/)
    expect((await orch.getTask(task.id))?.status).toBe('pending')
  })

  it('rejects approval of a missing task', async () => {
    await expect(orch.approve('missing-id')).rejects.toThrow(/not awaiting human approval/)
  })

  it('cannot reapprove or reject a gate after approval was granted', async () => {
    const task = await orch.createTask({ title: 'gated', role: 'implementation', prompt: 'fix', needsApproval: true })
    await orch.tick()
    expect((await orch.getTask(task.id))?.status).toBe('awaiting_approval')
    await orch.approve(task.id)
    await expect(orch.approve(task.id)).rejects.toThrow(/not awaiting human approval/)
    await expect(orch.reject(task.id)).rejects.toThrow(/not awaiting human approval/)
    expect((await orch.getTask(task.id))?.status).not.toBe('rejected')
  })

  it('cannot resurrect a rejected task by approving it later', async () => {
    const task = await orch.createTask({ title: 'rejected gate', role: 'implementation', prompt: 'fix', needsApproval: true })
    await orch.tick()
    await orch.reject(task.id)
    await expect(orch.approve(task.id)).rejects.toThrow(/not awaiting human approval/)
    await expect(orch.reject(task.id)).rejects.toThrow(/not awaiting human approval/)
    expect((await orch.getTask(task.id))?.status).toBe('rejected')
  })

  it('cannot retroactively reject a completed task', async () => {
    const task = await orch.createTask({ title: 'finished', role: 'research', prompt: 'done' })
    await bundle.db.update(tasks).set({ status: 'done' }).where(eq(tasks.id, task.id))
    await expect(orch.reject(task.id)).rejects.toThrow(/not awaiting human approval/)
    expect((await orch.getTask(task.id))?.status).toBe('done')
  })
})
