import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { resolveFlokzyMcpLaunch } from '../electron/flokzy/mcp-bridge.js'
import * as mcpBridge from '../electron/flokzy/mcp-bridge.js'
import * as flokzyClientModule from '../electron/flokzy/client.js'
import { FlokzyClient } from '../electron/flokzy/client.js'
import { KnowledgeService } from '../electron/main/knowledge-service.js'
import { KnowledgeStore } from '../electron/knowledge/store.js'
import { createNexusMcpServer } from '../electron/mcp/nexus-server.js'

describe('Flokzy MCP Bridge & Knowledge Service Integration', () => {
  let tmp: string
  let dbPath: string
  let ks: KnowledgeService | null = null

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'nexus-flokzy-mcp-test-'))
    dbPath = join(tmp, 'knowledge.db')
    vi.restoreAllMocks()
  })

  afterEach(async () => {
    if (ks) {
      await ks.stop().catch(() => {})
      ks = null
    }
    vi.restoreAllMocks()
    rmSync(tmp, { recursive: true, force: true })
  })

  describe('resolveFlokzyMcpLaunch', () => {
    it('returns null when API key is not configured', () => {
      const launch = resolveFlokzyMcpLaunch({
        env: {},
        mcpEnvPath: join(tmp, 'nonexistent.env'),
        claudeJsonPath: join(tmp, 'nonexistent.json'),
        homeDir: tmp,
      })
      expect(launch).toBeNull()
    })

    it('returns script launch configuration when flokzy-mcp executable script exists', () => {
      const flokzyDir = join(tmp, '.flokzy')
      mkdirSync(flokzyDir, { recursive: true })
      const scriptPath = join(flokzyDir, 'flokzy-mcp')
      writeFileSync(scriptPath, '#!/bin/sh\nexit 0\n', { mode: 0o755 })

      const launch = resolveFlokzyMcpLaunch({
        override: {
          apiKey: 'flkzy_test_api_key',
          baseUrl: 'https://api.flokzy.com',
          webUrl: 'https://flokzy.com',
        },
        homeDir: tmp,
      })

      expect(launch).not.toBeNull()
      expect(launch).toEqual({
        command: scriptPath,
        args: [],
        env: {
          FLOKZY_API_KEY: 'flkzy_test_api_key',
          FLOKZY_BASE_URL: 'https://api.flokzy.com',
          FLOKZY_WEB_URL: 'https://flokzy.com',
        },
      })
    })

    it('returns node launch configuration when mcp-server/dist/index.js exists without flokzy-mcp', () => {
      const distDir = join(tmp, '.flokzy', 'mcp-server', 'dist')
      mkdirSync(distDir, { recursive: true })
      const distPath = join(distDir, 'index.js')
      writeFileSync(distPath, '// index.js\n')

      const launch = resolveFlokzyMcpLaunch({
        override: {
          apiKey: 'flkzy_node_key',
          baseUrl: 'https://custom-api.flokzy.com',
          webUrl: 'https://custom.flokzy.com',
        },
        homeDir: tmp,
        nodeBinary: '/usr/bin/node',
      })

      expect(launch).not.toBeNull()
      expect(launch).toEqual({
        command: '/usr/bin/node',
        args: [distPath],
        env: {
          FLOKZY_API_KEY: 'flkzy_node_key',
          FLOKZY_BASE_URL: 'https://custom-api.flokzy.com',
          FLOKZY_WEB_URL: 'https://custom.flokzy.com',
        },
      })
    })

    it('returns null when API key is present but neither launcher exists', () => {
      const launch = resolveFlokzyMcpLaunch({
        override: {
          apiKey: 'flkzy_test_key',
        },
        homeDir: join(tmp, 'empty-home'),
      })
      expect(launch).toBeNull()
    })
  })

  describe('KnowledgeService.agentArgs', () => {
    it('claude-code includes flokzy in --mcp-config and --allowedTools when flokzy launch resolves', () => {
      vi.spyOn(mcpBridge, 'resolveFlokzyMcpLaunch').mockReturnValue({
        command: '/custom/path/flokzy-mcp',
        args: [],
        env: { FLOKZY_API_KEY: 'flkzy_mock_key', FLOKZY_BASE_URL: 'https://api.flokzy.com' },
      })

      ks = new KnowledgeService(tmp, join(tmp, 'nexus-mcp.js'), () => 'test-ws', () => {})
      const args = ks.agentArgs('claude-code')

      expect(args).toContain('--mcp-config')
      expect(args).toContain('--allowedTools')
      expect(args).toContain('mcp__flokzy')

      const cfgIndex = args.indexOf('--mcp-config')
      const cfgPath = args[cfgIndex + 1]
      expect(cfgPath).toBeDefined()

      const parsedConfig = JSON.parse(readFileSync(cfgPath!, 'utf8'))
      expect(parsedConfig.mcpServers).toBeDefined()
      expect(parsedConfig.mcpServers.nexus).toBeDefined()
      expect(parsedConfig.mcpServers.flokzy).toEqual({
        type: 'stdio',
        command: '/custom/path/flokzy-mcp',
        args: [],
        env: { FLOKZY_API_KEY: 'flkzy_mock_key', FLOKZY_BASE_URL: 'https://api.flokzy.com' },
      })
    })

    it('claude-code omits flokzy when flokzy launch returns null', () => {
      vi.spyOn(mcpBridge, 'resolveFlokzyMcpLaunch').mockReturnValue(null)

      ks = new KnowledgeService(tmp, join(tmp, 'nexus-mcp.js'), () => 'test-ws', () => {})
      const args = ks.agentArgs('claude-code')

      expect(args).not.toContain('mcp__flokzy')

      const cfgIndex = args.indexOf('--mcp-config')
      const cfgPath = args[cfgIndex + 1]
      const parsedConfig = JSON.parse(readFileSync(cfgPath!, 'utf8'))
      expect(parsedConfig.mcpServers.flokzy).toBeUndefined()
      expect(parsedConfig.mcpServers.nexus).toBeDefined()
    })

    it('codex includes mcp_servers.flokzy.* when flokzy launch resolves', () => {
      vi.spyOn(mcpBridge, 'resolveFlokzyMcpLaunch').mockReturnValue({
        command: '/custom/bin/flokzy-mcp',
        args: ['--stdio'],
        env: { FLOKZY_API_KEY: 'key_codex_123' },
      })

      ks = new KnowledgeService(tmp, join(tmp, 'nexus-mcp.js'), () => 'test-ws', () => {})
      const args = ks.agentArgs('codex')

      expect(args).toContain('-c')
      expect(args).toContain("mcp_servers.flokzy.command='/custom/bin/flokzy-mcp'")
      expect(args).toContain("mcp_servers.flokzy.args=['--stdio']")
      expect(args).toContain("mcp_servers.flokzy.env={ FLOKZY_API_KEY='key_codex_123' }")
    })

    it('codex omits mcp_servers.flokzy.* when flokzy launch returns null', () => {
      vi.spyOn(mcpBridge, 'resolveFlokzyMcpLaunch').mockReturnValue(null)

      ks = new KnowledgeService(tmp, join(tmp, 'nexus-mcp.js'), () => 'test-ws', () => {})
      const args = ks.agentArgs('codex')

      const hasFlokzy = args.some((arg) => arg.includes('mcp_servers.flokzy'))
      expect(hasFlokzy).toBe(false)
      expect(args).toContain("mcp_servers.nexus.command='" + process.execPath.replaceAll('\\', '/') + "'")
    })
  })

  describe('KnowledgeService.contextPreamble', () => {
    it('includes Flokzy orientation section when configured', () => {
      vi.spyOn(flokzyClientModule, 'resolveFlokzyConfig').mockReturnValue({
        apiKey: 'flkzy_live_key',
        baseUrl: 'https://api.flokzy.com',
        webUrl: 'https://flokzy.com',
        source: 'env',
      })

      ks = new KnowledgeService(tmp, join(tmp, 'nexus-mcp.js'), () => 'test-ws', () => {})
      const preamble = ks.contextPreamble()

      expect(preamble).toContain('--- FLOKZY PROJECT MANAGEMENT & KNOWLEDGE ---')
      expect(preamble).toContain('Flokzy workspace connected.')
      expect(preamble).toContain('MCP tools (knowledge_search, knowledge_context, knowledge_get, list_tasks, get_task, add_comment) are available.')
    })

    it('omits Flokzy section when not configured', () => {
      vi.spyOn(flokzyClientModule, 'resolveFlokzyConfig').mockReturnValue({
        apiKey: '',
        baseUrl: 'https://api.flokzy.com',
        webUrl: 'https://flokzy.com',
      })

      ks = new KnowledgeService(tmp, join(tmp, 'nexus-mcp.js'), () => 'test-ws', () => {})
      const preamble = ks.contextPreamble()

      expect(preamble).not.toContain('--- FLOKZY PROJECT MANAGEMENT & KNOWLEDGE ---')
      expect(preamble).toBe('')
    })
  })

  describe('createNexusMcpServer Flokzy Tools', () => {
    const WS = 'ws-flokzy'

    it('registers nexus_search_flokzy_knowledge, nexus_get_flokzy_context, and nexus_list_flokzy_tasks', async () => {
      const store = new KnowledgeStore(dbPath)
      const [a, b] = InMemoryTransport.createLinkedPair()
      const server = createNexusMcpServer({ store, workspaceId: WS, actor: 'test-agent' })
      await server.connect(a)

      const client = new Client({ name: 'test-client', version: '0.1.0' })
      await client.connect(b)

      try {
        const tools = (await client.listTools()).tools.map((t) => t.name)
        expect(tools).toContain('nexus_search_flokzy_knowledge')
        expect(tools).toContain('nexus_get_flokzy_context')
        expect(tools).toContain('nexus_list_flokzy_tasks')
      } finally {
        await client.close()
        store.close()
      }
    })

    it('executes nexus_search_flokzy_knowledge successfully with configured client', async () => {
      const store = new KnowledgeStore(dbPath)
      const mockClient = {
        isConfigured: () => true,
        searchKnowledge: vi.fn().mockResolvedValue([
          {
            id: 'page-1',
            slug: 'tech-stack',
            title: 'Technology Stack',
            tags: ['tech', 'stack'],
            status: 'published',
            author: 'Alice',
            updatedAt: '2026-10-26T12:00:00Z',
            url: 'https://flokzy.com/app/knowledge?page=page-1',
          },
        ]),
      } as unknown as FlokzyClient

      const [a, b] = InMemoryTransport.createLinkedPair()
      const server = createNexusMcpServer({ store, workspaceId: WS, actor: 'test-agent', flokzyClient: mockClient })
      await server.connect(a)

      const client = new Client({ name: 'test-client', version: '0.1.0' })
      await client.connect(b)

      try {
        const res = (await client.callTool({
          name: 'nexus_search_flokzy_knowledge',
          arguments: { query: 'stack', limit: 5 },
        })) as unknown as { structuredContent: { query: string; count: number; hits: unknown[] }; isError?: boolean }

        expect(res.isError).toBeFalsy()
        expect(res.structuredContent.query).toBe('stack')
        expect(res.structuredContent.count).toBe(1)
        expect(res.structuredContent.hits[0]).toMatchObject({
          id: 'page-1',
          slug: 'tech-stack',
          title: 'Technology Stack',
        })
      } finally {
        await client.close()
        store.close()
      }
    })

    it('nexus_search_flokzy_knowledge returns failure when Flokzy is not configured', async () => {
      const store = new KnowledgeStore(dbPath)
      const unconfiguredClient = {
        isConfigured: () => false,
      } as unknown as FlokzyClient

      const [a, b] = InMemoryTransport.createLinkedPair()
      const server = createNexusMcpServer({ store, workspaceId: WS, actor: 'test-agent', flokzyClient: unconfiguredClient })
      await server.connect(a)

      const client = new Client({ name: 'test-client', version: '0.1.0' })
      await client.connect(b)

      try {
        const res = (await client.callTool({
          name: 'nexus_search_flokzy_knowledge',
          arguments: { query: 'stack' },
        })) as unknown as { isError?: boolean; content: Array<{ text: string }> }

        expect(res.isError).toBe(true)
        expect(res.content[0]?.text).toContain('Flokzy is not configured')
      } finally {
        await client.close()
        store.close()
      }
    })

    it('executes nexus_get_flokzy_context successfully', async () => {
      const store = new KnowledgeStore(dbPath)
      const mockClient = {
        isConfigured: () => true,
        getKnowledgeContext: vi.fn().mockResolvedValue({
          project: { id: 'proj-1', name: 'Nexus Desktop' },
          budget: 2000,
          assembledPrompt: 'Context summary for Nexus Desktop',
        }),
      } as unknown as FlokzyClient

      const [a, b] = InMemoryTransport.createLinkedPair()
      const server = createNexusMcpServer({ store, workspaceId: WS, actor: 'test-agent', flokzyClient: mockClient })
      await server.connect(a)

      const client = new Client({ name: 'test-client', version: '0.1.0' })
      await client.connect(b)

      try {
        const res = (await client.callTool({
          name: 'nexus_get_flokzy_context',
          arguments: { project: 'proj-1', budget: 2000 },
        })) as unknown as { structuredContent: { context: unknown }; isError?: boolean }

        expect(res.isError).toBeFalsy()
        expect(res.structuredContent.context).toMatchObject({
          project: { id: 'proj-1', name: 'Nexus Desktop' },
        })
      } finally {
        await client.close()
        store.close()
      }
    })

    it('nexus_get_flokzy_context requires either project or task', async () => {
      const store = new KnowledgeStore(dbPath)
      const mockClient = {
        isConfigured: () => true,
      } as unknown as FlokzyClient

      const [a, b] = InMemoryTransport.createLinkedPair()
      const server = createNexusMcpServer({ store, workspaceId: WS, actor: 'test-agent', flokzyClient: mockClient })
      await server.connect(a)

      const client = new Client({ name: 'test-client', version: '0.1.0' })
      await client.connect(b)

      try {
        const res = (await client.callTool({
          name: 'nexus_get_flokzy_context',
          arguments: {},
        })) as unknown as { isError?: boolean; content: Array<{ text: string }> }

        expect(res.isError).toBe(true)
        expect(res.content[0]?.text).toContain('Either project or task must be specified')
      } finally {
        await client.close()
        store.close()
      }
    })

    it('executes nexus_list_flokzy_tasks successfully', async () => {
      const store = new KnowledgeStore(dbPath)
      const mockClient = {
        isConfigured: () => true,
        listTasks: vi.fn().mockResolvedValue([
          {
            id: 'task-10',
            identifier: 'ENG-42',
            title: 'Fix SQLite memory leak',
            description: 'Check finalize calls',
            statusCategory: 'in_progress',
            priority: 2,
            dueDate: '2026-11-01',
            assigneeId: 'user-1',
          },
        ]),
      } as unknown as FlokzyClient

      const [a, b] = InMemoryTransport.createLinkedPair()
      const server = createNexusMcpServer({ store, workspaceId: WS, actor: 'test-agent', flokzyClient: mockClient })
      await server.connect(a)

      const client = new Client({ name: 'test-client', version: '0.1.0' })
      await client.connect(b)

      try {
        const res = (await client.callTool({
          name: 'nexus_list_flokzy_tasks',
          arguments: { projectId: 'proj-1', limit: 10 },
        })) as unknown as { structuredContent: { count: number; tasks: unknown[] }; isError?: boolean }

        expect(res.isError).toBeFalsy()
        expect(res.structuredContent.count).toBe(1)
        expect(res.structuredContent.tasks[0]).toMatchObject({
          identifier: 'ENG-42',
          title: 'Fix SQLite memory leak',
        })
      } finally {
        await client.close()
        store.close()
      }
    })

    it('handles network or API errors gracefully with isError flag', async () => {
      const store = new KnowledgeStore(dbPath)
      const failingClient = {
        isConfigured: () => true,
        searchKnowledge: vi.fn().mockRejectedValue(new Error('Connection timed out to Flokzy API')),
      } as unknown as FlokzyClient

      const [a, b] = InMemoryTransport.createLinkedPair()
      const server = createNexusMcpServer({ store, workspaceId: WS, actor: 'test-agent', flokzyClient: failingClient })
      await server.connect(a)

      const client = new Client({ name: 'test-client', version: '0.1.0' })
      await client.connect(b)

      try {
        const res = (await client.callTool({
          name: 'nexus_search_flokzy_knowledge',
          arguments: { query: 'fail-query' },
        })) as unknown as { isError?: boolean; content: Array<{ text: string }> }

        expect(res.isError).toBe(true)
        expect(res.content[0]?.text).toContain('nexus_search_flokzy_knowledge failed: Connection timed out to Flokzy API')
      } finally {
        await client.close()
        store.close()
      }
    })
  })
})
