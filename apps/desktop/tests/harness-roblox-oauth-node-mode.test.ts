import { describe, expect, it } from 'vitest'
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { RobloxOAuthManager } from '../electron/roblox/oauth'

describe('Roblox OAuth in NEXUS MCP node mode', () => {
  it('does not require the Electron builtin just to import the manager', () => {
    expect(typeof RobloxOAuthManager.generatePkce).toBe('function')
  })
  it('never deletes encrypted desktop auth on an unauthenticated Node-mode reader', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-node-'))
    const before = process.env.ELECTRON_RUN_AS_NODE
    const path = join(dir, 'roblox-auth.bin')
    try {
      writeFileSync(path, Buffer.from([0, 1, 255, 254, 23, 42]))
      process.env.ELECTRON_RUN_AS_NODE = '1'
      const manager = new RobloxOAuthManager({ storageDir: dir })
      expect(manager.getStatus().authenticated).toBe(false)
      expect(existsSync(path)).toBe(true)
      expect(readFileSync(path)).toEqual(Buffer.from([0, 1, 255, 254, 23, 42]))
      expect(() => manager.setManualApiKey('must-not-save-in-cleartext')).toThrow('desktop process')
      expect(readFileSync(path)).toEqual(Buffer.from([0, 1, 255, 254, 23, 42]))
    } finally {
      if (before === undefined) delete process.env.ELECTRON_RUN_AS_NODE
      else process.env.ELECTRON_RUN_AS_NODE = before
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
