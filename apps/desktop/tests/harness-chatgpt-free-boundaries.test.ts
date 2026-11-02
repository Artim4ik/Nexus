import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatGptFreeHarness, escapesProjectRoot } from '../electron/chatgpt-free/harness'
import { createHarnessJob, withRoleChat, withWorkerReport, validateHarnessPlan, stageHarnessPlan, approveHarnessPlan } from '../electron/chatgpt-free/protocol'

describe('ChatGPT Free harness identity and filesystem boundaries', () => {
  it('recognizes one Windows backslash as a parent-directory escape', () => {
    expect(escapesProjectRoot('..\\outside')).toBe(true)
    expect(escapesProjectRoot('../outside')).toBe(true)
    expect(escapesProjectRoot('..')).toBe(true)
    expect(escapesProjectRoot('safe\\nested')).toBe(false)
  })

  it('rejects a task-folder symlink/junction escaping the project BEFORE creating outside files', () => {
    const temp = mkdtempSync(join(tmpdir(), 'nexus-harness-boundary-'))
    try {
      const root = join(temp, 'project')
      const outside = join(temp, 'outside')
      mkdirSync(root)
      mkdirSync(outside)
      symlinkSync(outside, join(root, 'NEXUS-ChatGPT-Tasks'), process.platform === 'win32' ? 'junction' : 'dir')
      const harness = new ChatGptFreeHarness(join(temp, 'jobs.json'))
      expect(() => harness.create({
        title: 'Test', goal: 'Do not escape the project', projectRoot: root,
        createFolder: true, workerCount: 1,
      })).toThrow(/redirects outside/)
      expect(readdirSync(outside)).toEqual([])
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })

  it('does not transfer a completed report or verification to a different chat URL', () => {
    let job = createHarnessJob('job-12345678', 'Test', 'Review evidence', '/project', '/project', 1)
    job = withRoleChat(job, 'worker-01', 'https://chatgpt.com/c/12345678')
    job = approveHarnessPlan(stageHarnessPlan(job, validateHarnessPlan({
      version: 1, job_id: job.id, assignments: [
        {worker_id: 'worker-01', title: 'Evidence', instructions: 'Review scoped work', acceptance: ['Actual tests']},
      ],
    }, job)))
    job = withWorkerReport(job, 'worker-01', {
      version: 1, job_id: job.id, worker_id: 'worker-01', status: 'completed',
      summary: 'Reviewed work', evidence: ['https://github.com/Artim4ik/Nexus/pull/37'],
    })
    expect(() => withRoleChat(job, 'worker-01', 'https://chatgpt.com/c/87654321')).toThrow(/Cannot rebind/)
    expect(withRoleChat(job, 'worker-01', 'https://chatgpt.com/c/12345678').workers[1]?.state).toBe('reported')
  })

  it('normalizes conversation URLs before enforcing unique worker identity', () => {
    const temp = mkdtempSync(join(tmpdir(), 'nexus-harness-urls-'))
    try {
      const root = join(temp, 'project')
      mkdirSync(root)
      const harness = new ChatGptFreeHarness(join(temp, 'jobs.json'))
      const job = harness.create({
        title: 'Test', goal: 'Prevent duplicate chat roles', projectRoot: root,
        createFolder: false, workerCount: 1,
      })
      harness.bind(job.id, 'orchestrator', 'https://chatgpt.com/c/12345678/')
      expect(() => harness.bind(job.id, 'worker-01', 'https://chatgpt.com/c/12345678')).toThrow(/cannot impersonate/)
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  })
})
