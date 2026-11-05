import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { AgentRegistry } from '../electron/agents/registry'
import { openDatabase, type DbBundle } from '../electron/db/index'
import { tasks } from '../electron/db/schema'
import { Orchestrator } from '../electron/orchestrator/engine'

let temp: string
let bundle: DbBundle
let orch: Orchestrator

beforeEach(() => {
  temp = mkdtempSync(join(tmpdir(), 'nexus-graph-integrity-'))
  bundle = openDatabase(join(temp, 'tasks.sqlite'))
  orch = new Orchestrator({ dbBundle: bundle, registry: new AgentRegistry() })
})

afterEach(() => {
  orch.dispose()
  bundle.close()
  rmSync(temp, { recursive: true, force: true })
})

describe('task DAG integrity before persistence', () => {
  it('does not report successful task creation with a closed SQLite database', async () => {
    const offline = new Orchestrator({
      dbBundle: { raw: { open: false } } as unknown as DbBundle,
      registry: new AgentRegistry(),
    })
    try {
      await expect(offline.createTask({
        title: 'phantom work', role: 'research', prompt: 'Do work without persistence',
      })).rejects.toThrow(/database is unavailable/)
    } finally {
      offline.dispose()
    }
  })

  it('does not persist a task with a missing dependency', async () => {
    const before = (await orch.listTasks()).length
    await expect(orch.createTask({
      title: 'orphaned work', role: 'implementation', prompt: 'fix something',
      dependsOn: ['nonexistent-task-id'],
    })).rejects.toThrow(/dependency does not exist/)
    expect((await orch.listTasks()).length).toBe(before)
  })

  it('does not persist a task with duplicate dependency IDs', async () => {
    const parent = await orch.createTask({
      title: 'research', role: 'research', prompt: 'investigate',
    })
    await expect(orch.createTask({
      title: 'bad DAG', role: 'qa', prompt: 'verify',
      dependsOn: [parent.id, parent.id],
    })).rejects.toThrow(/dependencies must be unique/)
    expect((await orch.listTasks()).map(t => t.id)).toEqual([parent.id])
  })

  it('allows dependencies on existing tasks and stores them intact', async () => {
    const parent = await orch.createTask({
      title: 'research', role: 'research', prompt: 'investigate',
    })
    const child = await orch.createTask({
      title: 'implementation', role: 'implementation', prompt: 'apply findings',
      dependsOn: [parent.id],
    })
    expect((await orch.getTask(child.id))?.dependsOn).toEqual([parent.id])
  })

  it('reports a corrupt persisted graph without throwing an unhandled EventEmitter error', async () => {
    const task = await orch.createTask({
      title: 'corrupt input', role: 'implementation', prompt: 'fix',
      needsApproval: true,
    })
    // Simulate an older/malformed SQLite file that bypassed createTask().
    await bundle.db.update(tasks).set({ dependsOn: ['missing'] }).where(eq(tasks.id, task.id))
    const notifications: Array<{ title: string; body: string }> = []
    orch.on('notify', value => notifications.push(value))
    await expect(orch.tick()).resolves.toBeUndefined()
    expect(notifications.some(note => note.title === 'Task dependency graph invalid')).toBe(true)
    expect((await orch.getTask(task.id))?.status).toBe('pending')
  })
})
