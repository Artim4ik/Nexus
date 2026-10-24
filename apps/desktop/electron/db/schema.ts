import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core'

/** JSON columns use drizzle's json mode over TEXT storage. */
const json = <T>(name: string) => text(name, { mode: 'json' }).$type<T>()

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})

export const projects = sqliteTable('projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  rootPath: text('root_path').notNull(),
  placeName: text('place_name'),
  createdAt: text('created_at').notNull(),
})

export const docs = sqliteTable('docs', {
  id: text('id').primaryKey(),
  projectId: text('project_id'),
  parentId: text('parent_id'),
  kind: text('kind').notNull().$type<'document' | 'kanban' | 'folder'>(),
  title: text('title').notNull(),
  body: text('body').notNull().default(''),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const uiProjects = sqliteTable('ui_projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  screenshotPath: text('screenshot_path'),
  tree: json<unknown>('tree'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const videoProjects = sqliteTable('video_projects', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  data: json<unknown>('data').notNull(),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const tasks = sqliteTable('tasks', {
  id: text('id').primaryKey(),
  projectId: text('project_id'),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  role: text('role').notNull().$type<'research' | 'implementation' | 'qa' | 'orchestrator'>(),
  status: text('status').notNull().$type<
    'pending' | 'ready' | 'awaiting_approval' | 'running' | 'done' | 'failed' | 'cancelled' | 'rejected'
  >(),
  dependsOn: json<string[]>('depends_on').notNull().default([]),
  needsApproval: integer('needs_approval', { mode: 'boolean' }).notNull().default(false),
  prompt: text('prompt').notNull().default(''),
  cwd: text('cwd'),
  createdAt: text('created_at').notNull(),
  startedAt: text('started_at'),
  finishedAt: text('finished_at'),
  agentKind: text('agent_kind'),
  resultText: text('result_text'),
  diff: text('diff'),
  errorText: text('error_text'),
  logIds: json<string[]>('log_ids').notNull().default([]),
})

export const taskEvents = sqliteTable('task_events', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull(),
  ts: integer('ts').notNull(),
  kind: text('kind').notNull().$type<'status' | 'agent' | 'approval' | 'note'>(),
  text: text('text').notNull(),
})

export const agentLogs = sqliteTable('agent_logs', {
  id: text('id').primaryKey(),
  taskId: text('task_id').notNull(),
  ts: integer('ts').notNull(),
  ev: json<unknown>('ev').notNull(),
})

export const investigations = sqliteTable('investigations', {
  id: text('id').primaryKey(),
  projectId: text('project_id'),
  title: text('title').notNull(),
  funnelStepEvent: text('funnel_step_event'),
  status: text('status').notNull().$type<'open' | 'diagnosing' | 'fix_ready' | 'verified' | 'closed'>(),
  summary: text('summary').notNull().default(''),
  taskIds: json<string[]>('task_ids').notNull().default([]),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const snapshots = sqliteTable('snapshots', {
  id: text('id').primaryKey(),
  planId: text('plan_id'),
  entries: json<unknown>('entries').notNull(),
  createdAt: text('created_at').notNull(),
  contentHash: text('content_hash').notNull(),
  applied: integer('applied', { mode: 'boolean' }).notNull().default(false),
  rolledBackAt: text('rolled_back_at'),
})

export const pendingEdits = sqliteTable('pending_edits', {
  token: text('token').primaryKey(),
  snapshotId: text('snapshot_id').notNull(),
  plan: json<unknown>('plan').notNull(),
  cls: text('cls').notNull(),
  reasons: json<string[]>('reasons').notNull(),
  createdAt: text('created_at').notNull(),
})

export const graphCache = sqliteTable('graph_cache', {
  projectId: text('project_id').primaryKey(),
  graph: json<unknown>('graph').notNull(),
  generatedAt: text('generated_at').notNull(),
})


/** Local-first telemetry (Obsidian-style: no server DB required). */
export const telemetryEvents = sqliteTable(
  'telemetry_events',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    ts: integer('ts').notNull(),
    playerId: text('player_id').notNull(),
    sessionId: text('session_id').notNull(),
    seq: integer('seq').notNull(),
    data: json<unknown>('data'),
  },
  (t) => [index('idx_tel_name').on(t.name), index('idx_tel_session').on(t.sessionId)],
)
