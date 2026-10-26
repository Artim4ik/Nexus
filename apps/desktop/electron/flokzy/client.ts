/**
 * Flokzy Core REST API Client.
 *
 * Connects NEXUS to Flokzy (flokzy.com / noir-monorepo/products/flokzy)
 * with zero-configuration discovery via environment variables, ~/.flokzy/mcp.env,
 * or ~/.claude.json.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'
import type {
  CreateFlokzyKnowledgePageInput,
  FlokzyConfig,
  FlokzyConfigSource,
  FlokzyKnowledgeContext,
  FlokzyKnowledgeHit,
  FlokzyKnowledgePageDetail,
  FlokzyProject,
  FlokzyTask,
  FlokzyWhoAmI,
} from '@nexus/shared'

export const DEFAULT_FLOKZY_BASE_URL = 'https://api.flokzy.com'
export const DEFAULT_FLOKZY_WEB_URL = 'https://flokzy.com'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class FlokzyApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly detail: string,
    public readonly endpoint?: string,
  ) {
    super(`Flokzy API Error [${status}]: ${detail}${endpoint ? ` (${endpoint})` : ''}`)
    this.name = 'FlokzyApiError'
  }
}

export interface ResolveConfigOptions {
  override?: Partial<FlokzyConfig>
  env?: Record<string, string | undefined>
  mcpEnvPath?: string
  claudeJsonPath?: string
}

/**
 * Normalizes baseUrl by trimming whitespace, trailing slashes, and stripping
 * /api/v1 if included so path concatenation is consistent.
 */
export function normalizeBaseUrl(url?: string): string {
  if (!url || !url.trim()) return DEFAULT_FLOKZY_BASE_URL
  let clean = url.trim().replace(/\/+$/, '')
  if (clean.endsWith('/api/v1')) {
    clean = clean.slice(0, -'/api/v1'.length)
  }
  return clean || DEFAULT_FLOKZY_BASE_URL
}

/**
 * Normalizes webUrl by trimming whitespace and trailing slashes.
 */
export function normalizeWebUrl(url?: string): string {
  if (!url || !url.trim()) return DEFAULT_FLOKZY_WEB_URL
  return url.trim().replace(/\/+$/, '') || DEFAULT_FLOKZY_WEB_URL
}

/**
 * Parses simple KEY=VALUE formatted env files (ignoring comments and blank lines).
 */
export function parseEnvFile(content: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const eqIdx = line.indexOf('=')
    if (eqIdx === -1) continue
    const key = line.slice(0, eqIdx).trim()
    let value = line.slice(eqIdx + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    result[key] = value
  }
  return result
}

/**
 * Auto-discovers Flokzy credentials and endpoints with hierarchical priority:
 * 1) Manual override passed directly
 * 2) process.env (FLOKZY_API_KEY, FLOKZY_BASE_URL, FLOKZY_WEB_URL)
 * 3) ~/.flokzy/mcp.env
 * 4) ~/.claude.json (mcpServers.flokzy.env.FLOKZY_API_KEY)
 */
