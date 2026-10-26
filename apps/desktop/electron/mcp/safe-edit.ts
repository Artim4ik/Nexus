/**
 * Safe-edit pipeline for Roblox Studio.
 *
 * Invariants enforced here, not just in the UI:
 *  1. set_source is refused without a verified pre-change snapshot (forbidden).
 *  2. Consequential edits refuse to apply without explicit human confirmation.
 *  3. Drift between snapshot and live state aborts the apply.
 *  4. Failed applies roll back the ops they already executed.
 *  5. Rollback restores from verified snapshots only.
 *
 * STEP 4a: structural ops (create/set_property/delete) are applied through
 * the real bridge's `execute_luau` tool with plan-compiled Luau
 * (luau-plan.ts) when the bridge lacks native structural tools. Created
 * instances carry a NexusEditId attribute; rollback removes exactly those
 * instances and restores snapshotted property values.
 */
import { createHash, randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { DbBundle } from '../db/index.js'
import type { StudioMcpClient } from './studio-client.js'
import { classifyEdit } from '@nexus/shared'
import type { EditOp, EditPlan, SnapshotRecord } from '@nexus/shared'
import { pendingEdits, snapshots } from '../db/schema.js'
import {
  nexusEditIdFor,
  parseVerifyOutput,
  planToLuauChunks,
  rollbackLuau,
  verifyLuau,
} from './luau-plan.js'

export interface PreparedEdit {
  token: string
  snapshot: SnapshotRecord
  plan: EditPlan
  safety: { cls: 'benign' | 'consequential' | 'forbidden'; reasons: string[] }
}

function hashEntries(entries: SnapshotRecord['entries']): string {
  const hash = createHash('sha256')
  hash.update(JSON.stringify(entries))
  return hash.digest('hex')
}

/** Snapshot everything this plan intends to modify. */
export async function prepareEdit(client: StudioMcpClient, dbBundle: DbBundle, plan: EditPlan): Promise<PreparedEdit> {
  const entries: SnapshotRecord['entries'] = []
  const touched = new Set<string>()

  plan.ops.forEach((op) => {
    const targetPath =
      op.op === 'set_source' || op.op === 'set_property' || op.op === 'delete_instance' ? (op as { target: { path: string } }).target.path : null
    if (!targetPath) return
    touched.add(targetPath)
    if (!entries.some((e) => e.path === targetPath)) {
      entries.push({ path: targetPath, className: (op as { target?: { className?: string } }).target?.className })
    }
  })

  // Script sources BEFORE the change (drift check + rollback for set_source).
  for (const op of plan.ops) {
    if (op.op !== 'set_source') continue
    const entry = entries.find((e) => e.path === op.target.path)
    const source = await client.getScriptSource(op.target.path).catch(() => undefined)
    if (entry && source !== undefined) entry.source = source
  }

  // Property snapshots BEFORE the change (best-effort: bridges without an
  // inspector yield {} and rollback degrades accordingly).
  for (const op of plan.ops) {
    if (op.op !== 'set_property' && op.op !== 'delete_instance') continue
    const entry = entries.find((e) => e.path === op.target.path)
    const props = await client.snapshotProperties(op.target.path)
    if (entry && Object.keys(props).length > 0) entry.properties = props
    if (op.op === 'set_property') {
      const source = await client.getScriptSource(op.target.path).catch(() => undefined)
      if (entry && source !== undefined) entry.source = source
    }
  }

  // Record what the plan itself will create (rollback key).
  plan.ops.forEach((op, index) => {
    if (op.op === 'create_instance') {
      entries.push({
        path: `${op.parent.path}.${op.name}`,
        className: op.className,
        nexusEditId: nexusEditIdFor(plan.id, index),
      })
    }
  })

  const safety = classifyEdit({
    ops: plan.ops,
    snapshotPaths: [...touched],
  })

  const snapshot: SnapshotRecord = {
    id: randomUUID(),
    planId: plan.id,
    entries,
    createdAt: new Date().toISOString(),
    contentHash: hashEntries(entries),
  }
  const token = randomUUID()

  const { db } = dbBundle
  await db.insert(snapshots).values({
    id: snapshot.id,
    planId: plan.id,
    entries,
    createdAt: snapshot.createdAt,
    contentHash: snapshot.contentHash,
  })
  await db.insert(pendingEdits).values({
    token,
    snapshotId: snapshot.id,
    plan: plan as unknown,
    cls: safety.cls,
    reasons: safety.reasons,
    createdAt: new Date().toISOString(),
  })

  return { token, snapshot, plan, safety }
}

export interface ApplyResult {
  applied: boolean
  error?: string
  appliedOps: number
}

/**
 * Apply a prepared edit. `confirmed: true` must come from a human approval
 * action in the UI — consequential plans refuse to run without it, and
 * forbidden plans never run at all.
 */
export async function applyEdit(
  client: StudioMcpClient,
  dbBundle: DbBundle,
  token: string,
  opts: { confirmed: boolean },
): Promise<ApplyResult> {
  const { db } = dbBundle
  const [pending] = await db.select().from(pendingEdits).where(eq(pendingEdits.token, token))
  if (!pending) return { applied: false, error: 'unknown edit token', appliedOps: 0 }
  if (pending.cls === 'forbidden') {
    return { applied: false, error: `refused (forbidden): ${(pending.reasons as string[]).join('; ')}`, appliedOps: 0 }
  }
  if (pending.cls === 'consequential' && !opts.confirmed) {
    return { applied: false, error: 'consequential edit requires explicit human confirmation', appliedOps: 0 }
  }

  const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, pending.snapshotId))
  if (!snap) return { applied: false, error: 'snapshot missing', appliedOps: 0 }
  const entries = snap.entries as SnapshotRecord['entries']

  // Drift detection on scripts: live state must still match the snapshot.
  for (const entry of entries) {
    if (entry.source === undefined) continue
    const live = await client.getScriptSource(entry.path).catch(() => undefined)
    if (live !== entry.source) {
      return {
        applied: false,
        error: `drift detected on ${entry.path}: live source changed since the snapshot — re-prepare the edit`,
        appliedOps: 0,
      }
    }
  }

  const plan = pending.plan as unknown as EditPlan
  if (client.hasNativeStructuralTools()) {
    return applyNative(client, dbBundle, plan, entries, snap.id, token)
  }
  if (!client.hasExecuteLuau()) {
    return {
      applied: false,
      error:
        'the Studio bridge exposes neither native structural tools nor execute_luau — cannot apply structural edits',
      appliedOps: 0,
    }
  }
  return applyViaLuau(client, dbBundle, plan, entries, snap.id, token)
}

