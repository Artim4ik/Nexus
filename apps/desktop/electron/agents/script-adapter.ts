/**
 * ScriptAdapter — runs an executable (or `node <script>`) that mimics an agent
 * CLI's stdout protocol. Used by tests to exercise the full spawn/parse path
 * and by demos when no real CLI is available. Never used unless explicitly
 * injected or NEXUS_FAKE_AGENT is set.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { killTree, type AgentAdapter, type AgentRunHandle } from './types.js'
import type { AgentDiscoverInfo, AgentEvent, AgentTaskSpec } from '@nexus/shared'

export class ScriptAdapter implements AgentAdapter {
  constructor(
    readonly kind: string,
    private label: string,
    private scriptPath: string,
  ) {}

  async discover(): Promise<AgentDiscoverInfo & { installed: boolean }> {
    return {
      kind: this.kind as AgentDiscoverInfo['kind'],
      label: this.label,
      command: this.scriptPath,
      installed: true,
      version: 'test-script',
      authenticated: true,
      capabilities: ['headless-task', 'streaming', 'patches', 'cancel'],
      notes: ['Script-driven adapter (testing/demo)'],
    }
  }

  async run(
    taskId: string,
    spec: AgentTaskSpec,
    onEvent: (ev: AgentEvent) => void,
  ): Promise<AgentRunHandle> {
    // Contract: `node script -- <jsonSpec>` ; script prints JSONL AgentEvents.
    const isJs = this.scriptPath.endsWith('.js') || this.scriptPath.endsWith('.mjs')
    // Shell wrappers can outlive the process we cancel (particularly on Linux):
    // killing /bin/sh leaves its Node grandchild alive with stdout open, so
    // "close" and the finished event never arrive. Spawn JS scripts directly.
    const child: ChildProcess = isJs
      ? spawn(process.execPath, [this.scriptPath], {
        shell: false,
        windowsHide: true,
        cwd: spec.cwd,
        env: { ...process.env, NEXUS_SPEC: JSON.stringify(spec), NEXUS_SUBAGENT: taskId },
      })
      : spawn(this.scriptPath, [], {
        // Direct executable launch: a JSON-quoted path is NOT shell-safe.
        // On POSIX, $() and backticks still expand within double quotes.
        // Do not use cmd.exe or /bin/sh to parse an agent-supplied path.
        shell: false,
        windowsHide: true,
        cwd: spec.cwd,
        env: { ...process.env, NEXUS_SPEC: JSON.stringify(spec), NEXUS_SUBAGENT: taskId },
      })

    let killed = false
    // Script fixtures may report 'finished' in JSONL before their process exits.
    // Keep its summary, but finalize once from the actual OS close event.
    let reportedFinish: Extract<AgentEvent, { type: 'finished' }> | undefined
    const timer = setTimeout(() => {
      killed = true
      killTree(child)
    }, spec.timeoutMs)

    onEvent({ type: 'started', ts: Date.now() })
    let buffered = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      buffered += chunk.toString()
      let idx: number
      while ((idx = buffered.indexOf('\n')) !== -1) {
        const line = buffered.slice(0, idx).trim()
        buffered = buffered.slice(idx + 1)
        if (!line) continue
        try {
          const event = JSON.parse(line) as AgentEvent
          if (event && typeof event === 'object' && event.type === 'finished') {
            reportedFinish = event
          } else {
            onEvent(event)
          }
        } catch {
          onEvent({ type: 'stdout', text: line, ts: Date.now() })
        }
      }
    })
    let stderr = ''
    child.stderr?.on('data', (c: Buffer) => (stderr += c.toString()))
    child.on('close', (code) => {
      clearTimeout(timer)
      if (killed) onEvent({ type: 'error', message: 'timeout', ts: Date.now() })
      if (stderr.trim()) onEvent({ type: 'stdout', text: stderr.trim(), ts: Date.now() })
      onEvent({
        type: 'finished',
        ok: code === 0 && !killed && reportedFinish?.ok !== false,
        exitCode: code,
        resultText: reportedFinish?.resultText,
        diff: reportedFinish?.diff,
        ts: Date.now(),
      })
    })
    child.on('error', (err) => {
      clearTimeout(timer)
      // Node always emits close after error; only close emits a terminal event.
      onEvent({ type: 'error', message: String(err), ts: Date.now() })
    })

    return { taskId, cancel: async () => { killed = true; killTree(child) } }
  }
}
