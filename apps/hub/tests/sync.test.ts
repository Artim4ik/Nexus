/**
 * Sync backbone tests.
 *
 * The top describe blocks are pure unit tests (no database): secret
 * stripping, checksum validation and the agent-event → notification-kind
 * mapping exported from src/routes/sync.ts.
 *
 * The integration block runs only against a real PostgreSQL, gated on
 * HUB_TEST_DATABASE_URL (same pattern as integration.test.ts):
 *   HUB_TEST_DATABASE_URL=postgres://nexus:nexus@localhost:5432/nexus_test pnpm test
 */
import { createHash, randomUUID } from 'node:crypto'
import { NotificationKind } from '@nexus/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AGENT_EVENT_NOTIFICATION_KIND,
  isValidBaseCommitSha,
  sanitizeBody,
  sha256Hex,
  stripSecrets,
  verifyPatchChecksum,
} from '../src/routes/sync.js'

// ---------------------------------------------------------------------------
// Unit tests (no database)

describe('stripSecrets / sanitizeBody', () => {
  const dirty = {
    title: 'Agent completed',
    body: 'All checks green',
    password: 'hunter2',
    apiKey: 'sk-123',
    api_key: 'sk-456',
    accessToken: 't',
    nested: {
      keep: 'yes',
      clientSecret: 's',
      deep: [{ name: 'keep-me', SECRET: 'x', 'User-Agent': 'agent/1.0' }],
    },
    arr: [1, { token: 'gone', ok: 2 }],
  }

  it('removes credential-looking keys at every depth', () => {
    const clean = stripSecrets(dirty) as Record<string, unknown>
    expect(clean).toEqual({
      title: 'Agent completed',
      body: 'All checks green',
      nested: { keep: 'yes', deep: [{ name: 'keep-me', 'User-Agent': 'agent/1.0' }] },
      arr: [1, { ok: 2 }],
    })
  })

  it('is pure — the input object is not mutated', () => {
    stripSecrets(dirty)
    expect(dirty.password).toBe('hunter2')
    expect(dirty.nested.clientSecret).toBe('s')
  })

  it('sanitizeBody is the same helper', () => {
    expect(sanitizeBody({ apiKey: 'x', ok: 1 })).toEqual({ ok: 1 })
    expect(sanitizeBody('plain')).toBe('plain')
    expect(sanitizeBody(null)).toBe(null)
  })
})

