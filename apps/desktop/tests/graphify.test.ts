/**
 * Graphify integration against the REAL managed runtime (graphifyy in an
 * isolated venv). Set NEXUS_GRAPHIFY_VENV to the venv dir; skipped if absent.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { analyzeProject } from '@nexus/luau-analyzer'
import { KnowledgeStore } from '../electron/knowledge/store'
import { FolderIndexer } from '../electron/knowledge/indexer'
import { GraphifyRuntime, readGraph } from '../electron/graphify/runtime'
import { buildFolderGraph } from '../electron/graphify/folder-graph'
import { combinedView } from '../electron/graphify/adapter'
import { createNexusMcpServer } from '../electron/mcp/nexus-server'

const VENV = process.env.NEXUS_GRAPHIFY_VENV ?? join(process.env.LOCALAPPDATA ?? '', 'NEXUS-dev', 'graphify-venv')
const runtime = new GraphifyRuntime(VENV)
const WS = 'ws-graph'

let tmp: string
let store: KnowledgeStore
let graphs: string

const LUAU = `--!strict
--[[ block comment: function NotReal() end ]]
local Types = require(script.Parent.Types)
export type Step<T> = { id: string, payload: T }
local Tutorial = {}
local function clamp<T>(value: number, lo: number, hi: number): number
	return if value < lo then lo elseif value > hi then hi else value
end
function Tutorial.startTraining(player: Player, step: Step<string>): boolean
	print(\`training {player.Name} at {step.id}\`)
	return Tutorial.finish(player, clamp(0.5, 0, 1))
end
function Tutorial.finish(player: Player, pct: number): boolean
	Types.log(if pct >= 1 then "done" else \`partial {pct}\`)
	return pct >= 1
end
return Tutorial
`

function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string) => readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = join(d, e.name)
    if (e.isDirectory()) walk(p)
    else out[relative(dir, p)] = createHash('sha256').update(readFileSync(p)).digest('hex') + statSync(p).mtimeMs
  })
  walk(dir)
  return out
}

async function connectFolder(root: string) {
  const folder = store.addFolder(WS, root)
  await new FolderIndexer(store).scan(folder)
  return store.getFolder(WS, folder.id)!
}

describe.skipIf(!existsSync(runtime.python))('Graphify (managed runtime)', () => {
  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'nexus-graphify-'))
    graphs = join(tmp, 'graphs')
    store = new KnowledgeStore(join(tmp, 'knowledge.db'))
  })
  afterAll(() => { store.close(); rmSync(tmp, { recursive: true, force: true }) })

  it('detects the pinned runtime with the MCP extra', async () => {
    const info = await runtime.detect()
    expect(info).toMatchObject({ installed: true, version: '0.9.95', mcp: true })
  })

  it('Luau: builds without touching sources, flags partial extraction and records gaps vs NEXUS symbols', async () => {
    const root = join(tmp, 'luau', 'src', 'shared')
    mkdirSync(root, { recursive: true })
    writeFileSync(join(root, 'Tutorial.luau'), LUAU)
    writeFileSync(join(root, 'Types.luau'), 'local Types = {}\nfunction Types.log(msg: string): ()\n\tprint(msg)\nend\nreturn Types\n')
    // a file NEXUS skips as secret: Graphify still parses it, the served graph must not reveal it
    writeFileSync(join(root, 'Deploy.luau'), '-- -----BEGIN RSA PRIVATE KEY-----\nlocal Deploy = {}\nfunction Deploy.uploadWithKey()\nend\nreturn Deploy\n')
    const before = tree(join(tmp, 'luau'))
    const folder = await connectFolder(join(tmp, 'luau'))
    const row = await buildFolderGraph(store, runtime, folder, graphs, '0.9.95')
    expect(tree(join(tmp, 'luau'))).toEqual(before) // no graphify-out, no edits
    expect(readGraph(join(graphs, folder.id))!.nodes.some((n) => n.label.startsWith('Deploy.uploadWithKey'))).toBe(true)
    expect(readGraph(join(graphs, folder.id), 'graph.nexus.json')!.nodes.some((n) => n.source_file?.includes('Deploy'))).toBe(false)
    expect(row.status).toBe('partial')
    expect(JSON.parse(row.warnings).join('\n')).toMatch(/partially extracted|syntax error/i)
    const gaps = JSON.parse(row.gaps) as Array<{ name: string }>
    expect(gaps.map((g) => g.name)).toContain('clamp') // typed generic local function Graphify's Lua grammar misses

    // combined with the native analyzer: shared file nodes merge, unresolved require is surfaced as a conflict
    const native = analyzeProject([
      { filePath: 'src/shared/Tutorial.luau', source: LUAU, instancePath: 'src/shared/Tutorial', kind: 'module' },
      { filePath: 'src/shared/Types.luau', source: readFileSync(join(root, 'Types.luau'), 'utf8'), instancePath: 'src/shared/Types', kind: 'module' },
    ])
    const view = combinedView(native, readGraph(join(graphs, folder.id), 'graph.nexus.json')!)
    expect(view.nodes.some((n) => n.source === 'both')).toBe(true)
    expect(view.edges.some((e) => e.provenance === 'EXTRACTED')).toBe(true)
    expect(view.conflicts.join('\n')).toMatch(/unresolved/)
  }, 180_000)

  it('TypeScript: full graph, incremental change and deletion handling', async () => {
    const root = join(tmp, 'ts')
    cpSync(join(__dirname, '..', '..', '..', 'packages', 'luau-analyzer', 'src'), join(root, 'src'), { recursive: true })
    const folder = await connectFolder(root)
    const first = await buildFolderGraph(store, runtime, folder, graphs, '0.9.95')
    expect(first.status === 'ready' || first.status === 'partial').toBe(true)
    expect(first.nodes).toBeGreaterThan(50)

    writeFileSync(join(root, 'src', 'extra.ts'), 'import { analyzeProject } from "./index"\nexport function brandNewEntry() { return analyzeProject([]) }\n')
    const second = await buildFolderGraph(store, runtime, folder, graphs, '0.9.95')
    const g2 = readGraph(join(graphs, folder.id), 'graph.nexus.json')!
    expect(g2.nodes.some((n) => n.label.startsWith('brandNewEntry'))).toBe(true)
    expect(second.nodes).toBeGreaterThan(first.nodes)

    unlinkSync(join(root, 'src', 'extra.ts'))
    await buildFolderGraph(store, runtime, folder, graphs, '0.9.95')
    expect(readGraph(join(graphs, folder.id), 'graph.nexus.json')!.nodes.some((n) => n.label.startsWith('brandNewEntry'))).toBe(false)
  }, 300_000)

  it('NEXUS MCP serves graph evidence with provenance, freshness and gaps', async () => {
    const [a, b] = InMemoryTransport.createLinkedPair()
    const server = createNexusMcpServer({ store, workspaceId: WS, actor: 'test' })
    await server.connect(a)
    const client = new Client({ name: 't', version: '0' })
    await client.connect(b)
    const res = (await client.callTool({ name: 'nexus_get_dependency_graph', arguments: { query: 'startTraining' } })) as unknown as { structuredContent: { results: any[] } }
    const luau = res.structuredContent.results.find((r) => r.matches?.length)
    expect(luau.graph.status).toBe('partial')
    expect(luau.edges.some((e: any) => e.relation === 'calls' && e.to?.startsWith('Tutorial.finish') && e.confidence)).toBe(true)
    const gaps = (await client.callTool({ name: 'nexus_get_dependency_graph', arguments: { query: 'clamp' } })) as unknown as { structuredContent: { results: any[] } }
    expect(gaps.structuredContent.results.flatMap((r: any) => r.knownGaps ?? []).some((g: any) => g.name === 'clamp')).toBe(true)
    await client.close()
  })

  it("Graphify's own MCP server answers over stdio", async () => {
    const folder = store.listFolders(WS)[0]!
    const launch = runtime.mcpLaunch(store.getGraph(WS, folder.id)!.graph_path)
    const client = new Client({ name: 't', version: '0' })
    await client.connect(new StdioClientTransport({ ...launch, env: { ...process.env, ...launch.env } as Record<string, string>, stderr: 'pipe' }))
    try {
      const tools = (await client.listTools()).tools.map((t) => t.name)
      expect(tools).toEqual(expect.arrayContaining(['query_graph', 'get_node', 'get_neighbors', 'shortest_path', 'graph_stats']))
      const stats = (await client.callTool({ name: 'graph_stats', arguments: {} })) as { content: { text: string }[] }
      expect(stats.content[0]!.text).toMatch(/node/i)
    } finally {
      await client.close()
    }
  }, 120_000)

  it('falls back cleanly when Graphify is unavailable', async () => {
    const missing = new GraphifyRuntime(join(tmp, 'no-venv'))
    expect((await missing.detect()).installed).toBe(false)
    const other = new KnowledgeStore(join(tmp, 'other.db'))
    other.addFolder('ws-x', tmp)
    const [a, b] = InMemoryTransport.createLinkedPair()
    await createNexusMcpServer({ store: other, workspaceId: 'ws-x', actor: 't' }).connect(a)
    const c = new Client({ name: 't', version: '0' })
    await c.connect(b)
    const res = (await c.callTool({ name: 'nexus_get_dependency_graph', arguments: { query: 'x' } })) as unknown as { structuredContent: { results: any[] } }
    expect(res.structuredContent.results[0].graph).toBe('not built')
    await c.close()
    other.close()
  })
})

describe.runIf(process.env.NEXUS_E2E_AGENTS === '1' && existsSync(runtime.python))('fresh agent conversation uses graph evidence', () => {
  it('Claude Code answers a dependency question from NEXUS + Graphify MCP (orchestrator-style attachment)', async () => {
    const { execFileSync } = await import('node:child_process')
    const dir = mkdtempSync(join(tmpdir(), 'nexus-graph-agent-'))
    try {
      const root = join(dir, 'game', 'src')
      mkdirSync(root, { recursive: true })
      writeFileSync(join(root, 'Tutorial.luau'), LUAU)
      writeFileSync(join(root, 'Types.luau'), 'local Types = {}\nfunction Types.log(msg: string): ()\n\tprint(msg)\nend\nreturn Types\n')
      const s = new KnowledgeStore(join(dir, 'knowledge.db'))
      const folder = s.addFolder('ws-agent', join(dir, 'game'))
      await new FolderIndexer(s).scan(folder)
      const row = await buildFolderGraph(s, runtime, s.getFolder('ws-agent', folder.id)!, join(dir, 'graphs'), '0.9.95')
      s.close()
      const nexus = { command: process.execPath, args: ['--import', pathToFileURL(join(__dirname, '../../hub/node_modules/tsx/dist/loader.mjs')).href, join(__dirname, '../electron/mcp/nexus-stdio.ts')], env: { NEXUS_KNOWLEDGE_DB: join(dir, 'knowledge.db'), NEXUS_WORKSPACE_ID: 'ws-agent' } }
      const cfg = join(dir, 'mcp.json')
      writeFileSync(cfg, JSON.stringify({ mcpServers: { nexus: { type: 'stdio', ...nexus }, 'graphify-1': { type: 'stdio', ...runtime.mcpLaunch(row.graph_path) } } }))
      const out = execFileSync('claude', ['-p', JSON.stringify('Use only the nexus and graphify MCP tools. Which functions does Tutorial.startTraining call, and is the graph complete for that file? Cite file:line and the confidence labels.'),
        '--mcp-config', cfg, '--strict-mcp-config', '--allowedTools', 'mcp__nexus', '--allowedTools', 'mcp__graphify-1', '--max-turns', '12'], { shell: true, encoding: 'utf8', timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe'] })
      console.log(out)
      expect(out).toMatch(/finish/)
      expect(out).toMatch(/clamp/i) // only knowable via the recorded coverage gap / source read, not from Graphify's edges
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 400_000)
})
