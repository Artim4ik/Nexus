import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatGptFreeHarness } from '../electron/chatgpt-free/harness'
import { GitHubRelayClient } from '../electron/chatgpt-free/relay-client'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const originalChat = 'https://chatgpt.com/c/original-coordinator-1234'
const differentChat = 'https://chatgpt.com/c/replaced-coordinator-1234'

class PlanRelay extends GitHubRelayClient {
  override async plan(jobId: string): Promise<unknown> {
    return {
      version: 1, job_id: jobId,
      assignments: [{
        worker_id: 'worker-01',
        title: 'Bounded task',
        instructions: 'Inspect only the assigned files and report evidence',
        acceptance: ['Link a concrete code review and test result'],
      }],
    }
  }
  override async report(_jobId: string, _roleId: string): Promise<unknown | null> {
    return null
  }
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'nexus-coordinator-rebind-'))
  roots.push(root)
  const storage = join(root, 'harness.json')
  const harness = new ChatGptFreeHarness(storage, new PlanRelay())
  const job = harness.create({
    title: 'Plan identity regression',
    goal: 'Keep coordinator plan provenance attached to the original conversation',
    projectRoot: root, createFolder: false, workerCount: 1,
  })
  harness.bind(job.id, 'orchestrator', originalChat)
  return { harness, storage, job }
}

describe('ChatGPT Free coordinator plan identity', () => {
  it('rejects changing the coordinator chat while a pending plan exists without corrupting durable state', async () => {
    const { harness, storage, job } = setup()
    const staged = await harness.refresh(job.id)
    expect(staged.pendingPlan?.assignments).toHaveLength(1)
    expect(staged.approvedPlan).toBeUndefined()

    expect(() => harness.bind(job.id, 'orchestrator', differentChat))
      .toThrow(/Cannot rebind coordinator after a plan is staged or approved/)
    const reloaded = new ChatGptFreeHarness(storage, new PlanRelay()).get(job.id)
    expect(reloaded.workers[0]?.chatUrl).toBe(originalChat)
    expect(reloaded.pendingPlan).toEqual(staged.pendingPlan)
    expect(reloaded.approvedPlan).toBeUndefined()
  })

  it('rejects replacing the coordinator after human plan approval', async () => {
    const { harness, job } = setup()
    await harness.refresh(job.id)
    const approved = harness.approvePlan(job.id)
    expect(approved.approvedPlan?.assignments).toHaveLength(1)

    expect(() => harness.bind(job.id, 'orchestrator', differentChat))
      .toThrow(/Cannot rebind coordinator after a plan is staged or approved/)
    const unchanged = harness.get(job.id)
    expect(unchanged.workers[0]?.chatUrl).toBe(originalChat)
    expect(unchanged.approvedPlan).toEqual(approved.approvedPlan)
    expect(unchanged.workers[1]?.assignment).toEqual(approved.workers[1]?.assignment)
  })

  it('permits the same canonical coordinator URL after a plan has been approved', async () => {
    const { harness, job } = setup()
    await harness.refresh(job.id)
    harness.approvePlan(job.id)

    const rebound = harness.bind(job.id, 'orchestrator', originalChat + '/')
    expect(rebound.workers[0]?.chatUrl).toBe(originalChat)
    expect(rebound.approvedPlan?.assignments).toHaveLength(1)
    expect(rebound.workers[1]?.assignment?.title).toBe('Bounded task')
  })

  it('permits changing coordinator chats before any plan has been staged', () => {
    const { harness, job } = setup()
    const rebound = harness.bind(job.id, 'orchestrator', differentChat)
    expect(rebound.workers[0]?.chatUrl).toBe(differentChat)
    expect(rebound.pendingPlan).toBeUndefined()
    expect(rebound.approvedPlan).toBeUndefined()
  })

  it('does not block another independent job that has no plan', async () => {
    const { harness, job } = setup()
    await harness.refresh(job.id)
    const second = harness.create({
      title: 'Independent coordinator',
      goal: 'Ensure the rebind guard is per-job',
      projectRoot: harness.get(job.id).projectRoot, createFolder: false, workerCount: 1,
    })
    harness.bind(second.id, 'orchestrator', originalChat)
    expect(harness.bind(second.id, 'orchestrator', differentChat).workers[0]?.chatUrl)
      .toBe(differentChat)
    expect(harness.get(job.id).pendingPlan).toBeDefined()
    expect(harness.get(job.id).workers[0]?.chatUrl).toBe(originalChat)
  })
})
