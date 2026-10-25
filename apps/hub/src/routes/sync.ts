/**
 * Multiplayer sync backbone: replicated shared records with optimistic
 * concurrency, an append-only workspace event log (reconnect replay +
 * realtime fan-out), agent→human events with broadcast notifications, and
 * checksum-verified patch artifacts.
 *
 * Everything is workspace-scoped via requireAuth + requireWorkspaceRole on
 * the `:id` param; every body/query is zod-validated (ZodError → 400).
 */
import { createHash } from 'node:crypto'
import type { NotificationKind } from '@nexus/shared'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { z, ZodError } from 'zod'
import { requireAuth, requireWorkspaceRole } from '../auth.js'
import { db } from '../db/index.js'
import {
  notifications,
  patchArtifacts,
  SHARED_RECORD_TYPES,
  sharedRecords,
  workspaceEvents,
  type PatchManifestEntry,
  type RepoIdentity,
} from '../db/schema.js'
import {
  fetchEventsAfter,
  maxWorkspaceEventId,
  publishWorkspaceEvent,
  registerEventsSocket,
  serializeWorkspaceEvent,
  type WorkspaceEventRow,
} from '../ws/events.js'

/** Transaction handle type of the hub's Drizzle instance. */
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0]

type SharedRecordRow = typeof sharedRecords.$inferSelect
type PatchArtifactRow = typeof patchArtifacts.$inferSelect

/** Validate unknown input with a zod schema; throws ZodError (→ 400 handler). */
function parse<S extends z.ZodType>(schema: S, data: unknown): z.output<S> {
  const result = schema.safeParse(data)
  if (!result.success) throw result.error
  return result.data
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for unit tests — no database required)

/** sha256 of a utf-8 string, lowercase hex. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** True when `checksum` is the sha256 hex of `diff` (utf-8). */
export function verifyPatchChecksum(diff: string, checksum: string): boolean {
  return sha256Hex(diff) === checksum.trim().toLowerCase()
}

/** Git commit SHAs we accept as a patch base (40–64 lowercase hex chars). */
export function isValidBaseCommitSha(sha: string): boolean {
  return /^[0-9a-f]{40,64}$/.test(sha)
}

/** Key fragments that mark a property as secret, after normalization. */
const SECRET_KEY_PATTERN = /password|token|secret|apikey|authorization/

function isSecretKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key.toLowerCase().replace(/[_\-\s]/g, ''))
}

/**
 * Recursively strip keys that look like credentials (password, token,
 * secret, apiKey, authorization — any casing, `_`/`-` variants) from a
 * JSON-compatible value. Pure: returns a new structure, input untouched.
 */
export function stripSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSecrets)
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (isSecretKey(key)) continue
      out[key] = stripSecrets(val)
    }
    return out
  }
  return value
}

/** Alias of {@link stripSecrets} used on request-body-derived payloads. */
export const sanitizeBody = stripSecrets

/** Event kinds agents may publish through /agent-events. */
export const AGENT_EVENT_KINDS = [
  'agent.completed',
  'agent.failed',
  'patch.ready',
  'review.requested',
  'investigation.updated',
  'analytics.alert',
] as const

export type AgentEventKind = (typeof AGENT_EVENT_KINDS)[number]

/** agent event kind → broadcast notification kind (shared NotificationKind). */
export const AGENT_EVENT_NOTIFICATION_KIND: Record<AgentEventKind, NotificationKind> = {
  'agent.completed': 'agent_task_done',
  'agent.failed': 'agent_task_done',
  'patch.ready': 'patch_ready',
  'review.requested': 'patch_ready',
  'investigation.updated': 'investigation_updated',
  'analytics.alert': 'roblox_issue',
}

// ---------------------------------------------------------------------------
// Validation schemas

const RecordTypeSchema = z.enum(SHARED_RECORD_TYPES)

const MAX_PAYLOAD_BYTES = 256 * 1024

