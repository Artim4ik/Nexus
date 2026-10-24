/**
 * Studio MCP integration test: runs the REAL client + safe-edit pipeline
 * against an in-process MCP server (InMemoryTransport) that emulates the
 * Roblox Studio toolset, including a stateful DataModel.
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
import { StudioMcpClient } from '../electron/mcp/studio-client.js'
import { applyEdit, prepareEdit, rollbackSnapshot } from '../electron/mcp/safe-edit.js'
import type { EditPlan } from '@nexus/shared'

/** Fake Studio DataModel: script paths → sources + created instances. */
function makeFakeStudio() {
  const scripts = new Map<string, string>([
    ['ServerScriptService.Main', '-- main game loop\nprint("v1")\n'],
    ['StarterPlayerScripts.Tutorial', '-- tutorial controller\nlocal step = 1\n'],
  ])
  const instances = new Map<string, string>() // path -> className (created)
  return { scripts, instances }
}

async function makeStudioServer(state: ReturnType<typeof makeFakeStudio>): Promise<InMemoryTransport> {
  const server = new McpServer({ name: 'fake-roblox-studio', version: '1.0' })
  const resolvePath = (raw: string): string =>
    raw.startsWith('game.') ? raw.slice('game.'.length) : raw

  server.registerTool(
    'get_script_source',
    { description: 'read a script source', inputSchema: z.object({ path: z.string() }) },
    async ({ path }) => ({ content: [{ type: 'text', text: state.scripts.get(resolvePath(path)) ?? '' }] }),
  )
  server.registerTool(
    'replace_script_source',
    { description: 'replace a script source', inputSchema: z.object({ path: z.string(), source: z.string() }) },
    async ({ path, source }) => {
      state.scripts.set(resolvePath(path), source)
      return { content: [{ type: 'text', text: 'ok' }] }
    },
  )
  server.registerTool(
    'get_hierarchy',
    { description: 'hierarchy', inputSchema: z.object({ path: z.string().optional() }) },
    async () => ({ content: [{ type: 'text', text: JSON.stringify({ children: [...state.scripts.keys()] }) }] }),
  )
  server.registerTool(
    'set_instance_properties',
    { description: 'set properties', inputSchema: z.object({ path: z.string(), properties: z.record(z.string(), z.unknown()) }) },
    async () => ({ content: [{ type: 'text', text: 'ok' }] }),
  )
  server.registerTool(
    'create_instance',
    {
      description: 'create instance',
      inputSchema: z.object({ path: z.string(), className: z.string(), name: z.string(), properties: z.record(z.string(), z.unknown()).optional() }),
    },
    async ({ path, className, name }) => {
      state.instances.set(`${resolvePath(path)}.${name}`, className)
      return { content: [{ type: 'text', text: 'created' }] }
    },
  )
  server.registerTool(
    'delete_instance',
    { description: 'delete instance', inputSchema: z.object({ path: z.string() }) },
    async ({ path }) => {
      state.instances.delete(resolvePath(path))
      return { content: [{ type: 'text', text: 'deleted' }] }
    },
  )

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  return clientTransport
}

