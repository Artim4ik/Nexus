import { describe, expect, it } from 'vitest'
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
})
