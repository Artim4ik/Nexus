/**
 * E2E: real built app. Add a folder through the Connected Folders UI (native
 * picker stubbed in the main process), wait for indexing, search, open source,
 * check the internal NEXUS MCP client is ready, restart and verify persistence.
 * Requires `npx electron-vite build` first.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright-core'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// page.evaluate callbacks run in the renderer, where the preload exposes window.nexus
declare const window: { nexus: import('../shared/ipc').NexusApi }

const OUT = join(__dirname, '..', 'out', 'main', 'index.js')
const d = existsSync(OUT) ? describe : describe.skip

let tmp: string
let project: string
let userData: string

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({ args: [join(__dirname, '..'), `--user-data-dir=${userData}`] })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await app.evaluate(({ dialog }, dir) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [dir] })) as typeof dialog.showOpenDialog
  }, project)
  return { app, page }
}

async function openFolders(page: Page) {
  await page.getByRole('button', { name: 'Connected Folders' }).first().click({ timeout: 15_000 })
}

d('Connected Folders in the real app', () => {
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'nexus-app-knowledge-'))
    project = join(tmp, 'game')
    userData = join(tmp, 'userData')
    mkdirSync(join(project, 'src'), { recursive: true })
    writeFileSync(join(project, 'src', 'funnel.ts'), 'export function computeFunnelDropoff(steps: number[]): number {\n  return steps[0] - steps[steps.length - 1]\n}\n')
    writeFileSync(join(project, '.env'), 'TOKEN=never-indexed\n')
  })
  afterAll(() => rmSync(tmp, { recursive: true, force: true }))

  it('adds a folder via UI, indexes, searches, opens source and has MCP ready', async () => {
    const { app, page } = await launch()
    try {
      expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(userData)
      await openFolders(page)
      await page.getByRole('button', { name: 'Add folder…' }).click()
      await page.getByText(/1 files · last indexed/).waitFor({ timeout: 20_000 })

      await page.getByPlaceholder(/Symbol, keyword or phrase/).fill('computeFunnelDropoff')
      await page.getByRole('button', { name: 'Search', exact: true }).click()
      await page.getByText('src/funnel.ts:1').first().click()
      await page.locator('pre').getByText('return steps[0] - steps[steps.length - 1]').waitFor({ timeout: 10_000 })

      await page.getByText('nexus_search_knowledge', { exact: false }).first().waitFor({ timeout: 20_000 })
      const health = await page.evaluate(() => window.nexus.knowledge.mcpHealth())
      expect(health.state).toBe('ready')
      expect(health.tools).toContain('nexus_read_source')

      expect(await page.evaluate(() => window.nexus.knowledge.search('never-indexed'))).toEqual([])
    } finally {
      await app.close()
    }
  }, 90_000)

  it('restores folders and index after restart', async () => {
    const { app, page } = await launch()
    try {
      await openFolders(page)
      await page.getByText(/1 files · last indexed/).waitFor({ timeout: 20_000 })
      const hits = await page.evaluate(() => window.nexus.knowledge.search('computeFunnelDropoff'))
      expect(hits[0]).toMatchObject({ type: 'symbol', path: 'src/funnel.ts' })
    } finally {
      await app.close()
    }
  }, 90_000)
})
