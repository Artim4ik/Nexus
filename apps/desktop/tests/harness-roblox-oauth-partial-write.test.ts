import { describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RobloxOAuthManager } from '../electron/roblox/oauth'

const fault = vi.hoisted(() => ({ partialWrite: false }))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      const target = args[0]
      const isStagingPath = typeof target === 'string' && target.endsWith('.tmp')
      if (fault.partialWrite && (typeof target === 'number' || isStagingPath)) {
        // Simulate ENOSPC *after* creating a real, partially written staging
        // file. The old writeFileSync(path) implementation leaked that file,
        // permanently blocking the next save with EEXIST.
        if (typeof target === 'number') {
          actual.writeSync(target, Buffer.from('partial'))
        } else {
          actual.writeFileSync(target, Buffer.from('partial'), { mode: 0o600, flag: 'wx' })
        }
        throw new Error('simulated ENOSPC after partial write')
      }
      return actual.writeFileSync(...args)
    },
  }
})

const vault = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from('vault:' + value, 'utf8'),
  decryptString: (value: Buffer) => value.toString('utf8').slice(6),
}

describe('Roblox OAuth partial staging write recovery', () => {
  it('removes an owned partial staging file, preserves credentials, and permits retry', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-oauth-partial-write-'))
    const file = join(dir, 'roblox-auth.bin')
    const staging = `${file}.${process.pid}.tmp`
    try {
      writeFileSync(file, vault.encryptString(JSON.stringify({
        tokens: {
          accessToken: 'original-access',
          refreshToken: 'original-refresh',
          expiresAt: Date.now() + 3600_000,
          tokenType: 'Bearer',
          scope: 'openid profile',
        },
        userInfo: { sub: '123', name: 'Creator' },
        universeId: '12345',
        apiKey: null,
      })))
      const manager = new RobloxOAuthManager({ storageDir: dir, secureStorage: vault })
      const before = readFileSync(file)

      fault.partialWrite = true
      expect(() => manager.setManualApiKey('retryable-api-key'))
        .toThrow('simulated ENOSPC after partial write')
      fault.partialWrite = false

      expect(manager.getManualApiKey()).toBeNull()
      expect(readFileSync(file)).toEqual(before)
      expect(existsSync(staging)).toBe(false)

      manager.setManualApiKey('retryable-api-key')
      const saved = JSON.parse(vault.decryptString(readFileSync(file)))
      expect(saved.apiKey).toBe('retryable-api-key')
      expect(saved.tokens.refreshToken).toBe('original-refresh')
      expect(existsSync(staging)).toBe(false)
    } finally {
      fault.partialWrite = false
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
