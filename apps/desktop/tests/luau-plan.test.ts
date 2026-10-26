/**
 * Unit tests for the EditPlan → Luau compiler (STEP 4a): validation refuses
 * anything outside the grammar, generated code is deterministic and
 * injection-safe, created instances are tagged for rollback.
 */
import { describe, expect, it } from 'vitest'
import type { EditPlan } from '@nexus/shared'
import {
  NEXUS_EDIT_ATTR,
  nexusEditIdFor,
  opToLuau,
  parseVerifyOutput,
  planToLuauChunks,
  rollbackLuau,
  serializeLuauValue,
  validatePlanForLuau,
  verifyLuau,
} from '../electron/mcp/luau-plan.js'

function plan(ops: EditPlan['ops']): EditPlan {
  return { id: 'plan-1', ops, rationale: 'test', createdAt: new Date().toISOString() }
}

describe('validatePlanForLuau', () => {
  it('accepts a structural plan', () => {
    const v = validatePlanForLuau(
      plan([
        { op: 'create_instance', parent: { path: 'StarterGui' }, className: 'ScreenGui', name: 'NexusUI', properties: { ZIndex: 2 } },
        { op: 'set_property', target: { path: 'StarterGui.NexusUI' }, property: 'Enabled', value: true },
        { op: 'delete_instance', target: { path: 'StarterGui.Old' } },
      ]),
    )
    expect(v).toEqual({ ok: true, errors: [] })
  })

  it('refuses injection vectors: paths with brackets, bad classNames, unsafe property names', () => {
    const v = validatePlanForLuau(
      plan([
        { op: 'create_instance', parent: { path: "game['Service'];os.exit" }, className: 'Frame', name: 'A', properties: {} },
        { op: 'create_instance', parent: { path: 'StarterGui' }, className: 'lowercase', name: 'A', properties: {} },
        { op: 'create_instance', parent: { path: 'StarterGui' }, className: 'Frame', name: 'A', properties: { "Bad Name': 0 } '": 1 } },
        { op: 'set_property', target: { path: 'StarterGui.X' }, property: '__index', value: 1 },
        { op: 'set_property', target: { path: 'StarterGui.X' }, property: 'Ok', value: { evil: 'function' } },
      ]),
    )
    expect(v.ok).toBe(false)
    expect(v.errors.join(' ')).toMatch(/unsafe instance path/)
    expect(v.errors.join(' ')).toMatch(/invalid className/)
    expect(v.errors.join(' ')).toMatch(/unsafe property name/)
    expect(v.errors.join(' ')).toMatch(/unsupported value type/)
  })

  it('refuses names that would break dot paths (spaces)', () => {
    const v = validatePlanForLuau(
      plan([{ op: 'create_instance', parent: { path: 'StarterGui' }, className: 'Frame', name: 'my frame', properties: {} }]),
    )
    expect(v.ok).toBe(false)
    expect(v.errors.join(' ')).toMatch(/must be an identifier/)
  })
})

describe('serializeLuauValue', () => {
  it('serializes the whitelisted value types', () => {
    expect(serializeLuauValue('it\'s\nfine')).toBe("'it\\'s\\nfine'")
    expect(serializeLuauValue(4.5)).toBe('4.5')
    expect(serializeLuauValue(true)).toBe('true')
    expect(serializeLuauValue(null)).toBe('nil')
    expect(serializeLuauValue({ __type: 'Vector3', x: 1, y: 2, z: 3 })).toBe('Vector3.new(1, 2, 3)')
    expect(serializeLuauValue({ __type: 'UDim2', xs: 0, xo: 100, ys: 0.5, yo: 0 })).toBe('UDim2.new(0, 100, 0.5, 0)')
    expect(serializeLuauValue({ __type: 'Color3RGB', r: 255, g: 0, b: 128 })).toBe('Color3.fromRGB(255, 0, 128)')
    expect(serializeLuauValue({ __type: 'Enum', token: 'Enum.Font.Gotham' })).toBe('Enum.Font.Gotham')
  })

  it('refuses anything outside the whitelist', () => {
    expect(serializeLuauValue({ evil: () => {} })).toBeNull()
    expect(serializeLuauValue(['array'])).toBeNull()
    expect(serializeLuauValue({ __type: 'Vector3', x: 1, y: 2, z: NaN })).toBeNull()
    expect(serializeLuauValue({ __type: 'Enum', token: 'Enum;os.exit' })).toBeNull()
    expect(serializeLuauValue(Infinity)).toBeNull()
  })
})

