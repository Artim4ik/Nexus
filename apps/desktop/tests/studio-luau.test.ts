/**
 * STEP 4a pipeline test: the REAL client + safe-edit pipeline against an
 * in-process MCP server that emulates the LIVE Roblox Studio toolset — i.e.
 * ONLY execute_luau / multi_edit / script_read / inspect_instance /
 * search_game_tree (no create_instance / set_instance_properties /
 * delete_instance, exactly like the real bridge probed 2026-10-25).
 *
 * The fake execute_luau runs a small pattern interpreter over an emulated
 * DataModel. It recognizes exactly the statement shapes our generator emits
 * (luau-plan.ts) — so the tests verify the generated-code contract and the
 * full snapshot → apply → verify → rollback loop, not arbitrary Luau.
 * Live verification on a real place stays opt-in (studio-live-probe).
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { openDatabase, type DbBundle } from '../electron/db/index.js'
import { StudioMcpClient } from '../electron/mcp/studio-client.js'
import { applyEdit, prepareEdit, rollbackSnapshot } from '../electron/mcp/safe-edit.js'
import type { EditPlan } from '@nexus/shared'

import { makeDataModel, makeLiveLikeServer, type DataModel } from './studio-luau-helpers.js'

/* ---------------- tests ---------------- */

describe('STEP 4a: structural edits via execute_luau', () => {
  let bundle: DbBundle
  let tmp: string
  let dm: DataModel
  let studio: StudioMcpClient

  beforeAll(async () => {
    tmp = mkdtempSync(join(tmpdir(), 'nexus-studio-luau-'))
    bundle = openDatabase(join(tmp, 't.sqlite'))
    dm = makeDataModel()
    const client = new Client({ name: 'nexus-test', version: '0' })
    await client.connect(await makeLiveLikeServer(dm))
    studio = new StudioMcpClient()
    await studio.adopt(client)
  })
  afterAll(() => {
    bundle.close()
    rmSync(tmp, { recursive: true, force: true })
  })

  it('the live-like bridge has NO native structural tools — the Luau path engages', () => {
    expect(studio.hasNativeStructuralTools()).toBe(false)
    expect(studio.hasExecuteLuau()).toBe(true)
    expect(studio.resolveTool('executeLuau')).toBe('execute_luau')
  })

  it('creates a nested UI hierarchy, verifies it, and rollback removes every created instance', async () => {
    const plan: EditPlan = {
      id: 'ui-plan',
      ops: [
        { op: 'create_instance', parent: { path: 'StarterGui' }, className: 'ScreenGui', name: 'NexusUI', properties: { ResetOnSpawn: false } },
        { op: 'create_instance', parent: { path: 'StarterGui.NexusUI' }, className: 'Frame', name: 'Menu', properties: { Size: { __type: 'UDim2', xs: 0, xo: 300, ys: 0, yo: 200 } } },
        { op: 'create_instance', parent: { path: 'StarterGui.NexusUI.Menu' }, className: 'TextButton', name: 'Play', properties: { Text: "Let's play" } },
      ],
      rationale: 'UI generator push (STEP 2d nesting acceptance)',
      createdAt: new Date().toISOString(),
    }
    const prepared = await prepareEdit(studio, bundle, plan)
    expect(prepared.safety.cls).toBe('benign')
    expect(prepared.snapshot.entries.map((e) => e.nexusEditId)).toEqual(['ui-plan#0', 'ui-plan#1', 'ui-plan#2'])

    const res = await applyEdit(studio, bundle, prepared.token, { confirmed: false })
    expect(res.applied).toBe(true)

    // the hierarchy REALLY exists with correct nesting (inspect_instance read)
    const gui = dm.instances.get('StarterGui.NexusUI')
    const menu = dm.instances.get('StarterGui.NexusUI.Menu')
    const button = dm.instances.get('StarterGui.NexusUI.Menu.Play')
    expect(gui?.className).toBe('ScreenGui')
    expect(menu?.className).toBe('Frame')
    expect(button?.className).toBe('TextButton')
    expect(menu?.parentPath).toBe('StarterGui.NexusUI')
    expect(menu?.props['Size']).toEqual({ __type: 'UDim2', xs: 0, xo: 300, ys: 0, yo: 200 })
    expect(button?.props['Text']).toBe("Let's play")
    expect(gui?.attrs['NexusEditId']).toBe('ui-plan#0')

    // rollback removes everything that was created (by attribute)
    const rb = await rollbackSnapshot(studio, bundle, prepared.snapshot.id)
    expect(rb.restored).toBeGreaterThanOrEqual(3)
    expect(dm.instances.has('StarterGui.NexusUI')).toBe(false)
    expect(dm.instances.has('StarterGui.NexusUI.Menu')).toBe(false)
    expect(dm.instances.has('StarterGui.NexusUI.Menu.Play')).toBe(false)
    // non-NEXUS content is untouched
    expect(dm.instances.has('StarterGui')).toBe(true)
  })

  it('set_property snapshots values BEFORE and rollback restores them', async () => {
    const part = dm.add('Workspace.Platform', 'Part')
    part.props['Anchored'] = false
    part.props['Size'] = { __type: 'Vector3', x: 4, y: 1, z: 2 }

    const plan: EditPlan = {
      id: 'prop-plan',
      ops: [
        { op: 'set_property', target: { path: 'Workspace.Platform' }, property: 'Anchored', value: true },
        { op: 'set_property', target: { path: 'Workspace.Platform' }, property: 'Size', value: { __type: 'Vector3', x: 10, y: 1, z: 10 } },
      ],
      rationale: 'resize platform',
      createdAt: new Date().toISOString(),
    }
    const prepared = await prepareEdit(studio, bundle, plan)
    // snapshot captured the PRE values
    const snapEntry = prepared.snapshot.entries.find((e) => e.path === 'Workspace.Platform')
    expect(snapEntry?.properties).toMatchObject({ Anchored: false })

    const res = await applyEdit(studio, bundle, prepared.token, { confirmed: true })
    expect(res.applied).toBe(true)
    expect(dm.instances.get('Workspace.Platform')?.props['Anchored']).toBe(true)
    expect(dm.instances.get('Workspace.Platform')?.props['Size']).toEqual({ __type: 'Vector3', x: 10, y: 1, z: 10 })

    const rb = await rollbackSnapshot(studio, bundle, prepared.snapshot.id)
    expect(rb.restored).toBe(1)
    expect(dm.instances.get('Workspace.Platform')?.props['Anchored']).toBe(false)
    expect(dm.instances.get('Workspace.Platform')?.props['Size']).toEqual({ __type: 'Vector3', x: 4, y: 1, z: 2 })
  })

  it('a missing parent aborts the chunk and rolls back what was already applied', async () => {
    const plan: EditPlan = {
      id: 'fail-plan',
      ops: [
        { op: 'create_instance', parent: { path: 'Workspace' }, className: 'Part', name: 'GoodPart', properties: {} },
        { op: 'create_instance', parent: { path: 'Workspace.DoesNotExist' }, className: 'Part', name: 'BadPart', properties: {} },
      ],
      rationale: 'failure path',
      createdAt: new Date().toISOString(),
    }
    const prepared = await prepareEdit(studio, bundle, plan)
    const res = await applyEdit(studio, bundle, prepared.token, { confirmed: true })
    expect(res.applied).toBe(false)
    expect(res.error).toMatch(/execute_luau failed.*parent not found/i)
    // the first op's instance was rolled back — nothing leaks
    expect(dm.instances.has('Workspace.GoodPart')).toBe(false)
    expect(dm.instances.has('Workspace.BadPart')).toBe(false)
  })

  it('deletes an instance and stays guarded when the target is already gone', async () => {
    dm.add('Workspace.Temp', 'Part')
    const plan: EditPlan = {
      id: 'del-plan',
      ops: [{ op: 'delete_instance', target: { path: 'Workspace.Temp' } }],
      rationale: 'cleanup',
      createdAt: new Date().toISOString(),
    }
    const prepared = await prepareEdit(studio, bundle, plan)
    expect(prepared.safety.cls).toBe('consequential') // deletes always need approval
    const denied = await applyEdit(studio, bundle, prepared.token, { confirmed: false })
    expect(denied.applied).toBe(false)
    const res = await applyEdit(studio, bundle, prepared.token, { confirmed: true })
    expect(res.applied).toBe(true)
    expect(dm.instances.has('Workspace.Temp')).toBe(false)

    // deleting a non-existent instance is a guarded no-op
    const plan2: EditPlan = { ...plan, id: 'del-plan-2' }
    const prepared2 = await prepareEdit(studio, bundle, plan2)
    const res2 = await applyEdit(studio, bundle, prepared2.token, { confirmed: true })
    expect(res2.applied).toBe(true)
  })

  it('script edits still ride multi_edit with drift detection intact', async () => {
    const plan: EditPlan = {
      id: 'src-plan',
      ops: [{ op: 'set_source', target: { path: 'ServerScriptService.Main' }, newSource: '-- fixed\nprint("v2")\n' }],
      rationale: 'script fix',
      createdAt: new Date().toISOString(),
    }
    const prepared = await prepareEdit(studio, bundle, plan)
    expect(prepared.safety.cls).toBe('consequential')
    const res = await applyEdit(studio, bundle, prepared.token, { confirmed: true })
    expect(res.applied).toBe(true)
    expect(dm.scripts.get('ServerScriptService.Main')).toContain('print("v2")')
    const rb = await rollbackSnapshot(studio, bundle, prepared.snapshot.id)
    expect(dm.scripts.get('ServerScriptService.Main')).toContain('print("v1")')
    void rb
  })
})
