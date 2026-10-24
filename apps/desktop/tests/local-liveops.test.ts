/**
 * Local-first LiveOps + skills manager tests: telemetry ingest → funnel,
 * glossary round-trip, focus prompt composition, skills scan/toggle.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase, type DbBundle } from '../electron/db/index.js'
import { ingestLocal, localFunnel, localEventCounts, setGlossaryEntry, buildFocusPrompt } from '../electron/main/local-liveops.js'

let bundle: DbBundle
let tmp: string

const ev = (sessionId: string, name: string, seq: number, playerId = '00000000-0000-4000-8000-000000000001') => ({
  seq, name, ts: 1_700_000_000_000 + seq * 1000, playerId, sessionId, data: {},
})
const batch = (events: unknown[]) => ({ schema: 1, gameId: 'g1', events, clientVersion: '1' })

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'nexus-llo-'))
  bundle = openDatabase(join(tmp, 't.sqlite'))
})
afterAll(() => {
  bundle.close()
  rmSync(tmp, { recursive: true, force: true })
})

describe('local telemetry (no server database)', () => {
  it('ingests valid batches and rejects invalid ones', async () => {
    const bad = await ingestLocal(bundle, batch([{ seq: -1 }]))
    expect(bad.accepted).toBe(0)
    expect(bad.error).toBeTruthy()

    const sid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    const good = await ingestLocal(bundle, batch([
      ev(sid(1), 'session_start', 0), ev(sid(1), 'tutorial_start', 1),
      ev(sid(2), 'session_start', 0),
    ]))
    expect(good.accepted).toBe(3)
  })

  it('computes funnels locally from stored events', async () => {
    const funnel = await localFunnel(bundle, 'onboarding')
    expect(funnel).not.toBeNull()
    expect(funnel!.totalSessions).toBe(2)
    expect(funnel!.steps[0]!.reached).toBe(2)
    expect(funnel!.steps[1]!.reached).toBe(1)
  })

  it('counts recent events', async () => {
    const counts = await localEventCounts(bundle, 100)
    expect(counts.find((c) => c.name === 'session_start')?.count).toBe(2)
  })
})

describe('event glossary + focus prompt (token-efficient AI context)', () => {
  it('round-trips glossary entries and deletes with null', async () => {
    await setGlossaryEntry(bundle, 'mechanic_use', { meaning: 'Бассейн — мини-игра с прыжком в воду, 3-й шаг обучения', fixHint: 'упростить прыжок, дать бонус после 2-й попытки' })
    const prompt = await buildFocusPrompt({
      dbBundle: bundle,
      event: 'mechanic_use',
      stats: 'mechanic_use: 120 reached, 80 dropped (66% drop rate)',
      relatedScripts: [{ name: 'PoolController', kind: 'localscript', instancePath: 'StarterPlayerScripts.Pool' }],
    })
    expect(prompt).toContain('Бассейн')
    expect(prompt).toContain('PoolController')
    expect(prompt).toContain('66%')
    // focused: no unrelated event names
    expect(prompt).not.toContain('rebirth')

    await setGlossaryEntry(bundle, 'mechanic_use', null)
    const after = await buildFocusPrompt({ dbBundle: bundle, event: 'mechanic_use', stats: 'x', relatedScripts: [] })
    expect(after).toContain('no glossary entry')
  })
})
