import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { RobloxOAuthManager } from '../electron/roblox/oauth'

const secureStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from('vault:' + value, 'utf8'),
  decryptString: (value: Buffer) => value.toString('utf8').slice(6),
}

async function freePort(): Promise<number> {
  const listener = createServer()
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', resolve)
  })
  const port = (listener.address() as AddressInfo).port
  await new Promise<void>(resolve => listener.close(() => resolve()))
  return port
}

describe('Roblox OAuth logout and pending login isolation', () => {
  it('cancels an active real loopback login so its callback cannot restore credentials after logout', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-logout-active-'))
    const port = await freePort()
    let openedResolve: () => void = () => undefined
    const opened = new Promise<void>(resolve => { openedResolve = resolve })
    const oauth = new RobloxOAuthManager({
      storageDir: dir,
      clientId: '1426425950119854746',
      redirectPort: port,
      secureStorage,
      openExternal: async () => { openedResolve() },
    })
    try {
      const login = oauth.startBrowserAuth()
      await opened
      // Register the rejection observer before triggering the user logout.
      const rejected = expect(login).rejects.toThrow('Roblox login canceled by logout')
      oauth.logout()
      await rejected
      expect(oauth.getStatus().authenticated).toBe(false)
      expect(existsSync(join(dir, 'roblox-auth.bin'))).toBe(false)
      const internal = oauth as unknown as { server: unknown; pendingAuth: unknown }
      expect(internal.server).toBeNull()
      expect(internal.pendingAuth).toBeNull()
    } finally {
      oauth.cancelAuth()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('still removes an existing encrypted session when no login is pending', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-logout-saved-'))
    const path = join(dir, 'roblox-auth.bin')
    try {
      writeFileSync(path, secureStorage.encryptString(JSON.stringify({
        tokens: {
          accessToken: 'saved-access',
          refreshToken: 'saved-refresh',
          expiresAt: Date.now() + 3600_000,
          tokenType: 'Bearer',
          scope: 'openid profile',
        },
        userInfo: { sub: '123', name: 'Creator' },
        universeId: '456',
        apiKey: null,
      })))
      const oauth = new RobloxOAuthManager({
        storageDir: dir,
        clientId: '1426425950119854746',
        secureStorage,
      })
      expect(oauth.getStatus().authenticated).toBe(true)
      oauth.logout()
      expect(oauth.getStatus().authenticated).toBe(false)
      expect(oauth.getActiveUniverseId()).toBeNull()
      expect(existsSync(path)).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects logout on an undeletable credential path instead of falsely signing out, then permits retry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-logout-delete-failure-'))
    const path = join(dir, 'roblox-auth.bin')
    const backup = join(dir, 'roblox-auth.backup')
    try {
      writeFileSync(path, secureStorage.encryptString(JSON.stringify({
        tokens: {
          accessToken: 'saved-access',
          refreshToken: 'saved-refresh',
          expiresAt: Date.now() + 3600_000,
          tokenType: 'Bearer',
          scope: 'openid profile',
        },
        userInfo: { sub: '123', name: 'Creator' },
        universeId: '456',
        apiKey: null,
      })))
      const oauth = new RobloxOAuthManager({
        storageDir: dir,
        clientId: '1426425950119854746',
        secureStorage,
      })
      const ciphertext = readFileSync(path)
      // Deterministic cross-platform deletion failure: unlinkSync cannot
      // unlink a directory, regardless of file permissions or runner user.
      renameSync(path, backup)
      mkdirSync(path)
      expect(() => oauth.logout()).toThrow()
      expect(oauth.getStatus()).toMatchObject({
        authenticated: true, authMethod: 'oauth', user: { sub: '123' },
      })
      expect(oauth.getActiveUniverseId()).toBe('456')
      rmSync(path, { recursive: true })
      renameSync(backup, path)
      expect(readFileSync(path)).toEqual(ciphertext)
      const restarted = new RobloxOAuthManager({
        storageDir: dir,
        clientId: '1426425950119854746',
        secureStorage,
      })
      expect(restarted.getStatus().authenticated).toBe(true)
      oauth.logout()
      expect(oauth.getStatus().authenticated).toBe(false)
      expect(existsSync(path)).toBe(false)
      expect(new RobloxOAuthManager({
        storageDir: dir,
        clientId: '1426425950119854746',
        secureStorage,
      }).getStatus().authenticated).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
