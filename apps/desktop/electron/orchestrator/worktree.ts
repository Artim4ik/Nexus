/**
 * Git worktree isolation for implementation tasks: each task that may write
 * code runs in its own worktree so concurrent subagents never collide and the
 * main checkout is never dirtied by agent work. Merge is a human action.
 */
import { execCapture } from '../agents/types.js'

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

export async function createWorktree(root: string, taskId: string): Promise<WorktreeInfo> {
  const branch = `nexus/task-${taskId}`
  const path = worktreePath(root, taskId)
  const res = await execCapture(
    'git',
    ['worktree', 'add', '-b', branch, path, 'HEAD'],
    { cwd: root, timeoutMs: 60_000 },
  )
  if (res.failed) {
    throw new Error(`git worktree add failed: ${res.stderr.trim() || res.stdout.trim()}`)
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
