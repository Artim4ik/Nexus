import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  FlokzyClient,
  FlokzyApiError,
  normalizeBaseUrl,
  normalizeWebUrl,
  parseEnvFile,
  resolveFlokzyConfig,
} from '../electron/flokzy/client.js'
import { runCli } from '../electron/flokzy/cli.js'
import type { FlokzyWhoAmI, FlokzyProject, FlokzyTask, FlokzyKnowledgePageDetail, FlokzyKnowledgeContext } from '@nexus/shared'

describe('Flokzy Config Discovery & Helpers', () => {
  let tmp: string

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'nexus-flokzy-test-'))
  })

  afterEach(() => {
    rmSync(tmp, { recursive: true, force: true })
  })

  it('normalizes base URLs correctly', () => {
    expect(normalizeBaseUrl('https://api.flokzy.com')).toBe('https://api.flokzy.com')
    expect(normalizeBaseUrl('https://api.flokzy.com/')).toBe('https://api.flokzy.com')
    expect(normalizeBaseUrl('https://api.flokzy.com/api/v1')).toBe('https://api.flokzy.com')
    expect(normalizeBaseUrl('https://api.flokzy.com/api/v1/')).toBe('https://api.flokzy.com')
    expect(normalizeBaseUrl('http://localhost:8080/')).toBe('http://localhost:8080')
    expect(normalizeBaseUrl('')).toBe('https://api.flokzy.com')
  })

  it('normalizes web URLs correctly', () => {
    expect(normalizeWebUrl('https://flokzy.com/')).toBe('https://flokzy.com')
    expect(normalizeWebUrl('')).toBe('https://flokzy.com')
  })

  it('parses env files with comments, quotes, and whitespace', () => {
    const content = `
# Comment line
FLOKZY_API_KEY="flkzy_quoted_secret"
FLOKZY_BASE_URL='http://localhost:3000'
FLOKZY_WEB_URL=http://localhost:5173
EMPTY_LINE=

# Another comment
`
    const parsed = parseEnvFile(content)
    expect(parsed.FLOKZY_API_KEY).toBe('flkzy_quoted_secret')
    expect(parsed.FLOKZY_BASE_URL).toBe('http://localhost:3000')
    expect(parsed.FLOKZY_WEB_URL).toBe('http://localhost:5173')
  })

  it('resolves config from environment variables (Priority 1)', () => {
    const config = resolveFlokzyConfig({
      env: {
        FLOKZY_API_KEY: 'flkzy_env_key',
        FLOKZY_BASE_URL: 'https://custom-api.flokzy.com',
        FLOKZY_WEB_URL: 'https://custom-web.flokzy.com',
      },
    })

    expect(config.apiKey).toBe('flkzy_env_key')
    expect(config.baseUrl).toBe('https://custom-api.flokzy.com')
    expect(config.webUrl).toBe('https://custom-web.flokzy.com')
    expect(config.source).toBe('env')
  })

  it('resolves config from ~/.flokzy/mcp.env (Priority 2)', () => {
    const mcpEnvPath = join(tmp, 'mcp.env')
    writeFileSync(
      mcpEnvPath,
      'FLOKZY_API_KEY=flkzy_mcp_file_key\nFLOKZY_BASE_URL=https://mcp-api.flokzy.com\n',
    )

    const config = resolveFlokzyConfig({
      env: {},
      mcpEnvPath,
      claudeJsonPath: join(tmp, 'nonexistent.json'),
    })

    expect(config.apiKey).toBe('flkzy_mcp_file_key')
    expect(config.baseUrl).toBe('https://mcp-api.flokzy.com')
    expect(config.source).toBe('mcp.env')
  })

  it('resolves config from ~/.claude.json (Priority 3)', () => {
    const claudeJsonPath = join(tmp, 'claude.json')
    writeFileSync(
      claudeJsonPath,
      JSON.stringify({
        mcpServers: {
          flokzy: {
            command: '/path/to/flokzy-mcp',
            env: {
              FLOKZY_API_KEY: 'flkzy_claude_json_key',
              FLOKZY_BASE_URL: 'https://claude-api.flokzy.com',
            },
          },
        },
      }),
    )

    const config = resolveFlokzyConfig({
      env: {},
      mcpEnvPath: join(tmp, 'nonexistent.env'),
      claudeJsonPath,
    })

    expect(config.apiKey).toBe('flkzy_claude_json_key')
    expect(config.baseUrl).toBe('https://claude-api.flokzy.com')
    expect(config.source).toBe('claude.json')
  })

  it('respects manual override over env and files', () => {
    const config = resolveFlokzyConfig({
      override: { apiKey: 'flkzy_override_key', baseUrl: 'https://override.flokzy.com' },
      env: { FLOKZY_API_KEY: 'flkzy_env_key' },
    })

    expect(config.apiKey).toBe('flkzy_override_key')
    expect(config.baseUrl).toBe('https://override.flokzy.com')
    expect(config.source).toBe('manual')
  })

  it('throws on client request when no API key is available', async () => {
    const client = new FlokzyClient({
      override: { apiKey: '' },
      env: {},
      mcpEnvPath: join(tmp, 'none.env'),
      claudeJsonPath: join(tmp, 'none.json'),
    })

    expect(client.isConfigured()).toBe(false)
    await expect(client.whoami()).rejects.toThrow(FlokzyApiError)
  })
})

