/**
 * Local knowledge index (per machine). Own SQLite file so it can be opened by
 * both the Electron main process and the standalone NEXUS MCP stdio server.
 * FTS5 gives full-text search over extracted chunks and curated knowledge.
 * Every query is scoped by workspace_id — there is no cross-workspace read path.
 */
import Database from 'better-sqlite3'
import { createHash, randomUUID } from 'node:crypto'
import { hostname } from 'node:os'

/** Folders mirrored from a teammate's machine via the Hub have no local root: their content is never on this disk. */
export const isRemoteFolder = (f: { root_path: string }): boolean => f.root_path === ''

export type SyncPolicy = 'local' | 'shared-metadata' | 'shared-knowledge' | 'shared-files'

export interface FolderRow {
  id: string
  workspace_id: string
  root_path: string
  label: string
  sync_policy: SyncPolicy
  status: 'idle' | 'indexing' | 'paused' | 'error'
  excludes: string
  machine_id: string
  created_at: string
  last_indexed_at: string | null
  last_error: string | null
  project_id: string | null
}

export interface FileRow {
  id: string
  folder_id: string
  rel_path: string
  kind: string
  size: number
  mtime_ms: number
  hash: string
  revision: number
  status: 'indexed' | 'metadata-only' | 'skipped-secret' | 'error'
  error: string | null
  indexed_at: string
}

export interface ChunkInput { lineStart: number; text: string }
export interface SymbolInput { name: string; kind: string; line: number }

export interface SearchHit {
  type: 'chunk' | 'symbol' | 'knowledge'
  folderId?: string
  path?: string
  line?: number
  revision?: number
  hash?: string
  symbol?: string
  symbolKind?: string
  knowledgeId?: string
  title?: string
  snippet: string
}

/**
 * Knowledge classes. Agents may only write the unverified ones; source facts,
 * decisions and preferences become authoritative only through a person in the UI.
 */
export const KNOWLEDGE_KINDS = ['source_fact', 'observation', 'decision', 'task_history', 'agent_memory', 'preference'] as const
export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number]
export const AGENT_WRITABLE_KINDS: KnowledgeKind[] = ['observation', 'task_history', 'agent_memory']

export interface KnowledgeEntry {
  id: string
  title: string
  body: string
  kind: KnowledgeKind
  agentRole: string | null
  verified: boolean
  author: string
  createdAt: string
  sourceRefs: Array<{ folderId: string; path: string; line?: number; revision?: number }>
  /** cited files whose indexed revision moved past the cited one, or that disappeared */
  staleRefs: Array<{ path: string; cited?: number; current: number | null }>
}

/** Append-only: MIGRATIONS[n-1] upgrades schema version n → n+1. */
const MIGRATIONS = [
  `ALTER TABLE folders ADD COLUMN project_id TEXT;`,
  `CREATE TABLE graphs (
    folder_id TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,
    engine TEXT NOT NULL,
    version TEXT,
    status TEXT NOT NULL,
    graph_path TEXT NOT NULL,
    built_at TEXT,
    duration_ms INTEGER,
    nodes INTEGER NOT NULL DEFAULT 0,
    edges INTEGER NOT NULL DEFAULT 0,
    warnings TEXT NOT NULL DEFAULT '[]',
    gaps TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    index_rev_at_build TEXT
  );`,
  `ALTER TABLE knowledge ADD COLUMN kind TEXT NOT NULL DEFAULT 'observation';
   ALTER TABLE knowledge ADD COLUMN agent_role TEXT;
   ALTER TABLE knowledge ADD COLUMN content_hash TEXT;
   CREATE INDEX idx_knowledge_hash ON knowledge(workspace_id, content_hash);`,
  `CREATE TABLE IF NOT EXISTS shared_files (
     folder_id TEXT NOT NULL,
     rel_path TEXT NOT NULL,
     selected INTEGER NOT NULL DEFAULT 1,
     content TEXT,
     PRIMARY KEY (folder_id, rel_path)
   );
   CREATE TABLE IF NOT EXISTS remote_graph_snapshots (
     folder_id TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL,
     machine_name TEXT NOT NULL,
     nodes_json TEXT NOT NULL,
     edges_json TEXT NOT NULL,
     node_count INTEGER NOT NULL,
     edge_count INTEGER NOT NULL,
     received_at TEXT NOT NULL
   );`,
]

