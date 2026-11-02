import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RobloxOAuthManager } from '../electron/roblox/oauth'

const mainSource = readFileSync(new URL('../electron/main/index.ts', import.meta.url), 'utf8')
const setupSource = readFileSync(new URL('../src/views/AnalyticsSetup.tsx', import.meta.url), 'utf8')

describe('Roblox Open Cloud API key credential isolation', () => {
  it('does not allow a desktop key to fall back to plaintext when OS encryption is unavailable', () => {
    const dir=mkdtempSync(join(tmpdir(),'nexus-roblox-key-'))
    try {
      const vault={
        isEncryptionAvailable:()=>false,
        encryptString:(value:string)=>Buffer.from(value),
        decryptString:(value:Buffer)=>value.toString('utf8'),
      }
      const manager=new RobloxOAuthManager({storageDir:dir,secureStorage:vault})
      expect(()=>manager.setManualApiKey('dummy-test-key-not-real')).toThrow('OS encrypted credential storage is unavailable')
      expect(manager.getManualApiKey()).toBeNull()
      expect(existsSync(join(dir,'roblox-auth.bin'))).toBe(false)
    } finally {rmSync(dir,{recursive:true,force:true})}
  })
  it('does not delete unreadable ciphertext when the OS vault becomes unavailable', () => {
    const dir=mkdtempSync(join(tmpdir(),'nexus-roblox-existing-vault-'))
    try {
      const file=join(dir,'roblox-auth.bin')
      const original=Buffer.from('dummy-ciphertext-test-only')
      writeFileSync(file,original)
      new RobloxOAuthManager({storageDir:dir,secureStorage:{
        isEncryptionAvailable:()=>false,
        encryptString:(value:string)=>Buffer.from(value),
        decryptString:(value:Buffer)=>value.toString('utf8'),
      }})
      expect(readFileSync(file)).toEqual(original)
    } finally {rmSync(dir,{recursive:true,force:true})}
  })
  it('removes legacy plaintext SQLite key storage and never reads key into UI', () => {
    expect(mainSource).toContain("dbBundle.db.delete(schema.settings).where(eq(schema.settings.key, 'analytics.openCloudKey'))")
    expect(mainSource).toContain("dbBundle.raw.prepare('DELETE FROM settings WHERE key = ?').run('analytics.openCloudKey')")
    expect(mainSource).toContain('safeStorage.isEncryptionAvailable()')
    expect(mainSource).not.toContain(".values({ key: 'analytics.openCloudKey'")
    expect(mainSource).toContain("if (key === 'analytics.openCloudKey') return null")
    expect(mainSource).toContain("if (key === 'analytics.openCloudKey') throw Error(")
    expect(mainSource).toContain(".filter(r => r.key !== 'analytics.openCloudKey')")
    expect(setupSource).not.toContain("settings.get('analytics.openCloudKey')")
    expect(setupSource).not.toContain("settings.set('analytics.openCloudKey'")
    expect(setupSource).toContain('setOpenCloudKey(')
    expect(setupSource).toContain('saved securely')
  })
})
