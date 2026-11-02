import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { RobloxOAuthManager } from '../electron/roblox/oauth'

const secureStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from('vault:' + value, 'utf8'),
  decryptString: (value: Buffer) => value.toString('utf8').slice(6),
}

async function freeLoopbackPort(): Promise<number> {
  const listener = createServer()
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', resolve)
  })
  const port = (listener.address() as AddressInfo).port
  await new Promise<void>(resolve => listener.close(() => resolve()))
  return port
}

function setupLogin(dir: string, port: number) {
  let openedResolve: (url: string) => void = () => undefined
  const opened = new Promise<string>(resolve => { openedResolve = resolve })
  const oauth = new RobloxOAuthManager({
    storageDir: dir,
    clientId: '1426425950119854746',
    redirectPort: port,
    secureStorage,
    openExternal: async (url: string) => { openedResolve(url) },
  })
  return { oauth, opened }
}

describe('Roblox OAuth real loopback state isolation', () => {
  it('rejects wrong-state code and error callbacks without interrupting the real login', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-state-'))
    const port = await freeLoopbackPort()
    const { oauth, opened } = setupLogin(dir, port)
    try {
      const tokens = {
        accessToken: 'valid-access',
        refreshToken: 'valid-refresh',
        expiresAt: Date.now() + 3600_000,
        tokenType: 'Bearer',
        scope: 'openid profile',
      }
      const exchange = vi.spyOn(oauth, 'exchangeCodeForTokens').mockResolvedValue(tokens)
      vi.spyOn(oauth, 'fetchUserInfo').mockResolvedValue({ sub: '123', name: 'Creator' })
      const authPromise = oauth.startBrowserAuth()
      const authUrl = await opened
      const state = new URL(authUrl).searchParams.get('state')
      expect(state).toMatch(/^[0-9a-f]{32}$/)

      const callback = `http://127.0.0.1:${port}/oauth/roblox/callback`
      const wrongCode = await fetch(`${callback}?code=unsolicited&state=wrong`)
      expect(wrongCode.status).toBe(400)
      const wrongError = await fetch(`${callback}?error=access_denied&state=wrong`)
      expect(wrongError.status).toBe(400)
      expect(exchange).not.toHaveBeenCalled()

      const valid = await fetch(`${callback}?code=real-code&state=${state}`)
      expect(valid.status).toBe(200)
      await expect(authPromise).resolves.toMatchObject({
        tokens: { accessToken: 'valid-access' },
        user: { sub: '123' },
      })
      expect(exchange).toHaveBeenCalledOnce()
      expect(exchange.mock.calls[0]?.[0]).toBe('real-code')
    } finally {
      oauth.cancelAuth()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('terminates login for a real provider denial carrying the matching state', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-denial-'))
    const port = await freeLoopbackPort()
    const { oauth, opened } = setupLogin(dir, port)
    try {
      const authPromise = oauth.startBrowserAuth()
      const state = new URL(await opened).searchParams.get('state')
      // Attach the rejection observer before the real HTTP callback fires.
      const denied = expect(authPromise).rejects.toThrow('Roblox authorization denied: access_denied')
      const response = await fetch(`http://127.0.0.1:${port}/oauth/roblox/callback?error=access_denied&state=${state}`)
      expect(response.status).toBe(400)
      await denied
    } finally {
      oauth.cancelAuth()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
