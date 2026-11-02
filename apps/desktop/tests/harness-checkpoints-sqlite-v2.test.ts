import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, type DbBundle } from '../electron/db/index'
import { SqliteCheckpointStore } from '../electron/orchestrator/checkpoints-sqlite-v2'
import type {
  CheckpointEvent, ExecutionClaim, ToolReceipt,
} from '../electron/orchestrator/checkpoints-v2'

const dirs: string[] = []
const databases: DbBundle[] = []
afterEach(() => {
  for (const db of databases.splice(0)) db.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function db(memory = true): DbBundle {
  if (memory) {
    const bundle = openDatabase(':memory:')
    databases.push(bundle)
    return bundle
  }
  const dir = mkdtempSync(join(tmpdir(), 'nexus-harness-v2-'))
  dirs.push(dir)
  const bundle = openDatabase(join(dir, 'nexus.sqlite'))
  databases.push(bundle)
  return bundle
}
function task(database: DbBundle, id = 'task-1', status = 'running'): void {
  database.raw.prepare(
    "INSERT INTO tasks (id, title, role, status, created_at) VALUES (?, 'Test', 'implementation', ?, '2026-11-02')",
  ).run(id, status)
}
const intent: CheckpointEvent = {
  id: 'evt-1', taskId: 'task-1', kind: 'intent',
  idempotencyKey: 'external-1', occurredAt: 100,
}
const claim: ExecutionClaim = {
  taskId: 'task-1', workerId: 'worker-1', token: 'token-1',
  claimedAt: 100, expiresAt: 200, effectStarted: false,
}
const receipt: ToolReceipt = {
  idempotencyKey: 'external-1', receiptId: 'provider-1',
  verified: true, outcome: 'success',
}
function store(database: DbBundle, allowed = true): SqliteCheckpointStore {
  return new SqliteCheckpointStore(database.raw,
    (record, taskId) => allowed && taskId === 'task-1' &&
      record.receiptId === 'provider-1')
}

describe('Harness V2 durable SQLite checkpoint store (native SQLite)', () => {
  it('installs append-only version 5 tables with live foreign keys', () => {
    const database = db()
    expect(database.raw.pragma('user_version', { simple: true })).toBe(5)
    const rows = database.raw.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'harness_%'",
    ).all() as { name: string }[]
    expect(rows.map(r => r.name).sort()).toEqual([
      'harness_checkpoint_events', 'harness_checkpoint_quarantine',
      'harness_execution_claims', 'harness_tool_receipts',
    ])
    expect(database.raw.pragma('foreign_keys', { simple: true })).toBe(1)
  })

  it('atomically stores intent and claim, rejecting active and conflicting replays', async () => {
    const database = db()
    task(database)
    const s = store(database)
    expect(await s.appendIntentAndClaim(intent, claim)).toBe(true)
    expect(await s.appendIntentAndClaim(intent, claim)).toBe(false)
    expect(await s.appendIntentAndClaim({...intent, id: 'other-id'}, claim)).toBe(false)
    expect(await s.appendIntentAndClaim({...intent, occurredAt: 99}, claim)).toBe(false)
    expect((database.raw.prepare(
      'SELECT count(*) AS n FROM harness_checkpoint_events',
    ).get() as {n: number}).n).toBe(2)
    expect(s.readRecovery('task-1', 150).state).toBe('waiting_for_lease')
    expect(s.readRecovery('task-1', 201).state).toBe('retryable')
  })

  it('reclaims expired safe lease, but never retries after durable effect_started', async () => {
    const database = db()
    task(database)
    const s = store(database)
    expect(await s.appendIntentAndClaim(intent, claim)).toBe(true)
    const next = {...claim, token: 'token-2', workerId: 'worker-2',
      claimedAt: 201, expiresAt: 301}
    expect(await s.appendIntentAndClaim(intent, next)).toBe(true)
    await s.markEffectStarted('task-1', 'token-2')
    expect(s.readRecovery('task-1', 400).state).toBe('reconciliation_required')
    expect(await s.appendIntentAndClaim(intent, {...next,
      token: 'token-3', claimedAt: 401, expiresAt: 501})).toBe(false)
    await expect(s.markEffectStarted('task-1', 'token-1')).rejects.toThrow('claim')
    expect((database.raw.prepare(
      'SELECT token FROM harness_execution_claims WHERE task_id = ?',
    ).get('task-1') as {token: string}).token).toBe('token-2')
  })

  it('rejects missing tasks or tasks not actively running before writing intent', async () => {
    const database = db()
    const s = store(database)
    expect(await s.appendIntentAndClaim(intent, claim)).toBe(false)
    task(database, 'task-1', 'awaiting_approval')
    expect(await s.appendIntentAndClaim(intent, claim)).toBe(false)
    expect((database.raw.prepare(
      'SELECT count(*) AS n FROM harness_checkpoint_events',
    ).get() as {n: number}).n).toBe(0)
  })

  it('requires trusted host provenance and commits receipt plus terminal atomically', async () => {
    const database = db()
    task(database)
    const s = store(database)
    await s.appendIntentAndClaim(intent, claim)
    await expect(s.commitVerifiedReceipt('task-1', 'token-1', receipt))
      .rejects.toThrow('durably started')
    await s.markEffectStarted('task-1', 'token-1')
    await expect(store(database, false).commitVerifiedReceipt('task-1', 'token-1', receipt))
      .rejects.toThrow('provenance')
    expect((database.raw.prepare('SELECT status FROM tasks WHERE id = ?')
      .get('task-1') as {status: string}).status).toBe('running')
    await s.commitVerifiedReceipt('task-1', 'token-1', receipt)
    await s.commitVerifiedReceipt('task-1', 'token-1', receipt)
    expect(s.readRecovery('task-1', 500).state).toBe('completed')
    expect((database.raw.prepare('SELECT status FROM tasks WHERE id = ?')
      .get('task-1') as {status: string}).status).toBe('done')
    expect((database.raw.prepare(
      'SELECT count(*) AS n FROM harness_tool_receipts',
    ).get() as {n: number}).n).toBe(1)
    await expect(s.commitVerifiedReceipt('task-1', 'token-1', {
      ...receipt, outcome: 'failure',
    })).rejects.toThrow('Contradictory')
    expect((database.raw.prepare('SELECT status FROM tasks WHERE id = ?')
      .get('task-1') as {status: string}).status).toBe('done')
  })

  it('rolls back receipt and event inserts if terminal status cannot be persisted', async () => {
    const database = db()
    task(database)
    const s = store(database)
    await s.appendIntentAndClaim(intent, claim)
    await s.markEffectStarted('task-1', 'token-1')
    database.raw.exec(`
      CREATE TRIGGER deny_terminal BEFORE UPDATE OF status ON tasks
      WHEN NEW.status = 'done'
      BEGIN SELECT RAISE(ABORT, 'terminal-write-blocked'); END;
    `)
    await expect(s.commitVerifiedReceipt('task-1', 'token-1', receipt))
      .rejects.toThrow('terminal-write-blocked')
    expect((database.raw.prepare(
      'SELECT count(*) AS n FROM harness_tool_receipts',
    ).get() as {n: number}).n).toBe(0)
    expect((database.raw.prepare(
      "SELECT count(*) AS n FROM harness_checkpoint_events WHERE kind = 'receipt'",
    ).get() as {n: number}).n).toBe(0)
    expect((database.raw.prepare(
      'SELECT status FROM tasks WHERE id = ?',
    ).get('task-1') as {status: string}).status).toBe('running')
  })

  it('quarantine fences scheduling and requires manual reconciliation', async () => {
    const database = db()
    task(database)
    const s = store(database)
    await s.appendIntentAndClaim(intent, claim)
    await s.quarantine('task-1', 'Provider receipt missing after crash')
    expect(s.readRecovery('task-1', 1000).state).toBe('reconciliation_required')
    expect(await s.appendIntentAndClaim(intent, {
      ...claim, token: 'token-2', claimedAt: 201, expiresAt: 301,
    })).toBe(false)
    await expect(s.markEffectStarted('task-1', 'token-1'))
      .rejects.toThrow('quarantined')
    expect((database.raw.prepare('SELECT status FROM tasks WHERE id = ?')
      .get('task-1') as {status: string}).status).toBe('awaiting_approval')
  })

  it('persists interrupted effects across real file close/reopen', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'nexus-harness-v2-'))
    dirs.push(directory)
    const path = join(directory, 'runtime.sqlite')
    const first = openDatabase(path)
    task(first)
    const s1 = store(first)
    await s1.appendIntentAndClaim(intent, claim)
    await s1.markEffectStarted('task-1', 'token-1')
    first.close()
    const second = openDatabase(path)
    databases.push(second)
    const s2 = store(second)
    expect(s2.readRecovery('task-1', 999).state).toBe('reconciliation_required')
    await s2.commitVerifiedReceipt('task-1', 'token-1', receipt)
    expect(s2.readRecovery('task-1', 999).state).toBe('completed')
  })
  it('fails closed when a persisted receipt no longer matches the claim or intent', async () => {
    const database = db()
    task(database)
    const s = store(database)
    await s.appendIntentAndClaim(intent, claim)
    await s.markEffectStarted('task-1', 'token-1')
    await s.commitVerifiedReceipt('task-1', 'token-1', receipt)
    expect(s.readRecovery('task-1', 999).state).toBe('completed')

    database.raw.prepare(
      "UPDATE harness_tool_receipts SET claim_token = 'other-token' WHERE task_id = 'task-1'",
    ).run()
    expect(s.readRecovery('task-1', 999).state).toBe('reconciliation_required')
    database.raw.prepare(
      "UPDATE harness_tool_receipts SET claim_token = 'token-1', idempotency_key = 'wrong-key' WHERE task_id = 'task-1'",
    ).run()
    expect(s.readRecovery('task-1', 999).state).toBe('reconciliation_required')
    database.raw.prepare(
      "UPDATE harness_tool_receipts SET idempotency_key = 'external-1', outcome = 'failure' WHERE task_id = 'task-1'",
    ).run()
    expect(s.readRecovery('task-1', 999).state).toBe('reconciliation_required')
  })

  it('does not trust a receipt missing its atomic durable event evidence', async () => {
    const database = db()
    task(database)
    const s = store(database)
    await s.appendIntentAndClaim(intent, claim)
    await s.markEffectStarted('task-1', 'token-1')
    await s.commitVerifiedReceipt('task-1', 'token-1', receipt)
    database.raw.prepare(
      "DELETE FROM harness_checkpoint_events WHERE task_id = 'task-1' AND kind = 'receipt'",
    ).run()
    expect(s.readRecovery('task-1', 999).state).toBe('reconciliation_required')
  })

  it('does not mark an effect as completed without a verified persisted receipt', async () => {
    const database = db()
    task(database)
    const s = store(database)
    await s.appendIntentAndClaim(intent, claim)
    await s.markEffectStarted('task-1', 'token-1')
    database.raw.prepare("UPDATE tasks SET status = 'done' WHERE id = 'task-1'").run()
    expect(s.readRecovery('task-1', 999).state).toBe('reconciliation_required')
  })

})