describe('FlokzyClient REST methods', () => {
  it('calls whoami with Authorization Bearer header', async () => {
    const fakeWhoAmI: FlokzyWhoAmI = {
      userId: 'user-123',
      organizationId: 'org-456',
      email: 'test@example.com',
      name: 'Tester',
      source: 'api_key',
      scopes: ['tasks:read', 'projects:read'],
    }

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => fakeWhoAmI,
    } as unknown as Response)

    const client = new FlokzyClient({
      override: { apiKey: 'test-key', baseUrl: 'https://api.flokzy.com' },
      fetchFn: mockFetch,
    })

    const result = await client.whoami()
    expect(result).toEqual(fakeWhoAmI)

    expect(mockFetch).toHaveBeenCalledTimes(1)
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.flokzy.com/api/v1/whoami')
    expect(init.method).toBe('GET')
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer test-key',
      Accept: 'application/json',
    })
  })

  it('calls listProjects and passes query parameter teamId', async () => {
    const fakeProjects: FlokzyProject[] = [
      {
        id: 'proj-1',
        name: 'Project Alpha',
        status: 'in_progress',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-02T00:00:00Z',
        totalTasks: 10,
        completedTasks: 5,
      },
    ]

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ projects: fakeProjects }),
    } as unknown as Response)

    const client = new FlokzyClient({
      override: { apiKey: 'test-key' },
      fetchFn: mockFetch,
    })

    const projects = await client.listProjects({ teamId: 'team-xyz' })
    expect(projects).toEqual(fakeProjects)

    const [url] = mockFetch.mock.calls[0] as [string, RequestInit]
    const parsed = new URL(url)
    expect(parsed.pathname).toBe('/api/v1/projects')
    expect(parsed.searchParams.get('teamId')).toBe('team-xyz')
  })

  it('calls listTasks and handles filter parameters', async () => {
    const fakeTasks: FlokzyTask[] = [
      {
        id: 'task-1',
        identifier: 'ENG-42',
        title: 'Fix issue',
        statusCategory: 'in_progress',
        priority: 2,
        labels: [],
        subIssueCount: 0,
        subIssueCompleted: 0,
        linkCount: 0,
      },
    ]

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ tasks: fakeTasks }),
    } as unknown as Response)

    const client = new FlokzyClient({
      override: { apiKey: 'test-key' },
      fetchFn: mockFetch,
    })

    const tasks = await client.listTasks({ projectId: 'proj-abc', limit: 15 })
    expect(tasks).toEqual(fakeTasks)

    const [url] = mockFetch.mock.calls[0] as [string, RequestInit]
    const parsed = new URL(url)
    expect(parsed.pathname).toBe('/api/v1/tasks')
    expect(parsed.searchParams.get('projectId')).toBe('proj-abc')
    expect(parsed.searchParams.get('size')).toBe('15')
  })

  it('calls searchKnowledge and formats knowledge hits', async () => {
    const rawPages = [
      {
        id: 'page-1',
        slug: 'architecture-overview',
        title: 'Architecture Overview',
        projectId: 'proj-1',
        tags: ['arch', 'system'],
        status: 'active',
        authorName: 'Alex',
        updatedAt: '2026-10-24T12:00:00Z',
      },
    ]

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ pages: rawPages, total: 1 }),
    } as unknown as Response)

    const client = new FlokzyClient({
      override: { apiKey: 'test-key' },
      fetchFn: mockFetch,
    })

    const hits = await client.searchKnowledge('architecture', 10)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({
      id: 'page-1',
      slug: 'architecture-overview',
      title: 'Architecture Overview',
      tags: ['arch', 'system'],
      author: 'Alex',
      url: '/app/knowledge?page=page-1',
    })
  })

  it('calls getKnowledgePage by UUID directly', async () => {
    const fakeDetail: FlokzyKnowledgePageDetail = {
      page: {
        id: '63fe7bd2-0c6a-41ab-99c6-e0a8c454261c',
        slug: 'core-overview',
        title: 'Core Overview',
        tags: [],
        status: 'active',
        origin: 'human',
        pinned: false,
        version: 1,
        bodyChars: 42,
      },
      body: '# Core Overview\nDocumentation body.',
      outgoing: [],
      backlinks: [],
      unresolvedWikilinks: [],
      linkedTasks: [],
    }

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => fakeDetail,
    } as unknown as Response)

    const client = new FlokzyClient({
      override: { apiKey: 'test-key' },
      fetchFn: mockFetch,
    })

    const detail = await client.getKnowledgePage('63fe7bd2-0c6a-41ab-99c6-e0a8c454261c')
    expect(detail).toEqual(fakeDetail)

    const [url] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toContain('/api/v1/knowledge/pages/63fe7bd2-0c6a-41ab-99c6-e0a8c454261c')
  })

  it('calls getKnowledgePage by slug with by-ref endpoint', async () => {
    const fakeDetail: FlokzyKnowledgePageDetail = {
      page: {
        id: 'page-abc',
        slug: 'getting-started',
        title: 'Getting Started',
        tags: [],
        status: 'active',
        origin: 'human',
        pinned: false,
        version: 1,
        bodyChars: 10,
      },
      body: 'Getting started content',
      outgoing: [],
      backlinks: [],
      unresolvedWikilinks: [],
      linkedTasks: [],
    }

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => fakeDetail,
    } as unknown as Response)

    const client = new FlokzyClient({
      override: { apiKey: 'test-key' },
      fetchFn: mockFetch,
    })

    const detail = await client.getKnowledgePage('getting-started')
    expect(detail).toEqual(fakeDetail)

    const [url] = mockFetch.mock.calls[0] as [string, RequestInit]
    const parsed = new URL(url)
    expect(parsed.pathname).toBe('/api/v1/knowledge/pages/by-ref')
    expect(parsed.searchParams.get('ref')).toBe('getting-started')
  })

  it('retrieves knowledge context for project and task', async () => {
    const fakeContext: FlokzyKnowledgeContext = {
      kind: 'project',
      refId: 'proj-1',
      refTitle: 'Test Project',
      overview: 'Project overview',
      pages: [],
      decisions: [],
      tasks: [],
      recentChanges: [],
      knownUncertainties: [],
      generatedAt: '2026-10-26T12:00:00Z',
    }

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => fakeContext,
    } as unknown as Response)

    const client = new FlokzyClient({
      override: { apiKey: 'test-key' },
      fetchFn: mockFetch,
    })

    const projCtx = await client.getKnowledgeContext({ project: 'proj-1', budget: 5000 })
    expect(projCtx).toEqual(fakeContext)
    const call0 = mockFetch.mock.calls[0]
    expect(call0?.[0]).toContain('/api/v1/knowledge/context/project/proj-1?budget=5000')

    await client.getKnowledgeContext({ task: 'ENG-42' })
    const call1 = mockFetch.mock.calls[1]
    expect(call1?.[0]).toContain('/api/v1/knowledge/context/task/ENG-42')
  })

  it('maps API errors properly into FlokzyApiError', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      json: async () => ({ error: 'Task not found' }),
    } as unknown as Response)

    const client = new FlokzyClient({
      override: { apiKey: 'test-key' },
      fetchFn: mockFetch,
    })

    await expect(client.whoami()).rejects.toThrowError(FlokzyApiError)
    try {
      await client.whoami()
    } catch (err: unknown) {
      const apiErr = err as FlokzyApiError
      expect(apiErr.status).toBe(404)
      expect(apiErr.detail).toBe('Task not found')
    }
  })
})