export function resolveFlokzyConfig(options: ResolveConfigOptions = {}): FlokzyConfig {
  const { override, env = process.env, mcpEnvPath, claudeJsonPath } = options

  let apiKey = override?.apiKey?.trim() ?? ''
  let baseUrl = override?.baseUrl
  let webUrl = override?.webUrl
  let source: FlokzyConfigSource = 'manual'

  // If already fully provided by manual override
  if (apiKey) {
    return {
      apiKey,
      baseUrl: normalizeBaseUrl(baseUrl),
      webUrl: normalizeWebUrl(webUrl),
      source: 'manual',
    }
  }

  // 1) process.env
  if (env.FLOKZY_API_KEY?.trim()) {
    apiKey = env.FLOKZY_API_KEY.trim()
    baseUrl = baseUrl ?? env.FLOKZY_BASE_URL
    webUrl = webUrl ?? env.FLOKZY_WEB_URL
    source = 'env'
  }

  // 2) ~/.flokzy/mcp.env
  if (!apiKey) {
    const envFile = mcpEnvPath ?? join(homedir(), '.flokzy', 'mcp.env')
    try {
      if (existsSync(envFile)) {
        const parsed = parseEnvFile(readFileSync(envFile, 'utf8'))
        if (parsed.FLOKZY_API_KEY?.trim()) {
          apiKey = parsed.FLOKZY_API_KEY.trim()
          baseUrl = baseUrl ?? parsed.FLOKZY_BASE_URL
          webUrl = webUrl ?? parsed.FLOKZY_WEB_URL
          source = 'mcp.env'
        }
      }
    } catch {
      // Ignore file reading errors, continue to next fallback
    }
  }

  // 3) ~/.claude.json
  if (!apiKey) {
    const claudeFile = claudeJsonPath ?? join(homedir(), '.claude.json')
    try {
      if (existsSync(claudeFile)) {
        const content = JSON.parse(readFileSync(claudeFile, 'utf8'))
        const flokzyEnv = content?.mcpServers?.flokzy?.env
        if (flokzyEnv?.FLOKZY_API_KEY?.trim()) {
          apiKey = flokzyEnv.FLOKZY_API_KEY.trim()
          baseUrl = baseUrl ?? flokzyEnv.FLOKZY_BASE_URL
          webUrl = webUrl ?? flokzyEnv.FLOKZY_WEB_URL
          source = 'claude.json'
        }
      }
    } catch {
      // Ignore JSON parse errors, continue to defaults
    }
  }

  return {
    apiKey,
    baseUrl: normalizeBaseUrl(baseUrl),
    webUrl: normalizeWebUrl(webUrl),
    source: apiKey ? source : undefined,
  }
}

export interface FlokzyClientOptions extends ResolveConfigOptions {
  fetchFn?: typeof globalThis.fetch
}

export class FlokzyClient {
  private config: FlokzyConfig
  private fetchFn: typeof globalThis.fetch

