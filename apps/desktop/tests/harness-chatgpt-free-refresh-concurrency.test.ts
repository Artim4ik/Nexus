import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ChatGptFreeHarness } from '../electron/chatgpt-free/harness'
import type { GitHubRelayClient } from '../electron/chatgpt-free/relay-client'

describe('ChatGPT Free durable refresh concurrency', () => {
  it('preserves a chat binding made while the coordinator plan request is pending', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nexus-harness-refresh-bind-'))
    try {
      let completePlan!: (value: unknown) => void
      const delayedPlan = new Promise<unknown>(resolve => { completePlan = resolve })
      const relay = {
        plan: async () => delayedPlan,
        report: async () => null,
      } as unknown as GitHubRelayClient
      const store = new ChatGptFreeHarness(join(root, 'jobs.json'), relay)
      const job = store.create({
        title: 'Concurrent binding', goal: 'Preserve role identity',
        projectRoot: root, createFolder: false, workerCount: 1,
      })
      const refreshing = store.refresh(job.id)
      store.bind(job.id, 'worker-01', 'https://chatgpt.com/c/12345678')
      completePlan(null)
      await refreshing
      expect(store.get(job.id).workers.find(w => w.id === 'worker-01')?.chatUrl)
        .toBe('https://chatgpt.com/c/12345678')
      expect(new ChatGptFreeHarness(join(root, 'jobs.json'), relay)
        .get(job.id).workers.find(w => w.id === 'worker-01')?.chatUrl)
        .toBe('https://chatgpt.com/c/12345678')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('preserves a verified worker while a different worker report is in flight', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nexus-harness-refresh-verify-'))
    try {
      let jobId = ''
      const plan = () => ({ version: 1, job_id: jobId, assignments: [
        { worker_id: 'worker-01', title: 'Implementation', instructions: 'Implement scoped code',
          acceptance: ['Real CI evidence'] },
        { worker_id: 'worker-02', title: 'Review', instructions: 'Verify the independent change',
          acceptance: ['Review evidence'] },
      ] })
      const report = (role: string) => ({
        version: 1, job_id: jobId, worker_id: role, status: 'completed',
        summary: role + ' completed assigned work',
        evidence: ['https://github.com/Artim4ik/Nexus/pull/67'],
      })
      let waitForWorker2 = false
      let releaseWorker2!: (value: unknown) => void
      let enteredWorker2!: () => void
      const pendingWorker2 = new Promise<unknown>(resolve => { releaseWorker2 = resolve })
      const entered = new Promise<void>(resolve => { enteredWorker2 = resolve })
      const relay = {
        plan: async () => plan(),
        report: async (_jobId: string, roleId: string) => {
          if (roleId === 'worker-01') return report(roleId)
          if (roleId === 'worker-02' && waitForWorker2) {
            enteredWorker2()
            return pendingWorker2
          }
          return null
        },
      } as unknown as GitHubRelayClient
      const store = new ChatGptFreeHarness(join(root, 'jobs.json'), relay)
      const job = store.create({
        title: 'Concurrent verification', goal: 'Preserve human verification',
        projectRoot: root, createFolder: false, workerCount: 2,
      })
      jobId = job.id
      for (const worker of job.workers) {
        store.bind(job.id, worker.id, 'https://chatgpt.com/c/' + worker.id.padEnd(12, 'a'))
      }
      await store.refresh(job.id)
      store.approvePlan(job.id)
      await store.refresh(job.id)
      expect(store.get(job.id).workers.find(w => w.id === 'worker-01')?.state).toBe('reported')

      waitForWorker2 = true
      const refreshing = store.refresh(job.id)
      await entered
      store.verify(job.id, 'worker-01')
      releaseWorker2(report('worker-02'))
      await refreshing
      const durable = new ChatGptFreeHarness(join(root, 'jobs.json'), relay).get(job.id)
      expect(durable.workers.find(w => w.id === 'worker-01')?.state).toBe('verified')
      expect(durable.workers.find(w => w.id === 'worker-02')?.state).toBe('reported')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
