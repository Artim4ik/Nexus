/**
 * Harness V2: pure crash-recovery decisions. This is NOT a database adapter.
 *
 * Persist events, claims and receipts atomically in the host DB before taking
 * external actions. An intent can be recorded once; an effect cannot be
 * guaranteed exactly once without a cooperating external provider.
 */
export type CheckpointEventKind =
  | 'intent' | 'claim' | 'effect_started' | 'receipt' | 'succeeded' | 'failed' | 'quarantined'

export interface CheckpointEvent {
  id: string
  taskId: string
  kind: CheckpointEventKind
  /** Stable across retries for one external effect, not an attempt ID. */
  idempotencyKey: string
  occurredAt: number
  /** External provider receipt, if available. Never treat free-form text as proof. */
  receiptId?: string
}

const CHECKPOINT_KINDS: readonly CheckpointEventKind[] = [
  'intent', 'claim', 'effect_started', 'receipt', 'succeeded', 'failed', 'quarantined',
]

export interface AppendDecision {
  status: 'appended' | 'duplicate' | 'conflict'
  events: readonly CheckpointEvent[]
  reason?: string
}

function validId(value: string): boolean {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(value)
}

/** A pure preflight check. The adapter must enforce the same constraints transactionally. */
export function appendCheckpointEvent(
  events: readonly CheckpointEvent[],
  next: CheckpointEvent,
): AppendDecision {
  if (!next || !CHECKPOINT_KINDS.includes(next.kind) ||
      !validId(next.id) || !validId(next.taskId) ||
      !validId(next.idempotencyKey) || !Number.isSafeInteger(next.occurredAt) ||
      next.occurredAt < 0) {
    throw new Error('Invalid checkpoint event identity or timestamp')
  }
  if (next.kind === 'receipt' && !validId(next.receiptId ?? '')) {
    throw new Error('Receipt event requires a verified receipt identifier')
  }
  const existingId = events.find((event) => event.id === next.id)
  if (existingId) {
    const identical = JSON.stringify(existingId) === JSON.stringify(next)
    return {status: identical ? 'duplicate' : 'conflict', events,
      reason: identical ? 'event_already_recorded' : 'event_id_reused'}
  }
  const matchingIntent = events.find((event) =>
    event.kind === 'intent' && next.kind === 'intent' &&
    event.idempotencyKey === next.idempotencyKey)
  if (matchingIntent) {
    return {status: 'conflict', events, reason: 'intent_key_already_used'}
  }
  const otherTask = events.find((event) =>
    event.idempotencyKey === next.idempotencyKey && event.taskId !== next.taskId)
  if (otherTask) {
    return {status: 'conflict', events, reason: 'key_belongs_to_another_task'}
  }
  return {status: 'appended', events: [...events, next]}
}

export interface ExecutionClaim {
  taskId: string
  workerId: string
  /** Random opaque token, persisted and compared during receipt writes. */
  token: string
  claimedAt: number
  expiresAt: number
  /** True if a tool call could already have produced an external side effect. */
  effectStarted: boolean
}

/** Treat persisted lease envelopes as untrusted until all fields are checked. */
function validExecutionClaim(claim: ExecutionClaim): boolean {
  return Boolean(claim) && typeof claim === 'object' && !Array.isArray(claim) &&
    validId(claim.taskId) && validId(claim.workerId) && validId(claim.token) &&
    Number.isSafeInteger(claim.claimedAt) && claim.claimedAt >= 0 &&
    Number.isSafeInteger(claim.expiresAt) && claim.expiresAt > claim.claimedAt &&
    typeof claim.effectStarted === 'boolean'
}

export interface ClaimDecision {
  status: 'acquired' | 'busy' | 'reconciliation_required'
  claim?: ExecutionClaim
}

