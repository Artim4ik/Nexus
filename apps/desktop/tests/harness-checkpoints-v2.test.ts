import { describe, expect, it } from 'vitest'
import {
  appendCheckpointEvent, claimExecution, classifyInterrupted,
  decideRetry, reconcileToolReceipt,
  type CheckpointEvent, type ExecutionClaim,
} from '../electron/orchestrator/checkpoints-v2'

const intent: CheckpointEvent = {
  id: 'event-1', taskId: 'task-1', kind: 'intent',
  idempotencyKey: 'send-123', occurredAt: 100,
}
const claim: ExecutionClaim = {
  taskId: 'task-1', workerId: 'worker-1', token: 'lease-1',
  claimedAt: 100, expiresAt: 200, effectStarted: false,
}

describe('Harness V2 durable checkpoints and crash recovery', () => {
  it('appends a new intent without mutating the existing log', () => {
    const events: CheckpointEvent[] = []
    const decision = appendCheckpointEvent(events, intent)
    expect(decision.status).toBe('appended')
    expect(decision.events).toEqual([intent])
    expect(events).toEqual([])
  })
  it('deduplicates a replayed event but rejects changed payload under the same ID', () => {
    const events = [intent]
    expect(appendCheckpointEvent(events, {...intent}).status).toBe('duplicate')
    expect(appendCheckpointEvent(events, {...intent, occurredAt: 101}).status).toBe('conflict')
  })
  it('rejects duplicate intent keys and cross-task reuse', () => {
    const events = [intent]
    expect(appendCheckpointEvent(events, {...intent, id: 'event-2'}).reason)
      .toBe('intent_key_already_used')
    expect(appendCheckpointEvent(events, {
      ...intent, id: 'event-3', taskId: 'task-2', kind: 'receipt', receiptId: 'provider-1',
    }).reason).toBe('key_belongs_to_another_task')
  })
  it('requires receipt identifiers and valid timestamps', () => {
    expect(() => appendCheckpointEvent([], {...intent, kind: 'receipt'})).toThrow('Receipt')
    expect(() => appendCheckpointEvent([], {...intent, occurredAt: -1})).toThrow('Invalid')
  })
  it('rejects unknown checkpoint kinds even when persisted JSON bypasses TS types', () => {
    const malformed = {...intent, kind: 'finished_without_receipt'} as unknown as CheckpointEvent
    expect(() => appendCheckpointEvent([], malformed)).toThrow('Invalid')
    expect(() => appendCheckpointEvent([], null as unknown as CheckpointEvent)).toThrow('Invalid')
  })

  it('quarantines malformed persisted leases before any redispatch', () => {
    const malformed = [
      {...claim, expiresAt: Number.NaN},
      {...claim, claimedAt: -1},
      {...claim, claimedAt: 250},
      {...claim, workerId: ''},
      {...claim, token: null},
      {...claim, effectStarted: undefined},
      {...claim, effectStarted: 'false'},
    ]
    for (const prior of malformed) {
      expect(claimExecution('task-1', 'worker-2', 'lease-2', 300, 100,
        prior as unknown as ExecutionClaim).status).toBe('reconciliation_required')
    }
    expect(claimExecution('task-1', 'worker-2', 'lease-2', 300, 100,
      null as unknown as ExecutionClaim).status).toBe('reconciliation_required')
    // A valid expired lease with no started effect remains safely reclaimable.
    expect(claimExecution('task-1', 'worker-2', 'lease-2', 300, 100, claim).status)
      .toBe('acquired')
  })

  it('enforces an active claim and allows safe reclaim only before effect start', () => {
    expect(claimExecution('task-1', 'worker-2', 'lease-2', 150, 100, claim).status)
      .toBe('busy')
    const expired = claimExecution('task-1', 'worker-2', 'lease-2', 201, 100, claim)
    expect(expired.status).toBe('acquired')
    expect(expired.claim?.expiresAt).toBe(301)
  })
  it('never automatically reclaims an expired claim after external effects began', () => {
    expect(claimExecution('task-1', 'worker-2', 'lease-2', 201, 100, {
      ...claim, effectStarted: true,
    }).status).toBe('reconciliation_required')
  })
  it('classifies interrupted execution without treating lease expiry as failure', () => {
    expect(classifyInterrupted({taskId: 'task-1', claim}, 150)).toBe('waiting_for_lease')
    expect(classifyInterrupted({taskId: 'task-1', claim}, 200)).toBe('retryable')
    expect(classifyInterrupted({taskId: 'task-1', effectStarted: true}, 300))
      .toBe('reconciliation_required')
    expect(classifyInterrupted({taskId: 'task-1', receiptVerified: true}, 300))
      .toBe('receipt_ready_for_finalize')
    expect(classifyInterrupted({taskId: 'task-1', terminal: 'succeeded'}, 300))
      .toBe('completed')
  })
  it('does not infer a successful external effect from unverified receipts', () => {
    expect(reconcileToolReceipt('send-123', [{
      idempotencyKey: 'send-123', receiptId: 'receipt-1',
      verified: false, outcome: 'success',
    }])).toBe('reconciliation_required')
    expect(reconcileToolReceipt('send-123', [])).toBe('reconciliation_required')
  })
  it('reconciles verified receipts and quarantines contradictory outcomes', () => {
    const success = {
      idempotencyKey: 'send-123', receiptId: 'receipt-1',
      verified: true, outcome: 'success' as const,
    }
    expect(reconcileToolReceipt('send-123', [success])).toBe('confirmed_success')
    expect(reconcileToolReceipt('send-123', [{
      ...success, outcome: 'failure',
    }])).toBe('confirmed_failure')
    expect(reconcileToolReceipt('send-123', [
      success, {...success, receiptId: 'receipt-2', outcome: 'failure'},
    ])).toBe('reconciliation_required')
  })
  it('uses bounded transient retry and blocks unknown side-effect retries', () => {
    expect(decideRetry(1, 4, 'transient').delayMs).toBe(1000)
    expect(decideRetry(3, 4, 'transient').delayMs).toBe(4000)
    expect(decideRetry(4, 4, 'transient').reason).toBe('attempts_exhausted')
    expect(decideRetry(1, 4, 'permanent').retry).toBe(false)
    expect(decideRetry(1, 4, 'unknown_external_effect').reason).toBe('reconcile_first')
    expect(decideRetry(8, 100, 'transient', 1000, 5000).delayMs).toBe(5000)
  })
  it('never finalizes a task from truthy but unauthenticated receipt flags', () => {
    const receipt = {
      idempotencyKey: 'send-123', receiptId: 'receipt-1',
      verified: 'true', outcome: 'success',
    } as unknown as Parameters<typeof reconcileToolReceipt>[1][number]
    expect(reconcileToolReceipt('send-123', [receipt])).toBe('reconciliation_required')
    expect(reconcileToolReceipt('send-123', [
      {...receipt, verified: 1} as unknown as typeof receipt,
    ])).toBe('reconciliation_required')
  })

  it('does not crash or trust malformed persisted receipt entries', () => {
    const good = {
      idempotencyKey: 'send-123', receiptId: 'receipt-1',
      verified: true, outcome: 'success' as const,
    }
    const invalid = [null, 'bad', {...good, outcome: 'not-an-outcome'}] as unknown as
      Parameters<typeof reconcileToolReceipt>[1]
    expect(reconcileToolReceipt('send-123', invalid)).toBe('reconciliation_required')
    expect(reconcileToolReceipt('send-123', null as unknown as typeof invalid))
      .toBe('reconciliation_required')
    expect(reconcileToolReceipt('send-123', [good])).toBe('confirmed_success')
  })

  it('quarantines malformed recovered terminal and verification states', () => {
    const bad = [
      {taskId: 'task-1', receiptVerified: 'true'},
      {taskId: 'task-1', terminal: 'almost_done'},
      {taskId: 'task-1', effectStarted: 'false'},
      {taskId: 'task-1', claim: {...claim, expiresAt: Number.NaN}},
      {taskId: 'task-1', claim: {...claim, effectStarted: 'false'}},
    ]
    for (const snapshot of bad) {
      expect(classifyInterrupted(snapshot as unknown as Parameters<typeof classifyInterrupted>[0], 150))
        .toBe('reconciliation_required')
    }
    expect(classifyInterrupted({taskId: 'task-1', receiptVerified: false}, 150))
      .toBe('retryable')
  })

  it('quarantines a verified receipt when another matching record is malformed', () => {
    const good = {
      idempotencyKey: 'send-123', receiptId: 'receipt-1',
      verified: true, outcome: 'success' as const,
    }
    const corrupt = [
      {...good, verified: 'true'},
      {...good, outcome: 'unrecognized'},
      {...good, receiptId: ''},
    ]
    for (const entry of corrupt) {
      expect(reconcileToolReceipt('send-123', [
        good, entry as unknown as typeof good,
      ])).toBe('reconciliation_required')
    }
    // An unrelated key must not invalidate a genuinely verified receipt.
    expect(reconcileToolReceipt('send-123', [
      good, {...good, idempotencyKey: 'other-key', verified: false},
    ])).toBe('confirmed_success')
  })

  it('checks malformed snapshot fields before terminal and receipt shortcuts', () => {
    const bad = [
      {taskId: 'task-1', terminal: 'succeeded', receiptVerified: 'true'},
      {taskId: 'task-1', terminal: 'succeeded', claim: {...claim, taskId: 'task-2'}},
      {taskId: 'task-1', receiptVerified: true, claim: {...claim, workerId: ''}},
      {taskId: 'task-1', receiptVerified: true, claim: {...claim, token: null}},
      {taskId: 'task-1', receiptVerified: true, claim: null},
      {taskId: 'task-1', receiptVerified: true, effectStarted: 'false'},
    ]
    for (const snapshot of bad) {
      expect(classifyInterrupted(
        snapshot as unknown as Parameters<typeof classifyInterrupted>[0], 150,
      )).toBe('reconciliation_required')
    }
    expect(classifyInterrupted({
      taskId: 'task-1', terminal: 'succeeded', claim,
    }, 150)).toBe('completed')
    expect(classifyInterrupted({
      taskId: 'task-1', receiptVerified: true, claim,
    }, 150)).toBe('receipt_ready_for_finalize')
  })

  it('quarantines ambiguous corrupt rows even beside a valid verified success', () => {
    const good = {
      idempotencyKey: 'send-123', receiptId: 'receipt-1',
      verified: true, outcome: 'success' as const,
    }
    for (const corrupt of [null, undefined, 'broken', {}, {receiptId: 'orphan'}]) {
      expect(reconcileToolReceipt('send-123', [
        good, corrupt as unknown as typeof good,
      ])).toBe('reconciliation_required')
    }
    // A complete, well-formed receipt for another effect is not ambiguous.
    expect(reconcileToolReceipt('send-123', [
      good, {...good, idempotencyKey: 'other-key', receiptId: 'receipt-2'},
    ])).toBe('confirmed_success')
  })

  it('quarantines conflicting duplicate provider receipt IDs but permits exact replays', () => {
    const good = {
      idempotencyKey: 'send-123', receiptId: 'receipt-1',
      verified: true, outcome: 'success' as const,
    }
    expect(reconcileToolReceipt('send-123', [good, {...good}])).toBe('confirmed_success')
    expect(reconcileToolReceipt('send-123', [
      good, {...good, verified: false},
    ])).toBe('reconciliation_required')
    expect(reconcileToolReceipt('send-123', [
      good, {...good, outcome: 'failure'},
    ])).toBe('reconciliation_required')
  })

})
