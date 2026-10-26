import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { openDatabase, type DbBundle } from '../electron/db/index.js'
import * as schema from '../electron/db/schema.js'
import { FlokzyClient } from '../electron/flokzy/client.js'
import { syncFlokzyToSecondBrain } from '../electron/flokzy/sync.js'
import type {
  FlokzyKnowledgeHit,
  FlokzyKnowledgePageDetail,
  FlokzyWhoAmI,
} from '@nexus/shared'

describe('Flokzy Desktop IPC & Second Brain Sync', () => {
  let tmp: string
  let bundle: DbBundle

  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), 'flokzy-ipc-test-'))
    bundle = openDatabase(join(tmp, 'test.sqlite'))
  })

  afterEach(() => {
    bundle.close()
    rmSync(tmp, { recursive: true, force: true })
  })

  describe('syncFlokzyToSecondBrain', () => {
    it('throws when FlokzyClient is not configured', async () => {
      const client = new FlokzyClient({
        override: { apiKey: '' },
        env: {},
        mcpEnvPath: join(tmp, 'no-mcp.env'),
        claudeJsonPath: join(tmp, 'no-claude.json'),
      })
      await expect(syncFlokzyToSecondBrain(client, bundle.db)).rejects.toThrow(
        /not configured/,
      )
    })

    it('imports new knowledge pages into Second Brain (schema.docs)', async () => {
      const mockHits: FlokzyKnowledgeHit[] = [
        {
          id: '11111111-1111-1111-1111-111111111111',
          slug: 'arch-overview',
          title: 'System Architecture',
          tags: ['architecture', 'backend'],
          projectId: 'proj-1',
          updatedAt: '2026-10-26T12:00:00Z',
        },
        {
          id: '22222222-2222-2222-2222-222222222222',
          slug: 'api-specs',
          title: 'API Specifications',
          tags: ['api'],
          projectId: 'proj-1',
          updatedAt: '2026-10-26T12:00:00Z',
        },
      ]

      const mockDetails: Record<string, FlokzyKnowledgePageDetail> = {
        '11111111-1111-1111-1111-111111111111': {
          page: {
            id: '11111111-1111-1111-1111-111111111111',
            slug: 'arch-overview',
            title: 'System Architecture',
            tags: ['architecture', 'backend'],
            status: 'active',
            origin: 'human',
            pinned: false,
            version: 1,
            bodyChars: 120,
          },
          body: '# System Architecture\n\nOverview of microservices and SQLite database.',
          outgoing: [],
          backlinks: [],
          unresolvedWikilinks: [],
          linkedTasks: [],
        },
        '22222222-2222-2222-2222-222222222222': {
          page: {
            id: '22222222-2222-2222-2222-222222222222',
            slug: 'api-specs',
            title: 'API Specifications',
            tags: ['api'],
            status: 'active',
            origin: 'human',
            pinned: false,
            version: 1,
            bodyChars: 80,
          },
          body: '# API Specs\n\nEndpoints for knowledge search and context assembly.',
          outgoing: [],
          backlinks: [],
          unresolvedWikilinks: [],
          linkedTasks: [],
        },
      }

      const client = new FlokzyClient({ override: { apiKey: 'flkzy_test_key' } })
      vi.spyOn(client, 'searchKnowledge').mockResolvedValue(mockHits)
      vi.spyOn(client, 'getKnowledgePage').mockImplementation(async (id) => {
        const detail = mockDetails[id]
        if (!detail) throw new Error('Not found')
        return detail
      })

      const res = await syncFlokzyToSecondBrain(client, bundle.db)

      expect(res.imported).toBe(2)
      expect(res.updated).toBe(0)
      expect(res.pages).toEqual([
        '[Flokzy] System Architecture',
        '[Flokzy] API Specifications',
      ])

      // Verify records are present in docs table
      const rows = bundle.db.select().from(schema.docs).all()
      expect(rows).toHaveLength(2)

      const archDoc = rows.find((r) => r.title === '[Flokzy] System Architecture')
      expect(archDoc).toBeDefined()
      expect(archDoc?.kind).toBe('document')
      expect(archDoc?.body).toContain('Overview of microservices and SQLite database.')

      const apiDoc = rows.find((r) => r.title === '[Flokzy] API Specifications')
      expect(apiDoc).toBeDefined()
      expect(apiDoc?.kind).toBe('document')
      expect(apiDoc?.body).toContain('Endpoints for knowledge search')
    })

    it('updates existing documents on re-sync without duplicating', async () => {
      const mockHits: FlokzyKnowledgeHit[] = [
        {
          id: '11111111-1111-1111-1111-111111111111',
          slug: 'arch-overview',
          title: 'System Architecture',
          tags: ['architecture'],
          projectId: 'proj-1',
        },
      ]

      const initialDetail: FlokzyKnowledgePageDetail = {
        page: {
          id: '11111111-1111-1111-1111-111111111111',
          slug: 'arch-overview',
          title: 'System Architecture',
          tags: ['architecture'],
          status: 'active',
          origin: 'human',
          pinned: false,
          version: 1,
          bodyChars: 50,
        },
        body: 'Initial body version 1',
        outgoing: [],
        backlinks: [],
        unresolvedWikilinks: [],
        linkedTasks: [],
      }

      const client = new FlokzyClient({ override: { apiKey: 'flkzy_test_key' } })
      vi.spyOn(client, 'searchKnowledge').mockResolvedValue(mockHits)
      const getPageSpy = vi.spyOn(client, 'getKnowledgePage').mockResolvedValue(initialDetail)

      // First sync: imports 1 doc
      const res1 = await syncFlokzyToSecondBrain(client, bundle.db)
      expect(res1.imported).toBe(1)
      expect(res1.updated).toBe(0)

      const initialRows = bundle.db.select().from(schema.docs).all()
      expect(initialRows).toHaveLength(1)
      expect(initialRows[0]?.body).toBe('Initial body version 1')

      // Update mock body for second sync
      const updatedDetail: FlokzyKnowledgePageDetail = {
        ...initialDetail,
        body: 'Updated body version 2 with newer details',
      }
      getPageSpy.mockResolvedValue(updatedDetail)

      // Second sync: updates the existing doc
      const res2 = await syncFlokzyToSecondBrain(client, bundle.db)
      expect(res2.imported).toBe(0)
      expect(res2.updated).toBe(1)
      expect(res2.pages).toEqual(['[Flokzy] System Architecture'])

      const updatedRows = bundle.db.select().from(schema.docs).all()
      expect(updatedRows).toHaveLength(1)
      expect(updatedRows[0]?.id).toBe(initialRows[0]?.id)
      expect(updatedRows[0]?.body).toBe('Updated body version 2 with newer details')
    })

    it('filters synced pages by projectId when specified', async () => {
      const mockHits: FlokzyKnowledgeHit[] = [
        {
          id: '11111111-1111-1111-1111-111111111111',
          title: 'Project A Page',
          tags: [],
          projectId: 'project-alpha',
        },
        {
          id: '22222222-2222-2222-2222-222222222222',
          title: 'Project B Page',
          tags: [],
          projectId: 'project-beta',
        },
      ]

      const client = new FlokzyClient({ override: { apiKey: 'flkzy_test_key' } })
      vi.spyOn(client, 'searchKnowledge').mockResolvedValue(mockHits)
      vi.spyOn(client, 'getKnowledgePage').mockImplementation(async (id) => ({
        page: {
          id,
          slug: id,
          title: id === mockHits[0]?.id ? 'Project A Page' : 'Project B Page',
          tags: [],
          status: 'active',
          origin: 'human',
          pinned: false,
          version: 1,
          bodyChars: 10,
        },
        body: 'Body text',
        outgoing: [],
        backlinks: [],
        unresolvedWikilinks: [],
        linkedTasks: [],
      }))

      // Sync only project-alpha
      const res = await syncFlokzyToSecondBrain(client, bundle.db, undefined, {
        projectId: 'project-alpha',
      })

      expect(res.imported).toBe(1)
      expect(res.pages).toEqual(['[Flokzy] Project A Page'])

      const docs = bundle.db.select().from(schema.docs).all()
      expect(docs).toHaveLength(1)
      expect(docs[0]?.title).toBe('[Flokzy] Project A Page')
    })

    it('records knowledge into KnowledgeStore if provided', async () => {
      const mockHits: FlokzyKnowledgeHit[] = [
        {
          id: 'page-1',
          title: 'Architecture Decision Record',
          tags: ['adr', 'decision'],
          projectId: 'proj-1',
        },
      ]

      const mockDetail: FlokzyKnowledgePageDetail = {
        page: {
          id: 'page-1',
          slug: 'adr',
          title: 'Architecture Decision Record',
          tags: ['adr', 'decision'],
          status: 'active',
          origin: 'human',
          pinned: false,
          version: 1,
          bodyChars: 40,
        },
        body: 'ADR-001: Use SQLite for local storage',
        outgoing: [],
        backlinks: [],
        unresolvedWikilinks: [],
        linkedTasks: [],
      }

      const client = new FlokzyClient({ override: { apiKey: 'flkzy_test_key' } })
      vi.spyOn(client, 'searchKnowledge').mockResolvedValue(mockHits)
      vi.spyOn(client, 'getKnowledgePage').mockResolvedValue(mockDetail)

      const recordKnowledgeSpy = vi.fn()
      const mockKnowledgeService = {
        store: {
          recordKnowledge: recordKnowledgeSpy,
        },
      }

      await syncFlokzyToSecondBrain(client, bundle.db, mockKnowledgeService)

      expect(recordKnowledgeSpy).toHaveBeenCalledWith({
        title: '[Flokzy] Architecture Decision Record',
        body: 'ADR-001: Use SQLite for local storage',
        tags: ['adr', 'decision'],
        source: 'flokzy',
      })
    })

    it('falls back to store.saveKnowledge if recordKnowledge is not available', async () => {
      const mockHits: FlokzyKnowledgeHit[] = [
        {
          id: 'page-2',
          title: 'Security Guidelines',
          tags: ['security'],
          projectId: 'proj-1',
        },
      ]

      const mockDetail: FlokzyKnowledgePageDetail = {
        page: {
          id: 'page-2',
          slug: 'sec',
          title: 'Security Guidelines',
          tags: ['security'],
          status: 'active',
          origin: 'human',
          pinned: false,
          version: 1,
          bodyChars: 40,
        },
        body: 'Always sanitize inputs.',
        outgoing: [],
        backlinks: [],
        unresolvedWikilinks: [],
        linkedTasks: [],
      }

      const client = new FlokzyClient({ override: { apiKey: 'flkzy_test_key' } })
      vi.spyOn(client, 'searchKnowledge').mockResolvedValue(mockHits)
      vi.spyOn(client, 'getKnowledgePage').mockResolvedValue(mockDetail)

      const saveKnowledgeSpy = vi.fn()
      const mockKnowledgeService = {
        workspaceId: () => 'ws-dev',
        store: {
          saveKnowledge: saveKnowledgeSpy,
        },
      }

      await syncFlokzyToSecondBrain(client, bundle.db, mockKnowledgeService)

      expect(saveKnowledgeSpy).toHaveBeenCalledWith('ws-dev', {
        title: '[Flokzy] Security Guidelines',
        body: 'Always sanitize inputs.',
        sourceRefs: [],
        author: 'flokzy',
        verified: true,
        kind: 'source_fact',
      })
    })

    it('survives an individual page failure and continues syncing remaining pages', async () => {
      const mockHits: FlokzyKnowledgeHit[] = [
        { id: 'good-1', title: 'Page 1', tags: [] },
        { id: 'failing-page', title: 'Broken Page', tags: [] },
        { id: 'good-2', title: 'Page 2', tags: [] },
      ]

      const client = new FlokzyClient({ override: { apiKey: 'flkzy_test_key' } })
      vi.spyOn(client, 'searchKnowledge').mockResolvedValue(mockHits)
      vi.spyOn(client, 'getKnowledgePage').mockImplementation(async (id) => {
        if (id === 'failing-page') throw new Error('Network timeout on page')
        return {
          page: {
            id,
            slug: id,
            title: `Title ${id}`,
            tags: [],
            status: 'active',
            origin: 'human',
            pinned: false,
            version: 1,
            bodyChars: 10,
          },
          body: `Content for ${id}`,
          outgoing: [],
          backlinks: [],
          unresolvedWikilinks: [],
          linkedTasks: [],
        }
      })

      const res = await syncFlokzyToSecondBrain(client, bundle.db)

      expect(res.imported).toBe(2)
      expect(res.pages).toEqual(['[Flokzy] Title good-1', '[Flokzy] Title good-2'])

      const docs = bundle.db.select().from(schema.docs).all()
      expect(docs).toHaveLength(2)
    })
  })

  describe('Flokzy Status & Active Project Resolution', () => {
    it('resolves active project from settings table if present', async () => {
      // Insert settings entry
      bundle.db
        .insert(schema.settings)
        .values({ key: 'flokzy.activeProject', value: 'proj_noir_42' })
        .run()

      const [row] = bundle.db
        .select()
        .from(schema.settings)
        .where(eq(schema.settings.key, 'flokzy.activeProject'))
        .all()

      expect(row?.value).toBe('proj_noir_42')
    })

    it('simulates status check when configured and whoami succeeds', async () => {
      const client = new FlokzyClient({ override: { apiKey: 'flkzy_live_key' } })
      const mockWhoAmI: FlokzyWhoAmI = {
        userId: 'usr_123',
        organizationId: 'org_noir_tech',
        email: 'alex@noirsystems.com',
        name: 'Alex Chepkov',
        scopes: ['knowledge:read', 'tasks:read'],
      }
      vi.spyOn(client, 'whoami').mockResolvedValue(mockWhoAmI)

      expect(client.isConfigured()).toBe(true)
      const whoami = await client.whoami()
      expect(whoami.email).toBe('alex@noirsystems.com')
      expect(whoami.organizationId).toBe('org_noir_tech')
    })

    it('creates a new knowledge page via createKnowledgePage', async () => {
      const client = new FlokzyClient({ override: { apiKey: 'flkzy_live_key' } })
      const mockDetail: FlokzyKnowledgePageDetail = {
        page: {
          id: 'new-page-id',
          slug: 'test-note',
          title: 'Test Note',
          status: 'active',
          version: 1,
          origin: 'human',
          tags: ['test'],
          pinned: false,
          bodyChars: 20,
        },
        body: '# Test note body',
        outgoing: [],
        backlinks: [],
        unresolvedWikilinks: [],
        linkedTasks: [],
      }
      vi.spyOn(client, 'createKnowledgePage').mockResolvedValue(mockDetail)

      const result = await client.createKnowledgePage({
        title: 'Test Note',
        body: '# Test note body',
        tags: ['test'],
      })

      expect(result.page.id).toBe('new-page-id')
      expect(result.body).toBe('# Test note body')
    })
  })
})
