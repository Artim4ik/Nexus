/**
 * Harness V2 SQLite checkpoint persistence. All writes are synchronous SQLite
 * transactions despite the Promise-based persistence contract.
 *
 * This is an opt-in store, NOT yet connected to the live tool gateway. A host
 * must authenticate provider receipts before injecting the verifier below.
 */
import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  appendCheckpointEvent, claimExecution, classifyInterrupted,
  type CheckpointEvent, type CheckpointPersistenceAdapter,
  type ExecutionClaim, type RecoverySnapshot, type RecoveryState,
  type ToolReceipt,
} from './checkpoints-v2.js'

type EventRow = {
  id: string
  task_id: string
  kind: string
  idempotency_key: string
  occurred_at: number
  receipt_id: string | null
}
type ClaimRow = {
  task_id: string
  worker_id: string
  token: string
  claimed_at: number
  expires_at: number
  effect_started: number
}
type ReceiptRow = {
  receipt_id: string
  task_id: string
  idempotency_key: string
  verified: number
  outcome: string
  claim_token: string
}

const CHECK_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/
function validId(value: unknown): value is string {
  return typeof value === 'string' && CHECK_ID.test(value)
}
function eventId(kind: string, key: string): string {
  return 'cp-' + createHash('sha256').update(kind).update('\0').update(key).digest('hex')
}
function mapClaim(row: ClaimRow | undefined): ExecutionClaim | undefined {
  if (!row) return undefined
  return {
    taskId: row.task_id,
    workerId: row.worker_id,
    token: row.token,
    claimedAt: row.claimed_at,
    expiresAt: row.expires_at,
    // Preserve malformed database values as invalid, rather than coercing.
    effectStarted: row.effect_started === 0 ? false : row.effect_started === 1 ? true :
      row.effect_started as unknown as boolean,
  }
}

/** The verifier must belong to the trusted host, never to an agent/tool result. */
export type ReceiptVerifier = (receipt: Readonly<ToolReceipt>, taskId: string) => boolean

export class SqliteCheckpointStore implements CheckpointPersistenceAdapter {
  constructor(
    private readonly raw: Database.Database,
    private readonly verifyReceipt: ReceiptVerifier,
  ) {
    if (typeof verifyReceipt !== 'function') throw new Error('Trusted receipt verifier required')
  }

  async appendIntentAndClaim(intent: CheckpointEvent, claim: ExecutionClaim): Promise<boolean> {
    if (intent?.kind !== 'intent' || !claim || claim.taskId !== intent.taskId ||
        claim.effectStarted !== false || !validId(claim.workerId) ||
        !validId(claim.token) || !Number.isSafeInteger(claim.claimedAt) ||
        !Number.isSafeInteger(claim.expiresAt) ||
        claim.expiresAt <= claim.claimedAt) throw new Error('Invalid intent or claim')
    appendCheckpointEvent([], intent)
    const fresh = claimExecution(intent.taskId, claim.workerId, claim.token,
      claim.claimedAt, claim.expiresAt - claim.claimedAt)
    if (fresh.status !== 'acquired') throw new Error('Invalid claim')

    return this.raw.transaction((): boolean => {
      const task = this.raw.prepare('SELECT status FROM tasks WHERE id = ?')
        .get(intent.taskId) as {status: string} | undefined
      if (task?.status !== 'running' || this.isQuarantined(intent.taskId)) return false

      const existing = this.raw.prepare(
        "SELECT * FROM harness_checkpoint_events WHERE id = ? OR (kind = 'intent' AND idempotency_key = ?)",
      ).all(intent.id, intent.idempotencyKey) as EventRow[]
      if (existing.some((row) => row.id !== intent.id ||
          row.task_id !== intent.taskId || row.kind !== 'intent' ||
          row.idempotency_key !== intent.idempotencyKey ||
          row.occurred_at !== intent.occurredAt || row.receipt_id !== null)) return false

      const old = this.raw.prepare(
        'SELECT * FROM harness_execution_claims WHERE task_id = ?',
      ).get(intent.taskId) as ClaimRow | undefined
      const decision = claimExecution(intent.taskId, claim.workerId, claim.token,
        claim.claimedAt, claim.expiresAt - claim.claimedAt, mapClaim(old))
      if (decision.status !== 'acquired') return false

      if (existing.length === 0) {
        this.insertEvent(intent)
      }
      this.raw.prepare(`
        INSERT INTO harness_execution_claims
          (task_id, worker_id, token, claimed_at, expires_at, effect_started)
        VALUES (?, ?, ?, ?, ?, 0)
        ON CONFLICT(task_id) DO UPDATE SET
          worker_id = excluded.worker_id, token = excluded.token,
          claimed_at = excluded.claimed_at, expires_at = excluded.expires_at,
          effect_started = 0
      `).run(claim.taskId, claim.workerId, claim.token, claim.claimedAt, claim.expiresAt)
      this.insertEvent({
        id: eventId('claim', claim.token), taskId: claim.taskId, kind: 'claim',
        idempotencyKey: intent.idempotencyKey, occurredAt: claim.claimedAt,
      })
      return true
    })()
  }

