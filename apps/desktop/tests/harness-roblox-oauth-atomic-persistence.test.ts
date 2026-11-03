import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RobloxOAuthManager } from '../electron/roblox/oauth'

const secureStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from('vault:' + value, 'utf8'),
  decryptString: (value: Buffer) => {
    const text = value.toString('utf8')
    if (!text.startsWith('vault:')) throw new Error('Invalid test vault value')
    return text.slice(6)
  },
}

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-atomic-'))
  const file = join(dir, 'roblox-auth.bin')
  writeFileSync(file, secureStorage.encryptString(JSON.stringify({
    tokens: {
      accessToken: 'original-access',
      refreshToken: 'original-refresh',
      expiresAt: Date.now() + 3600_000,
      tokenType: 'Bearer',
      scope: 'openid profile',
    },
    userInfo: { sub: '123', name: 'Existing creator' },
    universeId: '12345',
    apiKey: null,
  })))
  const manager = new RobloxOAuthManager({ storageDir: dir, secureStorage })
  return { dir, file, manager }
}

describe('Roblox encrypted credential atomic persistence', () => {
  it('preserves the prior encrypted session and in-memory key if the staging write fails', () => {
    const f = fixture()
    const stagingPath = `${f.file}.${process.pid}.tmp`
    try {
      const before = readFileSync(f.file)
      // A deterministic EEXIST failure: exclusive staging cannot replace a
      // pre-existing directory. Direct writes to roblox-auth.bin would wrongly
      // succeed, so this test detects a regression to non-atomic persistence.
      mkdirSync(stagingPath)
      expect(() => f.manager.setManualApiKey('new-secret')).toThrow()
      expect(f.manager.getManualApiKey()).toBeNull()
      expect(readFileSync(f.file)).toEqual(before)
      expect(new RobloxOAuthManager({
        storageDir: f.dir, secureStorage,
      }).getStatus()).toMatchObject({ authenticated: true, user: { sub: '123' } })

      rmSync(stagingPath, { recursive: true })
      f.manager.setManualApiKey('new-secret')
      const saved = JSON.parse(secureStorage.decryptString(readFileSync(f.file)))
      expect(saved.tokens.refreshToken).toBe('original-refresh')
      expect(saved.apiKey).toBe('new-secret')
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })

  it('replaces encrypted credentials without leaving a staging file on successful saves', () => {
    const f = fixture()
    try {
      f.manager.setActiveUniverseId('67890')
      expect(existsSync(`${f.file}.${process.pid}.tmp`)).toBe(false)
      const ciphertext = readFileSync(f.file)
      expect(ciphertext.toString('utf8').startsWith('vault:')).toBe(true)
      const restored = new RobloxOAuthManager({ storageDir: f.dir, secureStorage })
      expect(restored.getActiveUniverseId()).toBe('67890')
      expect(restored.getStatus()).toMatchObject({
        authenticated: true, authMethod: 'oauth', user: { sub: '123' },
      })
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  })
})
