/**
 * Funnel / retention analysis model.
 *
 * Pure functions over telemetry event streams: given sessions and a funnel
 * definition, produce per-step conversion, drop-off and cohort slices.
 */
import { z } from 'zod'
import type { TelemetryEvent } from './telemetry.js'

export const FunnelStepResult = z.object({
  index: z.number().int(),
  event: z.string(),
  label: z.string(),
  reached: z.number().int(),
  /** players who reached this step then advanced no further in-session */
  droppedHere: z.number().int(),
  dropRate: z.number(), // 0..1 among those who reached previous step
  conversionFromStart: z.number(),
  /** Sessions that completed the step, keyed for drill-down */
  sessionIds: z.array(z.string()),
})
export type FunnelStepResult = z.infer<typeof FunnelStepResult>

export const FunnelResult = z.object({
  funnelId: z.string(),
  totalSessions: z.number().int(),
  steps: z.array(FunnelStepResult),
})
export type FunnelResult = z.infer<typeof FunnelResult>

export const CohortKey = z.string() // e.g. "2026-10-24" or "v1.4.2"
export type CohortKey = z.infer<typeof CohortKey>

/**
 * Compute a funnel from a set of sessions.
 *
 * A "session" is the ordered list of that session's events. Step N is reached
 * when the step's event appears at any point after the previous step's event
 * (order-sensitive to catch skipped instrumentation).
 */
export function computeFunnel(
  funnelId: string,
  steps: Array<{ event: string; label?: string }>,
  sessions: TelemetryEvent[][],
): FunnelResult {
  const stepResults: FunnelStepResult[] = []
  // sessionIds still "alive" at each step (completed all previous steps)
  let alive = sessions.map((s) => (s.length > 0 ? s[0]!.sessionId : ''))
  const total = sessions.length

  steps.forEach((step, i) => {
    const nextAlive: string[] = []
    for (const session of sessions) {
      const sid = session.length > 0 ? session[0]!.sessionId : ''
      if (!alive.includes(sid)) continue
      // find step event occurring after the previous step's position
      let searchFrom = 0
      if (i > 0) {
        const prevEvent = steps[i - 1]!.event
        const prevIdx = session.findIndex(
          (e, idx) => idx >= searchFrom && e.name === prevEvent,
        )
        if (prevIdx === -1) continue
        searchFrom = prevIdx + 1
      }
      const hit = session.findIndex((e, idx) => idx >= searchFrom && e.name === step.event)
      if (hit !== -1) nextAlive.push(sid)
    }
    const reached = nextAlive.length
    const prevReached = i === 0 ? total : stepResults[i - 1]!.reached
    const droppedHere = Math.max(prevReached - reached, 0)
    stepResults.push({
      index: i,
      event: step.event,
      label: step.label ?? step.event,
      reached,
      droppedHere,
      dropRate: prevReached > 0 ? droppedHere / prevReached : 0,
      conversionFromStart: total > 0 ? reached / total : 0,
      sessionIds: nextAlive,
    })
    alive = nextAlive
  })

  return { funnelId, totalSessions: total, steps: stepResults }
}

/** Split sessions into cohorts by a grouping function (e.g. first-seen day). */
export function cohortBy(
  sessions: TelemetryEvent[][],
  keyFn: (session: TelemetryEvent[]) => CohortKey,
): Map<CohortKey, TelemetryEvent[][]> {
  const out = new Map<CohortKey, TelemetryEvent[][]>()
  for (const s of sessions) {
    if (s.length === 0) continue
    const key = keyFn(s)
    const bucket = out.get(key)
    if (bucket) bucket.push(s)
    else out.set(key, [s])
  }
  return out
}

export function dayKey(session: TelemetryEvent[]): string {
  const ts = session[0]?.ts ?? 0
  return new Date(ts).toISOString().slice(0, 10)
}
