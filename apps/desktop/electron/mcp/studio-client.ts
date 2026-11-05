/**
 * Roblox Studio MCP client.
 *
 * Two transports:
 *  - stdio (DEFAULT): spawns the REAL Roblox Studio bridge via
 *    `cmd.exe /c cd /d "%LOCALAPPDATA%\\Roblox" && .\\mcp.bat`
 *    (Roblox Studio Assistant Settings -> MCP Servers, JSON-RPC over stdio).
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
import type { StudioConnection, EditOp } from '@nexus/shared'
import { join } from 'node:path'
import { existsSync } from 'node:fs'

export const DEFAULT_STUDIO_MCP_URL = 'http://127.0.0.1:43111/mcp'

/** Never display untrusted MCP child stderr (which can contain environment secrets). */
export function describeStudioMcpFailure(error: unknown, stderr = ''): string {
  const detail = String(error instanceof Error ? error.message : error) + '\n' + stderr
  if (/not recognized as an internal or external command|The system cannot find the path specified|cannot find the file specified/i.test(detail)) {
    return 'Roblox Studio MCP launcher failed. Verify %LOCALAPPDATA%\\Roblox\\mcp.bat; update Studio if missing or malformed.'
  }
  if (/EADDRINUSE|13469|address already in use/i.test(detail)) {
    return 'Roblox Studio MCP port 13469 is occupied. Close the conflicting application and restart Studio.'
  }
  if (/No Roblox Studio instances are connected|no studio instances/i.test(detail)) {
    return 'Roblox Studio MCP bridge is reachable, but no Studio place is connected. Open a place and enable MCP in Assistant settings.'
  }
  return 'Roblox Studio MCP did not complete its stdio handshake. Check Studio Assistant → MCP Servers, mcp.bat, and restart Studio.'
}


/** Path of the real Studio MCP bridge (verified on this machine). */
export function studioMcpBatPath(): string {
  return join(process.env['LOCALAPPDATA'] ?? '', 'Roblox', 'mcp.bat')
}

/**
 * Matches the Windows MCP command shown in Studio -> Assistant Settings ->
 * MCP Servers. The Roblox directory is quoted because Windows user profiles
 * may contain spaces. Only fixed command literals are passed to cmd.exe;
 * no task text, project path or user-provided command is interpolated.
 */
export function studioMcpWindowsStdioOptions() {
  return {
    command: 'cmd.exe',
    args: ['/c', 'cd /d "%LOCALAPPDATA%\\Roblox" && .\\mcp.bat'],
    stderr: 'pipe' as const,
  }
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
  executeLuau: ['execute_luau', 'run_luau', 'exec_luau'],
  startStopPlay: ['start_stop_play', 'play_solo', 'start_play'],
  getConsoleOutput: ['get_console_output', 'get_console_logs', 'read_console_logs'],
  characterNavigation: ['character_navigation', 'navigate_character'],
  userKeyboardInput: ['user_keyboard_input', 'keyboard_input'],
  screenCapture: ['screen_capture', 'capture_screen'],
  getStudioState: ['get_studio_state', 'list_roblox_studios'],
} as const

export type StudioOperation = keyof typeof TOOL_CANDIDATES

/** Strictly validate numeric constructor arguments before interpolating into Luau. */
function finiteLuauNumber(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError('Studio property components must be finite numbers')
  }
  return value
}

/** Serialize a JS value to a valid Luau literal or constructor. */
export function toLuauValue(val: unknown): string {
  if (val === null || val === undefined) return 'nil'
  if (typeof val === 'boolean') return val ? 'true' : 'false'
  if (typeof val === 'number') return String(finiteLuauNumber(val))
  if (typeof val === 'string') return JSON.stringify(val)
  if (Array.isArray(val)) {
    return `{ ${val.map(toLuauValue).join(', ')} }`
  }
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>
    if ('X' in obj && 'Y' in obj) {
      const x = obj['X']
      const y = obj['Y']
      if (x !== null && y !== null && typeof x === 'object' && typeof y === 'object' &&
          !Array.isArray(x) && !Array.isArray(y)) {
        const xDim = x as Record<string, unknown>
        const yDim = y as Record<string, unknown>
        return `UDim2.new(${finiteLuauNumber(xDim['Scale'] ?? 0)}, ${finiteLuauNumber(xDim['Offset'] ?? 0)}, ${finiteLuauNumber(yDim['Scale'] ?? 0)}, ${finiteLuauNumber(yDim['Offset'] ?? 0)})`
      }
      if ('Z' in obj) {
        return `Vector3.new(${finiteLuauNumber(obj['X'])}, ${finiteLuauNumber(obj['Y'])}, ${finiteLuauNumber(obj['Z'])})`
      }
      return `Vector2.new(${finiteLuauNumber(obj['X'])}, ${finiteLuauNumber(obj['Y'])})`
    }
    if ('scale' in obj && 'offset' in obj) {
      return `UDim.new(${finiteLuauNumber(obj['scale'] ?? 0)}, ${finiteLuauNumber(obj['offset'] ?? 0)})`
    }
    if ('R' in obj && 'G' in obj && 'B' in obj) {
      const r = finiteLuauNumber(obj['R'])
      const g = finiteLuauNumber(obj['G'])
      const b = finiteLuauNumber(obj['B'])
      if (r <= 1 && g <= 1 && b <= 1 && (r > 0 || g > 0 || b > 0)) {
        return `Color3.new(${r}, ${g}, ${b})`
      }
      return `Color3.fromRGB(${r}, ${g}, ${b})`
    }
    const entries = Object.entries(obj).map(([k, v]) => `[${JSON.stringify(k)}] = ${toLuauValue(v)}`)
    return `{ ${entries.join(', ')} }`
  }
  return 'nil'
}

