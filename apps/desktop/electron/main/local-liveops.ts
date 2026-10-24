/**
 * Local-first LiveOps: telemetry ingestion + funnel computation directly in
 * the desktop app's SQLite (Obsidian-style — no server database required).
 * When a hub IS connected, the same batch also ships there for the team.
 */
import { randomUUID } from 'node:crypto'
import { desc, eq, asc } from 'drizzle-orm'
import type { DbBundle } from '../db/index.js'
import { telemetryEvents, settings } from '../db/schema.js'
import {
  TelemetryBatch,
  computeFunnel,
  DEFAULT_FUNNELS,
  type TelemetryEvent,
} from '@nexus/shared'

export interface IngestResult {
  accepted: number
  rejected: number
  error?: string
}

/** Validate + store a telemetry batch locally (and mirror via callback). */
export async function ingestLocal(
  dbBundle: DbBundle,
  body: unknown,
  mirror?: (batch: { gameId: string; events: TelemetryEvent[] }) => void,
): Promise<IngestResult> {
  const parsed = TelemetryBatch.safeParse(body)
  if (!parsed.success) {
    return {
      accepted: 0,
      rejected: 1,
      error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ').slice(0, 300),
    }
  }
  const batch = parsed.data
  const { db } = dbBundle
  await db.insert(telemetryEvents).values(
    batch.events.map((ev) => ({
      id: randomUUID(),
      name: ev.name,
      ts: ev.ts,
      playerId: ev.playerId,
      sessionId: ev.sessionId,
      seq: ev.seq,
      data: ev.data,
    })),
  )
  mirror?.({ gameId: batch.gameId, events: batch.events })
  return { accepted: batch.events.length, rejected: 0 }
}

/** Sessions grouped from local events (ordered by seq/ts). */
async function localSessions(dbBundle: DbBundle): Promise<TelemetryEvent[][]> {
  const rows = await dbBundle.db
    .select()
    .from(telemetryEvents)
    .orderBy(asc(telemetryEvents.ts), asc(telemetryEvents.seq))
    .limit(50_000)
  const bySession = new Map<string, TelemetryEvent[]>()
  for (const r of rows) {
    const ev: TelemetryEvent = {
      seq: r.seq,
      name: r.name,
      ts: r.ts,
      playerId: r.playerId,
      sessionId: r.sessionId,
      data: (r.data ?? {}) as Record<string, unknown>,
    }
    const bucket = bySession.get(r.sessionId)
    if (bucket) bucket.push(ev)
    else bySession.set(r.sessionId, [ev])
  }
  return [...bySession.values()]
}

export async function localFunnel(dbBundle: DbBundle, funnelId: string) {
  const funnel = DEFAULT_FUNNELS.find((f) => f.id === funnelId)
  if (!funnel) return null
  const sessions = await localSessions(dbBundle)
  return computeFunnel(funnel.id, funnel.steps, sessions)
}

export async function localEventCounts(dbBundle: DbBundle, limit: number) {
  const rows = await dbBundle.db
    .select({ name: telemetryEvents.name })
    .from(telemetryEvents)
    .orderBy(desc(telemetryEvents.ts))
    .limit(limit)
  const counts = new Map<string, number>()
  for (const r of rows) counts.set(r.name, (counts.get(r.name) ?? 0) + 1)
  return [...counts.entries()].map(([name, count]) => ({ name, count }))
}

/* ---------------- event glossary (AI focus context) ---------------- */

export interface GlossaryEntry {
  meaning: string
  fixHint?: string
}

export async function getGlossary(dbBundle: DbBundle): Promise<Record<string, GlossaryEntry>> {
  const [row] = await dbBundle.db.select().from(settings).where(eq(settings.key, 'liveops.glossary'))
  return row ? (JSON.parse(row.value) as Record<string, GlossaryEntry>) : {}
}

export async function setGlossaryEntry(dbBundle: DbBundle, event: string, entry: GlossaryEntry | null) {
  const current = await getGlossary(dbBundle)
  if (entry) current[event] = entry
  else delete current[event]
  const value = JSON.stringify(current)
  await dbBundle.db
    .insert(settings)
    .values({ key: 'liveops.glossary', value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
  return current
}

/**
 * Compact, token-efficient diagnosis prompt: the AI gets ONLY the event
 * semantics (from the glossary), its funnel numbers and the scripts linked
 * to this exact event — never the whole game.
 */
export async function buildFocusPrompt(input: {
  dbBundle: DbBundle
  event: string
  stats: string
  relatedScripts: Array<{ name: string; kind: string; instancePath?: string }>
}): Promise<string> {
  const glossary = await getGlossary(input.dbBundle)
  const entry = glossary[input.event]
  const related = input.relatedScripts
    .map((s) => `- ${s.name} (${s.kind}${s.instancePath ? ` @ ${s.instancePath}` : ''})`)
    .join('\n')

  return [
    `Players drop off at the event "${input.event}".`,
    '',
    'What this event means in this game (owner-provided glossary):',
    entry?.meaning ? `"${entry.meaning}"` : '(no glossary entry — describe it in LiveOps → Glossary for better diagnoses)',
    entry?.fixHint ? `Owner's fix hint: ${entry.fixHint}` : '',
    '',
    'Measured funnel data around this step:',
    input.stats,
    '',
    'Only these scripts are linked to this event (from the Visual Brain index):',
    related || '(none indexed — index the project in Visual Brain)',
    '',
    'Task: explain WHY players drop at this exact step and propose a minimal fix to re-engage them',
    '(e.g., reward tuning, UI friction, difficulty curve). Cite only the files above.',
    'Be concise. Distinguish confirmed defects from hypotheses.',
  ]
    .filter((line) => line !== '')
    .join('\n')
}
