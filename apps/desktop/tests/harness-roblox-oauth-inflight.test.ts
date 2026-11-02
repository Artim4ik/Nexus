import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RobloxOAuthManager } from '../electron/roblox/oauth'

const secureStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from('vault:' + value, 'utf8'),
  decryptString: (value: Buffer) => value.toString('utf8').slice(6),
}
const clientId = '1426425950119854746'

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

function expiredSession(dir: string): RobloxOAuthManager {
  writeFileSync(join(dir, 'roblox-auth.bin'), secureStorage.encryptString(JSON.stringify({
    tokens: {
      accessToken: 'expired-access',
      refreshToken: 'refresh-before-logout',
      expiresAt: Date.now() - 60_000,
      tokenType: 'Bearer',
      scope: 'openid profile',
    },
    userInfo: { sub: '123', name: 'Creator' },
    universeId: null,
    apiKey: null,
  })))
  return new RobloxOAuthManager({ storageDir: dir, clientId, secureStorage })
}

function tokenResponse(accessToken: string): Response {
  return new Response(JSON.stringify({
    access_token: accessToken,
    refresh_token: 'rotated-' + accessToken,
    expires_in: 3600,
    token_type: 'Bearer',
  }), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

afterEach(() => vi.unstubAllGlobals())

describe('Roblox OAuth in-flight session invalidation', () => {
  it('does not resurrect logged-out credentials when an already accepted callback finishes later', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-inflight-callback-'))
    const port = await freePort()
    let opened!: (url: string) => void
    const openedUrl = new Promise<string>(resolve => { opened = resolve })
    let exchangeStarted!: () => void
    const exchangeEntered = new Promise<void>(resolve => { exchangeStarted = resolve })
    let finishExchange!: (tokens: Awaited<ReturnType<RobloxOAuthManager['exchangeCodeForTokens']>>) => void
    const exchangeResult = new Promise<Awaited<ReturnType<RobloxOAuthManager['exchangeCodeForTokens']>>>(
      resolve => { finishExchange = resolve },
    )
    const oauth = new RobloxOAuthManager({
      storageDir: dir, clientId, redirectPort: port, secureStorage,
      openExternal: async (url: string) => { opened(url) },
    })
    try {
      vi.spyOn(oauth, 'exchangeCodeForTokens').mockImplementation(async () => {
        exchangeStarted()
        return exchangeResult
      })
      vi.spyOn(oauth, 'fetchUserInfo').mockResolvedValue({ sub: '123', name: 'Creator' })
      const login = oauth.startBrowserAuth()
      const state = new URL(await openedUrl).searchParams.get('state')
      const rejected = expect(login).rejects.toThrow('Roblox login canceled by logout')
      const callback = fetch(`http://127.0.0.1:${port}/oauth/roblox/callback?code=real-code&state=${state}`)
      await exchangeEntered
      oauth.logout()
      finishExchange({
        accessToken: 'should-never-return',
        refreshToken: 'should-never-save',
        expiresAt: Date.now() + 3600_000,
        tokenType: 'Bearer',
        scope: 'openid profile',
      })
      expect((await callback).status).toBe(409)
      await rejected
      expect(oauth.getStatus().authenticated).toBe(false)
      expect(existsSync(join(dir, 'roblox-auth.bin'))).toBe(false)
    } finally {
      oauth.cancelAuth()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not restore a revoked local session when its pending refresh succeeds after logout', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-inflight-refresh-'))
    try {
      const oauth = expiredSession(dir)
      let started!: () => void
      const entered = new Promise<void>(resolve => { started = resolve })
      let complete!: (response: Response) => void
      vi.stubGlobal('fetch', vi.fn(() => {
        started()
        return new Promise<Response>(resolve => { complete = resolve })
      }))
      const access = oauth.getValidAccessToken()
      await entered
      oauth.logout()
      complete(tokenResponse('stale-access'))
      expect(await access).toBeNull()
      expect(oauth.getStatus().authenticated).toBe(false)
      expect(existsSync(join(dir, 'roblox-auth.bin'))).toBe(false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects an older concurrent refresh without overwriting a newer rotated token', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-overlap-refresh-'))
    try {
      const oauth = expiredSession(dir)
      const pending: Array<(response: Response) => void> = []
      vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { pending.push(resolve) })))
      const older = oauth.refreshTokens()
      const newer = oauth.refreshTokens()
      expect(pending).toHaveLength(2)
      pending[1]!(tokenResponse('newer-access'))
      await expect(newer).resolves.toMatchObject({ accessToken: 'newer-access' })
      pending[0]!(tokenResponse('older-access'))
      await expect(older).rejects.toThrow('session changed while refreshing')
      expect(await oauth.getValidAccessToken()).toBe('newer-access')
      const saved = JSON.parse(secureStorage.decryptString(readFileSync(join(dir, 'roblox-auth.bin'))))
      expect(saved.tokens.accessToken).toBe('newer-access')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
