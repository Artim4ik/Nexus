/**
 * Drizzle ORM schema for the hub (PostgreSQL).
 *
 * Note: `import type` only for @nexus/shared so drizzle-kit (which bundles
 * this file) never needs to resolve the workspace TS source at runtime.
 */
import {
  bigint,
  bigserial,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core'
import type { MemberRole } from '@nexus/shared'

/** Raw binary column used to persist Yjs document state. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea'
  },
})

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  displayName: text('display_name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const workspaces = pgTable('workspaces', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  /** Secret key Roblox game servers use to POST telemetry batches. */
  ingestKey: text('ingest_key').notNull().unique(),
})

export const memberships = pgTable(
  'memberships',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<MemberRole>().notNull(),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
)

export const invitations = pgTable('invitations', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  code: text('code').notNull().unique(),
  role: text('role').$type<MemberRole>().notNull(),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usesLeft: integer('uses_left').notNull().default(1),
})

export const docStates = pgTable('doc_states', {
  /** Namespaced document name: `ws:{workspaceId}:{docId}`. */
  docName: text('doc_name').primaryKey(),
  workspaceId: uuid('workspace_id'),
  /** Yjs binary state. */
  state: bytea('state').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const telemetryEvents = pgTable(
  'telemetry_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    gameId: text('game_id').notNull(),
    playerId: uuid('player_id').notNull(),
    sessionId: uuid('session_id').notNull(),
    name: text('name').notNull(),
    /** Monotonic within a session; used for ordering. */
    seq: integer('seq').notNull().default(0),
    /** Client clock, unix ms. */
    ts: bigint('ts', { mode: 'number' }).notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('telemetry_events_ws_name_idx').on(t.workspaceId, t.name)],
)

export const activity = pgTable('activity', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  actorId: uuid('actor_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  kind: text('kind').notNull(),
  summary: text('summary').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>(),
  ts: timestamp('ts', { withTimezone: true }).notNull().defaultNow(),
})

export const notifications = pgTable('notifications', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  /** null = broadcast to everyone in the workspace. */
  userId: uuid('user_id'),
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  link: text('link'),
  ts: timestamp('ts', { withTimezone: true }).notNull().defaultNow(),
  read: boolean('read').notNull().default(false),
})

export const comments = pgTable('comments', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  targetId: text('target_id').notNull(),
  targetType: text('target_type').notNull(),
  authorId: uuid('author_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  authorName: text('author_name').notNull(),
  body: text('body').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

// ---------------------------------------------------------------------------
// Multiplayer sync backbone: replicated client records, the workspace event
// log (reconnect replay + realtime fan-out) and verified patch artifacts.

/** Record types replicated through `shared_records` (mirrored in routes/sync.ts). */
export const SHARED_RECORD_TYPES = [
  'agent_task',
  'investigation',
  'ai_report',
  'graph_snapshot',
  'graph_annotation',
  'video_project',
  'patch',
  'review',
  // NEXUS knowledge index: per-folder metadata/symbols and curated knowledge entries (see desktop knowledge/share.ts)
  'folder_index',
  'knowledge_entry',
] as const

export type SharedRecordType = (typeof SHARED_RECORD_TYPES)[number]

/** Repository identity attached to a patch artifact. */
export interface RepoIdentity {
  remote?: string
  name: string
}

/** One file entry of a patch manifest. */
export interface PatchManifestEntry {
  path: string
  additions: number
  deletions: number
}

/**
 * A record replicated between desktop clients (and agents) of a workspace.
 * Optimistic concurrency: writes must carry the `version` they were based on.
 */
export const sharedRecords = pgTable(
  'shared_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    recordType: text('record_type').$type<SharedRecordType>().notNull(),
    recordId: text('record_id').notNull(),
    /** Client-side project key (never an absolute filesystem path). */
    projectId: text('project_id'),
    version: integer('version').notNull().default(1),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    updatedBy: uuid('updated_by').references(() => users.id, { onDelete: 'set null' }),
    /** Idempotency key of the write that produced the current version. */
    mutationId: uuid('mutation_id').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('shared_records_ws_type_record_unique').on(t.workspaceId, t.recordType, t.recordId),
    index('shared_records_ws_type_updated_idx').on(t.workspaceId, t.recordType, t.updatedAt),
  ],
)

/**
 * Append-only workspace event log. `dedupKey` (the writer's mutationId)
 * makes retries idempotent; bigserial `eventId` is the replay cursor.
 */
export const workspaceEvents = pgTable(
  'workspace_events',
  {
    eventId: bigserial('event_id', { mode: 'number' }).primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>(),
    actorId: uuid('actor_id'),
    /** Unique idempotency key (usually the producing mutationId). */
    dedupKey: text('dedup_key').unique(),
    ts: timestamp('ts', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('workspace_events_ws_event_idx').on(t.workspaceId, t.eventId)],
)

/** Stored diff of a patch, checksum-verified on write and on read. */
export const patchArtifacts = pgTable(
  'patch_artifacts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    /** Matches the `recordId` of the corresponding `patch` shared record. */
    recordId: text('record_id').notNull(),
    repoIdentity: jsonb('repo_identity').$type<RepoIdentity>().notNull(),
    baseCommitSha: text('base_commit_sha').notNull(),
    manifest: jsonb('manifest').$type<PatchManifestEntry[]>().notNull(),
    diff: text('diff').notNull(),
    /** sha256 hex of the utf-8 diff. */
    checksum: text('checksum').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    uploadedBy: uuid('uploaded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('patch_artifacts_ws_idx').on(t.workspaceId)],
)
