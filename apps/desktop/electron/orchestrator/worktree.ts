/**
 * Git worktree isolation for implementation tasks: each task that may write
 * code runs in its own worktree so concurrent subagents never collide and the
 * main checkout is never dirtied by agent work. Merge is a human action.
 */
import { execCapture } from '../agents/types.js'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export interface WorktreeInfo {
  taskId: string
  branch: string
  path: string
}

function worktreeDir(root: string): string {
  const { join } = require('node:path') as typeof import('node:path')
  return join(root, '.nexus', 'worktrees')
}

export function worktreePath(root: string, taskId: string): string {
  const { join } = require('node:path') as typeof import('node:path')
  return join(worktreeDir(root), taskId)
}

export async function isGitRepo(root: string): Promise<boolean> {
  const res = await execCapture('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, timeoutMs: 10_000 })
  return !res.failed && res.stdout.trim() === 'true'
}

/**
 * Resolve the MAIN repository for a cwd. Task cwd may itself be a previously
 * created worktree (retry after crash): `--show-toplevel` of a linked
 * worktree is the worktree, but `--git-common-dir` always points at the main
 * repo's .git — its dirname is the main checkout.
 */
export async function gitToplevel(cwd: string): Promise<string> {
  const res = await execCapture('git', ['rev-parse', '--git-common-dir'], { cwd, timeoutMs: 10_000 })
  const common = res.stdout.trim()
  if (res.failed || !common) return cwd
  const { isAbsolute, resolve, dirname } = await import('node:path')
  const abs = isAbsolute(common) ? common : resolve(cwd, common)
  return dirname(abs)
}

export async function createWorktree(root: string, taskId: string): Promise<WorktreeInfo> {
  const branch = `nexus/task-${taskId}`
  const path = worktreePath(root, taskId)
  const res = await execCapture(
    'git',
    ['worktree', 'add', '-b', branch, path, 'HEAD'],
    { cwd: root, timeoutMs: 60_000 },
  )
  if (res.failed) {
    // Recovery path (crash retry / task retry): the worktree from the
    // previous run may still be registered. Reuse it when valid — resuming
    // in the same tree is exactly what a retry wants — else reset it.
    const list = await execCapture('git', ['worktree', 'list', '--porcelain'], { cwd: root, timeoutMs: 15_000 })
    const registered = !list.failed && list.stdout.split('\n\n').some((entry) => entry.includes(`worktree ${path}`))
    if (registered && existsSync(join(path, '.git'))) {
      console.log(`[worktree] reuse existing worktree for ${branch}`)
      return { taskId, branch, path }
    }
    console.log(`[worktree] recovery for ${branch}: resetting stale worktree`)
    await execCapture('git', ['worktree', 'remove', '--force', path], { cwd: root, timeoutMs: 60_000 })
    await execCapture('git', ['worktree', 'remove', '--force', '--force', path], { cwd: root, timeoutMs: 60_000 })
    await execCapture('git', ['worktree', 'prune', '--expire', 'now'], { cwd: root, timeoutMs: 15_000 })
    await execCapture('git', ['branch', '-f', branch, 'HEAD'], { cwd: root, timeoutMs: 15_000 })
    const retry = await execCapture('git', ['worktree', 'add', path, branch], { cwd: root, timeoutMs: 60_000 })
    if (retry.failed) {
      throw new Error(`git worktree add failed: ${retry.stderr.trim() || retry.stdout.trim()}`)
    }
  }
  return { taskId, branch, path }
}

export async function removeWorktree(root: string, taskId: string): Promise<void> {
  const path = worktreePath(root, taskId)
  await execCapture('git', ['worktree', 'remove', '--force', path], { cwd: root, timeoutMs: 60_000 })
}

export async function worktreeDiff(root: string, taskId: string): Promise<string> {
  const path = worktreePath(root, taskId)
  const res = await execCapture('git', ['diff', 'HEAD'], { cwd: path, timeoutMs: 30_000 })
  return res.failed ? '' : res.stdout
}

/** Human-triggered merge of a finished task branch into the current branch. */
export async function mergeWorktree(root: string, taskId: string): Promise<{ merged: boolean; message: string }> {
  const branch = `nexus/task-${taskId}`
  const res = await execCapture('git', ['merge', '--no-ff', branch, '-m', `merge NEXUS task ${taskId}`], {
    cwd: root,
    timeoutMs: 60_000,
  })
  if (res.failed) {
    // attempt to undo a conflicted partial merge so the repo stays usable
    await execCapture('git', ['merge', '--abort'], { cwd: root, timeoutMs: 30_000 })
    return { merged: false, message: res.stderr.trim() || 'merge failed (aborted cleanly)' }
  }
  return { merged: true, message: `merged ${branch}` }
}
