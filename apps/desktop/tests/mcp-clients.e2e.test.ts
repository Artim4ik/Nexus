/**
 * Phase 2 acceptance against REAL CLIs and the BUILT bundled MCP entry
 * (electron --run-as-node out/main/nexus-mcp.js):
 *  - register/unregister NEXUS in Claude Code + Codex via their own `mcp add`,
 *    in isolated config homes, preserving an unrelated pre-existing server;
 *  - (NEXUS_E2E_AGENTS=1) two independent headless Claude Code conversations,
 *    attached exactly the way the orchestrator attaches them, search source and
 *    recall knowledge saved by the other. Costs model usage, hence opt-in.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KnowledgeStore } from '../electron/knowledge/store'
import { FolderIndexer } from '../electron/knowledge/indexer'
import { clientStatus, registerClient, unregisterClient } from '../electron/main/mcp-clients'

const ENTRY = join(__dirname, '..', 'out', 'main', 'nexus-mcp.js')
const ELECTRON = createRequire(__filename)('electron') as unknown as string
const has = (cmd: string) => spawnSync(cmd, ['--version'], { shell: true }).status === 0

let tmp: string
let dbPath: string
const launch = () => ({ command: ELECTRON, args: [ENTRY], env: { ELECTRON_RUN_AS_NODE: '1', NEXUS_KNOWLEDGE_DB: dbPath, NEXUS_WORKSPACE_ID: 'ws-e2e' } })

beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'nexus-clients-'))
  dbPath = join(tmp, 'knowledge.db')
  const project = join(tmp, 'game')
  mkdirSync(join(project, 'src'), { recursive: true })
  writeFileSync(join(project, 'src', 'Shop.luau'), 'local Shop = {}\nfunction Shop.grantStarterPack(player)\n  -- gives 100 coins on first join\nend\nreturn Shop\n')
  const store = new KnowledgeStore(dbPath)
  await new FolderIndexer(store).scan(store.addFolder('ws-e2e', project))
  store.close()
})
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

describe.skipIf(!existsSync(ENTRY))('external MCP client setup', () => {
  it.skipIf(!has('claude'))('Claude Code: register keeps other servers, get reports it, remove cleans up', async () => {
    const home = join(tmp, 'claude-home')
    mkdirSync(home)
    process.env.CLAUDE_CONFIG_DIR = home
    try {
      execFileSync('claude', ['mcp', 'add', '--scope', 'user', 'unrelated', '--', 'node', '-e', '0'], { shell: true })
      const s = await registerClient('claude-code', launch())
      expect(s.registered).toBe(true)
      const cfg = readFileSync(join(home, '.claude.json'), 'utf8')
      expect(cfg).toContain('"unrelated"')
      expect(cfg).toContain('"nexus"')
      expect(s.detail).toMatch(/Connected/i) // claude mcp get runs a real health check against our server
      const after = await unregisterClient('claude-code')
      expect(after.registered).toBe(false)
      expect(readFileSync(join(home, '.claude.json'), 'utf8')).toContain('"unrelated"')
    } finally {
      delete process.env.CLAUDE_CONFIG_DIR
    }
  }, 180_000)

  it.skipIf(!has('codex'))('Codex: register keeps other servers, remove cleans up', async () => {
    const home = join(tmp, 'codex-home')
    mkdirSync(home)
    writeFileSync(join(home, 'config.toml'), '[mcp_servers.unrelated]\ncommand = "node"\nargs = ["-e", "0"]\n')
    process.env.CODEX_HOME = home
    try {
      expect((await registerClient('codex', launch())).registered).toBe(true)
      const cfg = readFileSync(join(home, 'config.toml'), 'utf8')
      expect(cfg).toContain('[mcp_servers.unrelated]')
      expect(cfg).toContain('[mcp_servers.nexus]')
      expect((await unregisterClient('codex')).registered).toBe(false)
      expect(readFileSync(join(home, 'config.toml'), 'utf8')).toContain('[mcp_servers.unrelated]')
      expect((await clientStatus('codex')).installed).toBe(true)
    } finally {
      delete process.env.CODEX_HOME
    }
  }, 120_000)

  it.runIf(process.env.NEXUS_E2E_AGENTS === '1' && has('claude'))('two independent agent conversations share knowledge through NEXUS MCP', () => {
    const cfg = join(tmp, 'nexus-mcp.claude.json')
    writeFileSync(cfg, JSON.stringify({ mcpServers: { nexus: { type: 'stdio', ...launch() } } }))
    const ask = (prompt: string) => execFileSync('claude', ['-p', JSON.stringify(prompt), '--mcp-config', cfg, '--strict-mcp-config', '--allowedTools', 'mcp__nexus', '--max-turns', '10'], { shell: true, encoding: 'utf8', timeout: 240_000, stdio: ['ignore', 'pipe', 'pipe'] })
    const a = ask('Using the nexus MCP tools only: find the function that grants the starter pack, read it, and save a knowledge entry titled "Starter pack grant" that cites the file. Reply with the path.')
    expect(a).toMatch(/src\/Shop\.luau/)
    const b = ask('Using the nexus MCP tools only: search saved knowledge for "Starter pack grant" and reply with the cited file path, exactly.')
    expect(b).toMatch(/src\/Shop\.luau/)
    const store = new KnowledgeStore(dbPath)
    expect(store.recentKnowledge('ws-e2e').some((k) => k.title === 'Starter pack grant' && k.verified === 0)).toBe(true)
    store.close()
  }, 600_000)
})
