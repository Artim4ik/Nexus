import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ScriptAdapter } from '../electron/agents/script-adapter'
import type { AgentEvent } from '@nexus/shared'

describe('ScriptAdapter JSONL terminal-event reconciliation', () => {
  for (const exitCode of [0, 7]) {
    it('uses real process exit and emits one finished event, code ' + exitCode, async () => {
      const cwd = mkdtempSync(join(tmpdir(), 'nexus-script-terminal-'))
      try {
        const scriptPath = join(cwd, 'fixture.mjs')
        writeFileSync(scriptPath, [
          "process.stdout.write(JSON.stringify({ type: 'finished', ok: true, exitCode: 0, resultText: 'fixture-summary', ts: 1 }) + '\\n')",
          'process.exitCode = ' + exitCode,
        ].join('\n'))

        const events: AgentEvent[] = []
        const adapter = new ScriptAdapter('script-fixture', 'Script fixture', scriptPath)
        await adapter.run('script-terminal', {
          prompt: 'Verify terminal event', cwd, images: [], extraArgs: [],
          sandbox: 'read-only', timeoutMs: 5_000,
        }, event => events.push(event))

        const started = Date.now()
        while (!events.some(ev => ev.type === 'finished') && Date.now() - started < 3_000) {
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        await new Promise(resolve => setTimeout(resolve, 25))
        const terminal = events.filter(ev => ev.type === 'finished')
        expect(terminal).toHaveLength(1)
        expect(terminal[0]).toMatchObject({
          type: 'finished', ok: exitCode === 0, exitCode, resultText: 'fixture-summary',
        })
      } finally {
        rmSync(cwd, { recursive: true, force: true })
      }
    }, 5_000)
  }
})
