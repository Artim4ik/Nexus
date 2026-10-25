/**
 * End-to-end slice: connected folder → indexing → search → NEXUS MCP (real
 * stdio subprocess) → fresh client sees saved knowledge. No mocks.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { KnowledgeStore } from '../electron/knowledge/store'
import { FolderIndexer } from '../electron/knowledge/indexer'

const TSX_LOADER = resolve(__dirname, '../../hub/node_modules/tsx/dist/loader.mjs')
const STDIO_ENTRY = resolve(__dirname, '../electron/mcp/nexus-stdio.ts')
const WS = 'ws-alpha'

let tmp: string
let project: string
let dbPath: string

function write(rel: string, text: string) {
  const abs = join(project, rel)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, text)
}

function treeHashes(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else out[p] = createHash('sha256').update(readFileSync(p)).digest('hex') + ':' + statSync(p).mtimeMs
    }
  }
  walk(dir)
  return out
}

async function until(fn: () => boolean, ms = 5000) {
  const t0 = Date.now()
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition')
    await new Promise((r) => setTimeout(r, 50))
  }
}

async function connect(workspaceId: string): Promise<Client> {
  const client = new Client({ name: 'nexus-test', version: '0' })
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: ['--import', pathToFileURL(TSX_LOADER).href, STDIO_ENTRY],
    env: { ...process.env, NEXUS_KNOWLEDGE_DB: dbPath, NEXUS_WORKSPACE_ID: workspaceId, NEXUS_ACTOR: 'test' } as Record<string, string>,
    stderr: 'pipe',
  }))
  return client
}

type Res = { structuredContent?: Record<string, any>; isError?: boolean; content: { text: string }[] }
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as unknown as Res

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'nexus-knowledge-'))
  project = join(tmp, 'game')
  dbPath = join(tmp, 'knowledge.db')
  write('src/TutorialController.luau', [
    '--!strict',
    'local TutorialController = {}',
    'function TutorialController.startTraining(player: Player): ()',
    '  print(`training started for ${player.Name}`)',
    'end',
    'return TutorialController',
  ].join('\n'))
  write('src/funnel.ts', 'export function computeFunnelDropoff(steps: number[]): number {\n  return steps[0] - steps[steps.length - 1]\n}\n')
  write('README.md', '# Training game\nThe tutorial teaches dash and jump.\n')
  write('.env', 'ROBLOX_API_KEY=super-secret-value\n')
  write('keys/deploy.txt', '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n')
  write('node_modules/lib/index.js', 'export function computeFunnelDropoffVendored() {}\n')
  writeFileSync(join(project, 'art.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]))
})

afterAll(() => {
  rmSync(tmp, { recursive: true, force: true })
})

describe('knowledge index', () => {
  it('indexes a real folder without modifying it, and skips secrets/deps', async () => {
    const before = treeHashes(project)
    const store = new KnowledgeStore(dbPath)
    const folder = store.addFolder(WS, project)
    const p = await new FolderIndexer(store).scan(folder)
    expect(treeHashes(project)).toEqual(before)
    expect(p.done).toBe(true)

    const paths = store.listFilePaths(folder.id).sort()
    expect(paths).toEqual(['README.md', 'art.png', 'keys/deploy.txt', 'src/TutorialController.luau', 'src/funnel.ts'])
    expect(store.getFile(folder.id, 'keys/deploy.txt')?.status).toBe('skipped-secret')
    expect(store.getFile(folder.id, 'art.png')?.status).toBe('metadata-only')

    const hits = store.search(WS, 'computeFunnelDropoff')
    expect(hits[0]).toMatchObject({ type: 'symbol', path: 'src/funnel.ts', line: 1, symbolKind: 'function' })
    expect(hits.some((h) => h.path?.includes('node_modules'))).toBe(false)
    expect(store.search(WS, 'super-secret-value')).toEqual([])
    expect(store.search(WS, 'TutorialController.startTraining')[0]).toMatchObject({ type: 'symbol', path: 'src/TutorialController.luau', line: 3 })
    store.close()
  })

  it('reindexes on change and drops deleted files (watcher)', async () => {
    const store = new KnowledgeStore(dbPath)
    const folder = store.listFolders(WS)[0]!
    const indexer = new FolderIndexer(store)
    indexer.watch(folder, 100)
    try {
      write('src/funnel.ts', 'export function computeFunnelDropoff(steps: number[]): number { return 0 }\nexport function brandNewRetentionMetric() {}\n')
      await until(() => store.search(WS, 'brandNewRetentionMetric').length > 0)
      expect(store.getFile(folder.id, 'src/funnel.ts')?.revision).toBe(2)

      unlinkSync(join(project, 'README.md'))
      await until(() => !store.getFile(folder.id, 'README.md'))
      expect(store.search(WS, 'dash jump')).toEqual([])
    } finally {
      indexer.close()
      store.close()
    }
  })

  it('recovers the index after restart', async () => {
    const store = new KnowledgeStore(dbPath)
    expect(store.status(WS)).toMatchObject({ folders: 1, files: 4 })
    const p = await new FolderIndexer(store).scan(store.listFolders(WS)[0]!)
    expect(p.changed).toBe(0)
    store.close()
  })
})

describe('NEXUS MCP over stdio', () => {
  it.skipIf(!existsSync(TSX_LOADER))('serves search/read, refuses secrets and traversal, persists knowledge across conversations', async () => {
    const a = await connect(WS)
    try {
      const tools = (await a.listTools()).tools.map((t) => t.name).sort()
      expect(tools).toEqual(expect.arrayContaining(['nexus_get_dependency_graph', 'nexus_get_index_status', 'nexus_get_project_context', 'nexus_index_folder', 'nexus_list_folders', 'nexus_read_source', 'nexus_save_knowledge', 'nexus_search_knowledge', 'nexus_get_knowledge', 'nexus_save_agent_memory', 'nexus_get_agent_memory']))

      const folders = (await call(a, 'nexus_list_folders')).structuredContent!.folders
      const folderId = folders[0].id as string

      const search = await call(a, 'nexus_search_knowledge', { query: 'brandNewRetentionMetric' })
      expect(search.structuredContent!.hits[0]).toMatchObject({ type: 'symbol', path: 'src/funnel.ts', folderId })

      const read = await call(a, 'nexus_read_source', { folderId, path: 'src/funnel.ts' })
      expect(read.structuredContent!.content).toContain('brandNewRetentionMetric')
      expect(read.structuredContent!.revision).toBe(2)

      expect((await call(a, 'nexus_read_source', { folderId, path: '.env' })).isError).toBe(true)
      expect((await call(a, 'nexus_read_source', { folderId, path: 'keys/deploy.txt' })).isError).toBe(true)
      expect((await call(a, 'nexus_read_source', { folderId, path: '../knowledge.db' })).isError).toBe(true)

      // file removed while not watching → reported unavailable, not invented
      unlinkSync(join(project, 'src/TutorialController.luau'))
      const gone = await call(a, 'nexus_read_source', { folderId, path: 'src/TutorialController.luau' })
      expect(gone.isError).toBe(true)
      expect(gone.content[0]!.text).toMatch(/unavailable/)

      const saved = await call(a, 'nexus_save_knowledge', {
        title: 'Tutorial drop-off metric',
        body: 'Drop-off is computed by computeFunnelDropoff as first minus last step.',
        sourceRefs: [{ folderId, path: 'src/funnel.ts', line: 1, revision: 2 }],
      })
      expect(saved.structuredContent).toMatchObject({ verified: false })
    } finally {
      await a.close()
    }

    // a brand-new conversation (new process, new session) finds the saved entry
    const b = await connect(WS)
    try {
      const hits = (await call(b, 'nexus_search_knowledge', { query: 'drop-off metric' })).structuredContent!.hits
      expect(hits.some((h: any) => h.type === 'knowledge' && h.title === 'Tutorial drop-off metric')).toBe(true)
    } finally {
      await b.close()
    }

    // another workspace sees nothing of ws-alpha
    const other = await connect('ws-beta')
    try {
      expect((await call(other, 'nexus_list_folders')).structuredContent!.folders).toEqual([])
      expect((await call(other, 'nexus_search_knowledge', { query: 'computeFunnelDropoff' })).structuredContent!.count).toBe(0)
    } finally {
      await other.close()
    }
  })
})

describe('NEXUS MCP over authenticated Streamable HTTP', () => {
  it('rejects missing/wrong tokens and scopes each token to its workspace', async () => {
    const { startNexusHttp } = await import('../electron/mcp/nexus-http')
    const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
    const store = new KnowledgeStore(dbPath)
    const http = await startNexusHttp({ store, port: 0, grants: () => [
      { token: 'alpha-token-123', workspaceId: WS, actor: 'teammate' },
      { token: 'beta-token-456', workspaceId: 'ws-beta', actor: 'other' },
    ] })
    const url = new URL(`http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`)
    const client = async (token?: string) => {
      const c = new Client({ name: 'http-test', version: '0' })
      await c.connect(new StreamableHTTPClientTransport(url, { requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : {} }))
      return c
    }
    try {
      await expect(client()).rejects.toThrow()
      await expect(client('wrong-token-000')).rejects.toThrow()
      const a = await client('alpha-token-123')
      expect((await call(a, 'nexus_search_knowledge', { query: 'computeFunnelDropoff' })).structuredContent!.count).toBeGreaterThan(0)
      // remote clients never learn the host's directory layout
      const listed = (await call(a, 'nexus_list_folders')).content[0]!.text
      const summary = JSON.stringify(await a.readResource({ uri: 'nexus://workspace/summary' }))
      for (const text of [listed, summary]) {
        expect(text).not.toContain(project)
        expect(text).not.toContain(JSON.stringify(project).slice(1, -1))
      }
      await a.close()
      const b = await client('beta-token-456')
      expect((await call(b, 'nexus_search_knowledge', { query: 'computeFunnelDropoff' })).structuredContent!.count).toBe(0)
      await b.close()
    } finally {
      await new Promise((r) => http.close(r))
      store.close()
    }
  })
})
