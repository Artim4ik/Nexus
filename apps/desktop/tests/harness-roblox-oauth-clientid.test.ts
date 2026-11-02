import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_ROBLOX_CLIENT_ID, RobloxOAuthManager, validRobloxClientId } from '../electron/roblox/oauth'

describe('Roblox analytics OAuth registered client selection', () => {
  it('accepts only a public numeric Roblox client id', () => {
    expect(validRobloxClientId('1426425950119854746')).toBe(true)
    expect(validRobloxClientId('')).toBe(false)
    expect(validRobloxClientId('x'.repeat(24))).toBe(false)
    expect(validRobloxClientId('http://localhost:3000')).toBe(false)
    expect(validRobloxClientId('123; rm -rf /')).toBe(false)
  })

  it('does not ship an unregistered OAuth Client ID in the app', () => {
    expect(DEFAULT_ROBLOX_CLIENT_ID).not.toBe('1426425950119854746')
  })

  it('does not start a browser or loopback auth with a missing OAuth Client ID', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-unconfigured-'))
    try {
      const openExternal = vi.fn(async (_url: string) => undefined)
      const oauth = new RobloxOAuthManager({ storageDir: dir, clientId: '', openExternal })
      await expect(oauth.startBrowserAuth()).rejects.toThrow('Client ID is not configured')
      expect(openExternal).not.toHaveBeenCalled()
    } finally {
      rmSync(dir, {recursive: true, force: true})
    }
  })

  it('rejects malformed IDs and clears old access tokens when registration changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-client-'))
    try {
      const oauth = new RobloxOAuthManager({storageDir: dir, clientId: '1426425950119854746'})
      expect(() => oauth.setClientId('not-a-client')).toThrow('Invalid Roblox OAuth Client ID')
      oauth.setManualApiKey('test-api-key')
      oauth.setActiveUniverseId('123456789')
      oauth.setClientId('816547628409595165403873012')
      expect(oauth.getStatus().authMethod).toBe('api-key')
      expect(oauth.getActiveUniverseId()).toBe('123456789')
    } finally {
      rmSync(dir, {recursive: true, force: true})
    }
  })
})