  async markEffectStarted(taskId: string, claimToken: string): Promise<void> {
    this.raw.transaction(() => {
      const claim = this.requireClaim(taskId, claimToken)
      if (this.isQuarantined(taskId)) throw new Error('Task is quarantined')
      if (!claim.effect_started) {
        const task = this.raw.prepare('SELECT status FROM tasks WHERE id = ?')
          .get(taskId) as {status: string} | undefined
        if (task?.status !== 'running') throw new Error('Task is not running')
        this.raw.prepare(
          'UPDATE harness_execution_claims SET effect_started = 1 WHERE task_id = ? AND token = ?',
        ).run(taskId, claimToken)
        const intent = this.requireIntent(taskId)
        this.insertEvent({
          id: eventId('effect_started', claimToken), taskId, kind: 'effect_started',
          idempotencyKey: intent.idempotency_key, occurredAt: Date.now(),
        })
      }
    })()
  }

  async commitVerifiedReceipt(
    taskId: string, claimToken: string, receipt: ToolReceipt,
  ): Promise<void> {
    if (!validId(taskId) || !validId(claimToken) ||
        !validId(receipt?.idempotencyKey) || !validId(receipt?.receiptId) ||
        receipt.verified !== true ||
        (receipt.outcome !== 'success' && receipt.outcome !== 'failure')) {
      throw new Error('Invalid verified receipt')
    }
    // The verifier is a trusted host boundary, outside all database writes.
    if (this.verifyReceipt(receipt, taskId) !== true) {
      throw new Error('Receipt provenance unverified')
    }
    this.raw.transaction(() => {
      if (this.isQuarantined(taskId)) throw new Error('Task is quarantined')
      const claim = this.requireClaim(taskId, claimToken)
      if (claim.effect_started !== 1) throw new Error('Effect was not durably started')
      const intent = this.requireIntent(taskId)
      if (intent.idempotency_key !== receipt.idempotencyKey) {
        throw new Error('Receipt key does not match intent')
      }
      const old = this.raw.prepare(
        'SELECT * FROM harness_tool_receipts WHERE receipt_id = ? OR task_id = ?',
      ).all(receipt.receiptId, taskId) as ReceiptRow[]
      if (old.length > 0) {
        const prior = old[0]
        if (old.length === 1 && prior && prior.receipt_id === receipt.receiptId &&
            prior.task_id === taskId &&
            prior.idempotency_key === receipt.idempotencyKey &&
            prior.verified === 1 && prior.outcome === receipt.outcome &&
            prior.claim_token === claimToken) return
        throw new Error('Contradictory or replayed receipt')
      }
      const status = this.raw.prepare('SELECT status FROM tasks WHERE id = ?')
        .get(taskId) as {status: string} | undefined
      if (status?.status !== 'running') throw new Error('Task not running')
      this.raw.prepare(`
        INSERT INTO harness_tool_receipts
          (receipt_id, task_id, idempotency_key, verified, outcome, claim_token)
        VALUES (?, ?, ?, 1, ?, ?)
      `).run(receipt.receiptId, taskId, receipt.idempotencyKey, receipt.outcome, claimToken)
      const now = Date.now()
      this.insertEvent({
        id: eventId('receipt', receipt.receiptId), taskId, kind: 'receipt',
        idempotencyKey: receipt.idempotencyKey, occurredAt: now,
        receiptId: receipt.receiptId,
      })
      this.insertEvent({
        id: eventId('terminal', receipt.receiptId), taskId,
        kind: receipt.outcome === 'success' ? 'succeeded' : 'failed',
        idempotencyKey: receipt.idempotencyKey, occurredAt: now,
      })
      const terminal = receipt.outcome === 'success' ? 'done' : 'failed'
      const result = this.raw.prepare(
        "UPDATE tasks SET status = ?, finished_at = ? WHERE id = ? AND status = 'running'",
      ).run(terminal, new Date(now).toISOString(), taskId)
      if (result.changes !== 1) throw new Error('Task terminal update failed')
    })()
  }

  async quarantine(taskId: string, reason: string): Promise<void> {
    if (!validId(taskId) || !reason || typeof reason !== 'string' || reason.length > 512) {
      throw new Error('Invalid quarantine')
    }
    this.raw.transaction(() => {
      const task = this.raw.prepare('SELECT status FROM tasks WHERE id = ?')
        .get(taskId) as {status: string} | undefined
      if (!task) throw new Error('Unknown task')
      if (['done', 'failed', 'cancelled', 'rejected'].includes(task.status)) {
        throw new Error('Cannot quarantine terminal task')
      }
      this.raw.prepare(`
        INSERT INTO harness_checkpoint_quarantine (task_id, reason, created_at)
        VALUES (?, ?, ?)
        ON CONFLICT(task_id) DO UPDATE SET reason = excluded.reason
      `).run(taskId, reason, Date.now())
      // Existing scheduler excludes awaiting_approval from automatic dispatch.
      this.raw.prepare(
        "UPDATE tasks SET status = 'awaiting_approval' WHERE id = ?",
      ).run(taskId)
    })()
  }