export interface GraphRow {
  folder_id: string
  engine: 'graphify'
  version: string | null
  status: 'building' | 'ready' | 'partial' | 'error'
  graph_path: string
  built_at: string | null
  duration_ms: number | null
  nodes: number
  edges: number
  warnings: string
  gaps: string
  error: string | null
  /** folders.last_indexed_at when the graph was built — newer index ⇒ graph is stale */
  index_rev_at_build: string | null
}
const SCHEMA_VERSION = MIGRATIONS.length + 1
const SCHEMA = `
CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  root_path TEXT NOT NULL,
  label TEXT NOT NULL,
  sync_policy TEXT NOT NULL DEFAULT 'local',
  status TEXT NOT NULL DEFAULT 'idle',
  excludes TEXT NOT NULL DEFAULT '[]',
  machine_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_indexed_at TEXT,
  last_error TEXT,
  UNIQUE(workspace_id, root_path)
);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  kind TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  hash TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  error TEXT,
  indexed_at TEXT NOT NULL,
  UNIQUE(folder_id, rel_path)
);
CREATE TABLE IF NOT EXISTS symbols (
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  line INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_symbols_name ON symbols(name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_symbols_file ON symbols(file_id);
CREATE VIRTUAL TABLE IF NOT EXISTS chunks USING fts5(content, file_id UNINDEXED, line_start UNINDEXED, path, tokenize = 'unicode61');
CREATE TABLE IF NOT EXISTS knowledge (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  source_refs TEXT NOT NULL DEFAULT '[]',
  author TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_fts USING fts5(title, body, knowledge_id UNINDEXED);
CREATE TABLE IF NOT EXISTS tool_log (
  ts TEXT NOT NULL,
  workspace_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  ok INTEGER NOT NULL,
  ms INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS shared_files (
  folder_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  selected INTEGER NOT NULL DEFAULT 1,
  content TEXT,
  PRIMARY KEY (folder_id, rel_path)
);
CREATE TABLE IF NOT EXISTS remote_graph_snapshots (
  folder_id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  machine_name TEXT NOT NULL,
  nodes_json TEXT NOT NULL,
  edges_json TEXT NOT NULL,
  node_count INTEGER NOT NULL,
  edge_count INTEGER NOT NULL,
  received_at TEXT NOT NULL
);
`

/** Turn free text into a safe FTS5 query: every token quoted, prefix-matched, AND-ed. */
export function ftsQuery(text: string): string | null {
  const tokens = text.match(/[\p{L}\p{N}_]+/gu) ?? []
  if (tokens.length === 0) return null
  return tokens.slice(0, 12).map((t) => `"${t}"*`).join(' ')
}

export class KnowledgeStore {
  readonly raw: Database.Database

  constructor(path: string, readonly machineId = hostname()) {
    this.raw = new Database(path)
    this.raw.pragma('journal_mode = WAL')
    this.raw.pragma('busy_timeout = 5000')
    this.raw.pragma('foreign_keys = ON')
    const version = this.raw.pragma('user_version', { simple: true }) as number
    if (version < 1) this.raw.exec(SCHEMA)
    for (let v = Math.max(version, 1); v < SCHEMA_VERSION; v++) this.raw.exec(MIGRATIONS[v - 1]!)
    if (version < SCHEMA_VERSION) this.raw.pragma(`user_version = ${SCHEMA_VERSION}`)
    // An interrupted run leaves folders marked "indexing"; the next scan fixes the data.
    this.raw.prepare(`UPDATE folders SET status = 'idle' WHERE status = 'indexing'`).run()
  }

  close(): void {
    this.raw.close()
  }