export function buildCreateInstanceLuau(
  parentPath: string,
  className: string,
  name: string,
  properties: Record<string, unknown> = {},
  editId?: string,
): string {
  const lines: string[] = [
    'local function resolve(p)',
    '  local cur = game',
    '  for part in string.gmatch(p, "[^.]+") do',
    '    if part ~= "game" then',
    '      cur = cur:FindFirstChild(part)',
    '      if not cur then return nil, "Path not found: " .. p end',
    '    end',
    '  end',
    '  return cur',
    'end',
    '',
    `local parent, err = resolve(${JSON.stringify(parentPath)})`,
    'if not parent then error(err or "Parent not found") end',
    '',
    `local inst = Instance.new(${JSON.stringify(className)})`,
    `inst.Name = ${JSON.stringify(name)}`,
  ]
  if (editId) {
    lines.push(`inst:SetAttribute("NexusEditId", ${JSON.stringify(editId)})`)
  }
  for (const [k, v] of Object.entries(properties)) {
    if (k === 'Name' || k === 'Parent') continue
    lines.push(`pcall(function() inst[${JSON.stringify(k)}] = ${toLuauValue(v)} end)`)
  }
  lines.push('inst.Parent = parent')
  lines.push('return inst:GetFullName()')
  return lines.join('\n')
}

export function buildSetPropertyLuau(path: string, property: string, value: unknown): string {
  return [
    'local function resolve(p)',
    '  local cur = game',
    '  for part in string.gmatch(p, "[^.]+") do',
    '    if part ~= "game" then',
    '      cur = cur:FindFirstChild(part)',
    '      if not cur then return nil, "Path not found: " .. p end',
    '    end',
    '  end',
    '  return cur',
    'end',
    '',
    `local inst, err = resolve(${JSON.stringify(path)})`,
    'if not inst then error(err or "Instance not found") end',
    `inst[${JSON.stringify(property)}] = ${toLuauValue(value)}`,
    'return true',
  ].join('\n')
}

export function buildDeleteInstanceLuau(path: string): string {
  return [
    'local function resolve(p)',
    '  local cur = game',
    '  for part in string.gmatch(p, "[^.]+") do',
    '    if part ~= "game" then',
    '      cur = cur:FindFirstChild(part)',
    '      if not cur then return nil, "Path not found: " .. p end',
    '    end',
    '  end',
    '  return cur',
    'end',
    '',
    `local inst = resolve(${JSON.stringify(path)})`,
    'if inst then',
    '  inst:Destroy()',
    '  return true',
    'end',
    'return false',
  ].join('\n')
}

