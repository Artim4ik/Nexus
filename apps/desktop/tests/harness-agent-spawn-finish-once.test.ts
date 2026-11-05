import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ClaudeCodeAdapter } from '../electron/agents/claude-code'
import { CodexAdapter } from '../electron/agents/codex'
import { ScriptAdapter } from '../electron/agents/script-adapter'
import type { AgentEvent } from '@nexus/shared'

const adapters = [
  { name: 'Claude Code', instance: new ClaudeCodeAdapter() },
  { name: 'Codex', instance: new CodexAdapter() },
  { name: 'ScriptAdapter', instance: new ScriptAdapter('test-agent', 'Test agent', 'ignored.mjs') },
]

describe('Agent adapters terminate exactly once after spawn error', () => {
  for (const { name, instance } of adapters) {
    it(`${name} reports one failed finish for an inaccessible cwd`, async () => {
      // Invalid cwd fails at OS spawn time before any real CLI can be executed.
      // This checks Node's error -> close sequence, with no provider credentials.
      const cwd = join(tmpdir(), 'nexus-nonexistent-cwd-' + randomUUID())
      const events: AgentEvent[] = []
      await instance.run('failed-launch', {
        prompt: 'No external process should run',
        cwd,
        images: [],
        extraArgs: [],
        sandbox: 'read-only',
        timeoutMs: 5_000,
      }, (ev) => events.push(ev))

      const started = Date.now()
      while (!events.some(ev => ev.type === 'finished') && Date.now() - started < 3_000) {
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      // The close handler must already have run; another finish must not follow.
      await new Promise(resolve => setTimeout(resolve, 25))
      const failures = events.filter(ev => ev.type === 'error')
      const terminal = events.filter(ev => ev.type === 'finished')
      expect(failures).toHaveLength(1)
      expect(terminal).toHaveLength(1)
      expect(terminal[0]).toMatchObject({ type: 'finished', ok: false })
    }, 5_000)
  }
})