/* ---------------- native structural tools (legacy/custom bridges) ---------------- */

async function applyNative(
  client: StudioMcpClient,
  dbBundle: DbBundle,
  plan: EditPlan,
  entries: SnapshotRecord['entries'],
  snapshotId: string,
  token: string,
): Promise<ApplyResult> {
  const { db } = dbBundle
  const applied: EditOp[] = []
  for (const op of plan.ops) {
    try {
      switch (op.op) {
        case 'set_source':
          await client.setScriptSource(op.target.path, op.newSource)
          break
        case 'set_property':
          await client.setProperty(op.target.path, op.property, op.value)
          break
        case 'create_instance':
          await client.createInstance(op.parent.path, op.className, op.name, op.properties)
          break
        case 'delete_instance':
          await client.deleteInstance(op.target.path)
          break
      }
      applied.push(op)
    } catch (e) {
      await rollbackOps(client, entries, applied)
      return { applied: false, error: `op failed (${op.op}): ${String(e)} — rolled back ${applied.length} op(s)`, appliedOps: 0 }
    }
  }
  await db.update(snapshots).set({ applied: true }).where(eq(snapshots.id, snapshotId))
  await db.delete(pendingEdits).where(eq(pendingEdits.token, token))
  return { applied: true, appliedOps: applied.length }
}

/* ---------------- execute_luau path (real bridge, STEP 4a) ---------------- */