const PostRecordBody = z.object({
  recordType: RecordTypeSchema,
  recordId: z.string().min(2).max(100),
  /** Client-side project key — never an absolute filesystem path. */
  projectId: z.string().min(1).max(200).nullish(),
  payload: z
    .record(z.string(), z.unknown())
    .refine((value) => JSON.stringify(value).length <= MAX_PAYLOAD_BYTES, {
      message: 'payload exceeds the 256KB limit',
    }),
  /** 0 = create; otherwise must match the current version (optimistic lock). */
  baseVersion: z.number().int().min(0),
  mutationId: z.uuid(),
})

const DeleteRecordBody = z.object({
  baseVersion: z.number().int().min(0),
  mutationId: z.uuid(),
})

const RecordsQuery = z.object({
  /** Comma-separated record types, e.g. `types=investigation,patch`. */
  types: z.string().optional(),
})

const EventsListQuery = z.object({
  sinceEventId: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(200),
})

const AgentEventBody = z.object({
  kind: z.enum(AGENT_EVENT_KINDS),
  title: z.string().min(1).max(120),
  body: z.string().min(1).max(2000),
  link: z.string().max(500).optional(),
  taskId: z.string().max(120).optional(),
  mutationId: z.uuid(),
})

const UploadPatchBody = z.object({
  recordId: z.string().min(1).max(100),
  repoIdentity: z.object({
    remote: z.string().min(1).max(500).optional(),
    name: z.string().min(1).max(200),
  }),
  baseCommitSha: z.string().refine(isValidBaseCommitSha, {
    message: 'baseCommitSha must be 40-64 lowercase hex characters',
  }),
  manifest: z
    .array(
      z.object({
        path: z.string().min(1).max(500),
        additions: z.number().int().min(0),
        deletions: z.number().int().min(0),
      }),
    )
    .min(1)
    .max(500),
  diff: z.string().min(1).max(2_000_000),
  checksum: z.string().refine((value) => /^[0-9a-f]{64}$/.test(value), {
    message: 'checksum must be a 64-char lowercase sha256 hex string',
  }),
  mutationId: z.uuid(),
})

const PatchParams = z.object({ patchId: z.uuid() })

const DeleteRecordParams = z.object({ recordType: RecordTypeSchema, recordId: z.string().min(2).max(100) })

// ---------------------------------------------------------------------------
// Serializers

function serializeRecord(row: SharedRecordRow): {
  id: string
  recordType: string
  recordId: string
  projectId?: string
  version: number
  payload: Record<string, unknown>
  updatedAt: string
  updatedBy?: string
} {
  return {
    id: row.id,
    recordType: row.recordType,
    recordId: row.recordId,
    projectId: row.projectId ?? undefined,
    version: row.version,
    payload: row.payload,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedBy ?? undefined,
  }
}

/** Minimal record reconstructed from a dedup event when the row is gone. */
function recordStubFromEvent(event: WorkspaceEventRow): {
  recordType: string
  recordId: string
  projectId?: string
  version: number
  deleted: true
} {
  const payload = event.payload ?? {}
  const projectId = typeof payload.projectId === 'string' ? payload.projectId : undefined
  return {
    recordType: typeof payload.recordType === 'string' ? payload.recordType : '',
    recordId: typeof payload.recordId === 'string' ? payload.recordId : '',
    projectId,
    version: typeof payload.version === 'number' ? payload.version : 0,
    deleted: true,
  }
}

function serializePatchMeta(row: {
  id: string
  recordId: string
  repoIdentity: RepoIdentity
  baseCommitSha: string
  manifest: PatchManifestEntry[]
  checksum: string
  sizeBytes: number
  uploadedBy: string | null
  createdAt: Date
}): {
  id: string
  recordId: string
  repoIdentity: RepoIdentity
  baseCommitSha: string
  manifest: PatchManifestEntry[]
  checksum: string
  sizeBytes: number
  uploadedBy?: string
  createdAt: string
} {
  return {
    id: row.id,
    recordId: row.recordId,
    repoIdentity: row.repoIdentity,
    baseCommitSha: row.baseCommitSha,
    manifest: row.manifest,
    checksum: row.checksum,
    sizeBytes: row.sizeBytes,
    uploadedBy: row.uploadedBy ?? undefined,
    createdAt: row.createdAt.toISOString(),
  }
}

