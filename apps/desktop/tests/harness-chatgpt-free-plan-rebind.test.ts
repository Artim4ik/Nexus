import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatGptFreeHarness } from '../electron/chatgpt-free/harness'
import type { GitHubRelayClient } from '../electron/chatgpt-free/relay-client'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const oldChat = 'https://chatgpt.com/c/old-plan-12345678'
const newChat = 'https://chatgpt.com/c/new-plan-12345678'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'nexus-plan-rebind-'))
  roots.push(root)
  let release!: (value: unknown) => void
  const pending = new Promise<unknown>(resolve => { release = resolve })
  let signal!: () => void
  const requested = new Promise<void>(resolve => { signal = resolve })
  let calls = 0
  const relay = {
    plan: async () => { calls++; signal(); return pending },
    report: async () => null,
  } as unknown as GitHubRelayClient
  const harness = new ChatGptFreeHarness(join(root, 'state.json'), relay)
  const job = harness.create({
    title: 'Coordinator plan provenance', goal: 'Never stage a stale plan',
    projectRoot: root, createFolder: false, workerCount: 1,
  })
  const plan = {
    version: 1, job_id: job.id,
    assignments: [{ worker_id: 'worker-01', title: 'Bounded task',
      instructions: 'Inspect the repository and report findings', acceptance: ['Evidence provided'] }],
  }
  return { harness, job, plan, release, requested, getCalls: () => calls }
}

describe('ChatGPT Free coordinator plan provenance', () => {
  it('never fetches or stages a plan without a linked coordinator', async () => {
    const { harness, job, getCalls } = setup()
    await harness.refresh(job.id)
    expect(getCalls()).toBe(0)
    expect(harness.get(job.id).pendingPlan).toBeUndefined()
  })

  it('discards a plan fetched before the coordinator chat is rebound', async () => {
    const { harness, job, plan, release, requested } = setup()
    harness.bind(job.id, 'orchestrator', oldChat)
    const refreshing = harness.refresh(job.id)
    await requested
    harness.bind(job.id, 'orchestrator', newChat)
    release(plan)
    await refreshing
    expect(harness.get(job.id).pendingPlan).toBeUndefined()
    expect(harness.get(job.id).workers[0].chatUrl).toBe(newChat)
  })

  it('stages a valid plan when the coordinator binding remains unchanged', async () => {
    const { harness, job, plan, release, requested } = setup()
    harness.bind(job.id, 'orchestrator', oldChat)
    const refreshing = harness.refresh(job.id)
    await requested
    release(plan)
    await refreshing
    expect(harness.get(job.id).pendingPlan?.assignments[0].worker_id).toBe('worker-01')
    expect(harness.get(job.id).approvedPlan).toBeUndefined()
  })
})
