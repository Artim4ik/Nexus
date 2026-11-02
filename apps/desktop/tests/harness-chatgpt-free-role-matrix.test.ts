import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ChatGptFreeHarness } from '../electron/chatgpt-free/harness'
import type { GitHubRelayClient } from '../electron/chatgpt-free/relay-client'

// These 20 cases exercise every supported worker count against the real JSON
// persistence and fan-in state machine. GitHub transport is stubbed; no claim
// is made about launching consumer ChatGPT chats or a real Windows executor.
describe('ChatGPT Free durable 1–20-role fan-out/fan-in matrix', () => {
  it.each(Array.from({ length: 20 }, (_, i) => i + 1))(
    'requires all %i worker reports, review and an orchestrator receipt across restart',
    async (workerCount) => {
      const root = mkdtempSync(join(tmpdir(), 'nexus-role-matrix-'))
      try {
        const reports = new Map<string, unknown>()
        let plan: unknown = null
        const relay = {
          plan: async (_jobId: string) => plan,
          report: async (_jobId: string, roleId: string) => reports.get(roleId) ?? null,
        } as unknown as GitHubRelayClient
        const storage = join(root, 'saved-jobs.json')
        const harness = new ChatGptFreeHarness(storage, relay)
        let job = harness.create({
          title: `Role matrix ${workerCount}`,
          goal: 'Require durable verified evidence from every worker and master',
          projectRoot: root,
          createFolder: true,
          workerCount,
        })
        expect(job.workers).toHaveLength(workerCount + 1)
        expect(job.workers[0]?.id).toBe('orchestrator')
        const resumed = new ChatGptFreeHarness(storage, relay)
        expect(resumed.get(job.id).workers).toHaveLength(workerCount + 1)

        for (const worker of job.workers) {
          job = resumed.bind(job.id, worker.id, `https://chatgpt.com/c/${worker.id.padEnd(12, 'a')}`)
        }
        plan = {
          version: 1,
          job_id: job.id,
          assignments: job.workers.filter(w => w.role === 'worker').map(w => ({
            worker_id: w.id,
            title: `Own ${w.id}`,
            instructions: `Verify isolated work for ${w.id}`,
            acceptance: ['Evidence URL from completed work'],
          })),
        }
        job = await resumed.refresh(job.id)
        expect(job.pendingPlan?.assignments).toHaveLength(workerCount)
        job = resumed.approvePlan(job.id)
        expect(job.approvedPlan?.assignments).toHaveLength(workerCount)
        expect(() => resumed.finish(job.id)).toThrow()

        for (const worker of job.workers.filter(w => w.role === 'worker')) {
          reports.set(worker.id, {
            version: 1, job_id: job.id, worker_id: worker.id, status: 'completed',
            summary: `Completed ${worker.id} with evidence`,
            evidence: [`https://github.com/Artim4ik/Nexus/issues/6#${worker.id}`],
          })
        }
        job = await resumed.refresh(job.id)
        expect(job.workers.filter(w => w.state === 'reported')).toHaveLength(workerCount)
        for (const worker of job.workers.filter(w => w.role === 'worker')) {
          job = resumed.verify(job.id, worker.id)
        }
        expect(job.status).toBe('ready_for_final_review')
        expect(() => resumed.finish(job.id)).toThrow('final orchestrator')

        reports.set('orchestrator', {
          version: 1, job_id: job.id, worker_id: 'orchestrator', status: 'completed',
          summary: 'Reviewed each independent worker report and integrated the result',
          evidence: ['https://github.com/Artim4ik/Nexus/pull/49'],
        })
        job = await resumed.refresh(job.id)
        job = resumed.finish(job.id)
        expect(job.status).toBe('complete')
        expect(job.workers.filter(w => w.state === 'verified')).toHaveLength(workerCount + 1)
        expect(new ChatGptFreeHarness(storage, relay).get(job.id).finalAccepted).toBe(true)
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    },
  )
})