export function buildRollbackByEditIdLuau(editId: string): string {
  return [
    `local targetEditId = ${JSON.stringify(editId)}`,
    'local deleted = 0',
    'local function sweep(parent)',
    '  for _, child in ipairs(parent:GetChildren()) do',
    '    if child:GetAttribute("NexusEditId") == targetEditId then',
    '      child:Destroy()',
    '      deleted = deleted + 1',
    '    else',
    '      sweep(child)',
    '    end',
    '  end',
    'end',
    'for _, service in ipairs(game:GetChildren()) do',
    '  pcall(function() sweep(service) end)',
    'end',
    'return deleted',
  ].join('\n')
}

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

  get currentStudioId(): string | undefined {
    return this.studioId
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
      if (process.platform === 'win32' && !existsSync(studioMcpBatPath())) {
        this.lastError = 'Roblox Studio MCP bridge is missing. Update Roblox Studio, open a place, and enable Assistant → MCP Servers → Enable Studio as MCP server.'
        throw new Error(this.lastError)
      }
      transport = new StdioClientTransport(studioMcpWindowsStdioOptions())
    }

    const client = new Client({ name: 'nexus-desktop', version: '0.1.0' })
    let diagnostics = ''
    let drained: unknown = null
    const drainStderr = () => {
      if (transport instanceof StdioClientTransport && transport.stderr && transport.stderr !== drained) {
        drained = transport.stderr
        transport.stderr.on('data', (chunk: Buffer | string) => {
          diagnostics = (diagnostics + String(chunk)).slice(-4096)
        })
      }
    }
    drainStderr()
    transport.onclose = () => {
      if (this.client !== client) return
      this.client = null
      this.tools = []
      this.studioId = undefined
      this.lastError = describeStudioMcpFailure('Studio MCP connection closed', diagnostics)
    }
    try {
      const connecting = client.connect(transport, { timeout: 25_000 })
      drainStderr()
      await connecting
      drainStderr()
      const list = await client.listTools()
      this.tools = (list.tools ?? []).map((t) => t.name)
      this.studioScoped = new Set((list.tools ?? []).filter((t) => 'studio_id' in ((t.inputSchema as { properties?: object }).properties ?? {})).map((t) => t.name))
      this.client = client
      this.lastError = undefined
      console.log(`[studio-mcp] transport=${this.transportKind} tools(${this.tools.length}): ${this.tools.join(', ')}`)
      await this.discoverStudioId()
    } catch (e) {
      this.lastError = this.transportKind === 'stdio'
        ? describeStudioMcpFailure(e, diagnostics)
        : 'Could not connect to Roblox Studio HTTP MCP. Check the configured endpoint and server.'
      try {
        await client.close()
      } catch {
        /* already failed */
      }
      throw new Error(this.lastError)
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

  canExecuteLuau(): boolean {
    return TOOL_CANDIDATES.executeLuau.some((t) => this.tools.includes(t))
  }

  hasExecuteLuau(): boolean {
    return this.canExecuteLuau()
  }

  hasNativeStructuralTools(): boolean {
    return TOOL_CANDIDATES.createInstance.some((t) => this.tools.includes(t))
  }

  async executeLuau(code: string, datamodelType: 'Edit' | 'Client' | 'Server' = 'Edit'): Promise<unknown> {
    const tool = this.resolveTool('executeLuau')
    return this.callTool(tool, {
      code,
      datamodel_type: datamodelType,
    })
  }

  async setProperty(path: string, property: string, value: unknown): Promise<void> {
    const hasNative = ['set_instance_properties', 'set_property', 'update_instance'].some((t) => this.tools.includes(t))
    if (hasNative) {
      const tool = this.resolveTool('setProperty')
      await this.callTool(tool, {
        ...StudioMcpClient.pathArgs(path),
        properties: { [property]: value },
        property,
        value,
      })
      return
    }
    if (this.canExecuteLuau()) {
      const luau = buildSetPropertyLuau(path, property, value)
      await this.executeLuau(luau, 'Edit')
      return
    }
    const tool = this.resolveTool('setProperty')
    await this.callTool(tool, {
      ...StudioMcpClient.pathArgs(path),
      properties: { [property]: value },
      property,
      value,
    })
  }

  async createInstance(parent: string, className: string, name: string, properties: Record<string, unknown> = {}, editId?: string): Promise<void> {
    if (this.tools.includes('create_instance')) {
      await this.callTool('create_instance', { ...StudioMcpClient.pathArgs(parent), className, name, properties })
      return
    }
    if (this.canExecuteLuau()) {
      const luau = buildCreateInstanceLuau(parent, className, name, properties, editId)
      await this.executeLuau(luau, 'Edit')
      return
    }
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
    if (this.tools.includes('delete_instance')) {
      await this.callTool('delete_instance', StudioMcpClient.pathArgs(path))
      return
    }
    if (this.canExecuteLuau()) {
      const luau = buildDeleteInstanceLuau(path)
      await this.executeLuau(luau, 'Edit')
      return
    }
    const tool = this.resolveTool('deleteInstance')
    await this.callTool(tool, StudioMcpClient.pathArgs(path))
  }

  /**
   * Best-effort property snapshot via inspect_instance (STEP 4a): captured
   * BEFORE structural edits so rollback can restore values. Returns {}
   * when the bridge has no inspector or the instance does not exist.
   */
  async snapshotProperties(path: string): Promise<Record<string, unknown>> {
    try {
      const raw = await this.getInstance(path)
      const text = Array.isArray(raw)
        ? raw.filter((c) => (c as { type?: string }).type === 'text').map((c) => (c as { text?: string }).text ?? '').join('\n')
        : ''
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

  /** Restore snapshotted property values (best-effort, one script per path). */
  async restoreProperties(restores: Array<{ path: string; properties: Record<string, unknown> }>): Promise<void> {
    for (const restore of restores) {
      for (const [k, v] of Object.entries(restore.properties)) {
        if (k === 'Name' || k === 'Parent') continue
        try {
          await this.executeLuau(buildSetPropertyLuau(restore.path, k, v), 'Edit')
        } catch {
          /* best-effort: snapshot remains for manual restore */
        }
      }
    }
  }

  async rollbackByEditId(editId: string): Promise<void> {
    if (this.canExecuteLuau()) {
      const luau = buildRollbackByEditIdLuau(editId)
      await this.executeLuau(luau, 'Edit')
    }
  }

  async startPlay(studioId?: string): Promise<void> {
    const tool = this.resolveTool('startStopPlay')
    await this.callTool(tool, { is_start: true, ...(studioId ? { studio_id: studioId } : {}) })
  }

  async stopPlay(studioId?: string): Promise<void> {
    const tool = this.resolveTool('startStopPlay')
    await this.callTool(tool, { is_start: false, ...(studioId ? { studio_id: studioId } : {}) })
  }

  async getConsoleOutput(studioId?: string): Promise<Array<{ type: string; message: string; timestamp?: string }>> {
    if (!this.tools.some((t) => (TOOL_CANDIDATES.getConsoleOutput as readonly string[]).includes(t))) return []
    const tool = this.resolveTool('getConsoleOutput')
    const raw = await this.callTool(tool, studioId ? { studio_id: studioId } : {})
    const text = this.contentToText(raw)
    try {
      const parsed = JSON.parse(text)
      if (Array.isArray(parsed)) return parsed
      if (Array.isArray(parsed?.logs)) return parsed.logs
      if (Array.isArray(parsed?.output)) return parsed.output
    } catch {
      if (text.trim()) {
        return text.split('\n').filter(Boolean).map((line) => ({
          type: line.toLowerCase().includes('error') ? 'error' : line.toLowerCase().includes('warn') ? 'warning' : 'output',
          message: line,
        }))
      }
    }
    return []
  }

  async characterNavigation(target: { x: number; y: number; z: number }, studioId?: string): Promise<void> {
    if (!this.tools.some((t) => (TOOL_CANDIDATES.characterNavigation as readonly string[]).includes(t))) return
    const tool = this.resolveTool('characterNavigation')
    await this.callTool(tool, { destination: [target.x, target.y, target.z], ...(studioId ? { studio_id: studioId } : {}) })
  }

  async userKeyboardInput(keys: string[], durationMs = 500, studioId?: string): Promise<void> {
    if (!this.tools.some((t) => (TOOL_CANDIDATES.userKeyboardInput as readonly string[]).includes(t))) return
    const tool = this.resolveTool('userKeyboardInput')
    await this.callTool(tool, { keys, duration_ms: durationMs, ...(studioId ? { studio_id: studioId } : {}) })
  }

  async captureScreen(captureId = `nexus_capture_${Date.now()}`, studioId?: string): Promise<{ mimeType: string; data: string } | null> {
    if (!this.tools.some((t) => (TOOL_CANDIDATES.screenCapture as readonly string[]).includes(t))) return null
    const tool = this.resolveTool('screenCapture')
    const raw = await this.callTool(tool, { capture_id: captureId, ...(studioId ? { studio_id: studioId } : {}) })
    if (Array.isArray(raw)) {
      const img = (raw as Array<{ type?: string; mimeType?: string; data?: string }>).find((c) => c.type === 'image')
      if (img?.data) return { mimeType: img.mimeType ?? 'image/jpeg', data: img.data }
    }
    return null
  }

  async getActivePlaceInfo(studioId?: string): Promise<{ studioId: string; placeId?: number; placeName?: string } | null> {
    if (!this.tools.some((t) => (TOOL_CANDIDATES.getStudioState as readonly string[]).includes(t))) {
      return this.studioId ? { studioId: this.studioId } : null
    }
    const tool = this.resolveTool('getStudioState')
    const raw = await this.callTool(tool, studioId ? { studio_id: studioId } : {})
    const text = this.contentToText(raw)
    try {
      const parsed = JSON.parse(text)
      const studios = parsed?.studios ?? (Array.isArray(parsed) ? parsed : [parsed])
      const target = (studioId ? studios.find((s: any) => s.id === studioId || s.studio_id === studioId) : studios[0]) ?? studios[0]
      if (target) {
        return {
          studioId: target.id ?? target.studio_id ?? this.studioId ?? 'studio_0',
          placeId: target.place_id ?? target.placeId,
          placeName: target.name ?? target.place_name,
        }
      }
    } catch { /* ignore */ }
    return this.studioId ? { studioId: this.studioId } : null
  }
}