describe('patch checksum validation', () => {
  it('sha256Hex matches node crypto for utf-8 text', () => {
    expect(sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
    const diff = 'diff --git a/main.lua b/main.lua\n+print("hi")\n'
    expect(sha256Hex(diff)).toBe(createHash('sha256').update(diff, 'utf8').digest('hex'))
  })

  it('verifyPatchChecksum accepts the true digest, rejects tampering', () => {
    const diff = '+hello\n'
    const checksum = sha256Hex(diff)
    expect(verifyPatchChecksum(diff, checksum)).toBe(true)
    expect(verifyPatchChecksum(`${diff} `, checksum)).toBe(false)
    expect(verifyPatchChecksum(diff, `0${checksum.slice(1)}`)).toBe(false)
  })

  it('base commit sha validation accepts 40-64 lowercase hex only', () => {
    expect(isValidBaseCommitSha('a'.repeat(40))).toBe(true)
    expect(isValidBaseCommitSha('a'.repeat(64))).toBe(true)
    expect(isValidBaseCommitSha('a'.repeat(39))).toBe(false)
    expect(isValidBaseCommitSha('a'.repeat(65))).toBe(false)
    expect(isValidBaseCommitSha(`A`.repeat(40))).toBe(false) // uppercase rejected
    expect(isValidBaseCommitSha('zz'.repeat(20))).toBe(false)
  })
})

describe('agent event → notification kind mapping', () => {
  it('maps every agent event kind to the expected notification kind', () => {
    expect(AGENT_EVENT_NOTIFICATION_KIND['agent.completed']).toBe('agent_task_done')
    expect(AGENT_EVENT_NOTIFICATION_KIND['agent.failed']).toBe('agent_task_done')
    expect(AGENT_EVENT_NOTIFICATION_KIND['patch.ready']).toBe('patch_ready')
    expect(AGENT_EVENT_NOTIFICATION_KIND['review.requested']).toBe('patch_ready')
    expect(AGENT_EVENT_NOTIFICATION_KIND['investigation.updated']).toBe('investigation_updated')
    expect(AGENT_EVENT_NOTIFICATION_KIND['analytics.alert']).toBe('roblox_issue')
  })

  it('only produces valid shared NotificationKind values', () => {
    for (const kind of Object.values(AGENT_EVENT_NOTIFICATION_KIND)) {
      expect(NotificationKind.options).toContain(kind)
    }
  })
})

// ---------------------------------------------------------------------------
// Integration tests (gated on HUB_TEST_DATABASE_URL)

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

d('sync backbone integration', async () => {
  if (!RUN) return // skipped run: modules were never imported
  const app = await buildApp()

  let aliceToken = ''
  let bobToken = ''
  let workspaceId = ''

  const auth = (token: string) => ({ authorization: `Bearer ${token}` })

  const post = (url: string, payload: unknown, token = aliceToken) =>
    app.inject({ method: 'POST', url, headers: auth(token), payload })

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: join(here, '..', 'drizzle') })

    const alice = await post('/api/auth/register', {
      email: 'sync-alice@example.com',
      password: 'correct-horse-sync',
      displayName: 'Sync Alice',
    })
    aliceToken = alice.json().token
    const bob = await post('/api/auth/register', {
      email: 'sync-bob@example.com',
      password: 'correct-horse-bob',
      displayName: 'Sync Bob',
    })
    bobToken = bob.json().token

    const workspace = await post('/api/workspaces', { name: 'Sync Workspace' })
    workspaceId = workspace.json().workspace.id
  })

  afterAll(async () => {
    await db.execute(sql`TRUNCATE patch_artifacts, workspace_events, shared_records, comments, notifications, activity, telemetry_events, memberships, invitations, workspaces, users CASCADE`)
    await app.close()
    await pool.end()
  })

  // ------------------------------------------------------------------
  // Shared records

  describe('records', () => {
    it('creates a record at version 1 and emits record.created', async () => {
      const res = await post(`/api/workspaces/${workspaceId}/records`, {
        recordType: 'investigation',
        recordId: 'inv-1',
        projectId: 'proj-main',
        payload: { title: 'FPS drops', status: 'open' },
        baseVersion: 0,
        mutationId: randomUUID(),
      })
      expect(res.statusCode).toBe(201)
      const { record } = res.json()
      expect(record.version).toBe(1)
      expect(record.recordType).toBe('investigation')
      expect(record.recordId).toBe('inv-1')
      expect(record.payload).toEqual({ title: 'FPS drops', status: 'open' })

      const listed = await app.inject({
        method: 'GET',
        url: `/api/workspaces/${workspaceId}/records?types=investigation`,
        headers: auth(aliceToken),
      })
      expect(listed.statusCode).toBe(200)
      const body = listed.json()
      const mine = body.records.filter((r: { recordId: string }) => r.recordId === 'inv-1')
      expect(mine).toHaveLength(1)
      expect(typeof body.cursor).toBe('number')
    })

    it('rejects create-over-existing with 409 already exists', async () => {
      const res = await post(`/api/workspaces/${workspaceId}/records`, {
        recordType: 'investigation',
        recordId: 'inv-1',
        payload: { title: 'dupe' },
        baseVersion: 0,
        mutationId: randomUUID(),
      })
      expect(res.statusCode).toBe(409)
      expect(res.json().error).toBe('already exists')
      expect(res.json().current.version).toBe(1)
    })

    it('updates with correct baseVersion and bumps the version', async () => {
      const res = await post(`/api/workspaces/${workspaceId}/records`, {
        recordType: 'investigation',
        recordId: 'inv-1',
        payload: { title: 'FPS drops', status: 'in-progress' },
        baseVersion: 1,
        mutationId: randomUUID(),
      })
      expect(res.statusCode).toBe(200)
      expect(res.json().record.version).toBe(2)
    })

    it('returns 409 version conflict with current state on stale baseVersion', async () => {
      const res = await post(`/api/workspaces/${workspaceId}/records`, {
        recordType: 'investigation',
        recordId: 'inv-1',
        payload: { title: 'stale write' },
        baseVersion: 1, // current is 2
        mutationId: randomUUID(),
      })
      expect(res.statusCode).toBe(409)
      const body = res.json()
      expect(body.error).toBe('version conflict')
      expect(body.current.version).toBe(2)
      expect(body.current.updatedAt).toBeTruthy()
    })

    it('is idempotent on mutationId retry (dedup:true, single row, no bump)', async () => {
      const mutationId = randomUUID()
      const first = await post(`/api/workspaces/${workspaceId}/records`, {
        recordType: 'agent_task',
        recordId: 'task-1',
        payload: { step: 'analyze' },
        baseVersion: 0,
        mutationId,
      })
      expect(first.statusCode).toBe(201)
      expect(first.json().record.version).toBe(1)

      const retry = await post(`/api/workspaces/${workspaceId}/records`, {
        recordType: 'agent_task',
        recordId: 'task-1',
        payload: { step: 'analyze' },
        baseVersion: 0,
        mutationId,
      })
      expect(retry.statusCode).toBe(200)
      const retryBody = retry.json()
      expect(retryBody.dedup).toBe(true)
      expect(retryBody.record.version).toBe(1)

      const listed = await app.inject({
        method: 'GET',
        url: `/api/workspaces/${workspaceId}/records?types=agent_task`,
        headers: auth(aliceToken),
      })
      const mine = listed.json().records.filter((r: { recordId: string }) => r.recordId === 'task-1')
      expect(mine).toHaveLength(1) // no duplicate row
      expect(mine[0].version).toBe(1) // version not double-bumped
    })

    it('deletes with version check, then dedups the delete retry', async () => {
      const create = await post(`/api/workspaces/${workspaceId}/records`, {
        recordType: 'review',
        recordId: 'rev-1',
        payload: { verdict: 'pending' },
        baseVersion: 0,
        mutationId: randomUUID(),
      })
      expect(create.statusCode).toBe(201)
      const version = create.json().record.version

      const stale = await app.inject({
        method: 'DELETE',
        url: `/api/workspaces/${workspaceId}/records/review/rev-1`,
        headers: auth(aliceToken),
        payload: { baseVersion: version - 1, mutationId: randomUUID() },
      })
      expect(stale.statusCode).toBe(409)

      const mutationId = randomUUID()
      const del = await app.inject({
        method: 'DELETE',
        url: `/api/workspaces/${workspaceId}/records/review/rev-1`,
        headers: auth(aliceToken),
        payload: { baseVersion: version, mutationId },
      })
      expect(del.statusCode).toBe(200)
      expect(del.json().deleted).toBe(true)

      const missing = await app.inject({
        method: 'DELETE',
        url: `/api/workspaces/${workspaceId}/records/review/rev-1`,
        headers: auth(aliceToken),
        payload: { baseVersion: version, mutationId: randomUUID() },
      })
      expect(missing.statusCode).toBe(404)

      const retry = await app.inject({
        method: 'DELETE',
        url: `/api/workspaces/${workspaceId}/records/review/rev-1`,
        headers: auth(aliceToken),
        payload: { baseVersion: version, mutationId },
      })
      expect(retry.statusCode).toBe(200)
      expect(retry.json()).toEqual({ deleted: true, dedup: true })
    })

    it('rejects unknown record types with 400', async () => {
      const res = await post(`/api/workspaces/${workspaceId}/records`, {
        recordType: 'space_station',
        recordId: 'x-1',
        payload: {},
        baseVersion: 0,
        mutationId: randomUUID(),
      })
      expect(res.statusCode).toBe(400)
    })
  })

  // ------------------------------------------------------------------
  // Event log

  describe('events', () => {
    it('replays ascending from sinceEventId', async () => {
      const all = await app.inject({
        method: 'GET',
        url: `/api/workspaces/${workspaceId}/events`,
        headers: auth(aliceToken),
      })
      expect(all.statusCode).toBe(200)
      const events = all.json().events as Array<{ eventId: number; kind: string }>
      expect(events.length).toBeGreaterThanOrEqual(5)
      const ids = events.map((e) => e.eventId)
      expect([...ids].sort((a, b) => a - b)).toEqual(ids)
      expect(events[0].kind).toBe('record.created')

      const mid = ids[Math.floor(ids.length / 2)]!
      const tail = await app.inject({
        method: 'GET',
        url: `/api/workspaces/${workspaceId}/events?sinceEventId=${mid}&limit=1000`,
        headers: auth(aliceToken),
      })
      const tailEvents = tail.json().events as Array<{ eventId: number }>
      expect(tailEvents.length).toBeGreaterThan(0)
      expect(tailEvents.length).toBeLessThan(events.length)
      for (const e of tailEvents) expect(e.eventId).toBeGreaterThan(mid)
    })

    it('honors the limit cap', async () => {
      const res = await app.inject({
        method: 'GET',
        url: `/api/workspaces/${workspaceId}/events?limit=1`,
        headers: auth(aliceToken),
      })
      expect(res.json().events).toHaveLength(1)
    })
  })

  // ------------------------------------------------------------------
  // Agent events

  describe('agent-events', () => {
    it('inserts the event, maps the notification kind and dedups on mutationId', async () => {
      const mutationId = randomUUID()
      const first = await post(
        `/api/workspaces/${workspaceId}/agent-events`,
        {
          kind: 'agent.completed',
          title: 'Analyzer finished',
          body: 'Investigation inv-1 analysis complete',
          taskId: 'task-9',
          mutationId,
        },
      )
      expect(first.statusCode).toBe(201)
      const eventId = first.json().eventId
      expect(typeof eventId).toBe('number')

      const retry = await post(
        `/api/workspaces/${workspaceId}/agent-events`,
        {
          kind: 'agent.completed',
          title: 'Analyzer finished',
          body: 'Investigation inv-1 analysis complete',
          taskId: 'task-9',
          mutationId,
        },
      )
      expect(retry.statusCode).toBe(200)
      expect(retry.json()).toEqual({ eventId, dedup: true })

      // exactly one broadcast notification for this mutation
      const notifications = await app.inject({
        method: 'GET',
        url: '/api/notifications',
        headers: auth(aliceToken),
      })
      const matching = notifications
        .json()
        .notifications.filter((n: { title: string; kind: string }) => n.title === 'Analyzer finished')
      expect(matching).toHaveLength(1)
      expect(matching[0].kind).toBe('agent_task_done')
    })

    it('maps analytics.alert to roblox_issue', async () => {
      const res = await post(`/api/workspaces/${workspaceId}/agent-events`, {
        kind: 'analytics.alert',
        title: 'Revenue dip',
        body: 'ARPDAU down 20% in 24h',
        mutationId: randomUUID(),
      })
      expect(res.statusCode).toBe(201)
      const notifications = await app.inject({
        method: 'GET',
        url: '/api/notifications',
        headers: auth(aliceToken),
      })
      const matching = notifications
        .json()
        .notifications.filter((n: { title: string }) => n.title === 'Revenue dip')
      expect(matching).toHaveLength(1)
      expect(matching[0].kind).toBe('roblox_issue')
    })
  })

  // ------------------------------------------------------------------
  // Patch artifacts

  describe('patches', () => {
    const diff = 'diff --git a/src/main.lua b/src/main.lua\n@@\n+print("hello")\n'
    const checksum = sha256Hex(diff)

    const upload = (overrides: Record<string, unknown> = {}) =>
      post(`/api/workspaces/${workspaceId}/patches`, {
        recordId: 'patch-1',
        repoIdentity: { remote: 'https://example.com/repo.git', name: 'thunder-game' },
        baseCommitSha: 'a'.repeat(40),
        manifest: [{ path: 'src/main.lua', additions: 1, deletions: 0 }],
        diff,
        checksum,
        mutationId: randomUUID(),
        ...overrides,
      })

    it('rejects a checksum mismatch with 400', async () => {
      const res = await upload({ checksum: 'b'.repeat(64) })
      expect(res.statusCode).toBe(400)
      expect(res.json().error).toBe('Checksum mismatch')
    })

    it('rejects a malformed base commit sha with 400', async () => {
      const res = await upload({ baseCommitSha: 'a'.repeat(39) })
      expect(res.statusCode).toBe(400)
    })

    it('uploads, lists (no diff) and roundtrips with a verified checksum', async () => {
      const mutationId = randomUUID()
      const res = await upload({ mutationId })
      expect(res.statusCode).toBe(201)
      const patch = res.json().patch
      expect(patch.checksum).toBe(checksum)
      expect(patch.sizeBytes).toBe(Buffer.byteLength(diff, 'utf8'))
      expect(patch.manifest).toEqual([{ path: 'src/main.lua', additions: 1, deletions: 0 }])
      expect(patch.diff).toBeUndefined()

      // idempotent retry on the same mutationId
      const retry = await upload({ mutationId })
      expect(retry.statusCode).toBe(200)
      expect(retry.json().dedup).toBe(true)
      expect(retry.json().patch.id).toBe(patch.id)

      const list = await app.inject({
        method: 'GET',
        url: `/api/workspaces/${workspaceId}/patches`,
        headers: auth(aliceToken),
      })
      expect(list.statusCode).toBe(200)
      const items = list.json().patches as Array<{ id: string; diff?: string }>
      expect(items.some((p) => p.id === patch.id)).toBe(true)
      for (const item of items) expect(item.diff).toBeUndefined()

      const detail = await app.inject({
        method: 'GET',
        url: `/api/workspaces/${workspaceId}/patches/${patch.id}`,
        headers: auth(aliceToken),
      })
      expect(detail.statusCode).toBe(200)
      const full = detail.json().patch
      expect(full.diff).toBe(diff)
      expect(sha256Hex(full.diff)).toBe(full.checksum) // checksum verified on read

      // a patch.ready event + patch_ready notification were emitted
      const events = await app.inject({
        method: 'GET',
        url: `/api/workspaces/${workspaceId}/events?limit=1000`,
        headers: auth(aliceToken),
      })
      expect(
        events.json().events.some(
          (e: { kind: string; payload?: { patchId?: string } }) =>
            e.kind === 'patch.ready' && e.payload?.patchId === patch.id,
        ),
      ).toBe(true)
    })
  })

  // ------------------------------------------------------------------
  // Workspace isolation

  describe('workspace isolation', () => {
    it('a non-member gets 403 on another workspace, even with a guessed uuid', async () => {
      // bob has his own workspace; he must not reach alice's
      const bobWorkspace = await post('/api/workspaces', { name: 'Bob World' }, bobToken)
      expect(bobWorkspace.statusCode).toBe(201)

      for (const url of [
        `/api/workspaces/${workspaceId}/records`,
        `/api/workspaces/${workspaceId}/events`,
        `/api/workspaces/${workspaceId}/patches`,
      ]) {
        const res = await app.inject({ method: 'GET', url, headers: auth(bobToken) })
        expect(res.statusCode).toBe(403)
      }

      const write = await post(
        `/api/workspaces/${workspaceId}/records`,
        {
          recordType: 'investigation',
          recordId: 'snooping',
          payload: {},
          baseVersion: 0,
          mutationId: randomUUID(),
        },
        bobToken,
      )
      expect(write.statusCode).toBe(403)

      const guessed = await app.inject({
        method: 'GET',
        url: `/api/workspaces/${randomUUID()}/records`,
        headers: auth(bobToken),
      })
      expect(guessed.statusCode).toBe(403)
    })
  })
})