  // ── folders ────────────────────────────────────────────────────────────
  addFolder(workspaceId: string, rootPath: string, opts: { label?: string; syncPolicy?: SyncPolicy; excludes?: string[]; projectId?: string | null } = {}): FolderRow {
    const existing = this.raw.prepare(`SELECT * FROM folders WHERE workspace_id = ? AND root_path = ?`).get(workspaceId, rootPath) as FolderRow | undefined
    if (existing) return existing
    const id = randomUUID()
    this.raw.prepare(
      `INSERT INTO folders (id, workspace_id, root_path, label, sync_policy, excludes, machine_id, created_at, project_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, workspaceId, rootPath, opts.label ?? rootPath.split(/[\\/]/).filter(Boolean).pop() ?? rootPath, opts.syncPolicy ?? 'local', JSON.stringify(opts.excludes ?? []), this.machineId, new Date().toISOString(), opts.projectId ?? null)
    return this.getFolder(workspaceId, id)!
  }

  getFolder(workspaceId: string, folderId: string): FolderRow | undefined {
    return this.raw.prepare(`SELECT * FROM folders WHERE workspace_id = ? AND id = ?`).get(workspaceId, folderId) as FolderRow | undefined
  }

  listFolders(workspaceId: string): (FolderRow & { file_count: number })[] {
    return this.raw.prepare(
      `SELECT f.*, (SELECT COUNT(*) FROM files WHERE folder_id = f.id) AS file_count FROM folders f WHERE workspace_id = ? ORDER BY created_at`,
    ).all(workspaceId) as (FolderRow & { file_count: number })[]
  }

  /** Every folder on this machine, all workspaces — only for restoring watchers at startup. */
  allFolders(): FolderRow[] {
    return this.raw.prepare(`SELECT * FROM folders ORDER BY created_at`).all() as FolderRow[]
  }

  updateFolder(workspaceId: string, folderId: string, patch: { syncPolicy?: SyncPolicy; excludes?: string[]; projectId?: string | null; label?: string }): FolderRow | undefined {
    const f = this.getFolder(workspaceId, folderId)
    if (!f) return undefined
    this.raw.prepare(`UPDATE folders SET sync_policy = ?, excludes = ?, project_id = ?, label = ? WHERE id = ?`).run(
      patch.syncPolicy ?? f.sync_policy,
      patch.excludes ? JSON.stringify(patch.excludes) : f.excludes,
      patch.projectId === undefined ? f.project_id : patch.projectId,
      patch.label ?? f.label,
      folderId,
    )
    return this.getFolder(workspaceId, folderId)
  }

  problemFiles(workspaceId: string, folderId: string, limit = 200): Pick<FileRow, 'rel_path' | 'status' | 'error' | 'kind'>[] {
    return this.raw.prepare(
      `SELECT fi.rel_path, fi.status, fi.error, fi.kind FROM files fi JOIN folders fo ON fo.id = fi.folder_id
       WHERE fo.workspace_id = ? AND fi.folder_id = ? AND fi.status IN ('error', 'skipped-secret') ORDER BY fi.rel_path LIMIT ?`,
    ).all(workspaceId, folderId, limit) as Pick<FileRow, 'rel_path' | 'status' | 'error' | 'kind'>[]
  }

  getGraph(workspaceId: string, folderId: string): (GraphRow & { stale: boolean }) | undefined {
    const row = this.raw.prepare(
      `SELECT g.*, fo.last_indexed_at AS li FROM graphs g JOIN folders fo ON fo.id = g.folder_id WHERE fo.workspace_id = ? AND g.folder_id = ?`,
    ).get(workspaceId, folderId) as (GraphRow & { li: string | null }) | undefined
    if (!row) return undefined
    const { li, ...g } = row
    return { ...g, stale: g.status !== 'building' && !!li && li !== g.index_rev_at_build }
  }

  putGraph(row: GraphRow): void {
    this.raw.prepare(
      `INSERT OR REPLACE INTO graphs (folder_id, engine, version, status, graph_path, built_at, duration_ms, nodes, edges, warnings, gaps, error, index_rev_at_build)
       VALUES (@folder_id, @engine, @version, @status, @graph_path, @built_at, @duration_ms, @nodes, @edges, @warnings, @gaps, @error, @index_rev_at_build)`,
    ).run(row)
  }

  symbolsForFolder(folderId: string): Array<{ path: string; name: string; line: number; kind: string }> {
    return this.raw.prepare(
      `SELECT fi.rel_path AS path, s.name, s.line, s.kind FROM symbols s JOIN files fi ON fi.id = s.file_id WHERE fi.folder_id = ?`,
    ).all(folderId) as Array<{ path: string; name: string; line: number; kind: string }>
  }

  removeFolder(workspaceId: string, folderId: string): boolean {
    const folder = this.getFolder(workspaceId, folderId)
    if (!folder) return false
    this.raw.transaction(() => {
      this.raw.prepare(`DELETE FROM chunks WHERE file_id IN (SELECT id FROM files WHERE folder_id = ?)`).run(folderId)
      this.raw.prepare(`DELETE FROM folders WHERE id = ?`).run(folderId)
    })()
    return true
  }

  setFolderStatus(folderId: string, status: FolderRow['status'], error: string | null = null, indexedNow = false): void {
    this.raw.prepare(
      `UPDATE folders SET status = ?, last_error = ?, last_indexed_at = CASE WHEN ? THEN ? ELSE last_indexed_at END WHERE id = ?`,
    ).run(status, error, indexedNow ? 1 : 0, new Date().toISOString(), folderId)
  }

  // ── files ──────────────────────────────────────────────────────────────
  getFile(folderId: string, relPath: string): FileRow | undefined {
    return this.raw.prepare(`SELECT * FROM files WHERE folder_id = ? AND rel_path = ?`).get(folderId, relPath) as FileRow | undefined
  }

  listFilePaths(folderId: string): string[] {
    return (this.raw.prepare(`SELECT rel_path FROM files WHERE folder_id = ?`).all(folderId) as { rel_path: string }[]).map((r) => r.rel_path)
  }

  upsertFile(
    folderId: string,
    relPath: string,
    meta: { kind: string; size: number; mtimeMs: number; hash: string; status: FileRow['status']; error?: string | null },
    chunks: ChunkInput[],
    symbols: SymbolInput[],
  ): FileRow {
    this.raw.transaction(() => {
      const prev = this.getFile(folderId, relPath)
      const id = prev?.id ?? randomUUID()
      const revision = prev ? (prev.hash === meta.hash ? prev.revision : prev.revision + 1) : 1
      this.raw.prepare(
        `INSERT INTO files (id, folder_id, rel_path, kind, size, mtime_ms, hash, revision, status, error, indexed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(folder_id, rel_path) DO UPDATE SET kind = excluded.kind, size = excluded.size, mtime_ms = excluded.mtime_ms,
           hash = excluded.hash, revision = excluded.revision, status = excluded.status, error = excluded.error, indexed_at = excluded.indexed_at`,
      ).run(id, folderId, relPath, meta.kind, meta.size, meta.mtimeMs, meta.hash, revision, meta.status, meta.error ?? null, new Date().toISOString())
      this.raw.prepare(`DELETE FROM chunks WHERE file_id = ?`).run(id)
      this.raw.prepare(`DELETE FROM symbols WHERE file_id = ?`).run(id)
      const insChunk = this.raw.prepare(`INSERT INTO chunks (content, file_id, line_start, path) VALUES (?, ?, ?, ?)`)
      for (const c of chunks) insChunk.run(c.text, id, c.lineStart, relPath)
      const insSym = this.raw.prepare(`INSERT INTO symbols (file_id, name, kind, line) VALUES (?, ?, ?, ?)`)
      for (const s of symbols) insSym.run(id, s.name, s.kind, s.line)
    })()
    return this.getFile(folderId, relPath)!
  }

  deleteFile(folderId: string, relPath: string): boolean {
    const prev = this.getFile(folderId, relPath)
    if (!prev) return false
    this.raw.transaction(() => {
      this.raw.prepare(`DELETE FROM chunks WHERE file_id = ?`).run(prev.id)
      this.raw.prepare(`DELETE FROM files WHERE id = ?`).run(prev.id)
    })()
    return true
  }

  // ── search ─────────────────────────────────────────────────────────────
  search(workspaceId: string, text: string, limit = 20): SearchHit[] {
    const q = ftsQuery(text)
    if (!q) return []
    const symbols = this.raw.prepare(
      `SELECT s.name, s.kind, s.line, fi.rel_path, fi.folder_id, fi.revision, fi.hash FROM symbols s
       JOIN files fi ON fi.id = s.file_id JOIN folders fo ON fo.id = fi.folder_id
       WHERE fo.workspace_id = ? AND s.name LIKE ? ESCAPE '\\' ORDER BY length(s.name) LIMIT ?`,
    ).all(workspaceId, `%${text.trim().replace(/[\\%_]/g, (c) => '\\' + c)}%`, limit) as { name: string; kind: string; line: number; rel_path: string; folder_id: string; revision: number; hash: string }[]
    const chunks = this.raw.prepare(
      `SELECT c.path, c.line_start, fi.folder_id, fi.revision, fi.hash, snippet(chunks, 0, '[', ']', '…', 24) AS snip FROM chunks c
       JOIN files fi ON fi.id = c.file_id JOIN folders fo ON fo.id = fi.folder_id
       WHERE chunks MATCH ? AND fo.workspace_id = ? ORDER BY rank LIMIT ?`,
    ).all(q, workspaceId, limit) as { path: string; line_start: number; folder_id: string; revision: number; hash: string; snip: string }[]
    const knowledge = this.searchKnowledge(workspaceId, text, Math.min(limit, 10))
    return [
      ...symbols.map((s): SearchHit => ({ type: 'symbol', folderId: s.folder_id, path: s.rel_path, line: s.line, revision: s.revision, hash: s.hash, symbol: s.name, symbolKind: s.kind, snippet: `${s.kind} ${s.name}` })),
      ...knowledge,
      ...chunks.map((c): SearchHit => ({ type: 'chunk', folderId: c.folder_id, path: c.path, line: Number(c.line_start), revision: c.revision, hash: c.hash, snippet: c.snip })),
    ].slice(0, limit)
  }

  // ── curated knowledge ──────────────────────────────────────────────────
  /** Dedupes identical entries (same kind/title/body) per workspace; returns the existing id then. */
  saveKnowledge(workspaceId: string, input: { title: string; body: string; sourceRefs: unknown[]; author: string; verified?: boolean; kind?: KnowledgeKind; agentRole?: string | null }): string {
    const kind = input.kind ?? 'observation'
    const contentHash = createHash('sha256').update(`${kind}\n${input.title.trim()}\n${input.body.trim()}`).digest('hex')
    const dup = this.raw.prepare(`SELECT id FROM knowledge WHERE workspace_id = ? AND content_hash = ?`).get(workspaceId, contentHash) as { id: string } | undefined
    if (dup) return dup.id
    const id = randomUUID()
    this.raw.transaction(() => {
      this.raw.prepare(
        `INSERT INTO knowledge (id, workspace_id, title, body, source_refs, author, verified, created_at, kind, agent_role, content_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, workspaceId, input.title, input.body, JSON.stringify(input.sourceRefs), input.author, input.verified ? 1 : 0, new Date().toISOString(), kind, input.agentRole ?? null, contentHash)
      this.raw.prepare(`INSERT INTO knowledge_fts (title, body, knowledge_id) VALUES (?, ?, ?)`).run(input.title, input.body, id)
    })()
    return id
  }

