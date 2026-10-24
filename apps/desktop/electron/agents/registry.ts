/**
 * Agent registry: discovery + dispatch. A script adapter (driven by an
 * executable file that mimics a CLI) can be injected for tests and demos via
 * the NEXUS_FAKE_AGENT env var.
 */
import { EventEmitter } from 'node:events'
import type { AgentAdapter, AgentRunHandle } from './types.js'
import { ClaudeCodeAdapter } from './claude-code.js'
import { CodexAdapter } from './codex.js'
import { ScriptAdapter } from './script-adapter.js'
import type { AgentDiscoverInfo, AgentEvent, AgentTaskSpec } from '@nexus/shared'

export interface RunningAgent {
  taskId: string
  kind: string
  handle: AgentRunHandle
  startedAt: number
}

export class AgentRegistry extends EventEmitter {
  private adapters = new Map<string, AgentAdapter>()
  private running = new Map<string, RunningAgent>()
  private finalEvents = new Map<string, AgentEvent>()

  constructor(extra: AgentAdapter[] = []) {
    super()
    this.register(new ClaudeCodeAdapter())
    this.register(new CodexAdapter())
    if (process.env['NEXUS_FAKE_AGENT']) {
      this.register(new ScriptAdapter('claude-code', 'Claude Code (fake script)', process.env['NEXUS_FAKE_AGENT']))
      this.register(new ScriptAdapter('codex', 'Codex (fake script)', process.env['NEXUS_FAKE_AGENT']))
    }
    for (const a of extra) this.register(a)
  }

  register(adapter: AgentAdapter): void {
    this.adapters.set(adapter.kind, adapter)
  }

  kinds(): string[] {
    return [...this.adapters.keys()]
  }

  private discoverCache: { at: number; data: Array<AgentDiscoverInfo & { installed: boolean }> } | null = null
  private static readonly DISCOVER_TTL_MS = 120_000

  async discover(): Promise<Array<AgentDiscoverInfo & { installed: boolean }>> {
    const results = await Promise.all([...this.adapters.values()].map((a) => a.discover()))
    this.discoverCache = { at: Date.now(), data: results }
    return results
  }

  /** Cached discovery (refreshes after a TTL); used on hot paths like dispatch. */
  async discoverCached(): Promise<Array<AgentDiscoverInfo & { installed: boolean }>> {
    if (this.discoverCache && Date.now() - this.discoverCache.at < AgentRegistry.DISCOVER_TTL_MS) {
      return this.discoverCache.data
    }
    return this.discover()
  }

  async run(kind: string, taskId: string, spec: AgentTaskSpec): Promise<AgentRunHandle> {
    const adapter = this.adapters.get(kind)
    if (!adapter) throw new Error(`unknown agent kind: ${kind}`)
    if (this.running.has(taskId)) throw new Error(`task ${taskId} already running`)
    const forward = (ev: AgentEvent) => {
      if (ev.type === 'finished') this.finalEvents.set(taskId, ev)
      this.emit('agent-event', { taskId, kind, ev })
    }
    const handle = await adapter.run(taskId, spec, forward)
    this.running.set(taskId, { taskId, kind, handle, startedAt: Date.now() })
    // Auto-clean long after timeout; adapters own their lifecycle.
    const reap = setInterval(() => {
      if (!this.running.has(taskId)) clearInterval(reap)
    }, 60_000)
    reap.unref?.()
    void this.once(`finished:${taskId}`, () => {
      clearInterval(reap)
      this.running.delete(taskId)
    })
    const cleanup = (payload: { taskId: string; ev: AgentEvent }): void => {
      if (payload.taskId === taskId && payload.ev.type === 'finished') {
        this.off('agent-event', cleanup)
        this.emit(`finished:${taskId}`)
      }
    }
    this.on('agent-event', cleanup)
    return handle
  }

  async cancel(taskId: string): Promise<void> {
    const entry = this.running.get(taskId)
    if (entry) await entry.handle.cancel()
  }

  result(taskId: string): AgentEvent | null {
    return this.finalEvents.get(taskId) ?? null
  }

  isRunning(taskId: string): boolean {
    return this.running.has(taskId)
  }
}