  readRecovery(taskId: string, now: number): {
    snapshot: RecoverySnapshot
    state: RecoveryState
  } {
    if (!validId(taskId)) throw new Error('Invalid task')
    const task = this.raw.prepare('SELECT status FROM tasks WHERE id = ?')
      .get(taskId) as {status: string} | undefined
    if (!task) throw new Error('Unknown task')
    const row = this.raw.prepare(
      'SELECT * FROM harness_execution_claims WHERE task_id = ?',
    ).get(taskId) as ClaimRow | undefined
    const receipt = this.raw.prepare(
      'SELECT * FROM harness_tool_receipts WHERE task_id = ?',
    ).get(taskId) as ReceiptRow | undefined
    const intent = this.raw.prepare(
      "SELECT * FROM harness_checkpoint_events WHERE task_id = ? AND kind = 'intent'",
    ).get(taskId) as EventRow | undefined
    // This adapter persists receipt + terminal task status in one transaction.
    // A standalone receipt, mismatched claim/intent, or missing durable events
    // must never be interpreted as verified completion after a crash.
    const receiptEvent = receipt ? this.raw.prepare(
      "SELECT * FROM harness_checkpoint_events WHERE task_id = ? AND kind = 'receipt' AND receipt_id = ?",
    ).get(taskId, receipt.receipt_id) as EventRow | undefined : undefined
    const terminalEvent = receipt ? this.raw.prepare(
      "SELECT * FROM harness_checkpoint_events WHERE task_id = ? AND kind = ? AND idempotency_key = ?",
    ).get(taskId, receipt.outcome === 'success' ? 'succeeded' : 'failed',
      receipt.idempotency_key) as EventRow | undefined : undefined
    const receiptInconsistent = receipt !== undefined && (
      !intent || !row || row.effect_started !== 1 ||
      receipt.verified !== 1 || !validId(receipt.receipt_id) ||
      receipt.idempotency_key !== intent.idempotency_key ||
      receipt.claim_token !== row.token ||
      !receiptEvent || receiptEvent.idempotency_key !== receipt.idempotency_key ||
      !terminalEvent ||
      (task.status !== 'done' && task.status !== 'failed') ||
      (task.status === 'done' && receipt.outcome !== 'success') ||
      (task.status === 'failed' && receipt.outcome !== 'failure')
    )
    const missingReceipt = receipt === undefined && (
      (task.status === 'done' && intent !== undefined) ||
      (row?.effect_started === 1 &&
        ['done', 'failed', 'cancelled', 'rejected'].includes(task.status))
    )
    const snapshot: RecoverySnapshot = {
      taskId, claim: mapClaim(row),
      effectStarted: row?.effect_started === 1,
      receiptVerified: receipt?.verified === 1,
    }
    if (task.status === 'done') snapshot.terminal = 'succeeded'
    if (task.status === 'failed') snapshot.terminal = 'failed'
    if (task.status === 'cancelled') snapshot.terminal = 'cancelled'
    return {
      snapshot,
      state: this.isQuarantined(taskId) || receiptInconsistent || missingReceipt
        ? 'reconciliation_required' : classifyInterrupted(snapshot, now),
    }
  }

  private insertEvent(event: CheckpointEvent): void {
    this.raw.prepare(`
      INSERT INTO harness_checkpoint_events
        (id, task_id, kind, idempotency_key, occurred_at, receipt_id)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(event.id, event.taskId, event.kind, event.idempotencyKey,
      event.occurredAt, event.receiptId ?? null)
  }

  private requireClaim(taskId: string, token: string): ClaimRow {
    if (!validId(taskId) || !validId(token)) throw new Error('Invalid claim identity')
    const row = this.raw.prepare(
      'SELECT * FROM harness_execution_claims WHERE task_id = ? AND token = ?',
    ).get(taskId, token) as ClaimRow | undefined
    if (!row || (row.effect_started !== 0 && row.effect_started !== 1)) {
      throw new Error('Missing or mismatched claim')
    }
    return row
  }

  private requireIntent(taskId: string): EventRow {
    const row = this.raw.prepare(
      "SELECT * FROM harness_checkpoint_events WHERE task_id = ? AND kind = 'intent'",
    ).get(taskId) as EventRow | undefined
    if (!row) throw new Error('Missing durable intent')
    return row
  }

  private isQuarantined(taskId: string): boolean {
    return Boolean(this.raw.prepare(
      'SELECT 1 FROM harness_checkpoint_quarantine WHERE task_id = ?',
    ).get(taskId))
  }
}