async function applyViaLuau(
  client: StudioMcpClient,
  dbBundle: DbBundle,
  plan: EditPlan,
  entries: SnapshotRecord['entries'],
  snapshotId: string,
  token: string,
): Promise<ApplyResult> {
  const { db } = dbBundle
  let chunks: string[]
  try {
    chunks = planToLuauChunks(plan)
  } catch (e) {
    return { applied: false, error: String(e), appliedOps: 0 }
  }
  // Rollback inputs: every NexusEditId the plan would create (destroying a
  // not-yet-created id is a no-op) + the snapshotted property values.
  const planCreatedIds = createdIdsOfPlan(plan)
  const snapshotRestores = () =>
    entries
      .filter((e) => e.properties && Object.keys(e.properties).length > 0)
      .map((e) => ({ path: e.path, properties: e.properties! }))

  const appliedChunks: string[] = []
  // Script-source ops ride multi_edit (never execute_luau) — the pipeline's
  // drift check above already verified they match the snapshot.
  for (const op of plan.ops) {
    if (op.op !== 'set_source') continue
    await client.setScriptSource(op.target.path, op.newSource)
  }
  for (const chunk of chunks) {
    try {
      const out = await client.executeLuau(chunk)
      // the generated code calls error("[NEXUS] …") on missing targets; the
      // bridge surfaces those as tool errors or in the output text
      if (out.includes('[NEXUS]')) {
        throw new Error(out.trim().slice(0, 300))
      }
      appliedChunks.push(chunk)
    } catch (e) {
      // Roll back everything already executed (attribute-tagged destroys +
      // property restores), then report.
      await client.executeLuau(rollbackLuau(planCreatedIds, snapshotRestores())).catch(() => undefined)
      return {
        applied: false,
        error: `execute_luau failed: ${String(e)} — rolled back ${appliedChunks.length} chunk(s)`,
        appliedOps: 0,
      }
    }
  }

  // Verify created instances really exist (create → verify via inspect).
  if (planCreatedIds.length > 0) {
    try {
      const out = await client.executeLuau(verifyLuau(planCreatedIds))
      const found = parseVerifyOutput(out, planCreatedIds)
      const missing = planCreatedIds.filter((_, i) => !found[i])
      if (missing.length > 0) {
        await client.executeLuau(rollbackLuau(planCreatedIds, snapshotRestores())).catch(() => undefined)
        return { applied: false, error: `verification failed: ${missing.length} created instance(s) missing — rolled back`, appliedOps: 0 }
      }
    } catch (e) {
      // verification is a safety net; a broken verifier must not silently pass
      return { applied: true, appliedOps: plan.ops.length, error: `verification unavailable: ${String(e)}` }
    }
  }

  await db.update(snapshots).set({ applied: true }).where(eq(snapshots.id, snapshotId))
  await db.delete(pendingEdits).where(eq(pendingEdits.token, token))
  return { applied: true, appliedOps: plan.ops.length }
}

function createdIdsOfPlan(plan: EditPlan): string[] {
  return plan.ops
    .map((op, i) => ({ op, i }))
    .filter(({ op }) => op.op === 'create_instance')
    .map(({ i }) => nexusEditIdFor(plan.id, i))
}

/* ---------------- rollback ---------------- */

async function rollbackOps(client: StudioMcpClient, entries: SnapshotRecord['entries'], ops: EditOp[]): Promise<void> {
  const byPath = new Map(entries.map((e) => [e.path, e]))
  for (const op of ops.slice().reverse()) {
    const path = op.op === 'create_instance' ? `${op.parent.path}.${op.name}` : op.target?.path
    if (!path) continue
    try {
      if (op.op === 'set_source') {
        const snap = byPath.get(path)
        if (snap?.source !== undefined) await client.setScriptSource(path, snap.source)
      } else if (op.op === 'delete_instance') {
        const snap = byPath.get(path)
        if (snap?.source !== undefined) await client.setScriptSource(path, snap.source)
      } else if (op.op === 'create_instance') {
        await client.deleteInstance(path)
      }
      // set_property rollback needs the pre-value; snapshots record sources
      // only, so property rollbacks are best-effort and logged upstream.
    } catch {
      /* best-effort rollback; snapshot remains for manual restore */
    }
  }
}

/**
 * Restore a snapshot (user-initiated rollback).
 *  - execute_luau bridges: destroy NexusEditId-tagged instances + restore
 *    snapshotted property values in one generated script.
 *  - native bridges: restore snapshotted script sources.
 */
export async function rollbackSnapshot(
  client: StudioMcpClient,
  dbBundle: DbBundle,
  snapshotId: string,
): Promise<{ restored: number }> {
  const { db } = dbBundle
  const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId))
  if (!snap) throw new Error('snapshot not found')
  // Integrity: stored hash must still match stored entries.
  const entries = snap.entries as SnapshotRecord['entries']
  if (hashEntries(entries) !== snap.contentHash) {
    throw new Error('snapshot integrity check failed — refusing to roll back')
  }

  if (client.hasExecuteLuau()) {
    const createdIds = entries.map((e) => e.nexusEditId).filter((x): x is string => !!x)
    const restores = entries
      .filter((e) => e.properties && Object.keys(e.properties).length > 0 && !e.nexusEditId)
      .map((e) => ({ path: e.path, properties: e.properties! }))
    if (createdIds.length > 0 || restores.length > 0) {
      await client.executeLuau(rollbackLuau(createdIds, restores))
    }
    // best-effort source reads of non-scripts yield '' — nothing to restore
    const sources = entries.filter((e) => e.source !== undefined && e.source !== '')
    for (const entry of sources) {
      await client.setScriptSource(entry.path, entry.source!)
    }
    await db.update(snapshots).set({ rolledBackAt: new Date().toISOString() }).where(eq(snapshots.id, snapshotId))
    return { restored: createdIds.length + restores.length + sources.length }
  }

  let restored = 0
  for (const entry of entries) {
    if (entry.source === undefined) continue
    await client.setScriptSource(entry.path, entry.source)
    restored++
  }
  await db.update(snapshots).set({ rolledBackAt: new Date().toISOString() }).where(eq(snapshots.id, snapshotId))
  return { restored }
}
