import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RobloxOAuthManager } from '../electron/roblox/oauth'

// Test-only reversible vault. Production supplies Electron's OS-backed safeStorage.
const secureStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from('vault:' + value, 'utf8'),
  decryptString: (value: Buffer) => {
    const raw = value.toString('utf8')
    if (!raw.startsWith('vault:')) throw new Error('Not a vault value')
    return raw.slice('vault:'.length)
  },
}

function expiredSession(dir: string): RobloxOAuthManager {
  const tokens = {
    accessToken: 'expired-access',
    refreshToken: 'still-valid-refresh',
    expiresAt: Date.now() - 60_000,
    tokenType: 'Bearer',
    scope: 'openid profile universe.analytics:read',
  }
  writeFileSync(join(dir, 'roblox-auth.bin'), secureStorage.encryptString(JSON.stringify({
    tokens,
    userInfo: { sub: '123456789', name: 'Test Creator' },
    universeId: '123',
    apiKey: null,
  })))
  return new RobloxOAuthManager({
    storageDir: dir,
    clientId: '1426425950119854746',
    secureStorage,
  })
}

afterEach(() => vi.unstubAllGlobals())

describe('Roblox OAuth refresh recovery', () => {
  it('preserves the encrypted refresh token after HTTP 503 and retries successfully', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-503-'))
    try {
      const oauth = expiredSession(dir)
      const path = join(dir, 'roblox-auth.bin')
      const before = readFileSync(path)
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response('Service unavailable', { status: 503 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({
          access_token: 'recovered-access',
          refresh_token: 'rotated-refresh',
          expires_in: 3600,
          token_type: 'Bearer',
        }), { status: 200 }))
      vi.stubGlobal('fetch', fetchMock)

      expect(await oauth.getValidAccessToken()).toBeNull()
      expect(oauth.getStatus().authenticated).toBe(true)
      expect(readFileSync(path)).toEqual(before)

      expect(await oauth.getValidAccessToken()).toBe('recovered-access')
      const saved = JSON.parse(secureStorage.decryptString(readFileSync(path)))
      expect(saved.tokens.refreshToken).toBe('rotated-refresh')
      expect(saved.tokens.accessToken).toBe('recovered-access')
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not log out a creator when Roblox rate-limits refresh with HTTP 429', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-429-'))
    try {
      const oauth = expiredSession(dir)
      const path = join(dir, 'roblox-auth.bin')
      const before = readFileSync(path)
      const fetchMock = vi.fn(async () => new Response('Too many requests', { status: 429 }))
      vi.stubGlobal('fetch', fetchMock)

      expect(await oauth.getValidAccessToken()).toBeNull()
      expect(oauth.getStatus().authMethod).toBe('oauth')
      expect(readFileSync(path)).toEqual(before)
      expect(await oauth.getValidAccessToken()).toBeNull()
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([
    { label: 'HTML unauthorized response', body: '<h1>Unauthorized</h1>' },
    { label: 'JSON invalid_client response', body: JSON.stringify({ error: 'invalid_client' }) },
  ])('preserves the encrypted session after HTTP 401 $label and allows retry', async ({ body }) => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-ambiguous-401-'))
    try {
      const oauth = expiredSession(dir)
      const path = join(dir, 'roblox-auth.bin')
      const before = readFileSync(path)
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response(body, { status: 401 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({
          access_token: 'recovered-access',
          refresh_token: 'rotated-refresh',
          expires_in: 3600,
        }), { status: 200 }))
      vi.stubGlobal('fetch', fetchMock)

      await expect(oauth.refreshTokens()).rejects.toThrow('Failed to refresh Roblox tokens (401)')
      expect(oauth.getStatus()).toMatchObject({ authenticated: true, authMethod: 'oauth' })
      expect(readFileSync(path)).toEqual(before)

      expect(await oauth.getValidAccessToken()).toBe('recovered-access')
      const saved = JSON.parse(secureStorage.decryptString(readFileSync(path)))
      expect(saved.tokens.refreshToken).toBe('rotated-refresh')
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each([400, 401])('clears revoked credentials only for explicit HTTP %i invalid_grant responses', async (status) => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-revoked-'))
    try {
      const oauth = expiredSession(dir)
      vi.stubGlobal('fetch', vi.fn(async () => new Response(
        JSON.stringify({ error: 'invalid_grant', error_description: 'Refresh token revoked' }),
        { status, headers: { 'content-type': 'application/json' } },
      )))

      expect(await oauth.getValidAccessToken()).toBeNull()
      expect(oauth.getStatus().authenticated).toBe(false)
      const saved = JSON.parse(secureStorage.decryptString(readFileSync(join(dir, 'roblox-auth.bin'))))
      expect(saved.tokens).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
