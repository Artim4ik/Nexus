/**
 * E2E: launch the real built app (electron-vite output), drive the UI like a
 * user, and assert the core journey works without page errors.
 *
 * Requires `npx electron-vite build` first (out/ present).
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const OUT_EXISTS = existsSync(join(__dirname, '..', 'out', 'main', 'index.js'))
const d = OUT_EXISTS ? describe : describe.skip

let app: ElectronApplication
let page: Page
const errors: string[] = []
const profile = mkdtempSync(join(tmpdir(), 'nexus-app-smoke-'))

async function visible(locator: import('playwright-core').Locator, timeout = 10_000): Promise<void> {
  await locator.first().waitFor({ state: 'visible', timeout })
}

d('NEXUS app e2e', () => {
  beforeAll(async () => {
    app = await electron.launch({ args: [join(__dirname, '..')], env: { ...process.env, NEXUS_USER_DATA: profile } })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.waitForTimeout(1500)
  }, 60_000)

  afterAll(async () => {
    await app.close()
    rmSync(profile, { recursive: true, force: true })
  })

  it('boots into the dashboard with KPI cards', async () => {
    await visible(page.getByRole('heading', { name: 'Your workspace.' }), 15_000)
    await visible(page.getByText('Work in progress'))
  })

  it('command palette opens via Ctrl+K and navigates', async () => {
    await page.keyboard.press('Control+k')
    await visible(page.getByPlaceholder('Search views…'))
    await page.keyboard.type('visual')
    await page.keyboard.press('Enter')
    await visible(page.getByText('Dependency graph'), 5000)
  })

  it('sidebar navigates through all main sections', async () => {
    for (const label of ['AI Command Center', 'Projects', 'Roblox LiveOps', 'UI Generator', 'Video Studio', 'Second Brain', 'Team Workspace', 'Integrations', 'Settings']) {
      await page
        .getByRole('button', { name: label, exact: false })
        .first()
        .click({ timeout: 10_000 })
      await page.waitForTimeout(200)
    }
    await visible(page.getByText('Settings store'), 5000)
  })

  it('Second Brain: create a doc, type markdown, wikilink appears', async () => {
    await page.getByRole('button', { name: 'Second Brain', exact: false }).first().click()
    await visible(page.getByRole('button', { name: '+ Doc' }))
    await page.getByRole('button', { name: '+ Doc' }).click()
    await page.waitForTimeout(700)
    const textarea = page.locator('textarea').first()
    await textarea.waitFor({ state: 'visible', timeout: 5000 })
    await textarea.fill('# Разбор туториала\nсмотри [[Funnel Notes]]')
    await visible(page.getByText('[[Funnel Notes]]'), 5000)
  })

  it('Integrations discovers real installed agents', async () => {
    await page.getByRole('button', { name: 'Integrations', exact: false }).first().click()
    await visible(page.getByText('Claude Code').first(), 25_000)
    await visible(page.getByText('OpenAI Codex CLI').first())
  })

  it('no page errors across the whole session', () => {
    expect(errors).toEqual([])
  })
}, 180_000)
