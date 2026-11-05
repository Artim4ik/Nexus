import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatGptFreeHarness } from '../electron/chatgpt-free/harness'

describe('ChatGPT Free harness atomic staging files', () => {
  it('does not overwrite a stale PID staging file and leaves no new staging files', () => {
    const root = mkdtempSync(join(tmpdir(), 'nexus-harness-staging-'))
    try {
      const storage = join(root, 'jobs.json')
      const legacyStaging = storage + '.' + process.pid + '.tmp'
      writeFileSync(legacyStaging, 'unfinished prior write')
      const harness = new ChatGptFreeHarness(storage)
      const job = harness.create({
        title: 'Staging isolation', goal: 'Keep old files intact',
        projectRoot: root, createFolder: false, workerCount: 1,
      })
      expect(readFileSync(legacyStaging, 'utf8')).toBe('unfinished prior write')
      expect(JSON.parse(readFileSync(storage, 'utf8'))[0].id).toBe(job.id)
      expect(readdirSync(root).filter(name => name.startsWith('jobs.json.') && name.endsWith('.tmp')))
        .toEqual([legacyStaging.split(/[\\/]/).pop()])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('persists repeated saves from separate coordinator instances without temporary-file residue', () => {
    const root = mkdtempSync(join(tmpdir(), 'nexus-harness-reopen-'))
    try {
      const storage = join(root, 'jobs.json')
      const first = new ChatGptFreeHarness(storage)
      const job = first.create({
        title: 'Repeated saves', goal: 'Atomic replacement',
        projectRoot: root, createFolder: false, workerCount: 1,
      })
      const second = new ChatGptFreeHarness(storage)
      first.bind(job.id, 'worker-01', 'https://chatgpt.com/c/12345678')
      second.bind(job.id, 'orchestrator', 'https://chatgpt.com/c/87654321')
      expect(new ChatGptFreeHarness(storage).get(job.id).workers.filter(w => w.chatUrl)).toHaveLength(2)
      expect(existsSync(storage)).toBe(true)
      expect(readdirSync(root).filter(name => name.startsWith('jobs.json.') && name.endsWith('.tmp')))
        .toEqual([])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
