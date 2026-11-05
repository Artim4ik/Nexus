import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatGptFreeHarness } from '../electron/chatgpt-free/harness'
import { GitHubRelayClient } from '../electron/chatgpt-free/relay-client'

class MutablePlanRelay extends GitHubRelayClient {
  title = 'Original approved assignment'
  override async plan(jobId: string): Promise<unknown> {
    return { version: 1, job_id: jobId, assignments: [
      { worker_id: 'worker-01', title: this.title, instructions: 'Scoped work only',
        acceptance: ['Real test exit code'] },
    ] }
  }
  override async report(_jobId: string, _roleId: string): Promise<unknown | null> {
    return null
  }
}

async function setup() {
  const temp = mkdtempSync(join(tmpdir(), 'nexus-approved-plan-'))
  const root = join(temp, 'project')
  mkdirSync(root)
  const relay = new MutablePlanRelay()
  const storage = join(temp, 'jobs.json')
  const harness = new ChatGptFreeHarness(storage, relay)
  const job = harness.create({ title: 'Approved plan guard', goal: 'Keep human approval',
    projectRoot: root, createFolder: false, workerCount: 1 })
  harness.bind(job.id, 'orchestrator', 'https://chatgpt.com/c/12345678')
  harness.bind(job.id, 'worker-01', 'https://chatgpt.com/c/87654321')
  await harness.refresh(job.id)
  return { temp, relay, harness, storage, job }
}

describe('ChatGPT Free human-approved plan immutability', () => {
  it('ignores a changed remote plan after human approval, preserving worker assignments and durable state', async () => {
    const s = await setup()
    try {
      const approved = s.harness.approvePlan(s.job.id)
      expect(approved.approvedPlan?.assignments[0]?.title).toBe('Original approved assignment')
      s.relay.title = 'Unreviewed replacement'
      const refreshed = await s.harness.refresh(s.job.id)
      expect(refreshed.approvedPlan).toEqual(approved.approvedPlan)
      expect(refreshed.pendingPlan).toBeUndefined()
      expect(refreshed.workers[1]?.assignment).toEqual(approved.workers[1]?.assignment)
      expect(refreshed.status).toBe(approved.status)
      const persisted = new ChatGptFreeHarness(s.storage, s.relay).get(s.job.id)
      expect(persisted.approvedPlan).toEqual(approved.approvedPlan)
      expect(persisted.pendingPlan).toBeUndefined()
    } finally { rmSync(s.temp, { recursive: true, force: true }) }
  })

  it('still allows a changed remote plan to replace an unapproved pending plan', async () => {
    const s = await setup()
    try {
      s.relay.title = 'Replacement awaiting review'
      const refreshed = await s.harness.refresh(s.job.id)
      expect(refreshed.pendingPlan?.assignments[0]?.title).toBe('Replacement awaiting review')
      expect(refreshed.approvedPlan).toBeUndefined()
      expect(refreshed.workers[1]?.assignment).toBeUndefined()
      expect(refreshed.status).toBe('waiting_for_plan')
    } finally { rmSync(s.temp, { recursive: true, force: true }) }
  })

  it('preserves the approved plan across repeated refreshes with remote plan changes', async () => {
    const s = await setup()
    try {
      const approved = s.harness.approvePlan(s.job.id)
      for (const title of ['First unapproved change', 'Second unapproved change', 'Third unapproved change']) {
        s.relay.title = title
        const refreshed = await s.harness.refresh(s.job.id)
        expect(refreshed.approvedPlan).toEqual(approved.approvedPlan)
        expect(refreshed.workers[1]?.assignment?.title).toBe('Original approved assignment')
      }
    } finally { rmSync(s.temp, { recursive: true, force: true }) }
  })
})
