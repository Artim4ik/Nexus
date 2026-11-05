import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ScriptAdapter } from '../electron/agents/script-adapter'
import type { AgentEvent } from '@nexus/shared'

const paths: string[] = []
afterEach(() => {
  for (const path of paths.splice(0)) rmSync(path, { force: true, recursive: true })
})

describe('ScriptAdapter direct executable path security', () => {
  it.skipIf(process.platform === 'win32')('does not expand shell substitutions inside an executable filename', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'nexus-shell-safe-'))
    paths.push(temp)
    const injectedMarker = join(temp, 'injected')
    // In the old shell:true path, /bin/sh evaluates $(touch injected)
    // even though JSON.stringify puts the script name in double quotes.
    const executable = join(temp, 'script-$(touch injected).sh')
    writeFileSync(executable, '#!/bin/sh\nprintf "executed-directly\\n"\n', { mode: 0o755 })

    const adapter = new ScriptAdapter('test-script', 'Direct executable', executable)
    const events: AgentEvent[] = []
    await adapter.run('safe-executable', {
      prompt: 'Execute only the nominated test script',
      cwd: temp,
      images: [],
      extraArgs: [],
      sandbox: 'read-only',
      timeoutMs: 5_000,
    }, ev => events.push(ev))
    const started = Date.now()
    while (!events.some(ev => ev.type === 'finished') && Date.now() - started < 3_000) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect(events.some(ev => ev.type === 'stdout' && ev.text === 'executed-directly')).toBe(true)
    const terminal = events.filter(ev => ev.type === 'finished')
    expect(terminal).toHaveLength(1)
    expect(terminal[0]).toMatchObject({ type: 'finished', ok: true, exitCode: 0 })
    expect(existsSync(injectedMarker)).toBe(false)
  }, 5_000)
})
