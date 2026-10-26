/**
 * STEP 4a: compile a VALIDATED EditPlan into deterministic Luau for the real
 * Studio bridge's `execute_luau` tool (the live bridge has NO create_instance /
 * set_instance_properties / delete_instance tools).
 *
 * Safety model:
 *  - Only plan-shaped data reaches this module; there is no path where
 *    free-form agent code is executed — every script is generated here.
 *  - Paths, class names and property names are validated against strict
 *    identifier grammars (no `['…']` injection, no function calls).
 *  - Property values must serialize through a whitelisted set of Roblox
 *    value constructors (numbers, strings, booleans, Color3, Vector2/3,
 *    UDim/UDim2, Enum tokens); anything else is refused.
 *  - Every created instance is tagged with the `NexusEditId` attribute so
 *    rollback can remove exactly what NEXUS added, even after renames.
 */
import type { EditOp, EditPlan } from '@nexus/shared'

export const NEXUS_EDIT_ATTR = 'NexusEditId'

/** How many ops per execute_luau call (the bridge requires task.wait() between batches). */
export const OPS_PER_CHUNK = 20

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/
/** Instance path segments: "ServerScriptService.Main.NexusUI.Frame" */
const PATH = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/
/** Roblox class names are PascalCase identifiers ("ScreenGui", "Frame"). */
const CLASS_NAME = /^[A-Z][A-Za-z0-9_]*$/
/** Enum token: "Enum.Font.Gotham" */
const ENUM_TOKEN = /^Enum\.[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/

export interface PlanValidation {
  ok: boolean
  errors: string[]
}

/** Validate a whole plan against the codegen grammar. */
export function validatePlanForLuau(plan: EditPlan): PlanValidation {
  const errors: string[] = []
  const checkPath = (p: string, what: string): void => {
    if (p === 'game' || !PATH.test(p)) errors.push(`${what}: unsafe instance path "${p}" (dot-separated identifiers only)`)
  }
  plan.ops.forEach((op, i) => {
    const at = `op[${i}] (${op.op})`
    switch (op.op) {
      case 'create_instance': {
        checkPath(op.parent.path, at)
        if (!CLASS_NAME.test(op.className)) errors.push(`${at}: invalid className "${op.className}"`)
        if (!IDENT.test(op.name)) errors.push(`${at}: instance name must be an identifier, got "${op.name}"`)
        for (const [k, v] of Object.entries(op.properties)) {
          if (!IDENT.test(k)) errors.push(`${at}: unsafe property name "${k}"`)
          else if (serializeLuauValue(v) === null) errors.push(`${at}: property "${k}" has an unsupported value type`)
        }
        break
      }
      case 'set_property': {
        checkPath(op.target.path, at)
        if (!IDENT.test(op.property)) errors.push(`${at}: unsafe property name "${op.property}"`)
        else if (serializeLuauValue(op.value) === null) errors.push(`${at}: property "${op.property}" has an unsupported value type`)
        break
      }
      case 'delete_instance':
        checkPath(op.target.path, at)
        break
      case 'set_source':
        // handled by multi_edit, not execute_luau — accepted but skipped here
        break
    }
  })
  return { ok: errors.length === 0, errors }
}

/**
 * Serialize a JSON-ish property value into a Luau expression.
 * Returns null for anything outside the whitelist — the caller must refuse.
 */
export function serializeLuauValue(v: unknown): string | null {
  if (v === null || v === undefined) return 'nil'
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : null
  if (typeof v === 'string') return quoteLua(v)
  if (typeof v !== 'object' || Array.isArray(v)) return null
  const o = v as Record<string, unknown>
  const nums = (keys: string[]): number[] | null => {
    const out: number[] = []
    for (const k of keys) {
      const n = o[k]
      if (typeof n !== 'number' || !Number.isFinite(n)) return null
      out.push(n)
    }
    return out
  }
  switch (o['__type']) {
    case 'Vector3': {
      const n = nums(['x', 'y', 'z'])
      return n ? `Vector3.new(${n.join(', ')})` : null
    }
    case 'Vector2': {
      const n = nums(['x', 'y'])
      return n ? `Vector2.new(${n.join(', ')})` : null
    }
    case 'UDim': {
      const s = o['scale']
      const off = o['offset']
      if (typeof s !== 'number' || typeof off !== 'number') return null
      return `UDim.new(${s}, ${off})`
    }
    case 'UDim2': {
      const n = nums(['xs', 'xo', 'ys', 'yo'])
      return n ? `UDim2.new(${n.join(', ')})` : null
    }
    case 'Color3': {
      const n = nums(['r', 'g', 'b'])
      return n ? `Color3.new(${n.join(', ')})` : null
    }
    case 'Color3RGB': {
      const n = nums(['r', 'g', 'b'])
      return n ? `Color3.fromRGB(${n.join(', ')})` : null
    }
    case 'BrickColor': {
      const n = nums(['number'])
      return n ? `BrickColor.new(${n[0]})` : null
    }
    case 'Enum': {
      const t = o['token']
      return typeof t === 'string' && ENUM_TOKEN.test(t) ? t : null
    }
    default:
      return null
  }
}

/** Quote a string as a Luau single-quoted literal (escape-safe). */
export function quoteLua(s: string): string {
  let out = ''
  for (const ch of s) {
    if (ch === '\\') out += '\\\\'
    else if (ch === "'") out += "\\'"
    else if (ch === '\n') out += '\\n'
    else if (ch === '\r') out += '\\r'
    else if (ch === '\t') out += '\\t'
    else if (ch < ' ') out += `\\${ch.charCodeAt(0)}`
    else out += ch
  }
  return `'${out}'`
}

function pathRef(path: string): string {
  // callers validate PATH first; this keeps the generator honest
  if (!PATH.test(path)) throw new Error(`refusing to emit unsafe path: ${path}`)
  return `game.${path}`
}

/** Compile ONE op into a self-contained Luau do-block. */
export function opToLuau(op: EditOp, nexusEditId: string | undefined): string {
  switch (op.op) {
    case 'create_instance': {
      const props = Object.entries(op.properties)
        .map(([k, v]) => `  __nexus_inst.${k} = ${serializeLuauValue(v)}`)
        .join('\n')
      const lines = [
        'do',
        `  local __nexus_parent = ${pathRef(op.parent.path)}`,
        `  if not __nexus_parent then error(${quoteLua(`[NEXUS] parent not found: ${op.parent.path}`)}) end`,
        `  local __nexus_inst = Instance.new(${quoteLua(op.className)})`,
        `  __nexus_inst.Name = ${quoteLua(op.name)}`,
      ]
      if (props) lines.push(props)
      if (nexusEditId) lines.push(`  __nexus_inst:SetAttribute(${quoteLua(NEXUS_EDIT_ATTR)}, ${quoteLua(nexusEditId)})`)
      lines.push('  __nexus_inst.Parent = __nexus_parent', 'end')
      return lines.join('\n')
    }
    case 'set_property': {
      const value = serializeLuauValue(op.value)
      if (value === null) throw new Error(`unsupported value for ${op.property}`)
      return [
        'do',
        `  local __nexus_inst = ${pathRef(op.target.path)}`,
        `  if not __nexus_inst then error(${quoteLua(`[NEXUS] instance not found: ${op.target.path}`)}) end`,
        `  __nexus_inst.${op.property} = ${value}`,
        'end',
      ].join('\n')
    }
    case 'delete_instance':
      return [
        'do',
        `  local __nexus_inst = ${pathRef(op.target.path)}`,
        `  if __nexus_inst then __nexus_inst:Destroy() end`,
        'end',
      ].join('\n')
    case 'set_source':
      // script source edits go through multi_edit; never through execute_luau
      throw new Error('set_source must be applied via multi_edit, not execute_luau')
  }
}

/**
 * Compile the structural subset of a plan into execute_luau chunks.
 * Chunks are joined ops separated by task.wait() as the bridge requires.
 * Returns one script per chunk, in order.
 */
export function planToLuauChunks(plan: EditPlan, opsPerChunk = OPS_PER_CHUNK): string[] {
  const validation = validatePlanForLuau(plan)
  if (!validation.ok) {
    throw new Error(`EditPlan rejected by Luau codegen: ${validation.errors.join('; ')}`)
  }
  const structural = plan.ops.filter((op): op is Exclude<EditOp, { op: 'set_source' }> => op.op !== 'set_source')
  const chunks: string[] = []
  for (let i = 0; i < structural.length; i += opsPerChunk) {
    const slice = structural.slice(i, i + opsPerChunk)
    const bodies = slice.map((op, j) => {
      const globalIndex = plan.ops.indexOf(op)
      const id = op.op === 'create_instance' ? nexusEditIdFor(plan.id, globalIndex) : undefined
      return opToLuau(op, id)
    })
    chunks.push(bodies.join('\ntask.wait()\n'))
  }
  return chunks
}

/** Deterministic NexusEditId for a create op: "<planId>#<opIndex>". */
export function nexusEditIdFor(planId: string, opIndex: number): string {
  return `${planId}#${opIndex}`
}

/**
 * Verification script: prints a machine-readable line listing which
 * NexusEditIds currently exist in the DataModel.
 */
export function verifyLuau(ids: string[]): string {
  const list = ids.map((id) => quoteLua(id)).join(', ')
  return [
    'local __nexus_found = {}',
    `local __nexus_wanted = { ${list} }`,
    'for _, c in ipairs(game:GetDescendants()) do',
    `  local a = c:GetAttribute(${quoteLua(NEXUS_EDIT_ATTR)})`,
    '  if a then __nexus_found[a] = true end',
    'end',
    'local __nexus_parts = {}',
    'for _, id in ipairs(__nexus_wanted) do',
    '  table.insert(__nexus_parts, tostring(__nexus_found[id] == true))',
    'end',
    `print("__NEXUS_VERIFY__" .. table.concat(__nexus_parts, ","))`,
  ].join('\n')
}

/** Parse the verify output line → per-id existence in input order. */
export function parseVerifyOutput(output: string, ids: string[]): boolean[] {
  const m = /__NEXUS_VERIFY__(.*)/.exec(output)
  if (!m) throw new Error(`verification output missing (got: ${output.slice(0, 200)})`)
  const parts = m[1]!.split(',')
  return ids.map((_, i) => parts[i] === 'true')
}

/**
 * Rollback script: destroys every instance carrying one of the plan's
 * NexusEditIds and restores snapshotted property values.
 */
export function rollbackLuau(
  createdIds: string[],
  propertyRestores: Array<{ path: string; properties: Record<string, unknown> }>,
): string {
  const lines: string[] = []
  if (createdIds.length > 0) {
    lines.push(
      `local __nexus_created = { ${createdIds.map((id) => quoteLua(id)).join(', ')} }`,
      'local __nexus_tagged = {}',
      'for _, c in ipairs(game:GetDescendants()) do',
      `  local a = c:GetAttribute(${quoteLua(NEXUS_EDIT_ATTR)})`,
      '  if a then table.insert(__nexus_tagged, { c, a }) end',
      'end',
      'for _, pair in ipairs(__nexus_tagged) do',
      '  if table.find(__nexus_created, pair[2]) then pair[1]:Destroy() end',
      'end',
    )
  }
  for (const restore of propertyRestores) {
    const entries = Object.entries(restore.properties)
      .map(([k, v]) => {
        const val = serializeLuauValue(v)
        return val === null ? null : `    __nexus_inst.${k} = ${val}`
      })
      .filter((x): x is string => x !== null)
    if (entries.length === 0) continue
    lines.push(
      'do',
      `  local __nexus_inst = ${pathRef(restore.path)}`,
      '  if __nexus_inst then',
      ...entries,
      '  end',
      'end',
    )
  }
  return lines.join('\n')
}
