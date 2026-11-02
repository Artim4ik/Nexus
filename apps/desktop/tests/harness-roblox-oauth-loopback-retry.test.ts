import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { RobloxOAuthManager } from '../electron/roblox/oauth'

describe('Roblox OAuth loopback bind failure recovery', () => {
  it('does not create an orphaned login when the real callback port is busy, and can retry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-busy-port-'))
    const blocker = createServer((_request, response) => response.end('occupied'))
    let blockerClosed = false
    const openExternal = vi.fn(async (_url: string): Promise<void> => {
      throw new Error('intentional browser launch rejection')
    })
    let oauth: RobloxOAuthManager | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        blocker.once('error', reject)
        blocker.listen(0, '127.0.0.1', resolve)
      })
      const port = (blocker.address() as AddressInfo).port
      oauth = new RobloxOAuthManager({
        clientId: '1426425950119854746',
        storageDir: dir,
        redirectPort: port,
        openExternal,
      })

      // Exercise an actual OS-level TCP listener collision, not a mocked method.
      await expect(oauth.startBrowserAuth()).rejects.toMatchObject({ code: 'EADDRINUSE' })
      expect(openExternal).not.toHaveBeenCalled()
      expect((oauth as unknown as { pendingAuth: unknown }).pendingAuth).toBeNull()

      await new Promise<void>(resolve => blocker.close(() => resolve()))
      blockerClosed = true
      // The same manager must now be able to bind the port and attempt browser
      // login. Browser failure is intentional so no external OAuth call occurs.
      await expect(oauth.startBrowserAuth()).rejects.toThrow('intentional browser launch rejection')
      expect(openExternal).toHaveBeenCalledOnce()
      expect((oauth as unknown as { pendingAuth: unknown }).pendingAuth).toBeNull()
    } finally {
      oauth?.cancelAuth()
      if (!blockerClosed) await new Promise<void>(resolve => blocker.close(() => resolve()))
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