describe('Flokzy CLI Commands & Arguments', () => {
  it('displays help when invoked with --help or help', async () => {
    const output: string[] = []
    const code = await runCli(['--help'], {
      stdout: (msg) => output.push(msg),
    })

    expect(code).toBe(0)
    expect(output.join('\n')).toContain('nexus-flokzy — NEXUS × Flokzy Integration CLI')
    expect(output.join('\n')).toContain('status')
    expect(output.join('\n')).toContain('projects')
    expect(output.join('\n')).toContain('knowledge')
  })

  it('runs status command and prints clean human format', async () => {
    const fakeWhoAmI: FlokzyWhoAmI = {
      userId: 'user-001',
      organizationId: 'org-001',
      email: 'alex@example.com',
      name: 'Alex',
      source: 'api_key',
      scopes: ['tasks:read', 'tasks:write'],
    }

    const mockClient = {
      getConfig: vi.fn().mockReturnValue({
        apiKey: 'key',
        baseUrl: 'https://api.flokzy.com',
        webUrl: 'https://flokzy.com',
        source: 'mcp.env',
      }),
      whoami: vi.fn().mockResolvedValue(fakeWhoAmI),
      listProjects: vi.fn().mockResolvedValue([
        { id: 'p1', name: 'Proj 1', status: 'in_progress', totalTasks: 5, completedTasks: 2 },
      ]),
      searchKnowledge: vi.fn().mockResolvedValue([]),
    } as unknown as FlokzyClient

    const output: string[] = []
    const code = await runCli(['status'], {
      client: mockClient,
      stdout: (msg) => output.push(msg),
    })

    expect(code).toBe(0)
    const text = output.join('\n')
    expect(text).toContain('FLOKZY CONNECTION STATUS')
    expect(text).toContain('Alex (alex@example.com)')
    expect(text).toContain('1 workspace project(s)')
  })

  it('runs projects command and formats progress columns', async () => {
    const fakeProjects: FlokzyProject[] = [
      {
        id: '63fe7bd2-0c6a-41ab-99c6-e0a8c454261c',
        name: 'Workspace Knowledge',
        status: 'in_progress',
        createdAt: '2026-10-24T00:00:00Z',
        updatedAt: '2026-10-24T00:00:00Z',
        totalTasks: 8,
        completedTasks: 8,
      },
    ]

    const mockClient = {
      listProjects: vi.fn().mockResolvedValue(fakeProjects),
    } as unknown as FlokzyClient

    const output: string[] = []
    const code = await runCli(['projects'], {
      client: mockClient,
      stdout: (msg) => output.push(msg),
    })

    expect(code).toBe(0)
    const text = output.join('\n')
    expect(text).toContain('Workspace Knowledge')
    expect(text).toContain('8/8 (100%)')
  })

  it('runs tasks command with --project and --limit arguments', async () => {
    const fakeTasks: FlokzyTask[] = [
      {
        id: 't-1',
        identifier: 'ENG-101',
        title: 'Implement Flokzy client',
        statusCategory: 'in_progress',
        priority: 1, // urgent
        assignee: { id: 'u1', name: 'Alexander' },
        labels: [],
        subIssueCount: 0,
        subIssueCompleted: 0,
        linkCount: 0,
      },
    ]

    const mockClient = {
      listTasks: vi.fn().mockResolvedValue(fakeTasks),
    } as unknown as FlokzyClient

    const output: string[] = []
    const code = await runCli(['tasks', '--project', 'proj-123', '--limit', '5'], {
      client: mockClient,
      stdout: (msg) => output.push(msg),
    })

    expect(code).toBe(0)
    expect(mockClient.listTasks).toHaveBeenCalledWith({ projectId: 'proj-123', limit: 5 })
    const text = output.join('\n')
    expect(text).toContain('ENG-101')
    expect(text).toContain('Implement Flokzy client')
    expect(text).toContain('urgent')
    expect(text).toContain('Alexander')
  })

  it('runs knowledge search and knowledge get commands', async () => {
    const mockClient = {
      searchKnowledge: vi.fn().mockResolvedValue([
        { id: 'page-1', slug: 'spec', title: 'Flokzy Spec', tags: ['spec'], url: '/app' },
      ]),
      getKnowledgePage: vi.fn().mockResolvedValue({
        page: {
          id: 'page-1',
          slug: 'spec',
          title: 'Flokzy Spec',
          status: 'active',
          version: 2,
          tags: ['spec'],
        },
        body: '# Flokzy Spec\nThis is the markdown body.',
        outgoing: [{ kind: 'references', targetType: 'project', targetId: 'p1', targetTitle: 'Proj 1' }],
        backlinks: [],
        linkedTasks: [{ identifier: 'ENG-42', title: 'Task 42', statusName: 'Done' }],
      }),
    } as unknown as FlokzyClient

    const searchOut: string[] = []
    const searchCode = await runCli(['knowledge', 'search', 'spec'], {
      client: mockClient,
      stdout: (msg) => searchOut.push(msg),
    })
    expect(searchCode).toBe(0)
    expect(searchOut.join('\n')).toContain('Flokzy Spec')

    const getOut: string[] = []
    const getCode = await runCli(['knowledge', 'get', 'spec'], {
      client: mockClient,
      stdout: (msg) => getOut.push(msg),
    })
    expect(getCode).toBe(0)
    const getText = getOut.join('\n')
    expect(getText).toContain('# Flokzy Spec')
    expect(getText).toContain('This is the markdown body.')
    expect(getText).toContain('Task 42')
  })

  it('runs knowledge context command', async () => {
    const mockClient = {
      getKnowledgeContext: vi.fn().mockResolvedValue({
        kind: 'project',
        refId: 'proj-1',
        refTitle: 'Core Project',
        overview: 'Strategic project context',
        pages: [{ id: 'pg-1', title: 'Intro', excerpt: 'Introductory notes' }],
        decisions: [{ id: 'd-1', title: 'Decision on Auth', excerpt: 'Use API tokens' }],
        tasks: [{ identifier: 'ENG-1', title: 'Setup', statusName: 'Done' }],
        knownUncertainties: ['Budget bounds'],
      }),
    } as unknown as FlokzyClient

    const output: string[] = []
    const code = await runCli(['knowledge', 'context', '--project', 'proj-1'], {
      client: mockClient,
      stdout: (msg) => output.push(msg),
    })

    expect(code).toBe(0)
    expect(mockClient.getKnowledgeContext).toHaveBeenCalledWith({
      project: 'proj-1',
      task: undefined,
      budget: undefined,
    })
    const text = output.join('\n')
    expect(text).toContain('Strategic project context')
    expect(text).toContain('Decision on Auth')
    expect(text).toContain('Budget bounds')
  })

  it('handles errors cleanly with return code 1', async () => {
    const errors: string[] = []
    const code = await runCli(['knowledge', 'search'], {
      stderr: (msg) => errors.push(msg),
    })
    expect(code).toBe(1)
    expect(errors.join('\n')).toContain('Error: search query required')
  })
})
