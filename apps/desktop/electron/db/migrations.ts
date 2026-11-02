/**
 * Sequential SQLite migrations applied via PRAGMA user_version.
 * Append-only: never edit an applied migration, add a new one.
 */
export interface Migration {
  version: number
  sql: string
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    sql: `
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL,
  place_name TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE docs (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  parent_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_docs_project ON docs(project_id);
CREATE TABLE ui_projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  screenshot_path TEXT,
  tree TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE video_projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL,
  status TEXT NOT NULL,
  depends_on TEXT NOT NULL DEFAULT '[]',
  needs_approval INTEGER NOT NULL DEFAULT 0,
  prompt TEXT NOT NULL DEFAULT '',
  cwd TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  agent_kind TEXT,
  result_text TEXT,
  diff TEXT,
  error_text TEXT,
  log_ids TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX idx_tasks_status ON tasks(status);
CREATE TABLE task_events (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL
);
CREATE INDEX idx_task_events_task ON task_events(task_id);
CREATE TABLE agent_logs (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  ev TEXT NOT NULL
);
CREATE INDEX idx_agent_logs_task ON agent_logs(task_id);
CREATE TABLE investigations (
  id TEXT PRIMARY KEY,
  project_id TEXT,
  title TEXT NOT NULL,
  funnel_step_event TEXT,
  status TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  task_ids TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE snapshots (
  id TEXT PRIMARY KEY,
  plan_id TEXT,
  entries TEXT NOT NULL,
  created_at TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  applied INTEGER NOT NULL DEFAULT 0,
  rolled_back_at TEXT
);
CREATE TABLE pending_edits (
  token TEXT PRIMARY KEY,
  snapshot_id TEXT NOT NULL,
  plan TEXT NOT NULL,
  cls TEXT NOT NULL,
  reasons TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE graph_cache (
  project_id TEXT PRIMARY KEY,
  graph TEXT NOT NULL,
  generated_at TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    sql: `
CREATE TABLE telemetry_events (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  ts INTEGER NOT NULL,
  player_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  data TEXT
);
CREATE INDEX idx_tel_name ON telemetry_events(name);
CREATE INDEX idx_tel_session ON telemetry_events(session_id);
`,
  },
  {
    version: 3,
    sql: `
CREATE TABLE outbox (
  mutation_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  op TEXT NOT NULL,
  record_type TEXT NOT NULL,
  record_id TEXT NOT NULL,
  project_id TEXT,
  payload TEXT,
  base_version INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_outbox_status ON outbox(status);
CREATE TABLE shared_cache (
  workspace_id TEXT NOT NULL,
  record_type TEXT NOT NULL,
  record_id TEXT NOT NULL,
  project_id TEXT,
  version INTEGER NOT NULL,
  payload TEXT NOT NULL,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, record_type, record_id)
);
CREATE TABLE sync_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`,
  },
  {
    version: 4,
    sql: `
ALTER TABLE tasks ADD COLUMN acceptance_criteria TEXT NOT NULL DEFAULT '[]';
ALTER TABLE tasks ADD COLUMN worktree TEXT;
ALTER TABLE tasks ADD COLUMN session_id TEXT;
ALTER TABLE tasks ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN verdict TEXT;
`,
  },
  {
    version: 5,
    sql: `
CREATE TABLE harness_checkpoint_events (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  kind TEXT NOT NULL CHECK (kind IN ('intent', 'claim', 'effect_started', 'receipt', 'succeeded', 'failed', 'quarantined')),
  idempotency_key TEXT NOT NULL,
  occurred_at INTEGER NOT NULL CHECK (occurred_at >= 0),
  receipt_id TEXT
);
CREATE UNIQUE INDEX idx_harness_intent_key
  ON harness_checkpoint_events(idempotency_key) WHERE kind = 'intent';
CREATE INDEX idx_harness_events_task ON harness_checkpoint_events(task_id);
CREATE UNIQUE INDEX idx_harness_intent_task
  ON harness_checkpoint_events(task_id) WHERE kind = 'intent';
CREATE TABLE harness_execution_claims (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id),
  worker_id TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  claimed_at INTEGER NOT NULL CHECK (claimed_at >= 0),
  expires_at INTEGER NOT NULL CHECK (expires_at > claimed_at),
  effect_started INTEGER NOT NULL CHECK (effect_started IN (0, 1))
);
CREATE TABLE harness_tool_receipts (
  receipt_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
  idempotency_key TEXT NOT NULL,
  verified INTEGER NOT NULL CHECK (verified = 1),
  outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failure')),
  claim_token TEXT NOT NULL
);
CREATE TABLE harness_checkpoint_quarantine (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id),
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`,
  },

]
