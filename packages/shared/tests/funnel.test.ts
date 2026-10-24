import { describe, expect, it } from 'vitest'
import { computeFunnel, cohortBy, dayKey } from '../src/funnel.js'
import type { TelemetryEvent } from '../src/telemetry.js'

function ev(sessionId: string, name: string, seq: number, ts = 1_700_000_000_000 + seq * 1000): TelemetryEvent {
  return { seq, name, ts, playerId: '00000000-0000-0000-0000-000000000001', sessionId, data: {} }
}

describe('computeFunnel', () => {
  it('computes step conversion and drop-off', () => {
    const sessions = [
      // completes all
      [ev('s1', 'session_start', 0), ev('s1', 'tutorial_start', 1), ev('s1', 'first_throw', 2)],
      // drops at step 2
      [ev('s2', 'session_start', 0), ev('s2', 'tutorial_start', 1)],
      // drops at step 1
      [ev('s3', 'session_start', 0)],
      // skips step 2 entirely (order-sensitive: should NOT count)
      [ev('s4', 'session_start', 0), ev('s4', 'first_throw', 1)],
    ]
    const result = computeFunnel(
      'onboarding',
      [
        { event: 'session_start', label: 'Start' },
        { event: 'tutorial_start', label: 'Tutorial' },
        { event: 'first_throw', label: 'Throw' },
      ],
      sessions,
    )
    expect(result.totalSessions).toBe(4)
    const [s0, s1, s2] = result.steps
    expect(s0.reached).toBe(4)
    expect(s1.reached).toBe(2) // s1, s2 (s4 skipped → not counted)
    expect(s2.reached).toBe(1) // only s1
    expect(s1.droppedHere).toBe(2)
    expect(s2.dropRate).toBeCloseTo(0.5)
    expect(s2.sessionIds).toEqual(['s1'])
  })

  it('requires ordered progress (regression event order)', () => {
    const sessions = [
      [ev('s1', 'first_throw', 0), ev('s1', 'session_start', 1)], // reversed
    ]
    const result = computeFunnel(
      'x',
      [
        { event: 'session_start' },
        { event: 'first_throw' },
      ],
      sessions,
    )
    expect(result.steps[0]!.reached).toBe(1)
    expect(result.steps[1]!.reached).toBe(0)
  })
})

describe('cohortBy', () => {
  it('groups sessions by day', () => {
    const a = [ev('a', 'session_start', 0, Date.UTC(2026, 9, 24))]
    const b = [ev('b', 'session_start', 0, Date.UTC(2026, 9, 23))]
    const c = [ev('c', 'session_start', 0, Date.UTC(2026, 9, 24))]
    const groups = cohortBy([a, b, c], dayKey)
    expect(groups.get('2026-10-24')).toHaveLength(2)
    expect(groups.get('2026-10-23')).toHaveLength(1)
  })
})
