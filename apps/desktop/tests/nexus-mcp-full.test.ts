/**
 * End-to-end test verifying full MCP tool surface for AI CLIs:
 * Second Brain, Orchestrator Tasks, Roblox Studio Safe-Edit & Luau,
 * Telemetry & LiveOps, Multiplayer Sync, and Flokzy.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { openDatabase, type DbBundle } from '../electron/db/index.js'
import { KnowledgeStore } from '../electron/knowledge/store.js'
import { createNexusMcpServer } from '../electron/mcp/nexus-server.js'
import { StudioMcpClient } from '../electron/mcp/studio-client.js'
import { FlokzyClient } from '../electron/flokzy/client.js'
import { settings, telemetryEvents, tasks, pendingEdits } from '../electron/db/schema.js'
import { eq } from 'drizzle-orm'

describe('NEXUS Full MCP Tool Surface for AI CLIs', () => {
  let tmp: string
  let bundle: DbBundle
  let store: KnowledgeStore
  let client: Client
  let fakeStudioState: { instances: Map<string, any>; executedLuau: string[] }
  const WS = 'ws-mcp-full-test'

  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'nexus-mcp-full-'))
    bundle = openDatabase(join(tmp, 'nexus.sqlite'))
    store = new KnowledgeStore(join(tmp, 'knowledge.sqlite'))

    // Seed telemetry glossary and an event
    await bundle.db.insert(settings).values({
      key: 'liveops.glossary',
      value: JSON.stringify({
        tutorial_step_4: {
          meaning: 'Player completed tutorial combat step',
          fixHint: 'Check TutorialController for remote event lag',
        },
      }),
    })
    await bundle.db.insert(telemetryEvents).values([
      { id: 'ev1', name: 'tutorial_step_1', ts: Date.now(), playerId: 'p1', sessionId: 's1', seq: 1, data: {} },
      { id: 'ev2', name: 'tutorial_step_2', ts: Date.now(), playerId: 'p1', sessionId: 's1', seq: 2, data: {} },
    ])

    // Mock Flokzy client
    const mockFlokzy = new FlokzyClient({
      override: { apiKey: 'flkzy_test_key', baseUrl: 'https://api.flokzy.com', webUrl: 'https://flokzy.com' },
    })
    mockFlokzy.listProjects = async () => [
      { id: 'proj-1', name: 'Roblox Dev', description: 'Game project', status: 'planned', totalTasks: 5, completedTasks: 1, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
    ]
    mockFlokzy.createTask = async (input) => ({
      id: 'task-100',
      identifier: 'ENG-100',
      title: input.title,
      description: input.description,
      priority: input.priority ?? 1,
      creatorId: 'u1',
      labels: [],
      subIssueCount: 0,
      subIssueCompleted: 0,
      linkCount: 0,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    })
    mockFlokzy.updateTask = async (taskId, patch) => ({
      id: taskId,
      identifier: 'ENG-100',
      title: patch.title ?? 'Updated',
      description: patch.description,
      priority: patch.priority ?? 1,
      creatorId: 'u1',
      labels: [],
      subIssueCount: 0,
      subIssueCompleted: 0,
      linkCount: 0,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    })

    // Fake Studio MCP with execute_luau and inspect_instance
    fakeStudioState = { instances: new Map(), executedLuau: [] }
    const studioServer = new McpServer({ name: 'fake-studio', version: '1.0' })
    studioServer.registerTool('execute_luau', {
      inputSchema: z.object({ code: z.string(), datamodel_type: z.string().optional() }),
    }, async ({ code }) => {
      fakeStudioState.executedLuau.push(code)
      if (code.includes('Instance.new')) {
        fakeStudioState.instances.set('Workspace.SpawnPoint', { className: 'SpawnLocation' })
        return { content: [{ type: 'text', text: 'Workspace.SpawnPoint' }] }
      }
      return { content: [{ type: 'text', text: 'luau ok' }] }
    })
    studioServer.registerTool('inspect_instance', {
      inputSchema: z.object({ path: z.string() }),
    }, async ({ path }) => ({
      content: [{ type: 'text', text: JSON.stringify({ path, className: 'Workspace', children: ['SpawnPoint', 'Camera'] }) }],
    }))
    const [cTrans, sTrans] = InMemoryTransport.createLinkedPair()
    await studioServer.connect(sTrans)
    const studioMcp = new Client({ name: 'test-studio-client', version: '1.0' })
    await studioMcp.connect(cTrans)
    const studioClient = new StudioMcpClient()
    await studioClient.adopt(studioMcp)

    const server = createNexusMcpServer({
      store,
      workspaceId: WS,
      actor: 'test-ai-cli',
      dbBundle: bundle,
      studioClient,
      flokzyClient: mockFlokzy,
    })

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await server.connect(serverTransport)
    client = new Client({ name: 'test-ai-client', version: '1.0' })
    await client.connect(clientTransport)
  })

  afterAll(async () => {
    bundle.close()
    store.close()
    rmSync(tmp, { recursive: true, force: true })
  })

  it('exposes all tools to AI CLIs', async () => {
    const list = await client.listTools()
    const names = list.tools.map((t) => t.name)

    // Knowledge & code
    expect(names).toContain('nexus_list_folders')
    expect(names).toContain('nexus_search_knowledge')
    expect(names).toContain('nexus_read_source')

    // Second Brain docs
    expect(names).toContain('nexus_list_docs')
    expect(names).toContain('nexus_get_doc')
    expect(names).toContain('nexus_save_doc')

    // Orchestrator & tasks
    expect(names).toContain('nexus_list_tasks')
    expect(names).toContain('nexus_get_task_details')
    expect(names).toContain('nexus_create_task')
    expect(names).toContain('nexus_approve_task')
    expect(names).toContain('nexus_reject_task')

    // Studio bridge & Luau
    expect(names).toContain('nexus_studio_status')
    expect(names).toContain('nexus_studio_inspect')
    expect(names).toContain('nexus_studio_execute_luau')
    expect(names).toContain('nexus_studio_apply_patch')

    // Telemetry & LiveOps
    expect(names).toContain('nexus_get_telemetry_glossary')
    expect(names).toContain('nexus_get_telemetry_funnel')
    expect(names).toContain('nexus_diagnose_telemetry')

    // Multiplayer Sync
    expect(names).toContain('nexus_get_hub_status')
    expect(names).toContain('nexus_list_patches')
    expect(names).toContain('nexus_review_patch')

    // Flokzy
    expect(names).toContain('nexus_list_flokzy_projects')
    expect(names).toContain('nexus_create_flokzy_task')
    expect(names).toContain('nexus_update_flokzy_task')
  })

  it('performs Second Brain CRUD via MCP', async () => {
    // Save doc
    const saveRes = (await client.callTool({
      name: 'nexus_save_doc',
      arguments: { title: 'Game Design Doc', body: '# Core Loop\n1. Jump\n2. Collect duck', kind: 'document' },
    })) as any
    const saveText = JSON.parse(saveRes.content[0].text)
    expect(saveText.saved).toBe(true)
    const docId = saveText.id

    // Get doc
    const getRes = (await client.callTool({
      name: 'nexus_get_doc',
      arguments: { id: docId },
    })) as any
    const getText = JSON.parse(getRes.content[0].text)
    expect(getText.doc.title).toBe('Game Design Doc')
    expect(getText.doc.body).toContain('Collect duck')

    // List docs
    const listRes = (await client.callTool({
      name: 'nexus_list_docs',
      arguments: { kind: 'document' },
    })) as any
    const listText = JSON.parse(listRes.content[0].text)
    expect(listText.count).toBeGreaterThanOrEqual(1)
    expect(listText.docs.some((d: any) => d.id === docId)).toBe(true)
  })

  it('MCP creates a gated task but cannot claim a human approved it', async () => {
    const response = await client.callTool({
      name: 'nexus_create_task',
      arguments: {
        title: 'Fix Tutorial Step 4 Drop-off',
        role: 'implementation',
        prompt: 'Investigate remote event latency',
        needsApproval: true,
      },
    }) as any
    const taskId = JSON.parse(response.content[0].text).task.id as string
    const request = await client.callTool({
      name: 'nexus_approve_task', arguments: { taskId },
    }) as any
    const result = JSON.parse(request.content[0].text)
    expect(result.approved).toBe(false)
    expect(result.requiresHumanApproval).toBe(true)
    expect(result.nextStep).toMatch(/NEXUS Command Center/)
    const [row] = await bundle.db.select().from(tasks).where(eq(tasks.id, taskId))
    expect(row?.status).toBe('pending')
    expect(row?.needsApproval).toBe(true)
  })

  it('MCP cannot approve an ungated task or an unknown task', async () => {
    const response = await client.callTool({ name: 'nexus_create_task', arguments: {
      title: 'Ungated task', role: 'research', prompt: 'Read code', needsApproval: false,
    } }) as any
    const taskId = JSON.parse(response.content[0].text).task.id as string
    const invalid = await client.callTool({
      name: 'nexus_approve_task', arguments: { taskId },
    }) as any
    const missing = await client.callTool({
      name: 'nexus_approve_task', arguments: { taskId: 'non-existent' },
    }) as any
    expect(invalid.isError).toBe(true)
    expect(missing.isError).toBe(true)
  })

  it('replaying MCP approval requests never releases a human gate', async () => {
    const response = await client.callTool({ name: 'nexus_create_task', arguments: {
      title: 'Manual approval only', role: 'implementation', prompt: 'Apply patch', needsApproval: true,
    } }) as any
    const taskId = JSON.parse(response.content[0].text).task.id as string
    const requests = await Promise.all([
      client.callTool({ name: 'nexus_approve_task', arguments: { taskId } }),
      client.callTool({ name: 'nexus_approve_task', arguments: { taskId } }),
    ]) as any[]
    for (const request of requests) {
      const body = JSON.parse(request.content[0].text)
      expect(body.requiresHumanApproval).toBe(true)
      expect(body.approved).toBe(false)
    }
    const [row] = await bundle.db.select().from(tasks).where(eq(tasks.id, taskId))
    expect(row?.status).toBe('pending')
  })

  it('MCP cannot reject a gated task or cancel dependent work', async () => {
    const first = await client.callTool({ name: 'nexus_create_task', arguments: {
      title: 'Human-gated parent', role: 'implementation', prompt: 'Change code', needsApproval: true,
    } }) as any
    const parentId = JSON.parse(first.content[0].text).task.id as string
    const second = await client.callTool({ name: 'nexus_create_task', arguments: {
      title: 'Dependent QA', role: 'qa', prompt: 'Verify change', dependsOn: [parentId],
    } }) as any
    const childId = JSON.parse(second.content[0].text).task.id as string
    const requested = await client.callTool({
      name: 'nexus_reject_task', arguments: { taskId: parentId },
    }) as any
    const body = JSON.parse(requested.content[0].text)
    expect(body.rejected).toBe(false)
    expect(body.requiresHumanApproval).toBe(true)
    const rows = await bundle.db.select().from(tasks)
    expect(rows.find(row => row.id === parentId)?.status).toBe('pending')
    expect(rows.find(row => row.id === childId)?.status).toBe('pending')
  })

  it('a finished dependency cannot turn an MCP request into human approval', async () => {
    const first = await client.callTool({ name: 'nexus_create_task', arguments: {
      title: 'Research prerequisite', role: 'research', prompt: 'Research',
    } }) as any
    const parentId = JSON.parse(first.content[0].text).task.id as string
    const second = await client.callTool({ name: 'nexus_create_task', arguments: {
      title: 'Implementation gate', role: 'implementation', prompt: 'Use research',
      needsApproval: true, dependsOn: [parentId],
    } }) as any
    const taskId = JSON.parse(second.content[0].text).task.id as string
    await bundle.db.update(tasks).set({ status: 'done' }).where(eq(tasks.id, parentId))
    const req = await client.callTool({
      name: 'nexus_approve_task', arguments: { taskId },
    }) as any
    const info = JSON.parse(req.content[0].text)
    expect(info.approved).toBe(false)
    expect(info.requiresHumanApproval).toBe(true)
    const [row] = await bundle.db.select().from(tasks).where(eq(tasks.id, taskId))
    expect(row?.status).toBe('pending')
  })

  it('inspects Studio and executes Luau via MCP', async () => {
    // Status
    const statusRes = (await client.callTool({
      name: 'nexus_studio_status',
      arguments: {},
    })) as any
    const status = JSON.parse(statusRes.content[0].text)
    expect(status.connection.state).toBe('connected')
    expect(status.canExecuteLuau).toBe(true)

    // Inspect
    const inspectRes = (await client.callTool({
      name: 'nexus_studio_inspect',
      arguments: { path: 'Workspace' },
    })) as any
    const insp = JSON.parse(inspectRes.content[0].text)
    expect(JSON.stringify(insp.result)).toContain('SpawnPoint')

    // Native dialog grant is represented here by the trusted DB setting.
    // The MCP tool itself has NO ability to write this permission.
    await bundle.db.insert(settings)
      .values({ key: 'studio.rawLuauApprovalUntil', value: String(Date.now() + 60_000) })
      .onConflictDoUpdate({ target: settings.key, set: { value: String(Date.now() + 60_000) } })

    // Execute Luau
    const execRes = (await client.callTool({
      name: 'nexus_studio_execute_luau',
      arguments: { code: 'local p = Instance.new("SpawnLocation")\np.Parent = Workspace', datamodelType: 'Edit' },
    })) as any
    const exec = JSON.parse(execRes.content[0].text)
    expect(exec.executed).toBe(true)
    expect(fakeStudioState.executedLuau.length).toBeGreaterThan(0)
  })

  it('denies raw Luau without native consent and does not call the Studio bridge', async () => {
    await bundle.db.insert(settings)
      .values({ key: 'studio.rawLuauApprovalUntil', value: '0' })
      .onConflictDoUpdate({ target: settings.key, set: { value: '0' } })
    const executedBefore = fakeStudioState.executedLuau.length
    const denied = await client.callTool({
      name: 'nexus_studio_execute_luau',
      arguments: { code: 'game.Workspace:ClearAllChildren()', datamodelType: 'Edit' },
    }) as any
    expect(denied.isError).toBe(true)
    expect(fakeStudioState.executedLuau).toHaveLength(executedBefore)
  })

  it('denies expired raw Luau permission', async () => {
    await bundle.db.insert(settings)
      .values({ key: 'studio.rawLuauApprovalUntil', value: String(Date.now() - 1000) })
      .onConflictDoUpdate({ target: settings.key, set: { value: String(Date.now() - 1000) } })
    const before = fakeStudioState.executedLuau.length
    const denied = await client.callTool({
      name: 'nexus_studio_execute_luau',
      arguments: { code: 'print("expired permission")' },
    }) as any
    expect(denied.isError).toBe(true)
    expect(fakeStudioState.executedLuau).toHaveLength(before)
  })

  it('MCP confirmed=true cannot execute consequential delete and must stage for trusted review', async () => {
    const before = fakeStudioState.executedLuau.length
    const result = await client.callTool({
      name: 'nexus_studio_apply_patch',
      arguments: {
        rationale: 'Agent attempts to bypass human consent',
        confirmed: true,
        ops: [{ op: 'delete_instance', target: { path: 'Workspace.SpawnPoint' } }],
      },
    }) as any
    const body = JSON.parse(result.content[0].text)
    expect(body.safety.cls).toBe('consequential')
    expect(body.applied).toBe(false)
    expect(body.requiresHumanApproval).toBe(true)
    expect(typeof body.token).toBe('string')
    const [pending] = await bundle.db.select().from(pendingEdits)
      .where(eq(pendingEdits.token, body.token))
    expect(pending?.cls).toBe('consequential')
    expect(fakeStudioState.executedLuau).toHaveLength(before)
  })

  it('MCP confirmed=false likewise stages consequential changes without executing them', async () => {
    const before = fakeStudioState.executedLuau.length
    const result = await client.callTool({
      name: 'nexus_studio_apply_patch',
      arguments: {
        rationale: 'User review required',
        confirmed: false,
        ops: [{ op: 'delete_instance', target: { path: 'Workspace.SpawnPoint' } }],
      },
    }) as any
    const body = JSON.parse(result.content[0].text)
    expect(body.safety.cls).toBe('consequential')
    expect(body.applied).toBe(false)
    expect(body.requiresHumanApproval).toBe(true)
    expect(fakeStudioState.executedLuau).toHaveLength(before)
  })

  it('queries telemetry glossary, funnels, and diagnosis via MCP', async () => {
    // Glossary
    const glossRes = (await client.callTool({
      name: 'nexus_get_telemetry_glossary',
      arguments: {},
    })) as any
    const gloss = JSON.parse(glossRes.content[0].text)
    expect(gloss.glossary.tutorial_step_4?.meaning).toContain('combat step')

    // Diagnosis
    const diagRes = (await client.callTool({
      name: 'nexus_diagnose_telemetry',
      arguments: { eventId: 'tutorial_step_4' },
    })) as any
    const diag = JSON.parse(diagRes.content[0].text)
    expect(diag.glossaryMeaning).toContain('combat step')
    expect(diag.fixHint).toContain('TutorialController')
  })

  it('interacts with Flokzy projects and tasks via MCP', async () => {
    // List projects
    const projRes = (await client.callTool({
      name: 'nexus_list_flokzy_projects',
      arguments: {},
    })) as any
    const proj = JSON.parse(projRes.content[0].text)
    expect(proj.projects[0].name).toBe('Roblox Dev')

    // Create task
    const taskRes = (await client.callTool({
      name: 'nexus_create_flokzy_task',
      arguments: { title: 'Implement Obby Level 2', projectId: 'proj-1', priority: 2 },
    })) as any
    const task = JSON.parse(taskRes.content[0].text)
    expect(task.task.title).toBe('Implement Obby Level 2')

    // Update task
    const updRes = (await client.callTool({
      name: 'nexus_update_flokzy_task',
      arguments: { taskId: task.task.id, title: 'Implement Obby Level 2 (Reviewed)' },
    })) as any
    const upd = JSON.parse(updRes.content[0].text)
    expect(upd.task.title).toBe('Implement Obby Level 2 (Reviewed)')
  })

  it('manages multiplayer sync and reviews patches via MCP', async () => {
    // Hub status
    const statusRes = (await client.callTool({
      name: 'nexus_get_hub_status',
      arguments: {},
    })) as any
    const status = JSON.parse(statusRes.content[0].text)
    expect(status.workspaceId).toBe(WS)

    // Review patch
    const revRes = (await client.callTool({
      name: 'nexus_review_patch',
      arguments: { patchId: 'patch-123', verdict: 'approved', comment: 'LGTM!' },
    })) as any
    const rev = JSON.parse(revRes.content[0].text)
    expect(rev.reviewed).toBe(true)
    expect(rev.verdict).toBe('approved')
  })
})
