import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatGptFreeHarness } from '../electron/chatgpt-free/harness'

describe('ChatGPT Free invalid job creation has no filesystem side effects', () => {
  it.each([
    { label: 'zero workers', workerCount: 0, title: 'Valid', goal: 'Valid' },
    { label: 'more than 20 workers', workerCount: 21, title: 'Valid', goal: 'Valid' },
    { label: 'fractional worker count', workerCount: 1.5, title: 'Valid', goal: 'Valid' },
    { label: 'empty title', workerCount: 1, title: ' ', goal: 'Valid' },
    { label: 'empty goal', workerCount: 1, title: 'Valid', goal: ' ' },
  ])('does not create an orphan workspace or persisted job for $label', ({ workerCount, title, goal }) => {
    const root = mkdtempSync(join(tmpdir(), 'nexus-chatfree-invalid-'))
    try {
      const storage = join(root, 'saved-jobs.json')
      const taskBase = join(root, 'NEXUS-ChatGPT-Tasks')
      const harness = new ChatGptFreeHarness(storage)

      expect(() => harness.create({
        title, goal, projectRoot: root, createFolder: true, workerCount,
      })).toThrow('Invalid ChatGPT harness job')

      expect(existsSync(taskBase)).toBe(false)
      expect(existsSync(storage)).toBe(false)
      expect(harness.list()).toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('still creates a dedicated workspace for a valid 20-worker job', () => {
    const root = mkdtempSync(join(tmpdir(), 'nexus-chatfree-valid-'))
    try {
      const harness = new ChatGptFreeHarness(join(root, 'saved-jobs.json'))
      const job = harness.create({
        title: 'Valid job', goal: 'Check worker limit', projectRoot: root,
        createFolder: true, workerCount: 20,
      })
      expect(existsSync(job.workspacePath)).toBe(true)
      expect(job.workers).toHaveLength(21)
      expect(harness.get(job.id).workspacePath).toBe(job.workspacePath)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