describe('planToLuauChunks', () => {
  it('generates tagged, nested create code and chunks large plans with task.wait()', () => {
    const ops: EditPlan['ops'] = []
    for (let i = 0; i < 25; i++) {
      ops.push({ op: 'create_instance', parent: { path: 'Workspace' }, className: 'Part', name: `P${i}`, properties: { Anchored: true } })
    }
    const chunks = planToLuauChunks(plan(ops))
    expect(chunks).toHaveLength(2) // 20 + 5
    expect(chunks[1]).toMatch(/task\.wait\(\)/)
    // NexusEditId uses the ORIGINAL op index, stable across chunks
    expect(chunks[0]).toContain(`SetAttribute('${NEXUS_EDIT_ATTR}', 'plan-1#0')`)
    expect(chunks[1]).toContain(`SetAttribute('${NEXUS_EDIT_ATTR}', 'plan-1#20')`)
    // children created under paths that assume the parent was created earlier
    const nested = planToLuauChunks(
      plan([
        { op: 'create_instance', parent: { path: 'StarterGui' }, className: 'ScreenGui', name: 'UI', properties: {} },
        { op: 'create_instance', parent: { path: 'StarterGui.UI' }, className: 'Frame', name: 'Menu', properties: {} },
      ]),
    )
    expect(nested).toHaveLength(1)
    expect(nested[0]).toContain(`local __nexus_parent = game.StarterGui.UI`)
  })

  it('rejects invalid plans instead of generating code', () => {
    expect(() =>
      planToLuauChunks(plan([{ op: 'create_instance', parent: { path: '' }, className: 'Frame', name: 'A', properties: {} }])),
    ).toThrow(/rejected by Luau codegen/)
  })
})

describe('opToLuau / rollback / verify', () => {
  it('set_property emits a guarded assignment', () => {
    const code = opToLuau(
      { op: 'set_property', target: { path: 'Workspace.Part' }, property: 'Color', value: { __type: 'Color3', r: 1, g: 0, b: 0 } },
      undefined,
    )
    expect(code).toContain('local __nexus_inst = game.Workspace.Part')
    expect(code).toContain('if not __nexus_inst then error')
    expect(code).toContain('__nexus_inst.Color = Color3.new(1, 0, 0)')
  })

  it('delete emits a guarded destroy that tolerates absence', () => {
    const code = opToLuau({ op: 'delete_instance', target: { path: 'Workspace.Part' } }, undefined)
    expect(code).toContain('if __nexus_inst then __nexus_inst:Destroy() end')
  })

  it('rollback destroys by NexusEditId and restores snapshotted properties', () => {
    const code = rollbackLuau(['plan-1#0'], [{ path: 'Workspace.Part', properties: { Anchored: false, Size: { __type: 'Vector3', x: 2, y: 1, z: 4 } } }])
    expect(code).toContain(`GetAttribute('${NEXUS_EDIT_ATTR}')`)
    expect(code).toContain("table.find(__nexus_created, pair[2]) then pair[1]:Destroy()")
    expect(code).toContain('__nexus_inst.Anchored = false')
    expect(code).toContain('__nexus_inst.Size = Vector3.new(2, 1, 4)')
  })

  it('verify output round-trips', () => {
    const ids = ['a#0', 'a#1']
    const script = verifyLuau(ids)
    expect(script).toContain('__NEXUS_VERIFY__')
    const out = '__NEXUS_VERIFY__true,false'
    expect(parseVerifyOutput(out, ids)).toEqual([true, false])
    expect(() => parseVerifyOutput('no marker', ids)).toThrow(/verification output missing/)
  })

  it('nexusEditIdFor is deterministic', () => {
    expect(nexusEditIdFor('p', 3)).toBe('p#3')
    expect(nexusEditIdFor('p', 3)).toBe(nexusEditIdFor('p', 3))
  })
})