describe('Studio MCP safe-edit pipeline', () => {
  let bundle: DbBundle
  let tmp: string
  let state: ReturnType<typeof makeFakeStudio>
  let studio: StudioMcpClient

  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'nexus-mcp-'))
    bundle = openDatabase(join(tmp, 't.sqlite'))
    state = makeFakeStudio()
    const transport = await makeStudioServer(state)
    const client = new Client({ name: 'nexus-test', version: '0' })
    await client.connect(transport)
    studio = new StudioMcpClient()
    await studio.adopt(client)
  })
  afterAll(() => {
    bundle.close()
    rmSync(tmp, { recursive: true, force: true })
  })

  it('connects and resolves Studio tools', () => {
    expect(studio.connection.state).toBe('connected')
    expect(studio.connection.tools).toContain('replace_script_source')
    expect(studio.resolveTool('setSource')).toBe('replace_script_source')
  })

  it('prepareEdit snapshots sources and classifies set_source as consequential', async () => {
    const plan: EditPlan = {
      id: 'p1',
      ops: [
        { op: 'set_source', target: { path: 'ServerScriptService.Main' }, newSource: '-- fixed\nprint("v2")\n' },
      ],
      rationale: 'AI-proposed fix from investigation',
      createdAt: new Date().toISOString(),
    }
    const prepared = await prepareEdit(studio, bundle, plan)
    expect(prepared.safety.cls).toBe('consequential')
    expect(prepared.snapshot.entries[0]?.source).toContain('print("v1")')

    // refuses without explicit confirmation
    const denied = await applyEdit(studio, bundle, prepared.token, { confirmed: false })
    expect(denied.applied).toBe(false)
    expect(denied.error).toMatch(/human confirmation/)

    // applies with confirmation
    const ok = await applyEdit(studio, bundle, prepared.token, { confirmed: true })
    expect(ok.applied).toBe(true)
    expect(state.scripts.get('ServerScriptService.Main')).toContain('print("v2")')

    // rollback restores the snapshotted source
    const rb = await rollbackSnapshot(studio, bundle, prepared.snapshot.id)
    expect(rb.restored).toBe(1)
    expect(state.scripts.get('ServerScriptService.Main')).toContain('print("v1")')
  })

  it('aborts when live state drifted since the snapshot', async () => {
    const plan: EditPlan = {
      id: 'p2',
      ops: [{ op: 'set_source', target: { path: 'StarterPlayerScripts.Tutorial' }, newSource: '-- patched' }],
      rationale: 'test drift',
      createdAt: new Date().toISOString(),
    }
    const prepared = await prepareEdit(studio, bundle, plan)
    // Someone edits in Studio between prepare and apply
    state.scripts.set('StarterPlayerScripts.Tutorial', '-- changed in studio meanwhile')
    const res = await applyEdit(studio, bundle, prepared.token, { confirmed: true })
    expect(res.applied).toBe(false)
    expect(res.error).toMatch(/drift/)
    expect(state.scripts.get('StarterPlayerScripts.Tutorial')).toContain('changed in studio')
  })

  it('refuses apply when the snapshot record was deleted (tamper/integrity)', async () => {
    const plan: EditPlan = {
      id: 'p3',
      ops: [{ op: 'set_source', target: { path: 'ServerScriptService.Main' }, newSource: '-- tampered' }],
      rationale: 'should refuse',
      createdAt: new Date().toISOString(),
    }
    const prepared = await prepareEdit(studio, bundle, plan)
    // Simulate tampering: drop the snapshot row behind the pending edit
    const { snapshots } = await import('../electron/db/schema.js')
    await bundle.db.delete(snapshots).where((await import('drizzle-orm')).eq(snapshots.id, prepared.snapshot.id))
    const res = await applyEdit(studio, bundle, prepared.token, { confirmed: true })
    expect(res.applied).toBe(false)
    expect(res.error).toMatch(/snapshot missing/)
    expect(state.scripts.get('ServerScriptService.Main')).toContain('print("v1")')
  })

  it('create_instance plans are benign and apply without confirmation gate', async () => {
    const plan: EditPlan = {
      id: 'p4',
      ops: [{ op: 'create_instance', parent: { path: 'StarterGui' }, className: 'ScreenGui', name: 'NexusUI', properties: {} }],
      rationale: 'UI generation',
      createdAt: new Date().toISOString(),
    }
    const prepared = await prepareEdit(studio, bundle, plan)
    expect(prepared.safety.cls).toBe('benign')
    const res = await applyEdit(studio, bundle, prepared.token, { confirmed: false })
    expect(res.applied).toBe(true)
    expect(state.instances.get('StarterGui.NexusUI')).toBe('ScreenGui')
  })
})
