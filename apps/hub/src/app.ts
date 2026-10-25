/**
 * Fastify application factory for the NEXUS hub REST API.
 *
 * Every request body/query is validated with zod (safeParse) and failures
 * surface as 400 with issue details. Authentication is JWT-based
 * (`Authorization: Bearer <token>`); telemetry ingestion is keyed by the
 * workspace secret ingest key instead, since Roblox servers hold user tokens.
 */
import fastifyCors from '@fastify/cors'
import fastifyJwt from '@fastify/jwt'
import fastifyRateLimit from '@fastify/rate-limit'
import websocket from '@fastify/websocket'
import {
  computeFunnel,
  DEFAULT_FUNNELS,
  NotificationKind,
  TelemetryBatch,
  type MemberRole,
  type TelemetryEvent,
} from '@nexus/shared'
import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm'
import Fastify, { type FastifyError, type FastifyInstance, type FastifyRequest } from 'fastify'
import { z, ZodError } from 'zod'
import {
  generateIngestKey,
  generateInviteCode,
  hashPassword,
  requireAuth,
  requireWorkspaceRole,
  verifyPassword,
} from './auth.js'
import { db } from './db/index.js'
import {
  activity,
  comments,
  invitations,
  memberships,
  notifications,
  telemetryEvents,
  users,
  workspaces,
} from './db/schema.js'
import { env } from './env.js'
import { registerSyncRoutes } from './routes/sync.js'

// ---------------------------------------------------------------------------
// Validation helpers

/** Validate unknown input with a zod schema; throws ZodError (→ 400 handler). */
function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data)
  if (!result.success) throw result.error
  return result.data
}

const RegisterBody = z.object({
  email: z.email(),
  password: z.string().min(10, 'password must be at least 10 characters'),
  displayName: z.string().min(1).max(80),
})

const LoginBody = z.object({
  email: z.email(),
  password: z.string().min(1),
})

const CreateWorkspaceBody = z.object({
  name: z.string().min(1).max(80),
})

/** Invite roles exclude `owner` — owner must never be granted via a code. */
const CreateInvitationBody = z.object({
  role: z.enum(['editor', 'viewer']),
  uses: z.number().int().min(1).max(100).default(1),
  expiresInDays: z.number().int().min(1).max(90).default(7),
})

const PostActivityBody = z.object({
  kind: z.string().min(1).max(64),
  summary: z.string().min(1).max(280),
  payload: z.record(z.string(), z.unknown()).optional(),
})

const PostNotificationBody = z.object({
  kind: NotificationKind,
  title: z.string().min(1).max(120),
  body: z.string().min(1).max(1000),
  link: z.string().max(500).optional(),
})

const PostCommentBody = z.object({
  workspaceId: z.string().uuid(),
  targetId: z.string().min(1).max(120),
  targetType: z.enum(['document', 'task', 'investigation', 'patch']),
  body: z.string().min(1).max(4000),
})

const CommentsQuery = z.object({
  workspaceId: z.string().uuid(),
  targetId: z.string().min(1).max(120),
})

const PatchMemberBody = z.object({
  role: z.enum(['owner', 'editor', 'viewer']),
})

const FunnelQuery = z.object({
  funnelId: z.string().min(1).max(64).default('onboarding'),
})

const EventsQuery = z.object({
  name: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(50),
})

// ---------------------------------------------------------------------------
// Small shared queries / serializers

/** All workspace ids the user belongs to. */
async function userWorkspaceIds(userId: string): Promise<string[]> {
  const rows = await db
    .select({ workspaceId: memberships.workspaceId })
    .from(memberships)
    .where(eq(memberships.userId, userId))
  return rows.map((r) => r.workspaceId)
}

function issueToken(app: FastifyInstance, userId: string, displayName: string): string {
  return app.jwt.sign({ sub: userId, name: displayName })
}

// ---------------------------------------------------------------------------
// App factory