  constructor(options: FlokzyClientOptions = {}) {
    this.config = resolveFlokzyConfig(options)
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis)
  }

  /**
   * Returns current resolved configuration.
   */
  public getConfig(): Readonly<FlokzyConfig> {
    return this.config
  }

  /**
   * Whether a non-empty API key is available.
   */
  public isConfigured(): boolean {
    return Boolean(this.config.apiKey)
  }

  /**
   * Low-level HTTP request helper to the Flokzy API.
   */
  public async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    options: {
      query?: Record<string, string | number | boolean | undefined | null>
      body?: unknown
      signal?: AbortSignal
    } = {},
  ): Promise<T> {
    if (!this.config.apiKey) {
      throw new FlokzyApiError(
        401,
        'Flokzy API key not found. Set FLOKZY_API_KEY, configure ~/.flokzy/mcp.env, or configure in ~/.claude.json.',
        path,
      )
    }

    const url = new URL(`${this.config.baseUrl}${path}`)
    if (options.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined && value !== null) {
          url.searchParams.set(key, String(value))
        }
      }
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.apiKey}`,
      Accept: 'application/json',
    }

    const init: RequestInit = {
      method,
      headers,
      signal: options.signal,
    }

    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(options.body)
    }

    let response: Response
    try {
      response = await this.fetchFn(url.toString(), init)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new FlokzyApiError(0, `Network request failed: ${msg}`, path)
    }

    if (!response.ok) {
      let detail = response.statusText || 'Request failed'
      try {
        const errorJson = (await response.json()) as { error?: string; message?: string; detail?: string }
        detail = errorJson.error || errorJson.message || errorJson.detail || detail
      } catch {
        // If not JSON, try text
        try {
          const text = await response.text()
          if (text) detail = text.slice(0, 300)
        } catch {
          // ignore
        }
      }
      throw new FlokzyApiError(response.status, detail, path)
    }

    if (response.status === 204) {
      return undefined as unknown as T
    }

    return (await response.json()) as T
  }

  /**
   * Retrieves identity and permissions for the current API key.
   */
  public async whoami(signal?: AbortSignal): Promise<FlokzyWhoAmI> {
    return this.request<FlokzyWhoAmI>('GET', '/api/v1/whoami', { signal })
  }

  /**
   * Lists projects within the workspace.
   */
  public async listProjects(opts?: { teamId?: string; signal?: AbortSignal }): Promise<FlokzyProject[]> {
    const res = await this.request<{ projects: FlokzyProject[] }>('GET', '/api/v1/projects', {
      query: { teamId: opts?.teamId },
      signal: opts?.signal,
    })
    return res.projects ?? []
  }

  /**
   * Lists tasks with optional filtering by project, team, status or priority.
   */
  public async listTasks(opts?: {
    projectId?: string
    limit?: number
    teamId?: string
    statusId?: string
    priority?: number
    signal?: AbortSignal
  }): Promise<FlokzyTask[]> {
    const res = await this.request<{ tasks: FlokzyTask[] }>('GET', '/api/v1/tasks', {
      query: {
        projectId: opts?.projectId,
        size: opts?.limit ?? 50,
        teamId: opts?.teamId,
        statusId: opts?.statusId,
        priority: opts?.priority,
      },
      signal: opts?.signal,
    })
    return res.tasks ?? []
  }

  /**
   * Creates a new task in the Flokzy workspace.
   */
  public async createTask(input: {
    title: string
    projectId?: string
    description?: string
    priority?: number
    statusId?: string
    signal?: AbortSignal
  }): Promise<FlokzyTask> {
    const res = await this.request<{ task: FlokzyTask }>('POST', '/api/v1/tasks', {
      body: {
        title: input.title,
        projectId: input.projectId,
        description: input.description,
        priority: input.priority,
        statusId: input.statusId,
      },
      signal: input.signal,
    })
    return res.task
  }

  /**
   * Updates an existing task in Flokzy.
   */
  public async updateTask(
    taskId: string,
    patch: {
      title?: string
      description?: string
      statusId?: string
      priority?: number
    },
    signal?: AbortSignal,
  ): Promise<FlokzyTask> {
    const res = await this.request<{ task: FlokzyTask }>('PATCH', `/api/v1/tasks/${taskId}`, {
      body: patch,
      signal,
    })
    return res.task
  }

  /**
   * Searches knowledge pages with query and limit.
   */
  public async searchKnowledge(
    query: string,
    limit = 25,
    signal?: AbortSignal,
  ): Promise<FlokzyKnowledgeHit[]> {
    const res = await this.request<{
      pages: Array<{
        id: string
        slug: string
        title: string
        projectId?: string | null
        tags?: string[]
        status?: string
        authorName?: string | null
        updatedAt?: string
        url?: string
      }>
      total: number
    }>('GET', '/api/v1/knowledge/pages', {
      query: { q: query || undefined, size: limit },
      signal,
    })

    return (res.pages ?? []).map((page) => ({
      id: page.id,
      slug: page.slug,
      title: page.title,
      projectId: page.projectId,
      tags: page.tags ?? [],
      status: page.status,
      author: page.authorName,
      updatedAt: page.updatedAt,
      url: page.url ?? `/app/knowledge?page=${page.id}`,
    }))
  }

  /**
   * Retrieves full details for a knowledge page (by UUID or slug/ref).
   */
  public async getKnowledgePage(idOrSlug: string, signal?: AbortSignal): Promise<FlokzyKnowledgePageDetail> {
    const trimmed = idOrSlug.trim()
    if (UUID_RE.test(trimmed)) {
      return this.request<FlokzyKnowledgePageDetail>('GET', `/api/v1/knowledge/pages/${encodeURIComponent(trimmed)}`, {
        signal,
      })
    }

    try {
      return await this.request<FlokzyKnowledgePageDetail>('GET', '/api/v1/knowledge/pages/by-ref', {
        query: { ref: trimmed },
        signal,
      })
    } catch (err: unknown) {
      if (err instanceof FlokzyApiError && err.status === 404) {
        // Fallback to direct path in case api-server supports slug on the main endpoint
        return this.request<FlokzyKnowledgePageDetail>(
          'GET',
          `/api/v1/knowledge/pages/${encodeURIComponent(trimmed)}`,
          { signal },
        )
      }
      throw err
    }
  }

  /**
   * Assembles a bounded context package for a given project or task.
   */
  public async getKnowledgeContext(opts: {
    project?: string
    task?: string
    budget?: number
    signal?: AbortSignal
  }): Promise<FlokzyKnowledgeContext> {
    if (opts.project) {
      return this.request<FlokzyKnowledgeContext>(
        'GET',
        `/api/v1/knowledge/context/project/${encodeURIComponent(opts.project.trim())}`,
        {
          query: { budget: opts.budget },
          signal: opts.signal,
        },
      )
    }

    if (opts.task) {
      return this.request<FlokzyKnowledgeContext>(
        'GET',
        `/api/v1/knowledge/context/task/${encodeURIComponent(opts.task.trim())}`,
        {
          query: { budget: opts.budget },
          signal: opts.signal,
        },
      )
    }

    throw new Error('Either project or task must be specified for getKnowledgeContext')
  }

  /**
   * Creates a new durable knowledge page in the Flokzy workspace.
   */
  public async createKnowledgePage(
    input: CreateFlokzyKnowledgePageInput,
    signal?: AbortSignal,
  ): Promise<FlokzyKnowledgePageDetail> {
    return this.request<FlokzyKnowledgePageDetail>('POST', '/api/v1/knowledge/pages', {
      body: {
        title: input.title,
        body: input.body,
        tags: input.tags,
        projectId: input.projectId,
        parentId: input.parentId,
        pinned: input.pinned,
      },
      signal,
    })
  }
}

/**
 * Persists an API key (and optional custom endpoints) into ~/.flokzy/mcp.env
 * and synchronizes with ~/.gemini/config/mcp_config.json if present.
 */
export function saveFlokzyApiKeyToEnv(apiKey: string, baseUrl?: string, webUrl?: string): void {
  const envPath = join(homedir(), '.flokzy', 'mcp.env')
  const dir = dirname(envPath)
  mkdirSync(dir, { recursive: true })

  let content = ''
  if (existsSync(envPath)) {
    content = readFileSync(envPath, 'utf8')
  }

  const trimmedKey = apiKey.trim()
  if (/^FLOKZY_API_KEY=.*$/m.test(content)) {
    content = content.replace(/^FLOKZY_API_KEY=.*$/m, `FLOKZY_API_KEY=${trimmedKey}`)
  } else {
    content += `\nFLOKZY_API_KEY=${trimmedKey}\n`
  }

  if (baseUrl) {
    const trimmedBase = baseUrl.trim()
    if (/^FLOKZY_BASE_URL=.*$/m.test(content)) {
      content = content.replace(/^FLOKZY_BASE_URL=.*$/m, `FLOKZY_BASE_URL=${trimmedBase}`)
    } else {
      content += `FLOKZY_BASE_URL=${trimmedBase}\n`
    }
  }

  if (webUrl) {
    const trimmedWeb = webUrl.trim()
    if (/^FLOKZY_WEB_URL=.*$/m.test(content)) {
      content = content.replace(/^FLOKZY_WEB_URL=.*$/m, `FLOKZY_WEB_URL=${trimmedWeb}`)
    } else {
      content += `FLOKZY_WEB_URL=${trimmedWeb}\n`
    }
  }

  writeFileSync(envPath, content, { mode: 0o600 })

  // Synchronize with ~/.gemini/config/mcp_config.json if present
  try {
    const geminiMcp = join(homedir(), '.gemini', 'config', 'mcp_config.json')
    if (existsSync(geminiMcp)) {
      const geminiContent = readFileSync(geminiMcp, 'utf8')
      const updated = geminiContent.replace(
        /Authorization: Bearer [^\"]+/,
        `Authorization: Bearer ${trimmedKey}`,
      )
      if (updated !== geminiContent) {
        writeFileSync(geminiMcp, updated)
      }
    }
  } catch {
    // Non-fatal
  }
}
