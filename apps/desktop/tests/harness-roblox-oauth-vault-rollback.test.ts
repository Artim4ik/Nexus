import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RobloxOAuthManager } from '../electron/roblox/oauth'

const firstClient = '1426425950119854746'
const nextClient = '816547628409595165403873012'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-vault-rollback-'))
  const file = join(dir, 'roblox-auth.bin')
  let available = true
  const vault = {
    isEncryptionAvailable: () => available,
    encryptString: (value: string) => Buffer.from('vault:' + value, 'utf8'),
    decryptString: (value: Buffer) => {
      const text = value.toString('utf8')
      if (!text.startsWith('vault:')) throw new Error('Invalid test vault value')
      return text.slice(6)
    },
  }
  writeFileSync(file, vault.encryptString(JSON.stringify({
    tokens: {
      accessToken: 'existing-access',
      refreshToken: 'existing-refresh',
      expiresAt: Date.now() + 3600_000,
      tokenType: 'Bearer',
      scope: 'openid profile',
    },
    userInfo: { sub: '123', name: 'Existing creator' },
    universeId: '12345',
    apiKey: null,
  })))
  const oauth = new RobloxOAuthManager({ storageDir: dir, clientId: firstClient, secureStorage: vault })
  return {
    dir, file, oauth, vault,
    setAvailable: (value: boolean) => { available = value },
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('Roblox OAuth settings rollback on unavailable OS vault', () => {
  it('preserves the loaded session and old client ID when a registration switch cannot persist', () => {
    const f = fixture()
    try {
      const encryptedBefore = readFileSync(f.file)
      f.setAvailable(false)
      expect(() => f.oauth.setClientId(nextClient)).toThrow('OS encrypted credential storage is unavailable')
      expect(f.oauth.getStatus()).toMatchObject({
        authenticated: true, authMethod: 'oauth', user: { sub: '123' },
      })
      expect((f.oauth as unknown as {clientId: string}).clientId).toBe(firstClient)
      expect(f.oauth.getActiveUniverseId()).toBe('12345')
      expect(readFileSync(f.file)).toEqual(encryptedBefore)

      f.setAvailable(true)
      f.oauth.setClientId(nextClient)
      expect((f.oauth as unknown as {clientId: string}).clientId).toBe(nextClient)
      expect(f.oauth.getStatus().authenticated).toBe(false)
      const saved = JSON.parse(f.vault.decryptString(readFileSync(f.file)))
      expect(saved.tokens).toBeNull()
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })

  it('keeps the prior universe selection if its encrypted write is rejected, then allows retry', () => {
    const f = fixture()
    try {
      const encryptedBefore = readFileSync(f.file)
      f.setAvailable(false)
      expect(() => f.oauth.setActiveUniverseId('67890')).toThrow('OS encrypted credential storage is unavailable')
      expect(f.oauth.getActiveUniverseId()).toBe('12345')
      expect(readFileSync(f.file)).toEqual(encryptedBefore)

      f.setAvailable(true)
      f.oauth.setActiveUniverseId('67890')
      expect(f.oauth.getActiveUniverseId()).toBe('67890')
      const saved = JSON.parse(f.vault.decryptString(readFileSync(f.file)))
      expect(saved.universeId).toBe('67890')
      expect(saved.tokens.accessToken).toBe('existing-access')
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })

  it('rolls back a successful refresh if rotated credentials cannot be encrypted', async () => {
    const f = fixture()
    try {
      const before = readFileSync(f.file)
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({
          access_token: 'rotated-access-1', refresh_token: 'rotated-refresh-1', expires_in: 3600,
        }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({
          access_token: 'rotated-access-2', refresh_token: 'rotated-refresh-2', expires_in: 3600,
        }), { status: 200 }))
      vi.stubGlobal('fetch', fetchMock)
      f.setAvailable(false)
      await expect(f.oauth.refreshTokens()).rejects.toThrow('OS encrypted credential storage is unavailable')
      expect(await f.oauth.getValidAccessToken()).toBe('existing-access')
      expect(readFileSync(f.file)).toEqual(before)
      expect(f.oauth.getStatus()).toMatchObject({ authenticated: true, user: { sub: '123' } })

      f.setAvailable(true)
      await expect(f.oauth.refreshTokens()).resolves.toMatchObject({ accessToken: 'rotated-access-2' })
      const saved = JSON.parse(f.vault.decryptString(readFileSync(f.file)))
      expect(saved.tokens).toMatchObject({ accessToken: 'rotated-access-2', refreshToken: 'rotated-refresh-2' })
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })

  it('keeps the persisted session consistent when invalid_grant cannot be saved', async () => {
    const f = fixture()
    try {
      const before = readFileSync(f.file)
      vi.stubGlobal('fetch', vi.fn(async () => new Response(
        JSON.stringify({ error: 'invalid_grant' }),
        { status: 400, headers: { 'Content-Type': 'application/json' } },
      )))
      f.setAvailable(false)
      await expect(f.oauth.refreshTokens()).rejects.toThrow('OS encrypted credential storage is unavailable')
      expect(f.oauth.getStatus().authenticated).toBe(true)
      expect(readFileSync(f.file)).toEqual(before)

      f.setAvailable(true)
      await expect(f.oauth.refreshTokens()).rejects.toThrow('Failed to refresh Roblox tokens (400)')
      expect(f.oauth.getStatus().authenticated).toBe(false)
      expect(JSON.parse(f.vault.decryptString(readFileSync(f.file))).tokens).toBeNull()
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })

  it('rejects a browser callback without replacing the prior session if vault persistence fails', async () => {
    const f = fixture()
    const listener = createServer()
    await new Promise<void>((resolve, reject) => {
      listener.once('error', reject)
      listener.listen(0, '127.0.0.1', resolve)
    })
    const port = (listener.address() as AddressInfo).port
    await new Promise<void>(resolve => listener.close(() => resolve()))
    let opened!: (url: string) => void
    const openedUrl = new Promise<string>(resolve => { opened = resolve })
    const oauth = new RobloxOAuthManager({
      storageDir: f.dir, clientId: firstClient, secureStorage: f.vault, redirectPort: port,
      openExternal: async url => { opened(url) },
    })
    try {
      const before = readFileSync(f.file)
      vi.spyOn(oauth, 'exchangeCodeForTokens').mockResolvedValue({
        accessToken: 'new-but-unsaved', refreshToken: 'new-refresh', expiresAt: Date.now() + 3600_000,
        tokenType: 'Bearer', scope: 'openid profile',
      })
      vi.spyOn(oauth, 'fetchUserInfo').mockResolvedValue({ sub: 'new-user', name: 'New creator' })
      const login = oauth.startBrowserAuth()
      const url = new URL(await openedUrl)
      const rejection = expect(login).rejects.toThrow('OS encrypted credential storage is unavailable')
      f.setAvailable(false)
      const callback = await fetch(
        `http://127.0.0.1:${port}/oauth/roblox/callback?code=valid-code&state=${url.searchParams.get('state')}`,
      )
      expect(callback.status).toBe(502)
      await rejection
      expect(oauth.getStatus()).toMatchObject({
        authenticated: true, user: { sub: '123', name: 'Existing creator' },
      })
      expect(readFileSync(f.file)).toEqual(before)
    } finally {
      oauth.cancelAuth()
      rmSync(f.dir, { recursive: true, force: true })
    }
  })

})
