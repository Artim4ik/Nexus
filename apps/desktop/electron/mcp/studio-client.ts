/**
 * Roblox Studio MCP client.
 *
 * Talks to Studio's built-in MCP server (Streamable HTTP on localhost).
 * Tool names can drift between Studio versions, so operations resolve
 * against the server's ACTUAL tool list with candidate fallbacks and fail
 * loudly (never guesses blindly at destructive operations).
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { StudioConnection } from '@nexus/shared'

export const DEFAULT_STUDIO_MCP_URL = 'http://127.0.0.1:43111/mcp'

/** Operation → candidate Studio tool names, most preferred first. */
const TOOL_CANDIDATES = {
  getHierarchy: ['get_hierarchy', 'get_data_model', 'list_children'],
  getInstance: ['get_instance', 'get_instance_details', 'read_instance'],
  getSource: ['get_script_source', 'read_script', 'get_instance_source'],
  setSource: ['replace_script_source', 'set_script_source', 'edit_script'],
  setProperty: ['set_instance_properties', 'set_property', 'update_instance'],
  createInstance: ['create_instance'],
  deleteInstance: ['delete_instance'],
} as const

export type StudioOperation = keyof typeof TOOL_CANDIDATES

export class StudioMcpClient {
  private client: Client | null = null
  private tools: string[] = []
  private url: string = DEFAULT_STUDIO_MCP_URL
  private lastError: string | undefined

  get connection(): StudioConnection {
    return {
      state: this.client ? 'connected' : 'disconnected',
      serverName: this.client ? 'Roblox Studio MCP' : undefined,
      tools: this.tools,
      lastError: this.lastError,
    }
  }

  async connect(url: string = DEFAULT_STUDIO_MCP_URL): Promise<StudioConnection> {
    await this.disconnect()
    this.url = url
    const client = new Client({ name: 'nexus-desktop', version: '0.1.0' })
    const transport = new StreamableHTTPClientTransport(new URL(url))
    try {
      await client.connect(transport)
      const list = await client.listTools()
      this.tools = (list.tools ?? []).map((t) => t.name)
      this.client = client
      this.lastError = undefined
    } catch (e) {
      this.lastError = String(e)
      try {
        await client.close()
      } catch {
        /* already failed */
      }
      throw new Error(
        `Cannot connect to Roblox Studio MCP at ${url}. ` +
          'Ensure Roblox Studio is running with the MCP server enabled ' +
          '(File → Preferences → Studio → Enable MCP Server). Details: ' +
          this.lastError,
      )
    }
    return this.connection
  }

  /**
   * Adopt an already-connected Client (used by tests that connect over an
   * in-memory transport instead of HTTP).
   */
  async adopt(client: Client): Promise<StudioConnection> {
    const list = await client.listTools()
    this.tools = (list.tools ?? []).map((t) => t.name)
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

  async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const client = this.requireClient()
    const result = await client.callTool({ name, arguments: args })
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
    return this.callTool(tool, path ? StudioMcpClient.pathArgs(path) : {})
  }

  async getInstance(path: string): Promise<unknown> {
    const tool = this.resolveTool('getInstance')
    return this.callTool(tool, StudioMcpClient.pathArgs(path))
  }

  async getScriptSource(path: string): Promise<string | undefined> {
    const tool = this.resolveTool('getSource')
    const content = (await this.callTool(tool, StudioMcpClient.pathArgs(path))) as
      | Array<{ type: string; text?: string }>
      | undefined
    if (Array.isArray(content)) {
      return content.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('\n')
    }
    return undefined
  }

  async setScriptSource(path: string, source: string): Promise<void> {
    const tool = this.resolveTool('setSource')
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
    await this.callTool(tool, { ...StudioMcpClient.pathArgs(parent), className, name, properties })
  }

  async deleteInstance(path: string): Promise<void> {
    const tool = this.resolveTool('deleteInstance')
    await this.callTool(tool, StudioMcpClient.pathArgs(path))
  }
}
