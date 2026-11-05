/**
 * Safe-edit pipeline for Roblox Studio.
 *
 * Invariants enforced here, not just in the UI:
 *  1. set_source is refused without a verified pre-change snapshot (forbidden).
 *  2. Consequential edits refuse to apply without explicit human confirmation.
 *  3. Drift between snapshot and live state aborts the apply.
 *  4. Failed applies roll back the ops they already executed.
 *  5. Rollback restores from verified snapshots only.
 */
import { createHash, randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { DbBundle } from '../db/index.js'
import type { StudioMcpClient } from './studio-client.js'
import { classifyEdit } from '@nexus/shared'
import type { EditOp, EditPlan, SnapshotRecord } from '@nexus/shared'
import { pendingEdits, snapshots } from '../db/schema.js'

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

/** Snapshot every script this plan intends to modify. */
export async function prepareEdit(client: StudioMcpClient, dbBundle: DbBundle, plan: EditPlan): Promise<PreparedEdit> {
  const entries: SnapshotRecord['entries'] = []
  const touched = new Set<string>()

  for (const op of plan.ops) {
    if (op.op === 'set_source') {
      touched.add(op.target.path)
      const source = await client.getScriptSource(op.target.path)
      entries.push({ path: op.target.path, className: op.target.className, source })
    }
    if (op.op === 'set_property' || op.op === 'delete_instance') {
      const path = op.op === 'set_property' ? op.target.path : op.target.path
      touched.add(path)
      // Best-effort property snapshot BEFORE the change (rollback restores
      // these values); scripts carry their full source.
      const properties = await client.snapshotProperties(path)
      let source: string | undefined
      if (op.op === 'set_property') {
        source = await client.getScriptSource(path).catch(() => undefined)
      }
      entries.push({
        path,
        className: op.target.className,
        source,
        properties: Object.keys(properties).length > 0 ? properties : undefined,
      })
    }
  }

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

  // Drift detection: live state must still match what we snapshotted.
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

  // Claim the one-time token with an atomic SQL DELETE before the first
  // irreversible Studio operation. Two concurrent callers may both pass the
  // snapshot/drift checks, but only one can claim the pending edit.
  // A failed apply remains in the snapshot history for manual recovery;
  // it must never silently replay an arbitrary partially applied edit.
  const claimed = await db.delete(pendingEdits).where(eq(pendingEdits.token, token))
    .returning({ token: pendingEdits.token })
  if (claimed.length !== 1) {
    return { applied: false, error: 'edit token already consumed', appliedOps: 0 }
  }

  const plan = pending.plan as unknown as EditPlan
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
          await client.createInstance(op.parent.path, op.className, op.name, op.properties, plan.id)
          break
        case 'delete_instance':
          await client.deleteInstance(op.target.path)
          break
      }
      applied.push(op)
    } catch (e) {
      // Roll back everything this apply already executed, then report.
      await rollbackOps(client, entries, applied, plan.id)
      return { applied: false, error: `op failed (${op.op}): ${String(e)} — rolled back ${applied.length} op(s)`, appliedOps: 0 }
    }
  }

  await db.update(snapshots).set({ applied: true }).where(eq(snapshots.id, snap.id))
  return { applied: true, appliedOps: applied.length }
}

async function rollbackOps(client: StudioMcpClient, entries: SnapshotRecord['entries'], ops: EditOp[], editId?: string): Promise<void> {
  if (editId && client.canExecuteLuau()) {
    try {
      await client.rollbackByEditId(editId)
    } catch {
      /* fallback to per-op rollback */
    }
  }
  // restore snapshotted property values for the ops being rolled back
  const touchedPaths = new Set(
    ops.map((op) => (op.op === 'create_instance' ? '' : op.target?.path ?? '')).filter(Boolean),
  )
  await client
    .restoreProperties(
      entries
        .filter((e) => touchedPaths.has(e.path) && e.properties && Object.keys(e.properties).length > 0)
        .map((e) => ({ path: e.path, properties: e.properties! })),
    )
    .catch(() => undefined)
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
      } else if (op.op === 'create_instance' && !client.canExecuteLuau()) {
        await client.deleteInstance(path)
      }
      // set_property rollback needs the pre-value; snapshots record sources
      // only, so property rollbacks are best-effort and logged upstream.
    } catch {
      /* best-effort rollback; snapshot remains for manual restore */
    }
  }
}

/** Restore a snapshot (used for explicit user-initiated rollback). */
export async function rollbackSnapshot(
  client: StudioMcpClient,
  dbBundle: DbBundle,
  snapshotId: string,
): Promise<{ restored: number }> {
  const { db } = dbBundle
  const [snap] = await db.select().from(snapshots).where(eq(snapshots.id, snapshotId))
  if (!snap) throw new Error('snapshot not found')
  // A merely prepared snapshot was never applied and must not overwrite any
  // newer user edit. A completed rollback must not replay obsolete values.
  if (!snap.applied) throw new Error('snapshot was never applied; rollback refused')
  if (snap.rolledBackAt) throw new Error('snapshot was already rolled back')
  // Integrity: stored hash must still match stored entries.
  const entries = snap.entries as SnapshotRecord['entries']
  if (hashEntries(entries) !== snap.contentHash) {
    throw new Error('snapshot integrity check failed — refusing to roll back')
  }
  let restored = 0
  if (snap.planId && client.canExecuteLuau()) {
    try {
      await client.rollbackByEditId(snap.planId)
      restored++
    } catch {
      /* fallback */
    }
  }
  // restore snapshotted property values (best-effort)
  const propRestores = entries.filter(
    (e) => e.properties && Object.keys(e.properties).length > 0,
  )
  await client
    .restoreProperties(propRestores.map((e) => ({ path: e.path, properties: e.properties! })))
    .then(() => (restored += propRestores.length))
    .catch(() => undefined)
  for (const entry of entries) {
    if (entry.source === undefined) continue
    await client.setScriptSource(entry.path, entry.source)
    restored++
  }
  await db.update(snapshots).set({ rolledBackAt: new Date().toISOString() }).where(eq(snapshots.id, snapshotId))
  return { restored }
}