/** Build the hub Fastify instance (plugins, error handler, all routes). */
export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } })

  await app.register(fastifyCors, { origin: true })
  await app.register(fastifyJwt, { secret: env.JWT_SECRET })
  await app.register(fastifyRateLimit, {
    global: true,
    max: 200,
    timeWindow: '1 minute',
  })
  // WebSocket support (GET /api/ws) — must be registered before any
  // websocket routes; the sync routes register theirs further down.
  await app.register(websocket)

  app.setErrorHandler((error: FastifyError | Error, request, reply) => {
    if (error instanceof ZodError) {
      return reply
        .code(400)
        .send({ error: 'Validation failed', issues: error.issues })
    }
    const statusCode = (error as FastifyError).statusCode
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({ error: error.message })
    }
    // drizzle wraps driver errors in DrizzleQueryError — unwrap the `cause` chain
    let cursor: unknown = error
    let pgCode: string | undefined
    for (let depth = 0; depth < 4 && cursor; depth++) {
      const code = (cursor as { code?: string }).code
      if (code === '23505' || code === '22P02') {
        pgCode = code
        break
      }
      cursor = (cursor as { cause?: unknown }).cause
    }
    if (pgCode === '23505') {
      return reply.code(409).send({ error: 'Already exists' })
    }
    if (pgCode === '22P02') {
      return reply.code(400).send({ error: 'Invalid identifier format' })
    }
    request.log.error(error)
    return reply.code(500).send({ error: 'Internal Server Error' })
  })

  // -------------------------------------------------------------------------
  // Health

  app.get('/health', async () => ({ ok: true }))

  // -------------------------------------------------------------------------
  // Auth

  const authRateLimit = { rateLimit: { max: 10, timeWindow: '1 minute' } }

  app.post('/api/auth/register', { config: authRateLimit }, async (request, reply) => {
    const body = parse(RegisterBody, request.body)
    const email = body.email.trim().toLowerCase()
    const [user] = await db
      .insert(users)
      .values({
        email,
        passwordHash: await hashPassword(body.password),
        displayName: body.displayName.trim(),
      })
      .returning({ id: users.id, email: users.email, displayName: users.displayName })
    if (!user) throw new Error('user insert returned no row')
    return reply
      .code(201)
      .send({ token: issueToken(app, user.id, user.displayName), user })
  })

  app.post('/api/auth/login', { config: authRateLimit }, async (request, reply) => {
    const body = parse(LoginBody, request.body)
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.email, body.email.trim().toLowerCase()))
    if (!user || !(await verifyPassword(body.password, user.passwordHash))) {
      return reply.code(401).send({ error: 'Invalid email or password' })
    }
    return {
      token: issueToken(app, user.id, user.displayName),
      user: { id: user.id, email: user.email, displayName: user.displayName },
    }
  })

  app.get('/api/auth/me', { preHandler: [requireAuth] }, async (request, reply) => {
    const userId = request.user.sub
    const [user] = await db
      .select({ id: users.id, email: users.email, displayName: users.displayName })
      .from(users)
      .where(eq(users.id, userId))
    if (!user) return reply.code(401).send({ error: 'User no longer exists' })
    const rows = await db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        createdAt: workspaces.createdAt,
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
      .where(eq(memberships.userId, userId))
    const ids = rows.map((r) => r.id)
    const counts = new Map<string, number>()
    if (ids.length > 0) {
      const countRows = await db
        .select({ workspaceId: memberships.workspaceId, count: sql<number>`count(*)::int` })
        .from(memberships)
        .where(inArray(memberships.workspaceId, ids))
        .groupBy(memberships.workspaceId)
      for (const row of countRows) counts.set(row.workspaceId, row.count)
    }
    return {
      user,
      workspaces: rows.map((r) => ({
        id: r.id,
        name: r.name,
        createdAt: r.createdAt.toISOString(),
        memberCount: counts.get(r.id) ?? 0,
        role: r.role,
      })),
    }
  })

  // -------------------------------------------------------------------------
  // Workspaces

  app.post('/api/workspaces', { preHandler: [requireAuth] }, async (request, reply) => {
    const body = parse(CreateWorkspaceBody, request.body)
    const ingestKey = generateIngestKey()
    const workspace = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(workspaces)
        .values({ name: body.name.trim(), ingestKey })
        .returning()
      if (!created) throw new Error('workspace insert returned no row')
      await tx
        .insert(memberships)
        .values({ workspaceId: created.id, userId: request.user.sub, role: 'owner' })
      return created
    })
    return reply.code(201).send({
      workspace: {
        id: workspace.id,
        name: workspace.name,
        createdAt: workspace.createdAt.toISOString(),
        ingestKey: workspace.ingestKey,
      },
    })
  })

  app.get('/api/workspaces', { preHandler: [requireAuth] }, async (request) => {
    const rows = await db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        createdAt: workspaces.createdAt,
        role: memberships.role,
      })
      .from(memberships)
      .innerJoin(workspaces, eq(workspaces.id, memberships.workspaceId))
      .where(eq(memberships.userId, request.user.sub))
    return {
      workspaces: rows.map((r) => ({
        id: r.id,
        name: r.name,
        createdAt: r.createdAt.toISOString(),
        role: r.role,
      })),
    }
  })

  app.get<{ Params: { id: string } }>(
    '/api/workspaces/:id',
    { preHandler: [requireAuth, requireWorkspaceRole('viewer')] },
    async (request) => {
      const { id } = request.params
      const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, id))
      if (!workspace) throw new Error('workspace disappeared mid-request')
      const memberRows = await db
        .select({
          userId: users.id,
          displayName: users.displayName,
          role: memberships.role,
          joinedAt: memberships.joinedAt,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.workspaceId, id))
      return {
        id: workspace.id,
        name: workspace.name,
        createdAt: workspace.createdAt.toISOString(),
        members: memberRows.map((m) => ({
          userId: m.userId,
          displayName: m.displayName,
          role: m.role,
          joinedAt: m.joinedAt.toISOString(),
        })),
      }
    },
  )

  // -------------------------------------------------------------------------
  // Invitations

  app.post<{ Params: { id: string } }>(
    '/api/workspaces/:id/invitations',
    { preHandler: [requireAuth, requireWorkspaceRole('owner')] },
    async (request, reply) => {
      const body = parse(CreateInvitationBody, request.body)
      const expiresAt = new Date(Date.now() + body.expiresInDays * 86_400_000)
      const [invitation] = await db
        .insert(invitations)
        .values({
          workspaceId: request.params.id,
          code: generateInviteCode(),
          role: body.role,
          createdBy: request.user.sub,
          expiresAt,
          usesLeft: body.uses,
        })
        .returning()
      if (!invitation) throw new Error('invitation insert returned no row')
      return reply.code(201).send({
        invitation: {
          id: invitation.id,
          code: invitation.code,
          workspaceId: invitation.workspaceId,
          role: invitation.role,
          createdBy: invitation.createdBy,
          expiresAt: invitation.expiresAt.toISOString(),
          usesLeft: invitation.usesLeft,
        },
      })
    },
  )

  app.get<{ Params: { id: string } }>(
    '/api/workspaces/:id/invitations',
    { preHandler: [requireAuth, requireWorkspaceRole('owner')] },
    async (request) => {
      const rows = await db
        .select()
        .from(invitations)
        .where(
          and(
            eq(invitations.workspaceId, request.params.id),
            gt(invitations.usesLeft, 0),
            gt(invitations.expiresAt, new Date()),
          ),
        )
        .orderBy(desc(invitations.id))
      return {
        invitations: rows.map((inv) => ({
          id: inv.id,
          code: inv.code,
          workspaceId: inv.workspaceId,
          role: inv.role,
          createdBy: inv.createdBy,
          expiresAt: inv.expiresAt.toISOString(),
          usesLeft: inv.usesLeft,
        })),
      }
    },
  )

  app.post<{ Params: { code: string } }>(
    '/api/invitations/:code/accept',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const { code } = request.params
      const outcome = await db.transaction(async (tx) => {
        const [invitation] = await tx
          .select()
          .from(invitations)
          .where(eq(invitations.code, code))
          .for('update')
        if (!invitation) {
          return { status: 404 as const, message: 'Invitation not found' }
        }
        if (invitation.usesLeft <= 0 || invitation.expiresAt.getTime() <= Date.now()) {
          return { status: 410 as const, message: 'Invitation expired or exhausted' }
        }
        await tx
          .update(invitations)
          .set({ usesLeft: invitation.usesLeft - 1 })
          .where(and(eq(invitations.id, invitation.id), gt(invitations.usesLeft, 0)))
        await tx
          .insert(memberships)
          .values({
            workspaceId: invitation.workspaceId,
            userId: request.user.sub,
            role: invitation.role,
          })
        await tx.insert(activity).values({
          workspaceId: invitation.workspaceId,
          actorId: request.user.sub,
          kind: 'member.joined',
          summary: `${request.user.name} joined the workspace`,
          payload: { role: invitation.role, via: 'invitation' },
        })
        return {
          status: 200 as const,
          workspaceId: invitation.workspaceId,
          role: invitation.role,
        }
      })
      if (outcome.status !== 200) {
        return reply.code(outcome.status).send({ error: outcome.message })
      }
      return reply
        .code(200)
        .send({ workspaceId: outcome.workspaceId, role: outcome.role })
    },
  )

  // -------------------------------------------------------------------------
  // Members

  app.patch<{ Params: { id: string; userId: string } }>(
    '/api/workspaces/:id/members/:userId',
    { preHandler: [requireAuth, requireWorkspaceRole('owner')] },
    async (request, reply) => {
      const { id, userId } = request.params
      const body = parse(PatchMemberBody, request.body)
      if (userId === request.user.sub) {
        return reply.code(400).send({ error: 'Owners cannot change their own role' })
      }
      const [updated] = await db
        .update(memberships)
        .set({ role: body.role as MemberRole })
        .where(and(eq(memberships.workspaceId, id), eq(memberships.userId, userId)))
        .returning()
      if (!updated) return reply.code(404).send({ error: 'Member not found' })
      return {
        member: {
          userId,
          role: updated.role,
          joinedAt: updated.joinedAt.toISOString(),
        },
      }
    },
  )

  // -------------------------------------------------------------------------
  // Activity

  app.post<{ Params: { id: string } }>(
    '/api/workspaces/:id/activity',
    { preHandler: [requireAuth, requireWorkspaceRole('viewer')] },
    async (request, reply) => {
      const body = parse(PostActivityBody, request.body)
      const [row] = await db
        .insert(activity)
        .values({
          workspaceId: request.params.id,
          actorId: request.user.sub,
          kind: body.kind,
          summary: body.summary,
          payload: body.payload ?? {},
        })
        .returning()
      if (!row) throw new Error('activity insert returned no row')
      return reply.code(201).send({
        activity: {
          id: row.id,
          workspaceId: row.workspaceId,
          actorId: row.actorId,
          actorName: request.user.name,
          kind: row.kind,
          summary: row.summary,
          payload: row.payload ?? undefined,
          ts: row.ts.toISOString(),
        },
      })
    },
  )

  app.get<{ Params: { id: string } }>(
    '/api/workspaces/:id/activity',
    { preHandler: [requireAuth, requireWorkspaceRole('viewer')] },
    async (request) => {
      const rows = await db
        .select({ item: activity, actorName: users.displayName })
        .from(activity)
        .leftJoin(users, eq(users.id, activity.actorId))
        .where(eq(activity.workspaceId, request.params.id))
        .orderBy(desc(activity.ts), desc(activity.id))
        .limit(100)
      return {
        activity: rows.map(({ item, actorName }) => ({
          id: item.id,
          workspaceId: item.workspaceId,
          actorId: item.actorId,
          actorName: actorName ?? 'unknown',
          kind: item.kind,
          summary: item.summary,
          payload: item.payload ?? undefined,
          ts: item.ts.toISOString(),
        })),
      }
    },
  )

  // -------------------------------------------------------------------------
  // Notifications

  app.post<{ Params: { id: string } }>(
    '/api/workspaces/:id/notifications',
    { preHandler: [requireAuth, requireWorkspaceRole('viewer')] },
    async (request, reply) => {
      const body = parse(PostNotificationBody, request.body)
      const [row] = await db
        .insert(notifications)
        .values({
          workspaceId: request.params.id,
          userId: null, // broadcast
          kind: body.kind,
          title: body.title,
          body: body.body,
          link: body.link ?? null,
        })
        .returning()
      if (!row) throw new Error('notification insert returned no row')
      return reply.code(201).send({ notification: serializeNotification(row) })
    },
  )

  app.get('/api/notifications', { preHandler: [requireAuth] }, async (request) => {
    const ids = await userWorkspaceIds(request.user.sub)
    if (ids.length === 0) return { notifications: [] }
    const rows = await db
      .select()
      .from(notifications)
      .where(inArray(notifications.workspaceId, ids))
      .orderBy(desc(notifications.ts), desc(notifications.id))
      .limit(100)
    return { notifications: rows.map(serializeNotification) }
  })

  app.post<{ Params: { id: string } }>(
    '/api/notifications/:id/read',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const ids = await userWorkspaceIds(request.user.sub)
      if (ids.length === 0) return reply.code(404).send({ error: 'Notification not found' })
      const [row] = await db
        .update(notifications)
        .set({ read: true })
        .where(
          and(
            eq(notifications.id, request.params.id),
            inArray(notifications.workspaceId, ids),
            or(isNull(notifications.userId), eq(notifications.userId, request.user.sub)),
          ),
        )
        .returning()
      if (!row) return reply.code(404).send({ error: 'Notification not found' })
      return { notification: serializeNotification(row) }
    },
  )

  // -------------------------------------------------------------------------
  // Comments

  app.post(
    '/api/comments',
    { preHandler: [requireAuth, requireWorkspaceRole('viewer', { source: 'body' })] },
    async (request, reply) => {
      const body = parse(PostCommentBody, request.body)
      const [author] = await db
        .select({ displayName: users.displayName })
        .from(users)
        .where(eq(users.id, request.user.sub))
      const [row] = await db
        .insert(comments)
        .values({
          workspaceId: body.workspaceId,
          targetId: body.targetId,
          targetType: body.targetType,
          authorId: request.user.sub,
          authorName: author?.displayName ?? request.user.name,
          body: body.body,
        })
        .returning()
      if (!row) throw new Error('comment insert returned no row')
      return reply.code(201).send({ comment: serializeComment(row) })
    },
  )

  app.get('/api/comments', { preHandler: [requireAuth] }, async (request, reply) => {
    const query = parse(CommentsQuery, request.query)
    const [membership] = await db
      .select({ role: memberships.role })
      .from(memberships)
      .where(
        and(eq(memberships.workspaceId, query.workspaceId), eq(memberships.userId, request.user.sub)),
      )
    if (!membership) return reply.code(403).send({ error: 'Not a member of this workspace' })
    const rows = await db
      .select()
      .from(comments)
      .where(and(eq(comments.workspaceId, query.workspaceId), eq(comments.targetId, query.targetId)))
      .orderBy(asc(comments.createdAt))
      .limit(500)
    return { comments: rows.map(serializeComment) }
  })

  // -------------------------------------------------------------------------
  // Telemetry (ingest-key authenticated, for Roblox game servers)

  app.post(
    '/api/telemetry/batch',
    {
      config: {
        rateLimit: {
          max: env.INGEST_RATE_LIMIT_MAX,
          timeWindow: '1 minute',
          keyGenerator: (request: FastifyRequest) =>
            String(request.headers['x-nexus-ingest-key'] ?? request.ip),
        },
      },
    },
    async (request, reply) => {
      const key = request.headers['x-nexus-ingest-key']
      if (typeof key !== 'string' || key.length === 0) {
        return reply.code(401).send({ error: 'Missing ingest key' })
      }
      const [workspace] = await db
        .select({ id: workspaces.id })
        .from(workspaces)
        .where(eq(workspaces.ingestKey, key))
      if (!workspace) return reply.code(401).send({ error: 'Unknown ingest key' })
      const parsed = TelemetryBatch.safeParse(request.body)
      if (!parsed.success) {
        const detail = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
          .join('; ')
        return reply.code(400).send({ error: 'Invalid telemetry batch', detail })
      }
      const batch = parsed.data
      await db.insert(telemetryEvents).values(
        batch.events.map((event) => ({
          workspaceId: workspace.id,
          gameId: batch.gameId,
          playerId: event.playerId,
          sessionId: event.sessionId,
          name: event.name,
          seq: event.seq,
          ts: event.ts,
          data: event.data ?? {},
        })),
      )
      return reply.code(200).send({ accepted: batch.events.length, rejected: 0 })
    },
  )

  app.get<{ Params: { id: string } }>(
    '/api/workspaces/:id/telemetry/funnel',
    { preHandler: [requireAuth, requireWorkspaceRole('viewer')] },
    async (request, reply) => {
      const { funnelId } = parse(FunnelQuery, request.query)
      const funnel = DEFAULT_FUNNELS.find((f) => f.id === funnelId)
      if (!funnel) return reply.code(404).send({ error: `Unknown funnel: ${funnelId}` })
      const rows = await db
        .select({
          name: telemetryEvents.name,
          seq: telemetryEvents.seq,
          ts: telemetryEvents.ts,
          playerId: telemetryEvents.playerId,
          sessionId: telemetryEvents.sessionId,
          data: telemetryEvents.data,
        })
        .from(telemetryEvents)
        .where(eq(telemetryEvents.workspaceId, request.params.id))
        .orderBy(desc(telemetryEvents.id))
        .limit(50_000)
      const sessions = new Map<string, TelemetryEvent[]>()
      for (const row of rows.reverse()) {
        const event: TelemetryEvent = {
          seq: row.seq,
          name: row.name,
          ts: Number(row.ts),
          playerId: row.playerId,
          sessionId: row.sessionId,
          data: row.data ?? {},
        }
        const bucket = sessions.get(row.sessionId)
        if (bucket) bucket.push(event)
        else sessions.set(row.sessionId, [event])
      }
      return computeFunnel(funnel.id, funnel.steps, [...sessions.values()])
    },
  )

  app.get<{ Params: { id: string } }>(
    '/api/workspaces/:id/telemetry/events',
    { preHandler: [requireAuth, requireWorkspaceRole('viewer')] },
    async (request) => {
      const query = parse(EventsQuery, request.query)
      const rows = await db
        .select()
        .from(telemetryEvents)
        .where(
          query.name
            ? and(
                eq(telemetryEvents.workspaceId, request.params.id),
                eq(telemetryEvents.name, query.name),
              )
            : eq(telemetryEvents.workspaceId, request.params.id),
        )
        .orderBy(desc(telemetryEvents.id))
        .limit(query.limit)
      return {
        events: rows.map((row) => ({
          id: row.id,
          workspaceId: row.workspaceId,
          gameId: row.gameId,
          playerId: row.playerId,
          sessionId: row.sessionId,
          name: row.name,
          seq: row.seq,
          ts: Number(row.ts),
          data: row.data,
          receivedAt: row.receivedAt.toISOString(),
        })),
      }
    },
  )

  // -------------------------------------------------------------------------
  // Ingest key rotation

  app.post<{ Params: { id: string } }>(
    '/api/workspaces/:id/regenerate-ingest-key',
    { preHandler: [requireAuth, requireWorkspaceRole('owner')] },
    async (request, reply) => {
      const ingestKey = generateIngestKey()
      await db
        .update(workspaces)
        .set({ ingestKey })
        .where(eq(workspaces.id, request.params.id))
      return reply.code(200).send({ ingestKey })
    },
  )

  // -------------------------------------------------------------------------
  // Multiplayer sync backbone (shared records, event log, agent events,
  // patch artifacts + the /api/ws realtime fan-out)

  registerSyncRoutes(app)

  await app.ready()
  return app
}

// ---------------------------------------------------------------------------
// Row serializers

type NotificationRow = typeof notifications.$inferSelect

function serializeNotification(row: NotificationRow): {
  id: string
  workspaceId: string
  userId: string | null
  kind: string
  title: string
  body: string
  link?: string
  ts: string
  read: boolean
} {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    kind: row.kind,
    title: row.title,
    body: row.body,
    link: row.link ?? undefined,
    ts: row.ts.toISOString(),
    read: row.read,
  }
}

type CommentRow = typeof comments.$inferSelect

function serializeComment(row: CommentRow): {
  id: string
  workspaceId: string
  targetId: string
  targetType: string
  authorId: string
  authorName: string
  body: string
  createdAt: string
} {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    targetId: row.targetId,
    targetType: row.targetType,
    authorId: row.authorId,
    authorName: row.authorName,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
  }
}
