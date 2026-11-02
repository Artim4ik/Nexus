import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatGptFreeHarness } from '../electron/chatgpt-free/harness'
import { GitHubRelayClient } from '../electron/chatgpt-free/relay-client'

class EarlyReportRelay extends GitHubRelayClient {
  override async plan(jobId: string): Promise<unknown> {
    return { version: 1, job_id: jobId, assignments: [
      { worker_id: 'worker-01', title: 'Scoped task', instructions: 'Implement and test only assigned files',
        acceptance: ['Real test exit code'] },
    ] }
  }
  override async report(jobId: string, roleId: string): Promise<unknown | null> {
    if (roleId !== 'worker-01') return null
    return { version: 1, job_id: jobId, worker_id: roleId, status: 'completed',
      summary: 'Report was published before plan approval',
      evidence: ['https://github.com/Artim4ik/Nexus/pull/37'] }
  }
}

describe('ChatGPT Free coordinator plan/report ordering', () => {
  it('stages an incoming plan without accepting a premature worker report or deadlocking approval', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'nexus-plan-gate-'))
    try {
      const root = join(temp, 'project')
      mkdirSync(root)
      const harness = new ChatGptFreeHarness(join(temp, 'jobs.json'), new EarlyReportRelay())
      const job = harness.create({ title: 'Plan gate', goal: 'Require approval',
        projectRoot: root, createFolder: false, workerCount: 1 })
      harness.bind(job.id, 'orchestrator', 'https://chatgpt.com/c/12345678')
      harness.bind(job.id, 'worker-01', 'https://chatgpt.com/c/87654321')
      const staged = await harness.refresh(job.id)
      expect(staged.pendingPlan?.assignments).toHaveLength(1)
      expect(staged.approvedPlan).toBeUndefined()
      expect(staged.workers[1]?.report).toBeUndefined()
      expect(staged.status).toBe('waiting_for_plan')
      const approved = harness.approvePlan(job.id)
      expect(approved.approvedPlan?.assignments).toHaveLength(1)
      const later = await harness.refresh(job.id)
      expect(later.workers[1]?.state).toBe('reported')
      expect(later.status).toBe('review_workers')
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })
})
