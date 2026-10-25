/**
 * AgentAdapter: wraps ONE locally-installed AI coding agent CLI.
 *
 * Adapters never handle provider credentials — the underlying CLI keeps its
 * own authenticated state on this machine. NEXUS only spawns processes,
 * parses their official machine-readable output, and streams events.
 */
import type { AgentCapability, AgentDiscoverInfo, AgentEvent, AgentTaskSpec } from '@nexus/shared'

export interface AgentRunHandle {
  taskId: string
  cancel(): Promise<void>
}

export interface AgentAdapter {
  readonly kind: string
  /** Cheap probe: is the CLI on PATH, what version, which capabilities. */
  discover(): Promise<AgentDiscoverInfo & { installed: boolean }>
  /**
   * Start a task. Returns immediately; output arrives via onEvent.
   * Resolves with a handle used for cancellation.
   */
  run(taskId: string, spec: AgentTaskSpec, onEvent: (ev: AgentEvent) => void): Promise<AgentRunHandle>
}

/** Shared helper: probe whether a command exists on PATH (Windows-aware). */
export async function commandExists(command: string): Promise<boolean> {
  const { spawn } = await import('node:child_process')
  return await new Promise((resolve) => {
    const child = spawn(command, ['--version'], { shell: true, windowsHide: true })
    child.on('error', () => resolve(false))
    child.on('spawn', () => resolve(true))
    // If it spawns but errors later, it still exists.
    child.on('close', (code) => resolve(true))
    setTimeout(() => {
      if (!child.killed) child.kill()
      resolve(child.exitCode !== null || child.signalCode !== null)
    }, 8000)
  })
}

/** Kill a child and its whole process tree (Windows shell:true spawns grandchildren). */
export function killTree(child: { pid?: number | undefined; kill: (signal?: NodeJS.Signals) => boolean }): void {
  if (process.platform === 'win32' && typeof child.pid === 'number') {
    // taskkill /T kills the tree; /F forces. Falls back to kill() on failure.
    try {
      require('node:child_process').exec(`taskkill /pid ${child.pid} /T /F`, { windowsHide: true })
      return
    } catch {
      // fallthrough
    }
  }
  try {
    child.kill()
  } catch {
    /* already dead */
  }
}

/**
 * Quote one argument for a `shell: true` command line.
 * Windows/cmd.exe: trailing backslashes are doubled so they cannot escape the
 * closing quote, and `%` is refused — cmd expands %VAR% even inside quotes and
 * it cannot be escaped there. Untrusted text (prompts) must go via stdin, not argv.
 */
export function shellQuote(arg: string): string {
  if (process.platform !== 'win32') return `'${arg.replaceAll("'", `'\\''`)}'`
  if (arg.includes('%')) throw new Error(`refusing to pass an argument containing '%' through cmd.exe: ${arg.slice(0, 80)}`)
  return `"${arg.replaceAll('"', '""').replace(/(\\+)$/, '$1$1')}"`
}

/** Run a command, capture stdout+stderr, enforce a timeout. */
export function execCapture(
  command: string,
  args: string[],
  opts: { timeoutMs?: number; cwd?: string } = {},
): Promise<{ code: number | null; stdout: string; stderr: string; failed: boolean }> {
  const { spawn } = require('node:child_process') as typeof import('node:child_process')
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      shell: process.platform === 'win32',
      windowsHide: true,
      cwd: opts.cwd,
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => child.kill(), opts.timeoutMs ?? 15_000)
    child.stdout?.on('data', (d: Buffer) => (stdout += d.toString()))
    child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()))
    child.on('error', (err) => {
      clearTimeout(timer)
      resolve({ code: null, stdout, stderr: stderr + String(err), failed: true })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr, failed: code !== 0 })
    })
  })
}

export const CAP_SETS = {
  headless: ['headless-task', 'streaming', 'sessions', 'patches', 'tools', 'cancel'] as AgentCapability[],
  visionless: ['headless-task', 'streaming', 'patches', 'tools', 'cancel'] as AgentCapability[],
}
