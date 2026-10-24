/**
 * Full REST-flow integration test against a real PostgreSQL.
 *
 * Gated on HUB_TEST_DATABASE_URL (see docker-compose.test.yml / README):
 *   docker compose up -d postgres
 *   HUB_TEST_DATABASE_URL=postgres://nexus:nexus@localhost:5432/nexus_test pnpm test
 * Skips gracefully (and visibly) when the database is not available.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DB_URL = process.env.HUB_TEST_DATABASE_URL ?? ''
const RUN = DB_URL.length > 0
const d = RUN ? describe : describe.skip

const here = dirname(fileURLToPath(import.meta.url))

// Modules read DATABASE_URL at import time, so configure it BEFORE import.
if (RUN) process.env.DATABASE_URL = DB_URL
const { buildApp } = RUN ? await import('../src/app.js') : { buildApp: null as never }
const { db, pool } = RUN
  ? await import('../src/db/index.js')
  : { db: null as never, pool: null as never }

d('hub REST integration', async () => {
  if (!RUN) return // skipped run: modules were never imported
  const app = await buildApp()

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: join(here, '..', 'drizzle') })
  })

  afterAll(async () => {
    await db.execute(sql`TRUNCATE comments, notifications, activity, telemetry_events, memberships, invitations, workspaces, users CASCADE`)
    await app.close()
    await pool.end()
  })

  it('health endpoint responds', async () => {
    const res = await app.inject({ method: 'GET', url: '/health' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ ok: true })
  })

  it('registers a user and returns a token', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'alice@example.com', password: 'correct-horse-battery', displayName: 'Alice' },
    })
    expect(res.statusCode).toBe(201)
    const body = res.json()
    expect(body.token).toBeTruthy()
    expect(body.user.displayName).toBe('Alice')
  })

  it('rejects duplicate email with 409', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'alice@example.com', password: 'correct-horse-battery', displayName: 'Alice2' },
    })
    expect(res.statusCode).toBe(409)
  })

  it('rejects weak passwords with 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'weak@example.com', password: 'short', displayName: 'W' },
    })
    expect(res.statusCode).toBe(400)
  })

  it('login rejects wrong password with 401', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'alice@example.com', password: 'wrong-password-123' },
    })
    expect(res.statusCode).toBe(401)
  })

  describe('workspace flow', () => {
    let aliceToken = ''
    let bobToken = ''
    let workspaceId = ''
    let ingestKey = ''
    let inviteCode = ''

    it('alice logs in and creates a workspace', async () => {
      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: 'alice@example.com', password: 'correct-horse-battery' },
      })
      expect(login.statusCode).toBe(200)
      aliceToken = login.json().token

      const created = await app.inject({
        method: 'POST',
        url: '/api/workspaces',
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { name: 'Thunder Studios' },
      })
      expect(created.statusCode).toBe(201)
      workspaceId = created.json().workspace.id
      ingestKey = created.json().workspace.ingestKey
      expect(ingestKey).toMatch(/^[A-Za-z0-9_-]{43}$/)
    })

    it('owner-only invitation creation is enforced', async () => {
      const bob = await app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: { email: 'bob@example.com', password: 'correct-horse-bob', displayName: 'Bob' },
      })
      bobToken = bob.json().token

      // Bob is not even a member yet
      const denied = await app.inject({
        method: 'POST',
        url: `/api/workspaces/${workspaceId}/invitations`,
        headers: { authorization: `Bearer ${bobToken}` },
        payload: { role: 'editor' },
      })
      expect(denied.statusCode).toBe(403)

      const invited = await app.inject({
        method: 'POST',
        url: `/api/workspaces/${workspaceId}/invitations`,
        headers: { authorization: `Bearer ${aliceToken}` },
        payload: { role: 'editor', uses: 1, expiresInDays: 7 },
      })
      expect(invited.statusCode).toBe(201)
      inviteCode = invited.json().invitation.code
    })

    it('bob accepts the invitation and appears as editor', async () => {
      const accepted = await app.inject({
        method: 'POST',
        url: `/api/invitations/${inviteCode}/accept`,
        headers: { authorization: `Bearer ${bobToken}` },
      })
      expect(accepted.statusCode).toBe(200)
      expect(accepted.json().role).toBe('editor')

      const detail = await app.inject({
        method: 'GET',
        url: `/api/workspaces/${workspaceId}`,
        headers: { authorization: `Bearer ${aliceToken}` },
      })
      const members = detail.json().members
      expect(members).toHaveLength(2)
      expect(members.find((m: { displayName: string }) => m.displayName === 'Bob')?.role).toBe('editor')
    })

    it('exhausted invitation is gone (410)', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/api/invitations/${inviteCode}/accept`,
        headers: { authorization: `Bearer ${bobToken}` },
      })
      expect([409, 410]).toContain(res.statusCode)
    })

    it('activity is posted and listed', async () => {
      const posted = await app.inject({
        method: 'POST',
        url: `/api/workspaces/${workspaceId}/activity`,
        headers: { authorization: `Bearer ${bobToken}` },
        payload: { kind: 'patch.ready', summary: 'Tutorial fix ready for review' },
      })
      expect(posted.statusCode).toBe(201)

      const listed = await app.inject({
        method: 'GET',
        url: `/api/workspaces/${workspaceId}/activity`,
        headers: { authorization: `Bearer ${aliceToken}` },
      })
      expect(listed.statusCode).toBe(200)
      expect(listed.json().activity.length).toBeGreaterThanOrEqual(2) // join + patch.ready
    })

    it('telemetry: bad key 401, bad batch 400, good batch computes funnel', async () => {
      const badKey = await app.inject({
        method: 'POST',
        url: '/api/telemetry/batch',
        headers: { 'x-nexus-ingest-key': 'nope' },
        payload: { schema: 1, gameId: 'g1', events: [] },
      })
      expect(badKey.statusCode).toBe(401)

      const badBatch = await app.inject({
        method: 'POST',
        url: '/api/telemetry/batch',
        headers: { 'x-nexus-ingest-key': ingestKey },
        payload: { schema: 1, gameId: 'g1', events: [{ seq: -1 }] },
      })
      expect(badBatch.statusCode).toBe(400)

      const sid = (n: number) => `00000000-0000-0000-0000-00000000000${n}`
      const events = [
        { seq: 0, name: 'session_start', ts: 1_700_000_000_000, playerId: sid(1), sessionId: sid(1), data: {} },
        { seq: 1, name: 'tutorial_start', ts: 1_700_000_001_000, playerId: sid(1), sessionId: sid(1), data: {} },
        { seq: 0, name: 'session_start', ts: 1_700_000_002_000, playerId: sid(2), sessionId: sid(2), data: {} },
        // s2 abandons at tutorial_start boundary (never fires it)
      ]
      const good = await app.inject({
        method: 'POST',
        url: '/api/telemetry/batch',
        headers: { 'x-nexus-ingest-key': ingestKey },
        payload: { schema: 1, gameId: 'g1', events, clientVersion: '1.0.0' },
      })
      expect(good.statusCode).toBe(200)
      expect(good.json()).toEqual({ accepted: 4, rejected: 0 })

      const funnel = await app.inject({
        method: 'GET',
        url: `/api/workspaces/${workspaceId}/telemetry/funnel?funnelId=onboarding`,
        headers: { authorization: `Bearer ${aliceToken}` },
      })
      expect(funnel.statusCode).toBe(200)
      const result = funnel.json()
      expect(result.totalSessions).toBe(2)
      const startStep = result.steps.find((s: { event: string }) => s.event === 'session_start')
      const tutorialStep = result.steps.find((s: { event: string }) => s.event === 'tutorial_start')
      expect(startStep.reached).toBe(2)
      expect(tutorialStep.reached).toBe(1)
    })
  })
})
