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
  it('rolls back a workspace if job validation fails after mkdir', () => {
    const root = mkdtempSync(join(tmpdir(), 'nexus-create-invalid-'))
    roots.push(root)
    const file = join(root, 'state.json')
    const harness = new ChatGptFreeHarness(file)
    expect(() => harness.create({
      title: 'invalid', goal: 'rollback', projectRoot: root,
      createFolder: true, workerCount: 21,
    })).toThrow(/Invalid ChatGPT harness job/)
    const taskBase = join(root, 'NEXUS-ChatGPT-Tasks')
    expect(readdirSync(taskBase)).toEqual([])
    expect(harness.list()).toEqual([])
    expect(existsSync(file + '.lock')).toBe(false)
  })

  it('keeps previously committed workspaces when a later create fails', () => {
    const root = mkdtempSync(join(tmpdir(), 'nexus-create-preserve-'))
    roots.push(root)
    const file = join(root, 'state.json')
    const harness = new ChatGptFreeHarness(file)
    const committed = harness.create({
      title: 'committed', goal: 'retain', projectRoot: root,
      createFolder: true, workerCount: 1,
    })
    expect(() => harness.create({
      title: 'invalid', goal: 'rollback only new workspace', projectRoot: root,
      createFolder: true, workerCount: 0,
    })).toThrow(/Invalid ChatGPT harness job/)
    expect(readdirSync(join(root, 'NEXUS-ChatGPT-Tasks'))).toEqual([committed.id])
    expect(harness.list().map(job => job.id)).toEqual([committed.id])
  })

})
