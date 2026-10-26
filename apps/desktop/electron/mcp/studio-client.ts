/**
 * Roblox Studio MCP client.
 *
 * Two transports:
 *  - stdio (DEFAULT): spawns the REAL Roblox Studio bridge via
 *    `%LOCALAPPDATA%\Roblox\mcp.bat` (cmd.exe /c, JSON-RPC over stdio).
 *  - legacy Streamable HTTP (any http://… argument), kept for custom bridges.
 *
 * Tool names drift between Studio versions, so operations resolve against
 * the server's ACTUAL tool list (live-discovered first, legacy names as
 * fallback) and arguments are adapted per real tool shape. Unknown
 * operations fail loudly — never guessed.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { StudioConnection } from '@nexus/shared'
import { join } from 'node:path'

export const DEFAULT_STUDIO_MCP_URL = 'http://127.0.0.1:43111/mcp'

/** Path of the real Studio MCP bridge (verified on this machine). */
export function studioMcpBatPath(): string {
  return join(process.env['LOCALAPPDATA'] ?? '', 'Roblox', 'mcp.bat')
}

/** Operation → candidate Studio tool names, most preferred first.
 *  The first names in each list are the REAL tools of the live Studio MCP
 *  bridge (discovered by probes on 2026-10-25); legacy names stay as
 *  fallback for other bridges. */
const TOOL_CANDIDATES = {
  getHierarchy: ['search_game_tree', 'get_studio_state', 'list_roblox_studios', 'get_hierarchy', 'get_data_model', 'list_children'],
  getInstance: ['inspect_instance', 'get_instance', 'get_instance_details', 'read_instance'],
  getSource: ['script_read', 'get_script_source', 'read_script', 'get_instance_source'],
  setSource: ['multi_edit', 'replace_script_source', 'set_script_source', 'edit_script'],
  setProperty: ['set_instance_properties', 'set_property', 'update_instance'],
  createInstance: ['create_instance', 'insert_asset'],
  deleteInstance: ['delete_instance'],
  executeLuau: ['execute_luau'],
} as const

export type StudioOperation = keyof typeof TOOL_CANDIDATES

/** 'ServerScriptService.Main' → 'game.ServerScriptService.Main' (dot notation). */
function toGamePath(path: string): string {
  return path.startsWith('game.') ? path : `game.${path}`
}

/** script_read returns 'L12: code' lines — strip the prefixes for raw source. */
function stripLineNumbers(text: string): string {
  return text
    .split('\n')
    .map((l) => l.replace(/^L\d+:\s?/, ''))
    .join('\n')
}

export class StudioMcpClient {
  private client: Client | null = null
  private tools: string[] = []
  /** Tools whose input schema declares studio_id (required when several Studio instances are open). */
  private studioScoped = new Set<string>()
  private url: string | null = null
  private transportKind: 'stdio' | 'http' | null = null
  private studioId: string | undefined
  private lastError: string | undefined

  get connection(): StudioConnection {
    return {
      state: this.client ? 'connected' : 'disconnected',
      serverName: this.client ? 'Roblox Studio MCP' : undefined,
      tools: this.tools,
      lastError: this.lastError,
      transport: this.transportKind ?? undefined,
    }
  }

  /**
   * Connect. No argument (or anything non-http) → REAL Studio via stdio
   * mcp.bat. An http://… argument selects the legacy Streamable HTTP branch.
   */
  async connect(target: string = 'stdio'): Promise<StudioConnection> {
    await this.disconnect()

    let transport
    if (target.startsWith('http')) {
      this.url = target
      this.transportKind = 'http'
      transport = new StreamableHTTPClientTransport(new URL(target))
    } else {
      this.url = null
      this.transportKind = 'stdio'
      transport = new StdioClientTransport({
        command: 'cmd.exe',
        args: ['/c', studioMcpBatPath()],
        stderr: 'pipe',
      })
    }

    const client = new Client({ name: 'nexus-desktop', version: '0.1.0' })
    try {
      await client.connect(transport, { timeout: 25_000 })
      const list = await client.listTools()
      this.tools = (list.tools ?? []).map((t) => t.name)
      this.studioScoped = new Set((list.tools ?? []).filter((t) => 'studio_id' in ((t.inputSchema as { properties?: object }).properties ?? {})).map((t) => t.name))
      this.client = client
      this.lastError = undefined
      console.log(`[studio-mcp] transport=${this.transportKind} tools(${this.tools.length}): ${this.tools.join(', ')}`)
      await this.discoverStudioId()
    } catch (e) {
      this.lastError = String(e)
      try {
        await client.close()
      } catch {
        /* already failed */
      }
      const hint =
        this.transportKind === 'stdio'
          ? `Cannot connect to the Roblox Studio MCP bridge (stdio: ${studioMcpBatPath()}). ` +
            'Ensure the bridge exists and Roblox Studio is running. Details: '
          : `Cannot connect to Roblox Studio MCP at ${target}. ` +
            'Ensure Roblox Studio is running with the MCP server enabled. Details: '
      throw new Error(hint + this.lastError)
    }
    return this.connection
  }

