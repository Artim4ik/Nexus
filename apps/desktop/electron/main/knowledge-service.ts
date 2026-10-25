/**
 * Knowledge service: owns the local knowledge index for the app lifetime
 * (restore folders + watchers on startup, close cleanly on quit), exposes it
 * over IPC, and keeps a live MCP client connection to the first-party NEXUS
 * MCP server so the app itself (and every agent run) talks to the same tools.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hostname } from 'node:os'
import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import { safeStorage, type IpcMain } from 'electron'
import { startNexusHttp } from '../mcp/nexus-http.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { KnowledgeStore, type SyncPolicy } from '../knowledge/store.js'
import { FolderIndexer, type IndexProgress } from '../knowledge/indexer.js'
import { resolveInsideRoot } from '../knowledge/policy.js'
import { EXTERNAL_CLIENTS, clientStatus, registerClient, unregisterClient, type ExternalClientKind } from './mcp-clients.js'

export interface McpLaunch {
  command: string
  args: string[]
  env: Record<string, string>
}

export type { McpHealth } from '../../shared/knowledge-ipc.js'
import type { McpHealth } from '../../shared/knowledge-ipc.js'

export class KnowledgeService {
  readonly store: KnowledgeStore
  readonly indexer: FolderIndexer
  readonly dbPath: string
  private client: Client | null = null
  private health: McpHealth = { state: 'stopped', tools: [], error: null, launch: null }
  private retryTimer: NodeJS.Timeout | null = null
  private stopped = false
  private http: Server | null = null

  constructor(
    userData: string,
    private readonly mcpEntry: string,
    private readonly workspaceId: () => string,
    private readonly emit: (channel: string, payload: unknown) => void,
  ) {
    this.dbPath = join(userData, 'knowledge.db')
    this.store = new KnowledgeStore(this.dbPath, hostname())
    this.indexer = new FolderIndexer(this.store, (p: IndexProgress) => this.emit('knowledge:progress', p))
  }

  /** Restore watchers and catch up on changes made while the app was closed. */
  start(): void {
    void (async () => {
      for (const folder of this.store.allFolders()) {
        if (folder.status === 'paused') continue
        if (!existsSync(folder.root_path)) {
          this.store.setFolderStatus(folder.id, 'error', 'Folder not found on this machine')
          continue
        }
        this.indexer.watch(folder)
        await this.indexer.scan(folder).catch(() => undefined)
      }
    })()
    void this.connectMcp()
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.indexer.close()
    await this.stopHttp()
    await this.client?.close().catch(() => undefined)
    this.store.close()
  }

  /** How to launch the NEXUS MCP server with this app's own runtime (no Node install needed). */
  mcpLaunch(workspaceId = this.workspaceId()): McpLaunch {
    return {
      command: process.execPath,
      args: [this.mcpEntry],
      env: { ELECTRON_RUN_AS_NODE: '1', NEXUS_KNOWLEDGE_DB: this.dbPath, NEXUS_WORKSPACE_ID: workspaceId },
    }
  }

  /**
   * CLI args that attach the NEXUS MCP server to one headless agent run, using
   * each CLI's documented mechanism (Claude Code: --mcp-config file; Codex: -c mcp_servers.*).
   */
  agentArgs(kind: string): string[] {
    const launch = this.mcpLaunch()
    if (kind === 'claude-code') {
      const file = join(this.dbPath, '..', 'nexus-mcp.claude.json')
      writeFileSync(file, JSON.stringify({ mcpServers: { nexus: { type: 'stdio', ...launch } } }, null, 2))
      return ['--mcp-config', file]
    }
    if (kind === 'codex') {
      const toml = (s: string) => `'${s.replaceAll('\\', '/')}'`
      const env = Object.entries(launch.env).map(([k, v]) => `${k}=${toml(v)}`).join(', ')
      return [
        '-c', `mcp_servers.nexus.command=${toml(launch.command)}`,
        '-c', `mcp_servers.nexus.args=[${launch.args.map(toml).join(', ')}]`,
        '-c', `mcp_servers.nexus.env={ ${env} }`,
      ]
    }
    return []
  }

  /** Internal MCP client: proves the server starts, discovers tools, reconnects with backoff. */
  async connectMcp(attempt = 0): Promise<McpHealth> {
    if (this.stopped) return this.health
    await this.client?.close().catch(() => undefined)
    const launch = this.mcpLaunch()
    this.health = { state: 'connecting', tools: [], error: null, launch }
    try {
      if (!existsSync(this.mcpEntry)) throw new Error(`MCP entry not built: ${this.mcpEntry}`)
      const client = new Client({ name: 'nexus-desktop', version: '0.1.0' })
      const transport = new StdioClientTransport({ ...launch, env: { ...process.env, ...launch.env } as Record<string, string>, stderr: 'pipe' })
      transport.onclose = () => {
        if (this.stopped || this.client !== client) return
        this.health = { ...this.health, state: 'error', error: 'MCP server exited' }
        this.emit('knowledge:mcp', this.health)
        this.scheduleReconnect(0)
      }
      await client.connect(transport)
      this.client = client
      const tools = (await client.listTools()).tools.map((t) => t.name)
      this.health = { state: 'ready', tools, error: null, launch }
    } catch (err) {
      this.health = { state: 'error', tools: [], error: String(err), launch }
      this.scheduleReconnect(attempt + 1)
    }
    this.emit('knowledge:mcp', this.health)
    return this.health
  }

  private scheduleReconnect(attempt: number): void {
    if (this.stopped || attempt > 5) return
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = setTimeout(() => void this.connectMcp(attempt), Math.min(30_000, 1000 * 2 ** attempt))
  }

  mcpHealth(): McpHealth {
    return this.health
  }

  /** Bearer token for the HTTP transport, encrypted at rest with the OS keychain (DPAPI on Windows). */
  private httpToken(rotate = false): string {
    const file = join(this.dbPath, '..', 'mcp-http.token')
    if (!rotate && existsSync(file)) {
      const raw = readFileSync(file)
      return safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8')
    }
    const token = randomBytes(32).toString('base64url')
    writeFileSync(file, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(token) : token, { mode: 0o600 })
    return token
  }

  async startHttp(opts: { port: number; host: string; rotate?: boolean }): Promise<{ url: string; token: string }> {
    await this.stopHttp()
    const token = this.httpToken(opts.rotate)
    this.http = await startNexusHttp({ store: this.store, port: opts.port, host: opts.host, grants: () => [{ token, workspaceId: this.workspaceId(), actor: 'http-client' }] })
    const port = (this.http.address() as { port: number }).port
    return { url: `http://${opts.host}:${port}/mcp`, token }
  }

  async stopHttp(): Promise<void> {
    const h = this.http
    this.http = null
    if (h) await new Promise((r) => h.close(r))
  }

  /** Call a NEXUS MCP tool through the live client (same path agents use). */
  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.client || this.health.state !== 'ready') throw new Error(`NEXUS MCP not ready (${this.health.state}${this.health.error ? `: ${this.health.error}` : ''})`)
    return await this.client.callTool({ name, arguments: args })
  }

  /** Compact orientation block for a new agent conversation — never file contents. */
  contextPreamble(): string {
    const ws = this.workspaceId()
    const folders = this.store.listFolders(ws)
    const st = this.store.status(ws)
    const recent = this.store.recentKnowledge(ws, 5)
    if (folders.length === 0) return ''
    return [
      '--- NEXUS PROJECT KNOWLEDGE ---',
      `Workspace ${ws}: ${st.folders} connected folder(s), ${st.indexed} indexed files, ${st.symbols} symbols, ${st.knowledge} knowledge entries.`,
      ...folders.map((f) => `- ${f.label} (folderId ${f.id}, ${f.file_count} files, ${f.status})`),
      recent.length ? `Recent knowledge: ${recent.map((k) => `"${k.title}"${k.verified ? '' : ' (unverified)'}`).join('; ')}` : '',
      'Use the nexus MCP tools (nexus_search_knowledge, nexus_read_source, nexus_get_project_context, nexus_save_knowledge) to retrieve exactly what you need; cite folderId/path/line/revision.',
    ].filter(Boolean).join('\n')
  }

  registerIpc(ipcMain: IpcMain): void {
    const ws = () => this.workspaceId()
    const need = <T>(v: T | undefined, what: string): T => {
      if (v === undefined) throw new Error(`${what} not found in this workspace`)
      return v
    }
    ipcMain.handle('knowledge:listFolders', () => this.store.listFolders(ws()))
    ipcMain.handle('knowledge:addFolder', (_e, rootPath: string, opts: { projectId?: string | null; syncPolicy?: SyncPolicy } = {}) => {
      if (!existsSync(rootPath)) throw new Error(`Folder does not exist: ${rootPath}`)
      const folder = this.store.addFolder(ws(), rootPath, opts)
      this.indexer.watch(folder)
      void this.indexer.scan(folder).catch(() => undefined)
      return folder
    })
    ipcMain.handle('knowledge:removeFolder', (_e, id: string) => {
      this.indexer.unwatch(id)
      return this.store.removeFolder(ws(), id)
    })
    ipcMain.handle('knowledge:reindex', async (_e, id: string) => {
      const folder = need(this.store.getFolder(ws(), id), 'Folder')
      return await this.indexer.scan(folder)
    })
    ipcMain.handle('knowledge:pause', (_e, id: string) => {
      need(this.store.getFolder(ws(), id), 'Folder')
      this.indexer.unwatch(id)
      this.store.setFolderStatus(id, 'paused')
    })
    ipcMain.handle('knowledge:resume', (_e, id: string) => {
      need(this.store.getFolder(ws(), id), 'Folder')
      this.store.setFolderStatus(id, 'idle')
      const folder = this.store.getFolder(ws(), id)!
      this.indexer.watch(folder)
      void this.indexer.scan(folder).catch(() => undefined)
    })
    ipcMain.handle('knowledge:updateFolder', async (_e, id: string, patch: { syncPolicy?: SyncPolicy; excludes?: string[]; projectId?: string | null }) => {
      const folder = need(this.store.updateFolder(ws(), id, patch), 'Folder')
      if (patch.excludes) {
        // new exclusions apply immediately: rescan drops now-excluded files from the index
        this.indexer.unwatch(id)
        if (folder.status !== 'paused') { this.indexer.watch(folder); await this.indexer.scan(folder) }
      }
      return this.store.getFolder(ws(), id)
    })
    ipcMain.handle('knowledge:problems', (_e, id: string) => this.store.problemFiles(ws(), id))
    ipcMain.handle('knowledge:status', () => ({ workspaceId: ws(), ...this.store.status(ws()) }))
    ipcMain.handle('knowledge:search', (_e, query: string, limit = 30) => this.store.search(ws(), query, limit))
    ipcMain.handle('knowledge:readSource', async (_e, folderId: string, relPath: string) => {
      const folder = need(this.store.getFolder(ws(), folderId), 'Folder')
      const rec = this.store.getFile(folderId, relPath)
      const abs = resolveInsideRoot(folder.root_path, relPath)
      if (!rec || !abs || rec.status !== 'indexed') throw new Error(`${relPath} is not readable (excluded, secret or not indexed)`)
      const { readFile } = await import('node:fs/promises')
      const text = await readFile(abs, 'utf8').catch(() => null)
      if (text === null) throw new Error(`${relPath} is unavailable on this machine`)
      return { path: relPath, revision: rec.revision, hash: rec.hash, content: text.length > 400_000 ? text.slice(0, 400_000) : text }
    })
    ipcMain.handle('knowledge:saveEntry', (_e, input: { title: string; body: string; verified?: boolean }) =>
      // entries created by a person in the UI may be marked verified; agent entries never are (see MCP tool)
      this.store.saveKnowledge(ws(), { title: input.title, body: input.body, sourceRefs: [], author: 'user', verified: input.verified ?? false }))
    ipcMain.handle('knowledge:mcpHealth', () => this.mcpHealth())
    ipcMain.handle('knowledge:mcpReconnect', () => this.connectMcp())
    ipcMain.handle('knowledge:mcpCall', (_e, name: string, args: Record<string, unknown>) => this.callTool(name, args))
    ipcMain.handle('knowledge:httpStart', (_e, opts: { port: number; host: string; rotate?: boolean }) => {
      if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) throw new Error('invalid port')
      return this.startHttp(opts)
    })
    ipcMain.handle('knowledge:httpStop', () => this.stopHttp())
    ipcMain.handle('knowledge:clients',() => Promise.all(EXTERNAL_CLIENTS.map(clientStatus)))
    ipcMain.handle('knowledge:clientRegister', (_e, kind: ExternalClientKind) => {
      if (!EXTERNAL_CLIENTS.includes(kind)) throw new Error(`unknown client ${kind}`)
      return registerClient(kind, this.mcpLaunch())
    })
    ipcMain.handle('knowledge:clientUnregister', (_e, kind: ExternalClientKind) => {
      if (!EXTERNAL_CLIENTS.includes(kind)) throw new Error(`unknown client ${kind}`)
      return unregisterClient(kind)
    })
  }
}
