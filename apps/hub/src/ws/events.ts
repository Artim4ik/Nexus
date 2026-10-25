/**
 * Real-time workspace event fan-out over WebSocket (`GET /api/ws`).
 *
 * Runs on the main Fastify port (8787) — the Hocuspocus collab server owns
 * its own listener on 8788, so the two never conflict.
 *
 * Delivery model:
 *   - instant in-process push (`publishWorkspaceEvent` is called by the sync
 *     routes right after committing a `workspace_events` row), fanned out
 *     through a module-level Map<workspaceId, Set<WebSocket>>;
 *   - a light 750ms catch-up poll per connection as a safety net for the
 *     subscribe race and for writers in other processes.
 *
 * Protocol (JSON frames, server → client):
 *   {type:'hello', cursor}                     once after auth
 *   {type:'events', events:[...]}              live pushes, replay and polls
 *   {type:'error', error}                      followed by a close
 */
import type {} from '@fastify/websocket' // route shorthand `websocket: true` + WebSocket type
import { createVerifier } from 'fast-jwt'
import { and, asc, eq, gt, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import type { WebSocket } from '@fastify/websocket'
import { z } from 'zod'
import { type HubTokenPayload } from '../auth.js'
import { db } from '../db/index.js'
import { memberships, workspaceEvents } from '../db/schema.js'
import { env } from '../env.js'

/** Close codes: 4xxx = application-level (auth/scope), mirrored by a reason. */
const CLOSE_UNAUTHORIZED = 4001
const CLOSE_BAD_REQUEST = 4002
const CLOSE_FORBIDDEN = 4003

const CATCH_UP_INTERVAL_MS = 750
const HEARTBEAT_INTERVAL_MS = 30_000

// ---------------------------------------------------------------------------
// Auth (mirrors collab's verifyCollabToken, kept local: ws auth cannot go
// through the request/reply requireAuth preHandler)

const verifyJwt = createVerifier({
  key: env.JWT_SECRET,
  algorithms: ['HS256'],
})

/** Verify a hub JWT presented as a websocket bearer token. Throws if invalid. */
export function verifyWsToken(token: string): HubTokenPayload {
  const payload = verifyJwt(token) as Partial<HubTokenPayload> | null
  if (!payload || typeof payload.sub !== 'string' || typeof payload.name !== 'string') {
    throw new Error('Invalid token payload')
  }
  return { sub: payload.sub, name: payload.name }
}

// ---------------------------------------------------------------------------
// Event queries / serialization (shared with the sync REST routes)

export type WorkspaceEventRow = typeof workspaceEvents.$inferSelect

/** Events for a workspace strictly after `afterEventId`, ascending. */
export async function fetchEventsAfter(
  workspaceId: string,
  afterEventId: number,
  limit = 1000,
): Promise<WorkspaceEventRow[]> {
  return db
    .select()
    .from(workspaceEvents)
    .where(
      and(eq(workspaceEvents.workspaceId, workspaceId), gt(workspaceEvents.eventId, afterEventId)),
    )
    .orderBy(asc(workspaceEvents.eventId))
    .limit(limit)
}

/** Current max `eventId` for a workspace (0 when the log is empty). */
export async function maxWorkspaceEventId(workspaceId: string): Promise<number> {
  const [row] = await db
    .select({ max: sql<string | null>`max(${workspaceEvents.eventId})` })
    .from(workspaceEvents)
    .where(eq(workspaceEvents.workspaceId, workspaceId))
  return row?.max ? Number(row.max) : 0
}

/** Wire shape of one event (same as GET /api/workspaces/:id/events items). */
export function serializeWorkspaceEvent(row: WorkspaceEventRow): {
  eventId: number
  workspaceId: string
  kind: string
  payload?: Record<string, unknown>
  actorId?: string
  dedupKey?: string
  ts: string
} {
  return {
    eventId: row.eventId,
    workspaceId: row.workspaceId,
    kind: row.kind,
    payload: row.payload ?? undefined,
    actorId: row.actorId ?? undefined,
    dedupKey: row.dedupKey ?? undefined,
    ts: row.ts.toISOString(),
  }
}

// ---------------------------------------------------------------------------
// In-process fan-out

/** Live sockets per workspace (module-level, single hub process). */
const socketsByWorkspace = new Map<string, Set<WebSocket>>()

/** Highest eventId already delivered to each socket (dedupes push vs poll). */
const lastSentBySocket = new Map<WebSocket, number>()

/**
 * Push a freshly committed event to every live socket of the workspace.
 * Called by the sync routes after insert; never throws into the caller.
 */
export function publishWorkspaceEvent(workspaceId: string, row: WorkspaceEventRow): void {
  const set = socketsByWorkspace.get(workspaceId)
  if (!set || set.size === 0) return
  const message = JSON.stringify({ type: 'events', events: [serializeWorkspaceEvent(row)] })
  for (const socket of set) {
    if (socket.readyState !== socket.OPEN) continue
    if (row.eventId <= (lastSentBySocket.get(socket) ?? 0)) continue
    lastSentBySocket.set(socket, row.eventId)
    socket.send(message)
  }
}

// ---------------------------------------------------------------------------
// Route

const WsQuery = z.object({
  workspaceId: z.uuid(),
  sinceEventId: z.coerce.number().int().min(0).optional(),
  /** Fallback auth for clients that cannot set headers (Node WebSocket). */
  token: z.string().min(10).optional(),
})

/**
 * Register `GET /api/ws?workspaceId=&sinceEventId=` on the Fastify instance.
 * Must run after the @fastify/websocket plugin has been registered.
 */
export function registerEventsSocket(app: FastifyInstance): void {
  app.get('/api/ws', { websocket: true }, async (socket, request) => {
    const header = request.headers.authorization
    let token = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : ''
    if (!token) {
      const queryToken = (request.query as { token?: string } | undefined)?.token
      if (typeof queryToken === 'string') token = queryToken
    }
    let user: HubTokenPayload
    try {
      if (!token) throw new Error('missing bearer token')
      user = verifyWsToken(token)
    } catch {
      socket.close(CLOSE_UNAUTHORIZED, 'Unauthorized')
      return
    }

    const query = WsQuery.safeParse(request.query)
    if (!query.success) {
      socket.close(CLOSE_BAD_REQUEST, 'Invalid query parameters')
      return
    }
    const { workspaceId, sinceEventId } = query.data

    const [membership] = await db
      .select({ role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.workspaceId, workspaceId), eq(memberships.userId, user.sub)))
    if (!membership) {
      socket.close(CLOSE_FORBIDDEN, 'Not a member of this workspace')
      return
    }

    let set = socketsByWorkspace.get(workspaceId)
    if (!set) {
      set = new Set()
      socketsByWorkspace.set(workspaceId, set)
    }
    // Park the socket at +infinity until hello/replay are done so concurrent
    // publishWorkspaceEvent calls cannot deliver anything pre-hello.
    set.add(socket)
    lastSentBySocket.set(socket, Number.MAX_SAFE_INTEGER)

    const cursor = await maxWorkspaceEventId(workspaceId)
    socket.send(JSON.stringify({ type: 'hello', cursor }))

    // Without sinceEventId the client does a fresh GET /records; only newer
    // events are pushed. With it, everything missed is replayed below.
    lastSentBySocket.set(socket, sinceEventId ?? cursor)

    /** Send only rows newer than what this socket already received. */
    const sendEvents = (rows: WorkspaceEventRow[]): void => {
      if (socket.readyState !== socket.OPEN) return
      const last = lastSentBySocket.get(socket) ?? 0
      const fresh = rows.filter((row) => row.eventId > last)
      const lastRow = fresh.at(-1)
      if (!lastRow) return
      socket.send(JSON.stringify({ type: 'events', events: fresh.map(serializeWorkspaceEvent) }))
      lastSentBySocket.set(socket, lastRow.eventId)
    }

    // Reconnect replay: everything the client missed since its cursor.
    if (sinceEventId !== undefined) {
      try {
        sendEvents(await fetchEventsAfter(workspaceId, sinceEventId))
      } catch {
        socket.close(1011, 'Replay failed')
        return
      }
    }

    // Safety net for the subscribe race and out-of-process writers.
    const catchUp = setInterval(() => {
      void fetchEventsAfter(workspaceId, lastSentBySocket.get(socket) ?? 0)
        .then(sendEvents)
        .catch(() => {
          /* transient query failure — next tick retries */
        })
    }, CATCH_UP_INTERVAL_MS)

    // Heartbeat so dead connections are detected and cleaned up.
    const heartbeat = setInterval(() => {
      if (socket.readyState === socket.OPEN) socket.ping()
    }, HEARTBEAT_INTERVAL_MS)

    const cleanup = (): void => {
      clearInterval(catchUp)
      clearInterval(heartbeat)
      lastSentBySocket.delete(socket)
      const live = socketsByWorkspace.get(workspaceId)
      if (live) {
        live.delete(socket)
        if (live.size === 0) socketsByWorkspace.delete(workspaceId)
      }
    }
    socket.on('close', cleanup)
    socket.on('error', cleanup)
  })
}