  getKnowledge(workspaceId: string, id: string): KnowledgeEntry | undefined {
    const r = this.raw.prepare(`SELECT * FROM knowledge WHERE workspace_id = ? AND id = ?`).get(workspaceId, id) as Record<string, string | number | null> | undefined
    return r ? this.toEntry(r) : undefined
  }

  listKnowledge(workspaceId: string, opts: { kind?: KnowledgeKind; agentRole?: string; limit?: number } = {}): KnowledgeEntry[] {
    const rows = this.raw.prepare(
      `SELECT * FROM knowledge WHERE workspace_id = ? AND (? IS NULL OR kind = ?) AND (? IS NULL OR agent_role = ?) ORDER BY created_at DESC LIMIT ?`,
    ).all(workspaceId, opts.kind ?? null, opts.kind ?? null, opts.agentRole ?? null, opts.agentRole ?? null, opts.limit ?? 50) as Record<string, string | number | null>[]
    return rows.map((r) => this.toEntry(r))
  }

  /** Mirror a teammate's shared folder (metadata + symbols only; root stays empty = remote). */
  upsertRemoteFolder(workspaceId: string, rec: { folderId: string; label: string; machineId: string; syncPolicy: SyncPolicy; lastIndexedAt: string | null; files: Array<{ path: string; kind: string; size: number; revision: number; hash: string; symbols?: SymbolInput[] }> }): void {
    this.raw.transaction(() => {
      const existing = this.raw.prepare(`SELECT root_path FROM folders WHERE id = ?`).get(rec.folderId) as { root_path: string } | undefined
      if (existing && existing.root_path !== '') return // never overwrite a local folder with a remote mirror
      this.raw.prepare(
        `INSERT INTO folders (id, workspace_id, root_path, label, sync_policy, machine_id, created_at, last_indexed_at, status)
         VALUES (?, ?, '', ?, ?, ?, ?, ?, 'idle')
         ON CONFLICT(id) DO UPDATE SET label = excluded.label, sync_policy = excluded.sync_policy, last_indexed_at = excluded.last_indexed_at`,
      ).run(rec.folderId, workspaceId, rec.label, rec.syncPolicy, rec.machineId, new Date().toISOString(), rec.lastIndexedAt)
      const keep = new Set(rec.files.map((f) => f.path))
      for (const path of this.listFilePaths(rec.folderId)) if (!keep.has(path)) this.deleteFile(rec.folderId, path)
      for (const f of rec.files) {
        this.upsertFile(rec.folderId, f.path, { kind: f.kind, size: f.size, mtimeMs: 0, hash: f.hash, status: 'metadata-only' }, [], f.symbols ?? [])
        this.raw.prepare(`UPDATE files SET revision = ? WHERE folder_id = ? AND rel_path = ?`).run(f.revision, rec.folderId, f.path)
      }
    })()
  }