// ---------------------------------------------------------------------------
// Small shared helpers

/** Find an already-processed event by its dedup key within a workspace. */
async function findDedupEvent(
  tx: Tx | typeof db,
  workspaceId: string,
  mutationId: string,
): Promise<WorkspaceEventRow | undefined> {
  const [row] = await tx
    .select()
    .from(workspaceEvents)
    .where(
      and(eq(workspaceEvents.workspaceId, workspaceId), eq(workspaceEvents.dedupKey, mutationId)),
    )
  return row
}

/** Insert a workspace-broadcast notification (userId null = everyone). */
async function insertBroadcastNotification(
  tx: Tx,
  params: { workspaceId: string; kind: NotificationKind; title: string; body: string; link?: string },
): Promise<void> {
  await tx.insert(notifications).values({
    workspaceId: params.workspaceId,
    userId: null,
    kind: params.kind,
    title: params.title,
    body: params.body,
    link: params.link ?? null,
  })
}

// ---------------------------------------------------------------------------
// Route registration

/** Register all multiplayer-sync routes (REST + /api/ws) on the app. */
export function registerSyncRoutes(app: FastifyInstance): void {
  // Records are replicated state: every member's client writes them, so the
  // sync routes use the viewer (member) level; only patch uploads need editor.
  const viewer = [requireAuth, requireWorkspaceRole('viewer')]
  const editor = [requireAuth, requireWorkspaceRole('editor')]

  // -------------------------------------------------------------------------
  // Shared records (replicated state with optimistic concurrency)

  app.get<{ Params: { id: string } }>(
    '/api/workspaces/:id/records',
    { preHandler: viewer },
    async (request) => {
      const { id } = request.params
      const raw = parse(RecordsQuery, request.query)
      const types = raw.types
        ? parse(z.array(RecordTypeSchema), raw.types.split(',').map((t) => t.trim()))
        : undefined
      const rows = await db
        .select()
        .from(sharedRecords)
        .where(
          types && types.length > 0
            ? and(
                eq(sharedRecords.workspaceId, id),
                inArray(sharedRecords.recordType, [...types]),
              )
            : eq(sharedRecords.workspaceId, id),
        )
        .orderBy(asc(sharedRecords.updatedAt))
      return { records: rows.map(serializeRecord), cursor: await maxWorkspaceEventId(id) }
    },
  )

  app.post<{ Params: { id: string } }>(
    '/api/workspaces/:id/records',
    { preHandler: viewer },
    async (request, reply) => {
      const { id } = request.params
      const body = parse(PostRecordBody, request.body)

      const outcome = await db.transaction(async (tx) => {
        // Lock the row first so concurrent retries serialize behind the
        // winner and then see its dedup event instead of a bogus conflict.
        const [existing] = await tx
          .select()
          .from(sharedRecords)
          .where(
            and(
              eq(sharedRecords.workspaceId, id),
              eq(sharedRecords.recordType, body.recordType),
              eq(sharedRecords.recordId, body.recordId),
            ),
          )
          .for('update')

        const dupe = await findDedupEvent(tx, id, body.mutationId)
        if (dupe) return { status: 'dedup' as const, event: dupe }

        if (body.baseVersion === 0 && existing) {
          return { status: 'conflict' as const, code: 'already exists' as const, current: existing }
        }
        if (existing && body.baseVersion !== existing.version) {
          return { status: 'conflict' as const, code: 'version conflict' as const, current: existing }
        }
        if (!existing && body.baseVersion !== 0) {
          // The record the client based its edit on is gone (deleted).
          return { status: 'conflict' as const, code: 'version conflict' as const, current: null }
        }

        const version = (existing?.version ?? 0) + 1
        const [row] = existing
          ? await tx
              .update(sharedRecords)
              .set({
                projectId: body.projectId ?? null,
                version,
                payload: body.payload,
                updatedBy: request.user.sub,
                mutationId: body.mutationId,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(sharedRecords.workspaceId, id),
                  eq(sharedRecords.recordType, body.recordType),
                  eq(sharedRecords.recordId, body.recordId),
                ),
              )
              .returning()
          : await tx
              .insert(sharedRecords)
              .values({
                workspaceId: id,
                recordType: body.recordType,
                recordId: body.recordId,
                projectId: body.projectId ?? null,
                version,
                payload: body.payload,
                updatedBy: request.user.sub,
                mutationId: body.mutationId,
              })
              .returning()
        if (!row) throw new Error('shared record write returned no row')

        const [event] = await tx
          .insert(workspaceEvents)
          .values({
            workspaceId: id,
            kind: existing ? 'record.updated' : 'record.created',
            payload: {
              recordType: body.recordType,
              recordId: body.recordId,
              version,
              projectId: body.projectId ?? null,
            },
            actorId: request.user.sub,
            dedupKey: body.mutationId,
          })
          .returning()
        if (!event) throw new Error('workspace event insert returned no row')
        return { status: 'ok' as const, record: row, event, created: !existing }
      })

      if (outcome.status === 'dedup') {
        // Retry of an already-applied mutation: report the stored result.
        const [current] = await db
          .select()
          .from(sharedRecords)
          .where(
            and(
              eq(sharedRecords.workspaceId, id),
              eq(sharedRecords.recordType, body.recordType),
              eq(sharedRecords.recordId, body.recordId),
            ),
          )
        return reply.code(200).send({
          record: current ? serializeRecord(current) : recordStubFromEvent(outcome.event),
          dedup: true,
        })
      }
      if (outcome.status === 'conflict' && outcome.code === 'already exists') {
        const row = outcome.current
        return reply.code(409).send({
          error: 'already exists',
          current: { version: row.version, payload: row.payload },
        })
      }
      if (outcome.status === 'conflict') {
        const row = outcome.current
        return reply.code(409).send({
          error: 'version conflict',
          current: row
            ? {
                version: row.version,
                updatedAt: row.updatedAt.toISOString(),
                updatedBy: row.updatedBy ?? null,
              }
            : null,
        })
      }

      publishWorkspaceEvent(id, outcome.event)
      return reply.code(outcome.created ? 201 : 200).send({ record: serializeRecord(outcome.record) })
    },
  )

  app.delete<{ Params: { id: string; recordType: string; recordId: string } }>(
    '/api/workspaces/:id/records/:recordType/:recordId',
    { preHandler: viewer },
    async (request, reply) => {
      const { id } = request.params
      const params = parse(DeleteRecordParams, request.params)
      const body = parse(DeleteRecordBody, request.body)

      const outcome = await db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(sharedRecords)
          .where(
            and(
              eq(sharedRecords.workspaceId, id),
              eq(sharedRecords.recordType, params.recordType),
              eq(sharedRecords.recordId, params.recordId),
            ),
          )
          .for('update')

        const dupe = await findDedupEvent(tx, id, body.mutationId)
        if (dupe) return { status: 'dedup' as const }

        if (!existing) return { status: 404 as const }
        if (existing.version !== body.baseVersion) {
          return { status: 409 as const, current: existing }
        }

        const [event] = await tx
          .insert(workspaceEvents)
          .values({
            workspaceId: id,
            kind: 'record.deleted',
            payload: {
              recordType: existing.recordType,
              recordId: existing.recordId,
              version: existing.version,
              projectId: existing.projectId,
            },
            actorId: request.user.sub,
            dedupKey: body.mutationId,
          })
          .returning()
        if (!event) throw new Error('workspace event insert returned no row')
        await tx
          .delete(sharedRecords)
          .where(
            and(
              eq(sharedRecords.workspaceId, id),
              eq(sharedRecords.recordType, params.recordType),
              eq(sharedRecords.recordId, params.recordId),
            ),
          )
        return { status: 'ok' as const, event }
      })

      if (outcome.status === 'dedup') {
        return reply.code(200).send({ deleted: true, dedup: true })
      }
      if (outcome.status === 404) {
        return reply.code(404).send({ error: 'Record not found' })
      }
      if (outcome.status === 409) {
        return reply.code(409).send({
          error: 'version conflict',
          current: {
            version: outcome.current.version,
            updatedAt: outcome.current.updatedAt.toISOString(),
            updatedBy: outcome.current.updatedBy ?? null,
          },
        })
      }

      publishWorkspaceEvent(id, outcome.event)
      return reply.code(200).send({ deleted: true })
    },
  )

  // -------------------------------------------------------------------------
  // Event log (replay / reconnect)

  app.get<{ Params: { id: string } }>(
    '/api/workspaces/:id/events',
    { preHandler: viewer },
    async (request) => {
      const { id } = request.params
      const query = parse(EventsListQuery, request.query)
      const rows = await fetchEventsAfter(id, query.sinceEventId, query.limit)
      return { events: rows.map(serializeWorkspaceEvent) }
    },
  )

  // -------------------------------------------------------------------------
  // Agent → human events (also fan out as broadcast notifications)

  app.post<{ Params: { id: string } }>(
    '/api/workspaces/:id/agent-events',
    {
      preHandler: viewer,
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (request, reply) => {
      const { id } = request.params
      const body = parse(AgentEventBody, request.body)

      const dupe = await findDedupEvent(db, id, body.mutationId)
      if (dupe) return reply.code(200).send({ eventId: dupe.eventId, dedup: true })

      // Defense in depth: never persist credential-looking keys.
      const eventPayload = sanitizeBody({
        title: body.title,
        body: body.body,
        link: body.link,
        taskId: body.taskId,
      }) as Record<string, unknown>

      const event = await db.transaction(async (tx) => {
        await insertBroadcastNotification(tx, {
          workspaceId: id,
          kind: AGENT_EVENT_NOTIFICATION_KIND[body.kind],
          title: body.title,
          body: body.body,
          link: body.link,
        })
        const [row] = await tx
          .insert(workspaceEvents)
          .values({
            workspaceId: id,
            kind: body.kind,
            payload: eventPayload,
            actorId: request.user.sub,
            dedupKey: body.mutationId,
          })
          .returning()
        return row
      })
      if (!event) throw new Error('workspace event insert returned no row')

      publishWorkspaceEvent(id, event)
      return reply.code(201).send({ eventId: event.eventId })
    },
  )

  // -------------------------------------------------------------------------
  // Patch artifacts (upload: editor+; read: any member)

  app.post<{ Params: { id: string } }>(
    '/api/workspaces/:id/patches',
    { preHandler: editor },
    async (request, reply) => {
      const { id } = request.params
      const body = parse(UploadPatchBody, request.body)

      const dupe = await findDedupEvent(db, id, body.mutationId)
      if (dupe) {
        const patchId = typeof dupe.payload?.patchId === 'string' ? dupe.payload.patchId : null
        const [existing] = patchId
          ? await db
              .select()
              .from(patchArtifacts)
              .where(and(eq(patchArtifacts.id, patchId), eq(patchArtifacts.workspaceId, id)))
          : []
        if (existing) return reply.code(200).send({ patch: serializePatchMeta(existing), dedup: true })
        return reply.code(200).send({ eventId: dupe.eventId, dedup: true })
      }

      if (!isValidBaseCommitSha(body.baseCommitSha)) {
        return reply.code(400).send({ error: 'Invalid base commit sha' })
      }
      if (!verifyPatchChecksum(body.diff, body.checksum)) {
        return reply.code(400).send({ error: 'Checksum mismatch' })
      }

      const sizeBytes = Buffer.byteLength(body.diff, 'utf8')
      const additions = body.manifest.reduce((sum, entry) => sum + entry.additions, 0)
      const deletions = body.manifest.reduce((sum, entry) => sum + entry.deletions, 0)

      const run = async (): Promise<PatchArtifactRow> => {
        const [patch, event] = await db.transaction(async (tx) => {
          const [inserted] = await tx
            .insert(patchArtifacts)
            .values({
              workspaceId: id,
              recordId: body.recordId,
              repoIdentity: body.repoIdentity,
              baseCommitSha: body.baseCommitSha,
              manifest: body.manifest,
              diff: body.diff,
              checksum: body.checksum,
              sizeBytes,
              uploadedBy: request.user.sub,
            })
            .returning()
          if (!inserted) throw new Error('patch artifact insert returned no row')
          await insertBroadcastNotification(tx, {
            workspaceId: id,
            kind: 'patch_ready',
            title: `Patch ready: ${body.repoIdentity.name}`,
            body: `Patch for record ${body.recordId} (${body.manifest.length} files, +${additions}/-${deletions}).`,
          })
          const [row] = await tx
            .insert(workspaceEvents)
            .values({
              workspaceId: id,
              kind: 'patch.ready',
              payload: {
                recordId: body.recordId,
                patchId: inserted.id,
                checksum: body.checksum,
                repoName: body.repoIdentity.name,
              },
              actorId: request.user.sub,
              dedupKey: body.mutationId,
            })
            .returning()
          if (!row) throw new Error('workspace event insert returned no row')
          return [inserted, row] as const
        })
        publishWorkspaceEvent(id, event)
        return patch
      }

      try {
        const patch = await run()
        return reply.code(201).send({ patch: serializePatchMeta(patch) })
      } catch (error) {
        // Concurrent retry of the same mutationId lost the insert race —
        // report the stored result instead of a bare 409.
        if ((error as { code?: string }).code === '23505') {
          const winner = await findDedupEvent(db, id, body.mutationId)
          if (winner) {
            const patchId =
              typeof winner.payload?.patchId === 'string' ? winner.payload.patchId : null
            const [existing] = patchId
              ? await db
                  .select()
                  .from(patchArtifacts)
                  .where(and(eq(patchArtifacts.id, patchId), eq(patchArtifacts.workspaceId, id)))
              : []
            if (existing) {
              return reply.code(200).send({ patch: serializePatchMeta(existing), dedup: true })
            }
          }
        }
        throw error
      }
    },
  )

  app.get<{ Params: { id: string } }>(
    '/api/workspaces/:id/patches',
    { preHandler: viewer },
    async (request) => {
      const { id } = request.params
      const rows = await db
        .select({
          id: patchArtifacts.id,
          recordId: patchArtifacts.recordId,
          repoIdentity: patchArtifacts.repoIdentity,
          baseCommitSha: patchArtifacts.baseCommitSha,
          manifest: patchArtifacts.manifest,
          checksum: patchArtifacts.checksum,
          sizeBytes: patchArtifacts.sizeBytes,
          uploadedBy: patchArtifacts.uploadedBy,
          createdAt: patchArtifacts.createdAt,
        })
        .from(patchArtifacts)
        .where(eq(patchArtifacts.workspaceId, id))
        .orderBy(desc(patchArtifacts.createdAt))
        .limit(500)
      return { patches: rows.map(serializePatchMeta) }
    },
  )

  app.get<{ Params: { id: string; patchId: string } }>(
    '/api/workspaces/:id/patches/:patchId',
    { preHandler: viewer },
    async (request, reply) => {
      const { id } = request.params
      const { patchId } = parse(PatchParams, request.params)
      const [row] = await db
        .select()
        .from(patchArtifacts)
        .where(and(eq(patchArtifacts.id, patchId), eq(patchArtifacts.workspaceId, id)))
      if (!row) return reply.code(404).send({ error: 'Patch not found' })
      // Integrity re-check on read: never serve a tampered artifact.
      if (!verifyPatchChecksum(row.diff, row.checksum)) {
        request.log.error(`patch artifact ${row.id} failed checksum verification on read`)
        return reply.code(500).send({ error: 'Patch artifact failed integrity verification' })
      }
      return reply.code(200).send({ patch: { ...serializePatchMeta(row), diff: row.diff } })
    },
  )

  // -------------------------------------------------------------------------
  // Real-time fan-out (GET /api/ws?workspaceId=&sinceEventId=)

  registerEventsSocket(app)
}
