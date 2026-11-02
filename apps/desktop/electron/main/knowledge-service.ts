/**
 * Knowledge service: owns the local knowledge index for the app lifetime
 * (restore folders + watchers on startup, close cleanly on quit), exposes it
 * over IPC, and keeps a live MCP client connection to the first-party NEXUS
 * MCP server so the app itself (and every agent run) talks to the same tools.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { hostname } from 'node:os'
import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import { safeStorage, type IpcMain } from 'electron'
import { startNexusHttp } from '../mcp/nexus-http.js'
import type { CodeGraph } from '@nexus/shared'
import { GraphifyRuntime, killGraphifyProcesses, readGraph } from '../graphify/runtime.js'
import { buildFolderGraph } from '../graphify/folder-graph.js'
import { combinedView, graphifyView } from '../graphify/adapter.js'
import { KNOWLEDGE_KINDS, isRemoteFolder, type GraphRow, type KnowledgeKind } from '../knowledge/store.js'
import { KnowledgeShare, type ShareSync } from '../knowledge/share.js'
import { CORE_PROMPTS, PromptRegistry, type PromptRole, type PromptTemplate } from '../knowledge/prompt-registry.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { KnowledgeStore, type SyncPolicy } from '../knowledge/store.js'
import { FolderIndexer, type IndexProgress } from '../knowledge/indexer.js'
import { resolveInsideRoot } from '../knowledge/policy.js'
import { EXTERNAL_CLIENTS, clientStatus, registerClient, unregisterClient, type ExternalClientKind } from './mcp-clients.js'
import { resolveFlokzyMcpLaunch, type McpLaunch } from '../flokzy/mcp-bridge.js'
import { resolveFlokzyConfig } from '../flokzy/client.js'
import { describeNexusMcpFailure } from './mcp-error.js'

export type { McpLaunch } from '../flokzy/mcp-bridge.js'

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
  private shareTimer: NodeJS.Timeout | null = null

  readonly graphify: GraphifyRuntime
  readonly prompts: PromptRegistry
  private graphifyVersion: string | null = null
  private graphQueue = new Map<string, NodeJS.Timeout>()
  private graphChain: Promise<unknown> = Promise.resolve()

  constructor(
    userData: string,
    private readonly mcpEntry: string,
    private readonly workspaceId: () => string,
    private readonly emit: (channel: string, payload: unknown) => void,
    private readonly nativeGraph: (projectId: string) => Promise<CodeGraph | null> = async () => null,
  ) {
    this.dbPath = join(userData, 'knowledge.db')
    this.store = new KnowledgeStore(this.dbPath, hostname())
    this.prompts = new PromptRegistry(this.store)
    // NEXUS_GRAPHIFY_VENV lets dev/test runs share one install instead of re-provisioning per profile
    this.graphify = new GraphifyRuntime(process.env.NEXUS_GRAPHIFY_VENV ?? join(userData, 'graphify-venv'))
    this.indexer = new FolderIndexer(this.store, (p: IndexProgress) => {
      this.emit('knowledge:progress', p)
      if (p.done && (p.changed > 0 || p.removed > 0 || !this.store.getGraph(this.store.allFolders().find((f) => f.id === p.folderId)?.workspace_id ?? '', p.folderId))) this.scheduleGraph(p.folderId)
    })
    void this.graphify.detect().then((i) => { this.graphifyVersion = i.installed ? i.version : null })
  }

  /** Debounced, one-at-a-time Graphify refresh after index changes; never blocks indexing, no-op if not installed. */
  scheduleGraph(folderId: string, delayMs = 1500): void {
    clearTimeout(this.graphQueue.get(folderId))
    this.graphQueue.set(folderId, setTimeout(() => {
      this.graphQueue.delete(folderId)
      void this.queueGraph(folderId)
    }, delayMs))
  }

  /** Every Graphify build goes through this chain: two builds must never write one graph dir at once. */
  queueGraph(folderId: string): Promise<GraphRow | null> {
    const run = this.graphChain.then(() => this.rebuildGraph(folderId))
    this.graphChain = run.catch(() => undefined)
    return run
  }

  async rebuildGraph(folderId: string): Promise<GraphRow | null> {
    if (this.stopped || !this.graphifyVersion) return null
    const folder = this.store.allFolders().find((f) => f.id === folderId)
    if (!folder || folder.status === 'paused' || isRemoteFolder(folder)) return null
    const row = await buildFolderGraph(this.store, this.graphify, folder, join(this.dbPath, '..', 'graphs'), this.graphifyVersion)
    this.emit('knowledge:graph', { folderId, status: row.status })
    return row
  }

  /** Restore watchers and catch up on changes made while the app was closed. */
  start(): void {
    void (async () => {
      for (const folder of this.store.allFolders()) {
        if (folder.status === 'paused' || isRemoteFolder(folder)) continue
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
    for (const t of this.graphQueue.values()) clearTimeout(t)
    if (this.shareTimer) clearInterval(this.shareTimer)
    killGraphifyProcesses()
    await this.stopHttp()
    await this.client?.close().catch(() => undefined)
    this.store.close()
  }

  /** How to launch the NEXUS MCP server with this app's own runtime (no Node install needed). */
  mcpLaunch(workspaceId = this.workspaceId()): McpLaunch {
    return {
      command: process.execPath,
      args: [this.mcpEntry],
      // The out-of-process MCP server needs the *same* local profile for
      // Studio/task tools and Roblox Analytics; previously it silently fell
      // back to a different DB and Roblox OAuth storage directory.
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        NEXUS_KNOWLEDGE_DB: this.dbPath,
        NEXUS_WORKSPACE_ID: workspaceId,
        NEXUS_DB_PATH: join(dirname(this.dbPath), 'nexus.sqlite'),
        NEXUS_STORAGE_DIR: dirname(this.dbPath),
      },
    }
  }

  /**
   * CLI args that attach the NEXUS MCP server to one headless agent run, using
   * each CLI's documented mechanism (Claude Code: --mcp-config file; Codex: -c mcp_servers.*).
   */
  agentArgs(kind: string): string[] {
    const launch = this.mcpLaunch()
    const flokzyLaunch = resolveFlokzyMcpLaunch()
    // Graphify's own MCP server, one per folder graph, when the runtime is installed
    const graphServers = this.graphifyVersion
      ? this.store.listFolders(this.workspaceId()).flatMap((f, i) => {
        const g = this.store.getGraph(this.workspaceId(), f.id)
        return g && g.status !== 'error' && existsSync(g.graph_path) ? [[`graphify-${i + 1}`, this.graphify.mcpLaunch(g.graph_path)] as [string, McpLaunch]] : []
      })
      : []
    if (kind === 'claude-code') {
      const file = join(this.dbPath, '..', 'nexus-mcp.claude.json')
      const all: [string, McpLaunch][] = [
        ['nexus', launch],
        ...graphServers,
        ...(flokzyLaunch ? [['flokzy', flokzyLaunch] as [string, McpLaunch]] : []),
      ]
      const servers = Object.fromEntries(all.map(([n, l]) => [n, { type: 'stdio', ...l }]))
      writeFileSync(file, JSON.stringify({ mcpServers: servers }, null, 2))
      return [
        '--mcp-config',
        file,
        ...graphServers.flatMap(([n]) => ['--allowedTools', `mcp__${n}`]),
        ...(flokzyLaunch ? ['--allowedTools', 'mcp__flokzy'] : []),
      ]
    }
    if (kind === 'codex') {
      const toml = (s: string) => `'${s.replaceAll('\\', '/')}'`
      const server = (name: string, l: McpLaunch) => [
        '-c', `mcp_servers.${name}.command=${toml(l.command)}`,
        '-c', `mcp_servers.${name}.args=[${l.args.map(toml).join(', ')}]`,
        '-c', `mcp_servers.${name}.env={ ${Object.entries(l.env).map(([k, v]) => `${k}=${toml(v)}`).join(', ')} }`,
      ]
      return [
        ...server('nexus', launch),
        ...graphServers.flatMap(([n, l]) => server(n.replace('-', '_'), l)),
        ...(flokzyLaunch ? server('flokzy', flokzyLaunch) : []),
      ]
    }
    return []
  }

  /** Internal MCP client: proves the server starts, discovers tools, reconnects with backoff. */
  async connectMcp(attempt = 0): Promise<McpHealth> {
    if (this.stopped) return this.health
    const previous = this.client
    this.client = null
    await previous?.close().catch(() => undefined)
    if (this.retryTimer) clearTimeout(this.retryTimer)
    const launch = this.mcpLaunch()
    this.health = { state: 'connecting', tools: [], error: null, launch }
    try {
      if (!existsSync(this.mcpEntry)) throw new Error(`MCP entry not built: ${this.mcpEntry}`)
      const client = new Client({ name: 'nexus-desktop', version: '0.1.0' })
      const transport = new StdioClientTransport({ ...launch, env: { ...process.env, ...launch.env } as Record<string, string>, stderr: 'pipe' })
      // A piped stderr MUST be drained. SDK versions differ on whether
      // transport.stderr becomes readable before or during connect().
      let diagnostic = ''
      let drained: unknown = null
      const drainStderr = () => {
        const stream = transport.stderr
        if (stream && stream !== drained) {
          drained = stream
          stream.on('data', (chunk: Buffer | string) => {
            diagnostic = (diagnostic + String(chunk)).slice(-4096)
          })
        }
      }
      drainStderr()
      transport.onclose = () => {
        if (this.stopped || this.client !== client) return
        this.client = null
        this.health = { ...this.health, state: 'error',
          error: describeNexusMcpFailure(new Error('MCP server exited'), diagnostic) }
        this.emit('knowledge:mcp', this.health)
        this.scheduleReconnect(0)
      }
      try {
        const connecting = client.connect(transport, { timeout: 15_000 })
        drainStderr()
        await connecting
        drainStderr()
        const tools = (await client.listTools()).tools.map((t) => t.name)
        this.client = client
        this.health = { state: 'ready', tools, error: null, launch }
      } catch (err) {
        await client.close().catch(() => undefined)
        throw new Error(describeNexusMcpFailure(err, diagnostic))
      }
    } catch (err) {
      this.client = null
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
    // bound to the workspace active when sharing started: switching workspace must not widen a remote token's reach
    const workspaceId = this.workspaceId()
    this.http = await startNexusHttp({ store: this.store, port: opts.port, host: opts.host, grants: () => [{ token, workspaceId, actor: 'http-client' }] })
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

  /**
   * Share/mirror knowledge through the Hub sync once it exists. Publishing is
   * idempotent and policy-gated (see KnowledgeShare); runs after Hub pulls/events
   * and on a slow timer so entries saved by out-of-process MCP agents go out too.
   */
  attachSync(sync: ShareSync & { on(ev: string, fn: () => void): unknown }, loggedIn: () => boolean): void {
    const share = new KnowledgeShare(this.store, sync)
    const tick = () => {
      const ws = this.workspaceId()
      if (this.stopped || !loggedIn() || ws === 'local') return
      try {
        share.importRemote(ws)
        share.publish(ws)
      } catch (err) {
        this.emit('knowledge:share-error', String(err))
      }
    }
    sync.on('pulled', tick)
    sync.on('event', tick)
    this.shareTimer = setInterval(tick, 30_000)
  }

  /** Effective registry prompt for a role (core or workspace override). */
  rolePrompt(role: PromptRole): string {
    return this.prompts.render(role, this.workspaceId())
  }

  /** Compact orientation block for a new agent conversation — never file contents. */
  contextPreamble(): string {
    const ws = this.workspaceId()
    const folders = this.store.listFolders(ws)
    const st = this.store.status(ws)
    const recent = this.store.recentKnowledge(ws, 5)

    const sections: string[] = []

    if (folders.length > 0) {
      sections.push(
        [
          '--- NEXUS PROJECT KNOWLEDGE ---',
          `Workspace ${ws}: ${st.folders} connected folder(s), ${st.indexed} indexed files, ${st.symbols} symbols, ${st.knowledge} knowledge entries.`,
          ...folders.map((f) => `- ${f.label} (folderId ${f.id}, ${f.file_count} files, ${f.status})`),
          recent.length ? `Recent knowledge: ${recent.map((k) => `"${k.title}" [${k.kind}${k.verified ? ', verified' : ', unverified'}]`).join('; ')}` : '',
          'Use the nexus MCP tools (nexus_search_knowledge, nexus_read_source, nexus_get_dependency_graph, nexus_get_agent_memory, nexus_save_knowledge) to retrieve exactly what you need; cite folderId/path/line/revision.',
        ]
          .filter(Boolean)
          .join('\n'),
      )
    }

    const flokzyConfig = resolveFlokzyConfig()
    if (flokzyConfig.apiKey) {
      sections.push(
        [
          '--- FLOKZY PROJECT MANAGEMENT & KNOWLEDGE ---',
          'Flokzy workspace connected. MCP tools (knowledge_search, knowledge_context, knowledge_get, list_tasks, get_task, add_comment) are available.',
        ].join('\n'),
      )
    }

    return sections.join('\n\n')
  }

  registerIpc(ipcMain: IpcMain): void {
    const ws = () => this.workspaceId()
    const need = <T>(v: T | undefined, what: string): T => {
      if (v === undefined) throw new Error(`${what} not found in this workspace`)
      return v
    }
    /** A folder whose files are on this disk; teammates' mirrored folders are refused. */
    const localFolder = (id: string) => {
      const f = need(this.store.getFolder(ws(), id), 'Folder')
      if (isRemoteFolder(f)) throw new Error(`${f.label} is indexed on ${f.machine_id}; its files are not on this machine`)
      return f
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
      return await this.indexer.scan(localFolder(id))
    })
    ipcMain.handle('knowledge:pause', (_e, id: string) => {
      localFolder(id)
      this.indexer.unwatch(id)
      this.store.setFolderStatus(id, 'paused')
    })
    ipcMain.handle('knowledge:resume', (_e, id: string) => {
      localFolder(id)
      this.store.setFolderStatus(id, 'idle')
      const folder = this.store.getFolder(ws(), id)!
      this.indexer.watch(folder)
      void this.indexer.scan(folder).catch(() => undefined)
    })
    ipcMain.handle('knowledge:updateFolder', async (_e, id: string, patch: { syncPolicy?: SyncPolicy; excludes?: string[]; projectId?: string | null }) => {
      localFolder(id)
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
      if (isRemoteFolder(folder)) {
        const content = this.store.getRemoteFileContent(folderId, relPath)
        if (content !== null) {
          const rec = this.store.getFile(folderId, relPath)
          return {
            path: relPath,
            revision: rec?.revision ?? 1,
            hash: rec?.hash ?? '',
            content: content.length > 400_000 ? content.slice(0, 400_000) : content,
          }
        }
        throw new Error(`${relPath} lives on teammate machine (${folder.machine_id}) and is not in shared-files selection`)
      }
      const abs = resolveInsideRoot(folder.root_path, relPath)
      const rec = this.store.getFile(folderId, relPath)
      if (!rec || !abs || rec.status !== 'indexed') throw new Error(`${relPath} is not readable (excluded, secret or not indexed)`)
      const { readFile } = await import('node:fs/promises')
      const text = await readFile(abs, 'utf8').catch(() => null)
      if (text === null) throw new Error(`${relPath} is unavailable on this machine`)
      return { path: relPath, revision: rec.revision, hash: rec.hash, content: text.length > 400_000 ? text.slice(0, 400_000) : text }
    })
    ipcMain.handle('knowledge:selectSharedFile', (_e, folderId: string, relPath: string, selected = true) => {
      localFolder(folderId)
      this.store.selectSharedFile(folderId, relPath, selected)
      return { ok: true }
    })
    ipcMain.handle('knowledge:listSharedFiles', (_e, folderId: string) => this.store.listSelectedSharedFiles(folderId))
    ipcMain.handle('knowledge:getRemoteGraph', (_e, folderId: string) => this.store.getRemoteGraphSnapshot(folderId))
    ipcMain.handle('knowledge:listRemoteGraphs', () => this.store.listRemoteGraphSnapshots(ws()))
    ipcMain.handle('knowledge:saveEntry', (_e, input: { title: string; body: string; verified?: boolean; kind?: KnowledgeKind }) => {
      if (input.kind && !KNOWLEDGE_KINDS.includes(input.kind)) throw new Error('unknown kind')
      // entries created by a person in the UI may be marked verified; agent entries never are (see MCP tools)
      return this.store.saveKnowledge(ws(), { title: input.title, body: input.body, sourceRefs: [], author: 'user', verified: input.verified ?? false, kind: input.kind ?? 'observation' })
    })
    ipcMain.handle('knowledge:mcpHealth', () => this.mcpHealth())
    ipcMain.handle('knowledge:mcpReconnect', () => this.connectMcp())
    ipcMain.handle('knowledge:mcpCall', (_e, name: string, args: Record<string, unknown>) => this.callTool(name, args))
    const role = (r: string): PromptRole => {
      if (!(r in CORE_PROMPTS)) throw new Error(`unknown role ${r}`)
      return r as PromptRole
    }
    ipcMain.handle('prompts:list', () => (Object.keys(CORE_PROMPTS) as PromptRole[]).map((r) => this.prompts.effective(r, ws())))
    ipcMain.handle('prompts:history', (_e, r: string) => this.prompts.history(role(r), ws()))
    ipcMain.handle('prompts:saveOverride', (_e, t: PromptTemplate) => this.prompts.saveOverride(ws(), { ...t, role: role(t.role) }, 'user'))
    ipcMain.handle('prompts:restore', (_e, versionId: string) => this.prompts.restore(ws(), versionId, 'user'))
    ipcMain.handle('prompts:render', (_e, r: string) => this.prompts.render(role(r), ws()))
    ipcMain.handle('knowledge:listEntries', (_e, opts: { kind?: KnowledgeKind; limit?: number } = {}) => {
      if (opts.kind && !KNOWLEDGE_KINDS.includes(opts.kind)) throw new Error('unknown kind')
      return this.store.listKnowledge(ws(), opts)
    })
    ipcMain.handle('knowledge:setVerified', (_e, id: string, verified: boolean) => this.store.setVerified(ws(), id, verified))
    ipcMain.handle('graphify:status',async () => {
      const info = await this.graphify.detect()
      this.graphifyVersion = info.installed ? info.version : null
      return { ...info, graphs: this.store.listFolders(ws()).map((f) => ({ folderId: f.id, label: f.label, graph: this.store.getGraph(ws(), f.id) ?? null })) }
    })
    ipcMain.handle('graphify:install', async () => {
      const info = await this.graphify.install((line) => this.emit('graphify:log', line))
      this.graphifyVersion = info.installed ? info.version : null
      for (const f of this.store.listFolders(ws())) this.scheduleGraph(f.id, 0)
      return info
    })
    ipcMain.handle('graphify:rebuild', async (_e, folderId: string) => {
      localFolder(folderId)
      if (!this.graphifyVersion) throw new Error('Graphify is not installed — install it from Connected Folders first')
      clearTimeout(this.graphQueue.get(folderId))
      return await this.queueGraph(folderId)
    })
    /** Visual Brain overlay for a project: native | graphify | combined. */
    ipcMain.handle('graphify:view', async (_e, projectId: string, mode: 'graphify' | 'combined') => {
      const folder = this.store.listFolders(ws()).find((f) => f.project_id === projectId)
      const row = folder ? this.store.getGraph(ws(), folder.id) : undefined
      const g = row ? readGraph(join(row.graph_path, '..'), basename(row.graph_path)) : null
      if (!folder || !row || !g) return { available: false, reason: !folder ? 'No connected folder is linked to this project (set it in Connected Folders)' : 'Graphify graph not built yet' }
      const native = mode === 'combined' ? await this.nativeGraph(projectId) : null
      const view = mode === 'combined' && native ? combinedView(native, g) : graphifyView(g)
      return { available: true, graph: row, gaps: JSON.parse(row.gaps), view, nativeMissing: mode === 'combined' && !native }
    })
    ipcMain.handle('knowledge:httpStart',(_e, opts: { port: number; host: string; rotate?: boolean }) => {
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
