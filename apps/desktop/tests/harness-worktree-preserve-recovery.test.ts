import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execCapture } from '../electron/agents/types'
import { createWorktree, worktreePath } from '../electron/orchestrator/worktree'

let root: string

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await execCapture('git', args, { cwd, timeoutMs: 20_000 })
  if (result.failed) throw new Error('git ' + args.join(' ') + ' failed: ' + result.stderr)
  return result.stdout.trim()
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'nexus-worktree-preserve-'))
  await git(root, 'init', '-q')
  await git(root, 'config', 'user.email', 'nexus-tests@example.invalid')
  await git(root, 'config', 'user.name', 'NEXUS Tests')
  writeFileSync(join(root, 'README.txt'), 'original\n')
  await git(root, 'add', '-A')
  await git(root, 'commit', '-q', '-m', 'initial')
})

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
})

describe('crash-safe worktree recovery', () => {
  it('reuses an existing worktree without discarding uncommitted changes', async () => {
    const taskId = randomUUID()
    const original = await createWorktree(root, taskId)
    writeFileSync(join(original.path, 'uncommitted.txt'), 'valuable uncommitted work')
    const recovered = await createWorktree(root, taskId)
    expect(recovered.path).toBe(original.path)
    expect(readFileSync(join(recovered.path, 'uncommitted.txt'), 'utf8'))
      .toBe('valuable uncommitted work')
  })

  it('reattaches the existing branch when its directory is gone, preserving commits', async () => {
    const taskId = randomUUID()
    const original = await createWorktree(root, taskId)
    writeFileSync(join(original.path, 'agent-commit.txt'), 'persisted implementation')
    await git(original.path, 'add', '-A')
    await git(original.path, 'commit', '-m', 'agent work')
    const savedHead = await git(original.path, 'rev-parse', 'HEAD')
    await git(root, 'worktree', 'remove', original.path)
    expect(existsSync(original.path)).toBe(false)

    const restored = await createWorktree(root, taskId)
    expect(await git(restored.path, 'rev-parse', 'HEAD')).toBe(savedHead)
    expect(readFileSync(join(restored.path, 'agent-commit.txt'), 'utf8'))
      .toBe('persisted implementation')
  })

  it('refuses to erase a non-worktree directory occupying the target path', async () => {
    const taskId = randomUUID()
    const path = worktreePath(root, taskId)
    mkdirSync(path, { recursive: true })
    writeFileSync(join(path, 'user-data.txt'), 'never delete')
    await expect(createWorktree(root, taskId)).rejects.toThrow(/files preserved/)
    expect(readFileSync(join(path, 'user-data.txt'), 'utf8')).toBe('never delete')
  })

  it('refuses to silently reuse an existing worktree on the wrong branch', async () => {
    const taskId = randomUUID()
    const wt = await createWorktree(root, taskId)
    writeFileSync(join(wt.path, 'uncommitted.txt'), 'preserve branch mismatch')
    await git(wt.path, 'checkout', '-b', 'manual-agent-branch')
    await expect(createWorktree(root, taskId)).rejects.toThrow(/files preserved/)
    expect(readFileSync(join(wt.path, 'uncommitted.txt'), 'utf8'))
      .toBe('preserve branch mismatch')
  })
})