  removeRemoteFolder(workspaceId: string, folderId: string): void {
    const f = this.getFolder(workspaceId, folderId)
    if (f && isRemoteFolder(f)) this.removeFolder(workspaceId, folderId)
  }

  /** Mirror a teammate's knowledge entry, keeping its id and provenance. */
  upsertRemoteKnowledge(workspaceId: string, e: Omit<KnowledgeEntry, 'staleRefs'>): void {
    if (this.getKnowledge(workspaceId, e.id)) {
      this.raw.prepare(`UPDATE knowledge SET verified = ?, title = ?, body = ? WHERE id = ? AND workspace_id = ?`).run(e.verified ? 1 : 0, e.title, e.body, e.id, workspaceId)
      return
    }
    const contentHash = createHash('sha256').update(`${e.kind}\n${e.title.trim()}\n${e.body.trim()}`).digest('hex')
    this.raw.transaction(() => {
      this.raw.prepare(
        `INSERT INTO knowledge (id, workspace_id, title, body, source_refs, author, verified, created_at, kind, agent_role, content_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(e.id, workspaceId, e.title, e.body, JSON.stringify(e.sourceRefs), e.author, e.verified ? 1 : 0, e.createdAt, e.kind, e.agentRole, contentHash)
      this.raw.prepare(`INSERT INTO knowledge_fts (title, body, knowledge_id) VALUES (?, ?, ?)`).run(e.title, e.body, e.id)
    })()
  }

  deleteKnowledge(workspaceId: string, id: string): void {
    this.raw.transaction(() => {
      if (this.raw.prepare(`DELETE FROM knowledge WHERE workspace_id = ? AND id = ?`).run(workspaceId, id).changes) {
        this.raw.prepare(`DELETE FROM knowledge_fts WHERE knowledge_id = ?`).run(id)
      }
    })()
  }

  /** Only a person (UI) calls this; promotes an entry to verified. */
  setVerified(workspaceId: string, id: string, verified: boolean): boolean {
    return this.raw.prepare(`UPDATE knowledge SET verified = ? WHERE workspace_id = ? AND id = ?`).run(verified ? 1 : 0, workspaceId, id).changes > 0
  }

  private toEntry(r: Record<string, string | number | null>): KnowledgeEntry {
    const refs = JSON.parse(String(r.source_refs ?? '[]')) as KnowledgeEntry['sourceRefs']
    const staleRefs: KnowledgeEntry['staleRefs'] = []
    for (const ref of refs) {
      if (!ref?.folderId || !ref.path) continue
      const f = this.getFile(ref.folderId, ref.path)
      if (!f) staleRefs.push({ path: ref.path, cited: ref.revision, current: null })
      else if (ref.revision && f.revision > ref.revision) staleRefs.push({ path: ref.path, cited: ref.revision, current: f.revision })
    }
    return {
      id: String(r.id), title: String(r.title), body: String(r.body), kind: (r.kind ?? 'observation') as KnowledgeKind,
      agentRole: (r.agent_role as string | null) ?? null, verified: r.verified === 1, author: String(r.author), createdAt: String(r.created_at),
      sourceRefs: refs, staleRefs,
    }
  }

  searchKnowledge(workspaceId: string, text: string, limit = 10): SearchHit[] {
    const q = ftsQuery(text)
    if (!q) return []
    const rows = this.raw.prepare(
      `SELECT k.id, k.title, k.kind, k.verified, snippet(knowledge_fts, 1, '[', ']', '…', 24) AS snip FROM knowledge_fts f
       JOIN knowledge k ON k.id = f.knowledge_id WHERE knowledge_fts MATCH ? AND k.workspace_id = ? ORDER BY rank LIMIT ?`,
    ).all(q, workspaceId, limit) as { id: string; title: string; kind: string; verified: number; snip: string }[]
    return rows.map((r) => ({ type: 'knowledge', knowledgeId: r.id, title: r.title, symbolKind: `${r.kind}${r.verified ? ' · verified' : ' · unverified'}`, snippet: r.snip }))
  }

  recentKnowledge(workspaceId: string, limit = 10): { id: string; title: string; verified: number; kind: string; created_at: string }[] {
    return this.raw.prepare(`SELECT id, title, verified, kind, created_at FROM knowledge WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?`).all(workspaceId, limit) as { id: string; title: string; verified: number; kind: string; created_at: string }[]
  }

  status(workspaceId: string): { folders: number; files: number; indexed: number; metadataOnly: number; skippedSecret: number; errors: number; symbols: number; knowledge: number } {
    const f = this.raw.prepare(
      `SELECT COUNT(*) AS files,
        SUM(fi.status = 'indexed') AS indexed, SUM(fi.status = 'metadata-only') AS metadataOnly,
        SUM(fi.status = 'skipped-secret') AS skippedSecret, SUM(fi.status = 'error') AS errors
       FROM files fi JOIN folders fo ON fo.id = fi.folder_id WHERE fo.workspace_id = ?`,
    ).get(workspaceId) as Record<string, number | null>
    const one = (sql: string) => (this.raw.prepare(sql).get(workspaceId) as { n: number }).n
    return {
      folders: one(`SELECT COUNT(*) AS n FROM folders WHERE workspace_id = ?`),
      files: f.files ?? 0,
      indexed: f.indexed ?? 0,
      metadataOnly: f.metadataOnly ?? 0,
      skippedSecret: f.skippedSecret ?? 0,
      errors: f.errors ?? 0,
      symbols: one(`SELECT COUNT(*) AS n FROM symbols s JOIN files fi ON fi.id = s.file_id JOIN folders fo ON fo.id = fi.folder_id WHERE fo.workspace_id = ?`),
      knowledge: one(`SELECT COUNT(*) AS n FROM knowledge WHERE workspace_id = ?`),
    }
  }

  logTool(workspaceId: string, tool: string, ok: boolean, ms: number): void {
    // Tool name + timing only: arguments may contain private paths/content.
    this.raw.prepare(`INSERT INTO tool_log (ts, workspace_id, tool, ok, ms) VALUES (?, ?, ?, ?, ?)`).run(new Date().toISOString(), workspaceId, tool, ok ? 1 : 0, ms)
  }

  // ── shared-files per-file selection & mirrored content ────────────────────
  selectSharedFile(folderId: string, relPath: string, selected = true): void {
    if (selected) {
      this.raw.prepare(`INSERT OR REPLACE INTO shared_files (folder_id, rel_path, selected) VALUES (?, ?, 1)`).run(folderId, relPath)
    } else {
      this.raw.prepare(`DELETE FROM shared_files WHERE folder_id = ? AND rel_path = ?`).run(folderId, relPath)
    }
  }

  isSharedFile(folderId: string, relPath: string): boolean {
    const row = this.raw.prepare(`SELECT selected FROM shared_files WHERE folder_id = ? AND rel_path = ?`).get(folderId, relPath) as { selected: number } | undefined
    return !!row?.selected
  }

  listSelectedSharedFiles(folderId: string): string[] {
    const rows = this.raw.prepare(`SELECT rel_path FROM shared_files WHERE folder_id = ? AND selected = 1`).all(folderId) as Array<{ rel_path: string }>
    return rows.map((r) => r.rel_path)
  }

  putRemoteFileContent(folderId: string, relPath: string, content: string): void {
    this.raw.prepare(
      `INSERT OR REPLACE INTO shared_files (folder_id, rel_path, selected, content) VALUES (?, ?, 1, ?)`,
    ).run(folderId, relPath, content)
  }

  getRemoteFileContent(folderId: string, relPath: string): string | null {
    const row = this.raw.prepare(`SELECT content FROM shared_files WHERE folder_id = ? AND rel_path = ?`).get(folderId, relPath) as { content: string | null } | undefined
    return row?.content ?? null
  }

  // ── remote graph snapshots from teammates ─────────────────────────────────
  putRemoteGraphSnapshot(snapshot: {
    folderId: string
    workspaceId: string
    machineName: string
    nodes: unknown[]
    edges: unknown[]
  }): void {
    this.raw.prepare(
      `INSERT OR REPLACE INTO remote_graph_snapshots (folder_id, workspace_id, machine_name, nodes_json, edges_json, node_count, edge_count, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      snapshot.folderId,
      snapshot.workspaceId,
      snapshot.machineName,
      JSON.stringify(snapshot.nodes),
      JSON.stringify(snapshot.edges),
      snapshot.nodes.length,
      snapshot.edges.length,
      new Date().toISOString(),
    )
  }

  getRemoteGraphSnapshot(folderId: string): {
    machineName: string
    nodes: unknown[]
    edges: unknown[]
    nodeCount: number
    edgeCount: number
    receivedAt: string
  } | null {
    const row = this.raw.prepare(
      `SELECT * FROM remote_graph_snapshots WHERE folder_id = ?`,
    ).get(folderId) as { machine_name: string; nodes_json: string; edges_json: string; node_count: number; edge_count: number; received_at: string } | undefined
    if (!row) return null
    return {
      machineName: row.machine_name,
      nodes: JSON.parse(row.nodes_json),
      edges: JSON.parse(row.edges_json),
      nodeCount: row.node_count,
      edgeCount: row.edge_count,
      receivedAt: row.received_at,
    }
  }

  listRemoteGraphSnapshots(workspaceId: string): Array<{
    folderId: string
    machineName: string
    nodeCount: number
    edgeCount: number
    receivedAt: string
  }> {
    const rows = this.raw.prepare(
      `SELECT folder_id, machine_name, node_count, edge_count, received_at FROM remote_graph_snapshots WHERE workspace_id = ? ORDER BY received_at DESC`,
    ).all(workspaceId) as Array<{ folder_id: string; machine_name: string; node_count: number; edge_count: number; received_at: string }>
    return rows.map((r) => ({
      folderId: r.folder_id,
      machineName: r.machine_name,
      nodeCount: r.node_count,
      edgeCount: r.edge_count,
      receivedAt: r.received_at,
    }))
  }
}
