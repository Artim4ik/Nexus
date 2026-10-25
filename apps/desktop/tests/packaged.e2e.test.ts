/**
 * Packaged-build checks (run after `electron-builder --win`): the shipped
 * NEXUS.exe launches, its internal NEXUS MCP client comes up from inside
 * app.asar, knowledge persists across restarts, and the bundled MCP server is
 * usable by an external client with NO Node install (NEXUS.exe in node mode).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { _electron as electron } from 'playwright-core'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

declare const window: { nexus: import('../shared/ipc').NexusApi }

// NEXUS_PACKAGED_DIR points at an installed copy (e.g. after a silent NSIS install); default: the unpacked build
const DIR = process.env.NEXUS_PACKAGED_DIR ?? join(__dirname, '..', 'release', 'win-unpacked')
const EXE = join(DIR, 'NEXUS.exe')
const ENTRY = join(DIR, 'resources', 'app.asar', 'out', 'main', 'nexus-mcp.js')
const VENV = process.env.NEXUS_GRAPHIFY_VENV ?? join(process.env.LOCALAPPDATA ?? '', 'NEXUS-dev', 'graphify-venv')
let tmp: string

describe.skipIf(!existsSync(EXE))('packaged NEXUS.exe', () => {
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'nexus-packaged-'))
    mkdirSync(join(tmp, 'game', 'src'), { recursive: true })
    writeFileSync(join(tmp, 'game', 'src', 'Quest.luau'), 'local Quest = {}\nfunction Quest.completeDailyQuest(player)\nend\nreturn Quest\n')
  })
  afterAll(async () => {
    for (let i = 0; i < 40; i++) { try { rmSync(tmp, { recursive: true, force: true }); return } catch { await new Promise((r) => setTimeout(r, 500)) } }
  }, 30_000)

  it('launches, indexes a folder, internal MCP client is ready, and knowledge survives restart', async () => {
    const launch = () => electron.launch({ executablePath: EXE, args: [`--user-data-dir=${join(tmp, 'ud')}`], env: { ...process.env, NEXUS_USER_DATA: join(tmp, 'ud'), NEXUS_GRAPHIFY_VENV: VENV } as Record<string, string> })
    let app = await launch()
    let page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate((root) => window.nexus.knowledge.addFolder(root), join(tmp, 'game'))
    const t0 = Date.now()
    while ((await page.evaluate(() => window.nexus.knowledge.search('completeDailyQuest'))).length === 0) {
      if (Date.now() - t0 > 20_000) throw new Error('not indexed')
      await page.waitForTimeout(250)
    }
    let health = await page.evaluate(() => window.nexus.knowledge.mcpHealth())
    for (let i = 0; health.state !== 'ready' && i < 40; i++) { await page.waitForTimeout(250); health = await page.evaluate(() => window.nexus.knowledge.mcpHealth()) }
    expect(health).toMatchObject({ state: 'ready', error: null })
    expect(health.launch!.args[0]).toContain('app.asar')
    const gfy = await page.evaluate(() => window.nexus.knowledge.graphify.status())
    expect(gfy.installed).toBe(existsSync(join(VENV, 'Scripts', 'python.exe')))
    if (gfy.installed) expect(gfy).toMatchObject({ version: '0.9.95', mcp: true })
    await app.close()

    app = await launch()
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    expect((await page.evaluate(() => window.nexus.knowledge.search('completeDailyQuest')))[0]).toMatchObject({ type: 'symbol', path: 'src/Quest.luau' })
    await app.close()
  }, 120_000)

  it('bundled MCP server runs from NEXUS.exe in node mode for external clients', async () => {
    const client = new Client({ name: 'external', version: '0' })
    await client.connect(new StdioClientTransport({
      command: EXE,
      args: [ENTRY],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NEXUS_KNOWLEDGE_DB: join(tmp, 'ud', 'knowledge.db'), NEXUS_WORKSPACE_ID: 'local' } as Record<string, string>,
      stderr: 'pipe',
    }))
    try {
      const res = (await client.callTool({ name: 'nexus_search_knowledge', arguments: { query: 'completeDailyQuest' } })) as unknown as { structuredContent: { hits: Array<{ path: string }> } }
      expect(res.structuredContent.hits[0]!.path).toBe('src/Quest.luau')
      expect((await client.listPrompts()).prompts.length).toBe(4)
    } finally {
      await client.close()
    }
  }, 60_000)
})