  /** Pick the first running Studio instance id when the bridge exposes one. */
  private async discoverStudioId(): Promise<void> {
    if (!this.tools.includes('list_roblox_studios')) return
    try {
      const res = await this.requireClient().callTool({ name: 'list_roblox_studios', arguments: {} })
      const text = this.contentToText(res.content)
      // bridge returns either JSON or human text; parse leniently
      try {
        const parsed = JSON.parse(text) as unknown
        const arr = Array.isArray(parsed) ? parsed : ((parsed as { studios?: unknown[] }).studios ?? [])
        const studios = arr as Array<{ id?: string; studio_id?: string; name?: string | null }>
        // an instance without a name is a Studio window with no place open (start page) — prefer one with a place
        const pick = studios.find((s) => s.name) ?? studios[0]
        this.studioId = pick?.id ?? pick?.studio_id
      } catch {
        const m = /"id"\s*:\s*"([^"]+)"/.exec(text) ?? /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(text)
        this.studioId = m?.[1]
      }
      console.log(`[studio-mcp] studio_id=${this.studioId ?? '(not reported)'}`)
    } catch {
      this.studioId = undefined
    }
  }

  /**
   * Adopt an already-connected Client (used by tests that connect over an
   * in-memory transport instead of stdio/http).
   */
  async adopt(client: Client): Promise<StudioConnection> {
    const list = await client.listTools()
    this.tools = (list.tools ?? []).map((t) => t.name)
    this.studioScoped = new Set((list.tools ?? []).filter((t) => 'studio_id' in ((t.inputSchema as { properties?: object }).properties ?? {})).map((t) => t.name))
    this.client = client
    this.lastError = undefined
    return this.connection
  }

  async disconnect(): Promise<StudioConnection> {
    if (this.client) {
      try {
        await this.client.close()
      } catch {
        /* ignore */
      }
    }
    this.client = null
    this.tools = []
    this.studioId = undefined
    return this.connection
  }

  /** Resolve an operation to an available tool name; error if none. */
  resolveTool(op: StudioOperation): string {
    const candidates = TOOL_CANDIDATES[op] as readonly string[]
    for (const name of candidates) {
      if (this.tools.includes(name)) return name
    }
    throw new Error(
      `Studio MCP server does not expose a tool for "${op}" ` +
        `(looked for: ${candidates.join(', ')}). Available: ${this.tools.join(', ') || '(none)'}`,
    )
  }

  private requireClient(): Client {
    if (!this.client) throw new Error('Studio MCP not connected')
    return this.client
  }

  private contentToText(content: unknown): string {
    if (Array.isArray(content)) {
      return content
        .filter((c) => (c as { type?: string }).type === 'text')
        .map((c) => (c as { text?: string }).text ?? '')
        .join('\n')
    }
    return ''
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const client = this.requireClient()
    const scoped = this.studioId && this.studioScoped.has(name) && args['studio_id'] === undefined
    const result = await client.callTool({ name, arguments: scoped ? { ...args, studio_id: this.studioId } : args })
    if (result.isError) {
      throw new Error(`Studio tool ${name} failed: ${JSON.stringify(result.content).slice(0, 500)}`)
    }
    return result.content
  }

  /** Instance path "ServerScriptService.Main" → Studio tool args. */
  static pathArgs(path: string): { path: string; name?: string; instancePath?: string } {
    return { path, name: path, instancePath: path }
  }

  async getHierarchy(path?: string): Promise<unknown> {
    const tool = this.resolveTool('getHierarchy')
    if (tool === 'search_game_tree') {
      return this.callTool(tool, {
        datamodel_type: 'Edit',
        head_limit: 200,
        ...(path ? { search_term: path } : {}),
      })
    }
    return this.callTool(tool, path ? StudioMcpClient.pathArgs(path) : {})
  }

  async getInstance(path: string): Promise<unknown> {
    const tool = this.resolveTool('getInstance')
    if (tool === 'inspect_instance') {
      return this.callTool(tool, { path: toGamePath(path) })
    }
    return this.callTool(tool, StudioMcpClient.pathArgs(path))
  }

  async getScriptSource(path: string): Promise<string | undefined> {
    const tool = this.resolveTool('getSource')
    if (tool === 'script_read') {
      const content = await this.callTool(tool, {
        target_file: toGamePath(path),
        studio_id: this.studioId,
        should_read_entire_file: true,
      })
      return stripLineNumbers(this.contentToText(content))
    }
    const content = (await this.callTool(tool, StudioMcpClient.pathArgs(path))) as
      | Array<{ type: string; text?: string }>
      | undefined
    if (Array.isArray(content)) {
      return content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n')
    }
    return undefined
  }

  /**
   * Replace a script's whole source.
   * Real bridge (multi_edit) replaces old→new; when the caller does not know
   * the previous source, it is fetched first (the safe-edit pipeline always
   * has a snapshot, but this keeps the client usable standalone).
   */
  async setScriptSource(path: string, source: string, oldSource?: string): Promise<void> {
    const tool = this.resolveTool('setSource')
    if (tool === 'multi_edit') {
      const previous = oldSource !== undefined ? oldSource : await this.getScriptSource(path).catch(() => '')
      await this.callTool(tool, {
        file_path: toGamePath(path),
        datamodel_type: 'Edit',
        studio_id: this.studioId,
        edits: [{ old_string: previous ?? '', new_string: source }],
      })
      return
    }
    await this.callTool(tool, { ...StudioMcpClient.pathArgs(path), source, newSource: source, content: source })
  }

  async setProperty(path: string, property: string, value: unknown): Promise<void> {
    const tool = this.resolveTool('setProperty')
    await this.callTool(tool, {
      ...StudioMcpClient.pathArgs(path),
      properties: { [property]: value },
      property,
      value,
    })
  }

  async createInstance(parent: string, className: string, name: string, properties: Record<string, unknown> = {}): Promise<void> {
    const tool = this.resolveTool('createInstance')
    if (tool === 'insert_asset') {
      throw new Error(
        'The live Studio bridge exposes insert_asset (asset ids), not generic instance creation. ' +
          'Use multi_edit (script creation) or execute_luau for structural changes.',
      )
    }
    await this.callTool(tool, { ...StudioMcpClient.pathArgs(parent), className, name, properties })
  }

  async deleteInstance(path: string): Promise<void> {
    const tool = this.resolveTool('deleteInstance')
    await this.callTool(tool, StudioMcpClient.pathArgs(path))
  }

  /**
   * Run generated Luau in the live place (STEP 4a: the real bridge's only
   * structural write path). `context` selects Edit/Client/Server; structural
   * edits must use the Edit context.
   */
  async executeLuau(code: string, context: 'Edit' | 'Client' | 'Server' = 'Edit'): Promise<string> {
    const tool = this.resolveTool('executeLuau')
    const content = await this.callTool(tool, { code, context })
    return this.contentToText(content)
  }

  hasExecuteLuau(): boolean {
    return this.tools.includes('execute_luau')
  }

  /**
   * True when the bridge exposes real (non-asset) structural tools, i.e.
   * create/set/delete can be called directly without the Luau codegen path.
   */
  hasNativeStructuralTools(): boolean {
    try {
      return this.resolveTool('createInstance') !== 'insert_asset' && this.resolveTool('deleteInstance') !== undefined
    } catch {
      return false
    }
  }

  /**
   * Snapshot an instance's property values (best-effort) for the pre-change
   * snapshot. Uses inspect_instance on the real bridge; returns {} when the
   * bridge exposes no inspector or the instance does not exist.
   */
  async snapshotProperties(path: string): Promise<Record<string, unknown>> {
    try {
      const raw = await this.getInstance(path)
      const text = this.contentToText(raw as unknown[])
      const parsed = JSON.parse(text) as unknown
      if (parsed && typeof parsed === 'object') {
        const o = parsed as Record<string, unknown>
        if (o['properties'] && typeof o['properties'] === 'object') return o['properties'] as Record<string, unknown>
        return o
      }
      return {}
    } catch {
      return {}
    }
  }
}