/** An expired lease is not proof that the previous external operation failed. */
export function claimExecution(
  taskId: string,
  workerId: string,
  token: string,
  now: number,
  ttlMs: number,
  existing?: ExecutionClaim,
): ClaimDecision {
  if (![taskId, workerId, token].every(validId) ||
      !Number.isSafeInteger(now) || now < 0 ||
      !Number.isSafeInteger(ttlMs) || ttlMs < 1 ||
      !Number.isSafeInteger(now + ttlMs)) {
    throw new Error('Invalid claim parameters')
  }
  // A malformed persisted lease must not be interpreted as an expired, safe
  // claim. An unknown prior effect requires reconciliation before redispatch.
  if (existing !== undefined && !validExecutionClaim(existing)) return {status: 'reconciliation_required'}
  if (existing && existing.taskId !== taskId) throw new Error('Claim task mismatch')
  if (existing && existing.expiresAt > now) return {status: 'busy'}
  if (existing?.effectStarted) return {status: 'reconciliation_required'}
  return {status: 'acquired', claim: {
    taskId, workerId, token, claimedAt: now, expiresAt: now + ttlMs,
    effectStarted: false,
  }}
}

export interface RecoverySnapshot {
  taskId: string
  terminal?: 'succeeded' | 'failed' | 'cancelled'
  claim?: ExecutionClaim
  /** A trusted, durable tool receipt was reconciled by the host adapter. */
  receiptVerified?: boolean
  /** The tool may have performed an external side effect before a crash. */
  effectStarted?: boolean
}

export type RecoveryState =
  | 'completed' | 'waiting_for_lease' | 'retryable'
  | 'reconciliation_required' | 'receipt_ready_for_finalize'

export function classifyInterrupted(
  snapshot: RecoverySnapshot,
  now: number,
): RecoveryState {
  if (!Number.isSafeInteger(now) || now < 0) throw new Error('Invalid recovery time')
  // Persisted snapshots can be corrupted or untrusted at runtime. Never treat
  // truthy strings as verified receipts or terminal states.
  if (!snapshot || !validId(snapshot.taskId)) return 'reconciliation_required'
  // Validate the entire persisted envelope before accepting a terminal or
  // verified-receipt shortcut. Otherwise a valid-looking flag could mask a
  // corrupt/mismatched claim or another malformed field.
  if (snapshot.receiptVerified !== undefined && typeof snapshot.receiptVerified !== 'boolean') {
    return 'reconciliation_required'
  }
  if (snapshot.effectStarted !== undefined && typeof snapshot.effectStarted !== 'boolean') {
    return 'reconciliation_required'
  }
  if (snapshot.claim !== undefined) {
    const claim = snapshot.claim
    if (!validExecutionClaim(claim) || claim.taskId !== snapshot.taskId) {
      return 'reconciliation_required'
    }
  }
  if (snapshot.terminal !== undefined) {
    return snapshot.terminal === 'succeeded' || snapshot.terminal === 'failed' ||
      snapshot.terminal === 'cancelled' ? 'completed' : 'reconciliation_required'
  }
  if (snapshot.receiptVerified === true) return 'receipt_ready_for_finalize'
  if (snapshot.claim && snapshot.claim.expiresAt > now) return 'waiting_for_lease'
  if (snapshot.effectStarted === true || snapshot.claim?.effectStarted === true) {
    return 'reconciliation_required'
  }
  return 'retryable'
}

export interface ToolReceipt {
  idempotencyKey: string
  receiptId: string
  /** Only the host adapter may set verified after authenticating provenance. */
  verified: boolean
  outcome: 'success' | 'failure' | 'unknown'
}

export type ReceiptDecision =
  | 'confirmed_success' | 'confirmed_failure' | 'reconciliation_required'

