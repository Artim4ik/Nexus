import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatGptFreeHarness } from '../electron/chatgpt-free/harness'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('ChatGPT Free create workspace transaction boundary', () => {
  it('does not create an orphan workspace when storage lock is already held', () => {
    const root = mkdtempSync(join(tmpdir(), 'nexus-create-lock-'))
    roots.push(root)
    const file = join(root, 'state.json')
    const harness = new ChatGptFreeHarness(file)
    const taskBase = join(root, 'NEXUS-ChatGPT-Tasks')
    mkdirSync(file + '.lock')
    expect(() => harness.create({
      title: 'blocked', goal: 'no untracked workspace',
      projectRoot: root, createFolder: true, workerCount: 1,
    })).toThrow(/locked/)
    expect(existsSync(taskBase)).toBe(false)
    expect(existsSync(file)).toBe(false)
  })

  it('creates exactly one tracked workspace after the lock becomes available', () => {
    const root = mkdtempSync(join(tmpdir(), 'nexus-create-success-'))
    roots.push(root)
    const file = join(root, 'state.json')
    const harness = new ChatGptFreeHarness(file)
    const job = harness.create({
      title: 'tracked', goal: 'atomic task creation',
      projectRoot: root, createFolder: true, workerCount: 1,
    })
    const taskBase = join(root, 'NEXUS-ChatGPT-Tasks')
    expect(readdirSync(taskBase)).toEqual([job.id])
    expect(harness.list().map(item => item.id)).toEqual([job.id])
    expect(existsSync(file + '.lock')).toBe(false)
  })
})
