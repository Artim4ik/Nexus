import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { openDatabase, type DbBundle } from '../electron/db/index.js'
import { StudioMcpClient } from '../electron/mcp/studio-client.js'
import { prepareEdit, applyEdit, rollbackSnapshot } from '../electron/mcp/safe-edit.js'
import {
  GENRE_TEMPLATES,
  getGenrePlan,
  generateObbyPlan,
  generateTycoonPlan,
  generateSimulatorPlan,
  generatePvPArenaPlan,
} from '../electron/roblox/genre-templates.js'
import {
  verifyTargetPlace,
  runPlaytestSession,
  playtestAndFixLoop,
} from '../electron/roblox/playtest-agent.js'
import { createNexusMcpServer } from '../electron/mcp/nexus-server.js'
import { KnowledgeStore } from '../electron/knowledge/store.js'

describe('STEP 4: Studio Building, Genre Templates & Playtest Agent', () => {
  let tmp: string
  let dbBundle: DbBundle
  let store: KnowledgeStore
  let studioClient: StudioMcpClient
  let fakeState: {
    scripts: Map<string, string>
    instances: Map<string, string>
    logs: Array<{ type: string; message: string }>
    playing: boolean
    captured: boolean
  }

  function makeStudioServer() {
    fakeState = {
      scripts: new Map<string, string>([
        ['ServerScriptService.Init', 'print("init")'],
      ]),
      instances: new Map<string, string>([
        ['Workspace', 'Workspace'],
        ['ServerScriptService', 'ServerScriptService'],
        ['ReplicatedStorage', 'ReplicatedStorage'],
      ]),
      logs: [],
      playing: false,
      captured: false,
    }

    const server = new McpServer({ name: 'fake-roblox-studio', version: '1.0' })
    const resolve = (p: string) => p.replace(/^game\./, '')

    server.registerTool(
      'get_hierarchy',
      { inputSchema: z.object({ path: z.string().optional() }) },
      async () => ({ content: [{ type: 'text', text: JSON.stringify({ children: [...fakeState.instances.keys()] }) }] }),
    )

    server.registerTool(
      'get_studio_state',
      { inputSchema: z.object({ studio_id: z.string().optional() }) },
      async () => ({
        content: [{
          type: 'text',
          text: JSON.stringify({
            studios: [{ id: 'studio-test-1', place_id: 12345678, name: 'Nexus Test Obby' }],
          }),
        }],
      }),
    )

    server.registerTool(
      'get_script_source',
      { inputSchema: z.object({ path: z.string() }) },
      async ({ path }) => ({ content: [{ type: 'text', text: fakeState.scripts.get(resolve(path)) ?? '' }] }),
    )

    server.registerTool(
      'replace_script_source',
      { inputSchema: z.object({ path: z.string(), source: z.string() }) },
      async ({ path, source }) => {
        fakeState.scripts.set(resolve(path), source)
        return { content: [{ type: 'text', text: 'ok' }] }
      },
    )

    server.registerTool(
      'create_instance',
      { inputSchema: z.object({ path: z.string(), className: z.string(), name: z.string(), properties: z.record(z.string(), z.unknown()).optional() }) },
      async ({ path, className, name }) => {
        fakeState.instances.set(`${resolve(path)}.${name}`, className)
        return { content: [{ type: 'text', text: 'created' }] }
      },
    )

    server.registerTool(
      'delete_instance',
      { inputSchema: z.object({ path: z.string() }) },
      async ({ path }) => {
        fakeState.instances.delete(resolve(path))
        return { content: [{ type: 'text', text: 'deleted' }] }
      },
    )

    server.registerTool(
      'start_stop_play',
      { inputSchema: z.object({ is_start: z.boolean(), studio_id: z.string().optional() }) },
      async ({ is_start }) => {
        fakeState.playing = is_start
        return { content: [{ type: 'text', text: is_start ? 'started' : 'stopped' }] }
      },
    )

    server.registerTool(
      'get_console_output',
      { inputSchema: z.object({ studio_id: z.string().optional() }) },
      async () => ({ content: [{ type: 'text', text: JSON.stringify(fakeState.logs) }] }),
    )

    server.registerTool(
      'user_keyboard_input',
      { inputSchema: z.object({ keys: z.array(z.string()), duration_ms: z.number().optional(), studio_id: z.string().optional() }) },
      async () => ({ content: [{ type: 'text', text: 'keys sent' }] }),
    )

    server.registerTool(
      'character_navigation',
      { inputSchema: z.object({ destination: z.array(z.number()), studio_id: z.string().optional() }) },
      async () => ({ content: [{ type: 'text', text: 'navigated' }] }),
    )

    server.registerTool(
      'screen_capture',
      { inputSchema: z.object({ capture_id: z.string(), studio_id: z.string().optional() }) },
      async () => {
        fakeState.captured = true
        return { content: [{ type: 'image', mimeType: 'image/jpeg', data: 'dGVzdA==' }] }
      },
    )

    return server
  }

  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'nexus-studio-building-'))
    dbBundle = openDatabase(join(tmp, 'test.sqlite'))
    store = new KnowledgeStore(join(tmp, 'knowledge.sqlite'))

    const server = makeStudioServer()
    const [cTrans, sTrans] = InMemoryTransport.createLinkedPair()
    await server.connect(sTrans)

    studioClient = new StudioMcpClient()
    const client = new Client({ name: 'test-client', version: '1.0' })
    await client.connect(cTrans)
    ;(studioClient as unknown as { client: Client; tools: string[]; transportKind: string }).client = client
    ;(studioClient as unknown as { tools: string[] }).tools = [
      'get_hierarchy',
      'get_studio_state',
      'get_script_source',
      'replace_script_source',
      'create_instance',
      'delete_instance',
      'start_stop_play',
      'get_console_output',
      'user_keyboard_input',
      'character_navigation',
      'screen_capture',
    ]
  })

  afterAll(() => {
    dbBundle.raw.close()
    store.close()
    rmSync(tmp, { recursive: true, force: true })
  })

  describe('Genre Templates Specification', () => {
    it('provides all 4 genre templates with metadata', () => {
      expect(GENRE_TEMPLATES.length).toBe(4)
      const types = GENRE_TEMPLATES.map((t) => t.type)
      expect(types).toContain('obby')
      expect(types).toContain('tycoon')
      expect(types).toContain('simulator')
      expect(types).toContain('pvp_arena')
    })

    it('generates a valid Obby plan with 5 stages, kill bricks, and scripts', () => {
      const plan = generateObbyPlan(5)
      expect(plan.ops.length).toBeGreaterThanOrEqual(10)
      expect(plan.rationale).toContain('Obby')

      // Check instances
      const creates = plan.ops.filter((op) => op.op === 'create_instance')
      expect(creates.some((c) => c.op === 'create_instance' && c.name === 'ObbyStages')).toBe(true)
      expect(creates.some((c) => c.op === 'create_instance' && c.name === 'Stage_1')).toBe(true)
      expect(creates.some((c) => c.op === 'create_instance' && c.name === 'Stage_5')).toBe(true)

      // Check scripts
      const sources = plan.ops.filter((op) => op.op === 'set_source')
      expect(sources.some((s) => s.op === 'set_source' && s.target.path.includes('ObbyLeaderstats'))).toBe(true)
      expect(sources.some((s) => s.op === 'set_source' && s.target.path.includes('ObbyTouchHandler'))).toBe(true)
    })

    it('generates a valid Tycoon plan with plot floor, dropper, and conveyor', () => {
      const plan = generateTycoonPlan()
      expect(plan.rationale).toContain('Tycoon')
      const creates = plan.ops.filter((op) => op.op === 'create_instance')
      expect(creates.some((c) => c.op === 'create_instance' && c.name === 'Conveyor')).toBe(true)
      expect(creates.some((c) => c.op === 'create_instance' && c.name === 'DropperHead')).toBe(true)
      expect(creates.some((c) => c.op === 'create_instance' && c.name === 'CollectorPad')).toBe(true)
    })

    it('generates a valid Simulator plan with click remotes and sell zone', () => {
      const plan = generateSimulatorPlan()
      expect(plan.rationale).toContain('Simulator')
      const creates = plan.ops.filter((op) => op.op === 'create_instance')
      expect(creates.some((c) => c.op === 'create_instance' && c.name === 'SellPad')).toBe(true)
      expect(creates.some((c) => c.op === 'create_instance' && c.name === 'ClickEvent')).toBe(true)
    })

    it('generates a valid PvP Arena plan with combat spawns and PvP manager', () => {
      const plan = generatePvPArenaPlan()
      expect(plan.rationale).toContain('PvP')
      const creates = plan.ops.filter((op) => op.op === 'create_instance')
      expect(creates.some((c) => c.op === 'create_instance' && c.name === 'RedSpawn')).toBe(true)
      expect(creates.some((c) => c.op === 'create_instance' && c.name === 'BlueSpawn')).toBe(true)
    })
  })

  describe('Safe-Edit Apply & Rollback Verification', () => {
    it('applies Obby plan into Studio DataModel and rolls back cleanly', async () => {
      const plan = getGenrePlan('obby')

      // 1. Prepare and apply
      const prepared = await prepareEdit(studioClient, dbBundle, plan)
      const applyRes = await applyEdit(studioClient, dbBundle, prepared.token, { confirmed: true })
      expect(applyRes.applied).toBe(true)
      expect(applyRes.appliedOps).toBeGreaterThanOrEqual(10)

      // 2. Verify instances exist in Studio
      expect(fakeState.instances.has('Workspace.ObbyStages')).toBe(true)
      expect(fakeState.instances.has('Workspace.ObbyStages.Stage_1')).toBe(true)
      expect(fakeState.instances.has('Workspace.ObbyStages.Stage_5')).toBe(true)
      expect(fakeState.scripts.has('ServerScriptService.ObbyLeaderstats')).toBe(true)
      expect(fakeState.scripts.get('ServerScriptService.ObbyLeaderstats')).toContain('leaderstats')

      // 3. Rollback snapshot
      const rollRes = await rollbackSnapshot(studioClient, dbBundle, prepared.snapshot.id)
      expect(rollRes.restored).toBeGreaterThan(0)
    })
  })

  describe('Playtest & Diagnostics Agent', () => {
    it('verifies target Studio place confirmation', async () => {
      const confirmed = await verifyTargetPlace(studioClient, 12345678)
      expect(confirmed.confirmed).toBe(true)
      expect(confirmed.placeName).toBe('Nexus Test Obby')

      const wrongPlace = await verifyTargetPlace(studioClient, 99999999)
      expect(wrongPlace.confirmed).toBe(false)
    })

    it('runs autonomous playtest session, gathers inputs and screen capture', async () => {
      fakeState.logs = [
        { type: 'output', message: 'Nexus Test Obby initialized' },
      ]

      const report = await runPlaytestSession(studioClient, { durationSec: 2 })
      expect(report.ok).toBe(true)
      expect(report.clean).toBe(true)
      expect(report.durationSec).toBe(2)
      expect(report.screenCapture?.data).toBe('dGVzdA==')
      expect(report.summary).toContain('Playtest clean')
      expect(fakeState.playing).toBe(false) // Verified stopPlay called
    })

    it('detects console errors and reports failure', async () => {
      fakeState.logs = [
        { type: 'error', message: 'ServerScriptService.ObbyTouchHandler:15: attempt to index nil' },
      ]

      const report = await runPlaytestSession(studioClient, { durationSec: 2 })
      expect(report.clean).toBe(false)
      expect(report.errors.length).toBe(1)
      expect(report.summary).toContain('Playtest FAILED')
    })
  })

  describe('NEXUS MCP Surface for AI CLIs', () => {
    it('exposes building and playtest tools over MCP', async () => {
      const server = createNexusMcpServer({
        store,
        workspaceId: 'ws-test',
        actor: 'agent-1',
        dbBundle,
        studioClient,
      })

      const client = new Client({ name: 'test-ai-cli', version: '1.0' })
      const [cTrans, sTrans] = InMemoryTransport.createLinkedPair()
      await server.connect(sTrans)
      await client.connect(cTrans)

      const list = await client.listTools()
      const toolNames = list.tools.map((t) => t.name)
      expect(toolNames).toContain('nexus_list_genre_templates')
      expect(toolNames).toContain('nexus_verify_studio_place')
      expect(toolNames).toContain('nexus_apply_genre_template')
      expect(toolNames).toContain('nexus_run_playtest')

      // Call nexus_list_genre_templates
      const templatesRes = await client.callTool({ name: 'nexus_list_genre_templates', arguments: {} })
      expect(JSON.stringify(templatesRes.content)).toContain('obby')
      expect(JSON.stringify(templatesRes.content)).toContain('tycoon')

      // Call nexus_verify_studio_place
      const verifyRes = await client.callTool({ name: 'nexus_verify_studio_place', arguments: {} })
      expect(JSON.stringify(verifyRes.content)).toContain('Nexus Test Obby')

      // Call nexus_run_playtest
      fakeState.logs = []
      const playRes = await client.callTool({ name: 'nexus_run_playtest', arguments: { durationSec: 1 } })
      const text = (playRes.content as Array<{ text: string }>)[0]?.text ?? ''
      expect(text).toContain('"clean": true')
    })
  })
})
