import { describe, it, expect } from 'vitest'
import { existsSync, statSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { en } from '../src/i18n/locales/en.js'
import { ru } from '../src/i18n/locales/ru.js'
import { getUpdateStatus, checkForUpdates } from '../electron/main/updater.js'

describe('STEP 6: Product & Distribution', () => {
  const buildDir = join(__dirname, '../build')

  describe('1. Professional App Icons', () => {
    it('verifies 512x512 PNG, ICO, and ICNS assets exist and have valid sizes', () => {
      const pngPath = join(buildDir, 'icon.png')
      const icoPath = join(buildDir, 'icon.ico')
      const icnsPath = join(buildDir, 'icon.icns')
      const plistPath = join(buildDir, 'entitlements.mac.plist')

      expect(existsSync(pngPath)).toBe(true)
      expect(existsSync(icoPath)).toBe(true)
      expect(existsSync(icnsPath)).toBe(true)
      expect(existsSync(plistPath)).toBe(true)

      const pngStat = statSync(pngPath)
      const icoStat = statSync(icoPath)
      const icnsStat = statSync(icnsPath)

      expect(pngStat.size).toBeGreaterThan(10_000)
      expect(icoStat.size).toBeGreaterThan(10_000)
      expect(icnsStat.size).toBeGreaterThan(100_000)

      // Verify ICO header (reserved 0, type 1)
      const icoBuf = readFileSync(icoPath)
      expect(icoBuf.readUInt16LE(0)).toBe(0)
      expect(icoBuf.readUInt16LE(2)).toBe(1)
      expect(icoBuf.readUInt16LE(4)).toBeGreaterThan(0) // multi-resolution icon frames

      // Verify entitlements.mac.plist contents
      const plistContent = readFileSync(plistPath, 'utf8')
      expect(plistContent).toContain('com.apple.security.cs.allow-jit')
      expect(plistContent).toContain('com.apple.security.device.audio-input')
    })

    it('verifies Linux icon set has all required resolutions', () => {
      const linuxSizes = [16, 32, 48, 64, 128, 256, 512]
      for (const s of linuxSizes) {
        const p = join(buildDir, 'icons', `${s}x${s}.png`)
        expect(existsSync(p)).toBe(true)
        expect(statSync(p).size).toBeGreaterThan(100)
      }
    })
  })

  describe('2. Unified i18n Parity (RU / EN)', () => {
    function getKeys(obj: Record<string, any>, prefix = ''): string[] {
      let keys: string[] = []
      for (const [k, v] of Object.entries(obj)) {
        const full = prefix ? `${prefix}.${k}` : k
        if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
          keys = keys.concat(getKeys(v, full))
        } else {
          keys.push(full)
        }
      }
      return keys.sort()
    }

    it('guarantees 100% key parity between English and Russian dictionaries', () => {
      const enKeys = getKeys(en)
      const ruKeys = getKeys(ru)

      expect(enKeys).toEqual(ruKeys)
      expect(enKeys.length).toBeGreaterThan(30)

      // Ensure no empty strings in translations
      for (const key of enKeys) {
        const enVal = key.split('.').reduce((acc, part) => acc[part], en as any)
        const ruVal = key.split('.').reduce((acc, part) => acc[part], ru as any)
        expect(typeof enVal).toBe('string')
        expect(typeof ruVal).toBe('string')
        expect(enVal.length).toBeGreaterThan(0)
        expect(ruVal.length).toBeGreaterThan(0)
      }
    })

    it('covers all critical sections and onboarding text', () => {
      expect(en.nav.dashboard).toBe('Dashboard')
      expect(ru.nav.dashboard).toBe('Панель управления')
      expect(en.onboarding.step1Title).toContain('Multiplayer Hub')
      expect(ru.onboarding.step1Title).toContain('Hub')
      expect(en.updater.available).toContain('available')
      expect(ru.updater.available).toContain('Доступна')
    })
  })

  describe('3. Auto-Updater Contract', () => {
    it('returns initial idle status and handles check gracefully', async () => {
      const initial = getUpdateStatus()
      expect(initial).toBeDefined()
      expect(initial.state).toBe('idle')

      // In unpackaged test mode, check reports dev mode cleanly without crashing
      const checked = await checkForUpdates()
      expect(checked).toBeDefined()
      expect(['not-available', 'idle', 'error']).toContain(checked.state)
    })
  })
})
