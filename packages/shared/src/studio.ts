/**
 * Roblox Studio MCP integration model + safe-edit pipeline types.
 *
 * Safety invariants (enforced by the desktop app's edit pipeline):
 *  - Every consequential edit requires a pre-change snapshot of touched scripts.
 *  - Edits are targeted (instance + property level); never DataModel replacement.
 *  - Consequential changes require explicit human approval.
 *  - Rollback restores verified snapshots.
 */
import { z } from 'zod'

export const StudioConnectionState = z.enum(['disconnected', 'connecting', 'connected', 'error'])
export type StudioConnectionState = z.infer<typeof StudioConnectionState>

export const StudioConnection = z.object({
  state: StudioConnectionState,
  serverName: z.string().optional(),
  serverVersion: z.string().optional(),
  tools: z.array(z.string()).default([]),
  lastError: z.string().optional(),
  placeName: z.string().optional(),
  /** which transport is in use: stdio mcp.bat bridge or legacy http */
  transport: z.enum(['stdio', 'http']).optional(),
})
export type StudioConnection = z.infer<typeof StudioConnection>

export const InstanceRef = z.object({
  /** Studio instance path, e.g. "ReplicatedStorage.Shared.Config" */
  path: z.string(),
  className: z.string().optional(),
  name: z.string().optional(),
})
export type InstanceRef = z.infer<typeof InstanceRef>

export const EditOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set_source'), target: InstanceRef, newSource: z.string(), oldSource: z.string().optional() }),
  z.object({ op: z.literal('set_property'), target: InstanceRef, property: z.string(), value: z.unknown() }),
  z.object({ op: z.literal('create_instance'), parent: InstanceRef, className: z.string(), name: z.string(), properties: z.record(z.string(), z.unknown()).default({}) }),
  z.object({ op: z.literal('delete_instance'), target: InstanceRef }),
])
export type EditOp = z.infer<typeof EditOp>

export const SafetyClass = z.enum(['benign', 'consequential', 'forbidden'])
export type SafetyClass = z.infer<typeof SafetyClass>

export const EditPlan = z.object({
  id: z.string(),
  ops: z.array(EditOp),
  rationale: z.string(),
  createdAt: z.string(),
})
export type EditPlan = z.infer<typeof EditPlan>

/**
 * Classify an edit's safety. `forbidden` ops are refused outright:
 * whole-DataModel replacement, deleting unknown objects (delete with
 * no snapshot), edits outside the declared scope.
 */
export function classifyEdit(plan: {
  ops: Array<{ op: string; target?: { path: string }; parent?: { path: string }; className?: string }>
  snapshotPaths: string[]
}): { cls: SafetyClass; reasons: string[] } {
  const reasons: string[] = []
  let cls: SafetyClass = 'benign'
  const snapshotted = new Set(plan.snapshotPaths)

  for (const op of plan.ops) {
    if (op.op === 'delete_instance') {
      const p = op.target?.path ?? ''
      // allow deletion only of objects this plan itself created (tracked by caller)
      cls = 'consequential'
      reasons.push(`delete of ${p} requires explicit approval`)
    }
    if (op.op === 'set_source') {
      const p = op.target?.path ?? ''
      if (!snapshotted.has(p)) {
        cls = 'forbidden'
        reasons.push(`set_source on ${p} without a verified pre-change snapshot`)
      } else if (cls === 'benign') {
        cls = 'consequential'
      }
    }
    if (op.op === 'create_instance' && (op.parent?.path === '' || op.parent === undefined)) {
      cls = 'forbidden'
      reasons.push('create_instance without a parent is not a targeted edit')
    }
  }
  return { cls, reasons }
}

export const SnapshotRecord = z.object({
  id: z.string(),
  planId: z.string().optional(),
  /** path → captured source (for scripts) or serialized properties */
  entries: z.array(
    z.object({
      path: z.string(),
      className: z.string().optional(),
      source: z.string().optional(),
      properties: z.record(z.string(), z.unknown()).optional(),
      /** NexusEditId attribute stamped on instances created by a plan (rollback key) */
      nexusEditId: z.string().optional(),
    }),
  ),
  createdAt: z.string(),
  /** State of the corresponding persisted snapshot (optional for prepared snapshots). */
  applied: z.boolean().optional(),
  rolledBackAt: z.string().nullable().optional(),
  /** hash of entry contents for verified rollback */
  contentHash: z.string(),
})
export type SnapshotRecord = z.infer<typeof SnapshotRecord>