export function reconcileToolReceipt(
  idempotencyKey: string,
  receipts: readonly ToolReceipt[],
): ReceiptDecision {
  if (!validId(idempotencyKey)) throw new Error('Invalid idempotency key')
  // Fail closed on malformed persisted data. Only the literal boolean true is
  // evidence of host verification; a truthy string must never finalize a task.
  if (!Array.isArray(receipts)) return 'reconciliation_required'
  // A corrupt row with no usable key cannot safely be classified as
  // unrelated. Never silently filter it beside a valid success receipt.
  const relevant: ToolReceipt[] = []
  const seenReceiptIds = new Map<string, string>()
  for (const receipt of receipts) {
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) ||
        !validId(receipt.idempotencyKey) || !validId(receipt.receiptId) ||
        typeof receipt.verified !== 'boolean' ||
        (receipt.outcome !== 'success' && receipt.outcome !== 'failure' &&
          receipt.outcome !== 'unknown')) return 'reconciliation_required'
    if (receipt.idempotencyKey !== idempotencyKey) continue
    // The same provider receipt cannot simultaneously carry different
    // verification or outcome data. Exact replays are harmless.
    const fingerprint = JSON.stringify([receipt.verified, receipt.outcome])
    const previous = seenReceiptIds.get(receipt.receiptId)
    if (previous !== undefined && previous !== fingerprint) return 'reconciliation_required'
    seenReceiptIds.set(receipt.receiptId, fingerprint)
    relevant.push(receipt)
  }
  const matching = relevant.filter((receipt) => receipt.verified === true)
  if (matching.length === 0) return 'reconciliation_required'
  const outcomes = new Set(matching.map((receipt) => receipt.outcome))
  if (outcomes.size !== 1) return 'reconciliation_required'
  if (outcomes.has('success')) return 'confirmed_success'
  if (outcomes.has('failure')) return 'confirmed_failure'
  return 'reconciliation_required'
}

export interface RetryDecision {
  retry: boolean
  delayMs: number
  reason: 'transient' | 'permanent' | 'attempts_exhausted' | 'reconcile_first'
}

/** Deterministic backoff; host may add bounded jitter before scheduling. */
export function decideRetry(
  attempt: number,
  maxAttempts: number,
  failure: 'transient' | 'permanent' | 'unknown_external_effect',
  baseDelayMs = 1000,
  maxDelayMs = 60_000,
): RetryDecision {
  if (!Number.isSafeInteger(attempt) || attempt < 1 ||
      !Number.isSafeInteger(maxAttempts) || maxAttempts < 1 ||
      !Number.isSafeInteger(baseDelayMs) || baseDelayMs < 0 ||
      !Number.isSafeInteger(maxDelayMs) || maxDelayMs < baseDelayMs) {
    throw new Error('Invalid retry policy')
  }
  if (failure === 'unknown_external_effect') {
    return {retry: false, delayMs: 0, reason: 'reconcile_first'}
  }
  if (failure === 'permanent') return {retry: false, delayMs: 0, reason: 'permanent'}
  if (attempt >= maxAttempts) return {retry: false, delayMs: 0, reason: 'attempts_exhausted'}
  const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** Math.min(attempt - 1, 30))
  return {retry: true, delayMs, reason: 'transient'}
}

/**
 * Adapter contract (not implemented here):
 * 1. Append intent + acquire claim in one SQLite transaction with unique
 *    event.id and intent.idempotencyKey constraints.
 * 2. Mark effectStarted durably before invoking any external tool.
 * 3. Fence receipt writes by the claim token; authenticate receipt provenance.
 * 4. On restart, quarantine unknown external effects until reconciliation.
 * 5. Commit terminal task status and receipt in one transaction.
 */
export interface CheckpointPersistenceAdapter {
  appendIntentAndClaim(intent: CheckpointEvent, claim: ExecutionClaim): Promise<boolean>
  markEffectStarted(taskId: string, claimToken: string): Promise<void>
  commitVerifiedReceipt(taskId: string, claimToken: string, receipt: ToolReceipt): Promise<void>
  quarantine(taskId: string, reason: string): Promise<void>
}
