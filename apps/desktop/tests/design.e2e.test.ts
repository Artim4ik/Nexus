/** Real Electron checks for the flat workspace and keyboard navigation. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const profile = mkdtempSync(join(tmpdir(), 'nexus-design-'))
let app: ElectronApplication
let page: Page
const errors: string[] = []
const labels = ['Dashboard', 'AI Command Center', 'Projects', 'Connected Folders', 'Roblox LiveOps', 'Visual Brain', 'UI Generator', 'Video Studio', 'Second Brain', 'Team Workspace', 'Integrations', 'Settings']
const navigate = async (label: string) => {
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: label, exact: true }).click()
  await page.getByRole('heading', { level: 1, name: label === 'Dashboard' ? 'Your workspace.' : label, exact: true }).waitFor()
}

describe('flat workspace design', () => {
  beforeAll(async () => {
    app = await electron.launch({ args: [join(__dirname, '..')], env: { ...process.env, NEXUS_USER_DATA: profile } })
    page = await app.firstWindow()
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.getByRole('heading', { name: 'Your workspace.' }).waitFor()
  })
  afterAll(async () => { await app?.close(); rmSync(profile, { recursive: true, force: true }) })

  it('opens every view and identifies the current destination', async () => {
    for (const label of labels) {
      await navigate(label)
      expect(await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('button', { name: label, exact: true }).getAttribute('aria-current')).toBe('page')
    }
  })

  it('search supports arrows, Enter, Escape and focus restoration', async () => {
    const trigger = page.getByRole('button', { name: 'Search views', exact: true })
    await trigger.click()
    const input = page.getByRole('combobox', { name: 'Search views' })
    await input.fill('brain')
    await input.press('ArrowDown')
    await input.press('Enter')
    await page.getByRole('heading', { level: 1, name: 'Second Brain' }).waitFor()
    await trigger.click()
    await input.fill('does not exist')
    await page.getByText('No views found.').waitFor()
    await input.press('Escape')
    expect(await page.locator('dialog').isVisible()).toBe(false)
    expect(await trigger.evaluate((el) => el === (globalThis as any).document.activeElement)).toBe(true)
  })

  it('keeps theme selection after reload and uses flat component surfaces', async () => {
    await page.getByRole('button', { name: 'Switch to dark theme' }).click()
    expect(await page.locator('html').getAttribute('data-theme')).toBe('dark')
    await page.reload()
    await page.getByRole('heading', { name: 'Your workspace.' }).waitFor()
    expect(await page.locator('html').getAttribute('data-theme')).toBe('dark')
    await page.getByRole('button', { name: 'Switch to light theme' }).click()
    const surfaces = await page.locator('.panel, .button, .nav-item, .work-summary, .workspace-totals, input, textarea, select').evaluateAll((els) => els.map((el) => {
      const css = (globalThis as any).getComputedStyle(el)
      return { shadow: css.boxShadow, image: css.backgroundImage, filter: css.backdropFilter, border: [css.borderTopWidth, css.borderRightWidth, css.borderBottomWidth, css.borderLeftWidth] }
    }))
    expect(surfaces.length).toBeGreaterThan(10)
    for (const style of surfaces) { expect(style.shadow).toBe('none'); expect(style.image).toBe('none'); expect(style.filter).toBe('none'); expect(style.border).toEqual(['0px', '0px', '0px', '0px']) }
  })

  it('preserves local project creation and dashboard totals', async () => {
    await app.evaluate(({ dialog }, directory) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] })
    }, profile)
    await navigate('Projects')
    await page.getByPlaceholder('My Roblox Game').fill('Design verification')
    await page.getByRole('button', { name: 'Choose folder…' }).click()
    await page.getByText('Design verification', { exact: true }).waitFor()
    await navigate('Dashboard')
    await page.locator('.dashboard-overview[aria-busy="false"]').waitFor()
    expect(await page.locator('.workspace-totals > button').last().innerText()).toContain('1')
    await page.locator('.project-shortlist').getByText('Design verification').waitFor()
  })

  it('reflows each view at narrow widths without workspace overflow', async () => {
    for (const width of [320, 390, 768, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      for (const label of labels) {
        await navigate(label)
        const dimensions = await page.locator('.workspace-content').evaluate((el) => ({ available: el.clientWidth, content: el.scrollWidth }))
        expect(dimensions.content, `${label} at ${width}px`).toBeLessThanOrEqual(dimensions.available + 1)
      }
    }
  })

  it('does not emit renderer errors', () => { expect(errors).toEqual([]) })
})
