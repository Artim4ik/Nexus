/**
 * SyncService — the multiplayer data plane of the desktop app.
 *
 * Outbound: retry-safe outbox (idempotent mutationIds). Inbound: initial pull
 * + WebSocket event stream with reconnect replay (sinceEventId cursors).
 * Canonical state lives in the hub; shared_cache is a local mirror.
 * Conflicts (optimistic concurrency) are surfaced, never silently overwritten.
 */
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { and, eq, lt, inArray } from 'drizzle-orm'
import type { DbBundle } from '../db/index.js'
import { outbox, sharedCache, syncState } from '../db/schema.js'

/** Sync trace logging: NEXUS_DEBUG_SYNC=1 → console, NEXUS_SYNC_DEBUG=file path. */
const DEBUG_SYNC = process.env['NEXUS_DEBUG_SYNC'] === '1'
const DEBUG_SYNC_FILE = process.env['NEXUS_SYNC_DEBUG']
function dbg(msg: string): void {
  if (DEBUG_SYNC) console.log(`[sync] ${msg}`)
  if (DEBUG_SYNC_FILE) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('node:fs').appendFileSync(DEBUG_SYNC_FILE, `sync: ${msg}
`)
    } catch {
      /* debug file unavailable */
    }
  }
}

/* ---------- DTO shapes (mirror hub routes/sync.ts) ---------- */

export interface SharedRecordDTO {
  recordType: string
  recordId: string
  projectId: string | null
  version: number
  payload: Record<string, unknown>
  updatedBy: string | null
  updatedAt: string
}

export interface WorkspaceEventDTO {
  eventId: number
  workspaceId: string
  kind: string
  payload: Record<string, unknown>
  actorId: string | null
  ts: string
}

export interface PutRecordRequest {
  recordType: string
  recordId: string
  projectId?: string | null
  payload: Record<string, unknown>
  baseVersion: number
  mutationId: string
}

export type PutRecordResult =
  | { ok: true; record: SharedRecordDTO; dedup?: boolean }
  | { ok: false; kind: 'conflict'; current: SharedRecordDTO }
  | { ok: false; kind: 'gone' }
  | { ok: false; kind: 'network'; error: string }

/** Transport adapter implemented by HubClient; faked in tests. */
export interface HubSyncApi {
  getRecords(workspaceId: string, types?: string[]): Promise<{ records: SharedRecordDTO[]; cursor: number }>
  putRecord(workspaceId: string, req: PutRecordRequest): Promise<PutRecordResult>
  deleteRecord(workspaceId: string, recordType: string, recordId: string, baseVersion: number, mutationId: string): Promise<PutRecordResult>
  getEvents(workspaceId: string, sinceEventId: number, limit?: number): Promise<{ events: WorkspaceEventDTO[] }>
  agentEvent(workspaceId: string, req: { kind: string; title: string; body: string; link?: string; mutationId: string }): Promise<{ ok: boolean; eventId?: number; dedup?: boolean; error?: string }>
  wsUrl(workspaceId: string, sinceEventId: number): string | null
  token(): string | null
}

export interface SyncDeps {
  dbBundle: DbBundle
  /** Returns the transport when the hub is logged in, else null (offline). */
  api: () => HubSyncApi | null
  activeWorkspace: () => string | null
}

export type ConflictInfo = {
  mutationId: string
  recordType: string
  recordId: string
  current: SharedRecordDTO
  ourPayload: Record<string, unknown> | null
}

const CURSOR_KEY = (workspaceId: string): string => `sync.cursor.${workspaceId}`

export class SyncService extends EventEmitter {
  private ws: WebSocket | null = null
  private wsTimer: ReturnType<typeof setTimeout> | null = null
  private wsBackoff = 1000
  private flushing = false
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private pullTimer: ReturnType<typeof setInterval> | null = null

  constructor(private deps: SyncDeps) {
    super()
  }

  private get db() {
    return this.deps.dbBundle.db
  }

  /* ================= outbound: outbox ================= */

  /** Queue a record mutation; flushes soon. Returns the mutationId. */
  enqueue(input: {
    op?: 'upsert' | 'delete'
    recordType: string
    recordId: string
    projectId?: string | null
    payload?: Record<string, unknown>
    baseVersion?: number
  }): string {
    const mutationId = randomUUID()
    const now = new Date().toISOString()
    this.db
      .insert(outbox)
      .values({
        mutationId,
        workspaceId: this.deps.activeWorkspace() ?? '',
        op: input.op ?? 'upsert',
        recordType: input.recordType,
        recordId: input.recordId,
        projectId: input.projectId ?? null,
        payload: input.payload ?? {},
        baseVersion: input.baseVersion ?? this.cachedVersion(input.recordType, input.recordId),
        status: 'pending',
        attempts: 0,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      })
      .run()
    this.scheduleFlush(150)
    return mutationId
  }

  private cachedVersion(recordType: string, recordId: string): number {
    const ws = this.deps.activeWorkspace()
    if (!ws) return 0
    const rows = this.db
      .select()
      .from(sharedCache)
      .where(and(eq(sharedCache.workspaceId, ws), eq(sharedCache.recordType, recordType), eq(sharedCache.recordId, recordId)))
      .all()
    return rows[0]?.version ?? 0
  }

  scheduleFlush(delayMs = 1000): void {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = setTimeout(() => void this.flush(), delayMs)
  }

  /** Push all pending outbox rows (oldest first). Safe to call repeatedly. */
  async flush(): Promise<void> {
    if (this.flushing) return
    const api = this.deps.api()
    const ws = this.deps.activeWorkspace()
    if (!api || !ws) return
    this.flushing = true
    try {
      const pending = this.db.select().from(outbox).where(eq(outbox.status, 'pending')).all()
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      for (const row of pending) {
        if (row.workspaceId !== ws) continue
        const req: PutRecordRequest = {
          recordType: row.recordType,
          recordId: row.recordId,
          projectId: row.projectId,
          payload: (row.payload ?? {}) as Record<string, unknown>,
          baseVersion: row.baseVersion,
          mutationId: row.mutationId,
        }
        const result = row.op === 'delete'
          ? await api.deleteRecord(ws, row.recordType, row.recordId, row.baseVersion, row.mutationId)
          : await api.putRecord(ws, req)
        const now = new Date().toISOString()
        if (result.ok) {
          if (row.op === 'upsert') this.applyRecord(ws, result.record)
          else this.removeRecord(ws, row.recordType, row.recordId)
          this.db.update(outbox).set({ status: 'sent', updatedAt: now, lastError: null }).where(eq(outbox.mutationId, row.mutationId)).run()
          this.emit('record-sent', { recordType: row.recordType, recordId: row.recordId, dedup: result.dedup ?? false })
          void this.gcSent()
        } else if (result.kind === 'conflict') {
          // hub conflict payloads are partial — refresh the mirror from source of truth
          this.db.update(outbox).set({ status: 'conflict', lastError: 'version conflict', updatedAt: now }).where(eq(outbox.mutationId, row.mutationId)).run()
          void this.pull()
          this.emit('conflict', {
            mutationId: row.mutationId,
            recordType: row.recordType,
            recordId: row.recordId,
            current: result.current,
            ourPayload: req.payload,
          } satisfies ConflictInfo)
        } else if (result.kind === 'gone') {
          this.db.update(outbox).set({ status: 'sent', updatedAt: now }).where(eq(outbox.mutationId, row.mutationId)).run()
        } else {
          // network error: retry with backoff
          const attempts = row.attempts + 1
          this.db.update(outbox).set({ attempts, lastError: result.error, updatedAt: now }).where(eq(outbox.mutationId, row.mutationId)).run()
          this.scheduleFlush(Math.min(30_000, 1000 * 2 ** Math.min(attempts, 5)))
          break // transport is down; stop this round
        }
      }
    } finally {
      this.flushing = false
    }
  }

  /** Remove our own already-applied outbox rows (keep conflicts + recent). */
  private async gcSent(): Promise<void> {
    const cutoff = new Date(Date.now() - 10 * 60_000).toISOString()
    this.db.delete(outbox).where(and(eq(outbox.status, 'sent'), lt(outbox.createdAt, cutoff))).run()
  }

  /** Human decision on a conflict: keep theirs (drop ours) or force-push ours on top. */
  resolveConflict(mutationId: string, strategy: 'theirs' | 'mine'): void {
    const rows = this.db.select().from(outbox).where(eq(outbox.mutationId, mutationId)).all()
    const row = rows[0]
    if (!row) return
    const now = new Date().toISOString()
    if (strategy === 'theirs') {
      this.db.delete(outbox).where(eq(outbox.mutationId, mutationId)).run()
      this.emit('conflict-resolved', { mutationId, strategy })
      return
    }
    // mine: rebased onto the current remote version; still version-checked server-side
    const ws = this.deps.activeWorkspace() ?? row.workspaceId
    const current = this.db
      .select()
      .from(sharedCache)
      .where(and(eq(sharedCache.workspaceId, ws), eq(sharedCache.recordType, row.recordType), eq(sharedCache.recordId, row.recordId)))
      .all()[0]
    this.db
      .update(outbox)
      .set({ status: 'pending', baseVersion: current?.version ?? 0, attempts: 0, updatedAt: now })
      .where(eq(outbox.mutationId, mutationId))
      .run()
    this.scheduleFlush(150)
    this.emit('conflict-resolved', { mutationId, strategy })
  }

  conflicts(): ConflictInfo[] {
    // pending conflicts are reconstructed from outbox rows (current from cache)
    const rows = this.db.select().from(outbox).where(eq(outbox.status, 'conflict')).all()
    return rows.map((row) => {
      const ws = this.deps.activeWorkspace() ?? row.workspaceId
      const current = this.db
        .select()
        .from(sharedCache)
        .where(and(eq(sharedCache.workspaceId, ws), eq(sharedCache.recordType, row.recordType), eq(sharedCache.recordId, row.recordId)))
        .all()[0]
      return {
        mutationId: row.mutationId,
        recordType: row.recordType,
        recordId: row.recordId,
        current: current
          ? {
              recordType: current.recordType,
              recordId: current.recordId,
              projectId: current.projectId,
              version: current.version,
              payload: (current.payload ?? {}) as Record<string, unknown>,
              updatedBy: current.updatedBy,
              updatedAt: current.updatedAt,
            }
          : {
              recordType: row.recordType,
              recordId: row.recordId,
              projectId: row.projectId,
              version: 0,
              payload: {},
              updatedBy: null,
              updatedAt: '',
            },
        ourPayload: (row.payload ?? {}) as Record<string, unknown>,
      }
    })
  }

  /* ================= inbound: mirror + events ================= */

  /** Apply an authoritative record into the local mirror (max version wins). */
  private applyRecord(ws: string, rec: SharedRecordDTO): void {
    const existing = this.db
      .select()
      .from(sharedCache)
      .where(and(eq(sharedCache.workspaceId, ws), eq(sharedCache.recordType, rec.recordType), eq(sharedCache.recordId, rec.recordId)))
      .all()[0]
    if (existing && existing.version >= rec.version && existing.updatedAt >= rec.updatedAt) {
      // stale or duplicate delivery — ignore (dedup)
      return
    }
    this.db
      .insert(sharedCache)
      .values({
        workspaceId: ws,
        recordType: rec.recordType,
        recordId: rec.recordId,
        projectId: rec.projectId,
        version: rec.version,
        payload: rec.payload,
        updatedBy: rec.updatedBy,
        updatedAt: rec.updatedAt,
      })
      .onConflictDoUpdate({
        target: [sharedCache.workspaceId, sharedCache.recordType, sharedCache.recordId],
        set: { version: rec.version, payload: rec.payload, updatedBy: rec.updatedBy, updatedAt: rec.updatedAt, projectId: rec.projectId },
      })
      .run()
    this.emit('record-applied', rec)
  }

  private removeRecord(ws: string, recordType: string, recordId: string): void {
    this.db
      .delete(sharedCache)
      .where(and(eq(sharedCache.workspaceId, ws), eq(sharedCache.recordType, recordType), eq(sharedCache.recordId, recordId)))
      .run()
    this.emit('record-removed', { workspaceId: ws, recordType, recordId })
  }

  cachedRecords(recordType: string, projectId?: string): SharedRecordDTO[] {
    const ws = this.deps.activeWorkspace()
    if (!ws) return []
    const where = projectId
      ? and(eq(sharedCache.workspaceId, ws), eq(sharedCache.recordType, recordType), eq(sharedCache.projectId, projectId))
      : and(eq(sharedCache.workspaceId, ws), eq(sharedCache.recordType, recordType))
    return this.db.select().from(sharedCache).where(where).all().map((r) => ({
      recordType: r.recordType,
      recordId: r.recordId,
      projectId: r.projectId,
      version: r.version,
      payload: (r.payload ?? {}) as Record<string, unknown>,
      updatedBy: r.updatedBy,
      updatedAt: r.updatedAt,
    }))
  }

  cursor(): number {
    const ws = this.deps.activeWorkspace()
    if (!ws) return 0
    const row = this.db.select().from(syncState).where(eq(syncState.key, CURSOR_KEY(ws))).all()[0]
    return row ? Number(row.value) || 0 : 0
  }

  private setCursor(value: number): void {
    const ws = this.deps.activeWorkspace()
    if (!ws) return
    this.db
      .insert(syncState)
      .values({ key: CURSOR_KEY(ws), value: String(value) })
      .onConflictDoUpdate({ target: syncState.key, set: { value: String(value) } })
      .run()
  }

  /** Coalesced re-fetch after record events (announcements carry no body). */
  private refreshTimer: ReturnType<typeof setTimeout> | null = null
  private scheduleRecordRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer)
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null
      void this.pull().catch(() => undefined)
    }, 250)
  }

  /** Initial load / reconciliation: pull records + backlog events. */
  async pull(): Promise<void> {
    const api = this.deps.api()
    const ws = this.deps.activeWorkspace()
    if (!api || !ws) return
    try {
      const res = await api.getRecords(ws)
      for (const rec of res.records) this.applyRecord(ws, rec)
      // The snapshot is complete and the hub hard-deletes, so anything cached but absent was deleted.
      // Required: the cursor jumps past those record.deleted events below, so replay alone would miss them.
      const live = new Set(res.records.map((r) => `${r.recordType}\u0000${r.recordId}`))
      for (const row of this.db.select().from(sharedCache).where(eq(sharedCache.workspaceId, ws)).all()) {
        if (!live.has(`${row.recordType}\u0000${row.recordId}`)) this.removeRecord(ws, row.recordType, row.recordId)
      }
      if (res.cursor > this.cursor()) this.setCursor(res.cursor)
      this.emit('pulled', { count: res.records.length })
      await this.replayEvents()
    } catch (e) {
      this.emit('sync-error', String(e))
    }
  }

  /** Reconnect replay: fetch events since our cursor and apply (dedup by version). */
  async replayEvents(): Promise<void> {
    const api = this.deps.api()
    const ws = this.deps.activeWorkspace()
    if (!api || !ws) return
    let since = this.cursor()
    for (let page = 0; page < 50; page++) {
      const res = await api.getEvents(ws, since, 500)
      if (res.events.length === 0) break
      this.applyEvents(ws, res.events)
      since = Math.max(...res.events.map((e) => e.eventId))
      this.setCursor(since)
      if (res.events.length < 500) break
    }
  }

  /** Apply a batch of workspace events. Duplicate delivery is safe (version checks). */
  applyEvents(ws: string, events: WorkspaceEventDTO[]): void {
    const seen = new Set<number>()
    for (const ev of events.sort((a, b) => a.eventId - b.eventId)) {
      if (seen.has(ev.eventId)) continue // in-batch dedup
      seen.add(ev.eventId)
      const p = ev.payload ?? {}
      if (ev.kind === 'record.created' || ev.kind === 'record.updated') {
        const rec = p['record'] as SharedRecordDTO | undefined
        if (rec) this.applyRecord(ws, rec)
        // hub events announce changes without the body — reconcile soon after
        this.scheduleRecordRefresh()
      } else if (ev.kind === 'record.deleted') {
        const rt = p['recordType'] as string | undefined
        const rid = p['recordId'] as string | undefined
        if (rt && rid) this.removeRecord(ws, rt, rid)
        this.scheduleRecordRefresh()
      }
      this.emit('event', ev)
    }
  }

  /* ================= WebSocket live subscription ================= */

  /** Resolved WebSocket constructor: Electron main has NO global WebSocket
   *  (plain Node does), so fall back to the `ws` package there. */
  private static wsCtor: (new (url: string) => WebSocket) | null = null
  private static async resolveWsCtor(): Promise<(new (url: string) => WebSocket) | null> {
    if (SyncService.wsCtor) return SyncService.wsCtor
    const g = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
    if (typeof g === 'function') {
      SyncService.wsCtor = g as unknown as new (url: string) => WebSocket
      return SyncService.wsCtor
    }
    try {
      const mod = (await import('ws')) as unknown as { WebSocket: new (url: string) => WebSocket }
      SyncService.wsCtor = mod.WebSocket
      return SyncService.wsCtor
    } catch {
      return null
    }
  }

  /** Connect the live event stream (async: resolves the WS constructor). */
  connectWs(): void {
    void this.connectWsAsync()
  }

  private async connectWsAsync(): Promise<void> {
    this.disconnectWs()
    const api = this.deps.api()
    const ws = this.deps.activeWorkspace()
    if (!api || !ws) return
    const Ctor = await SyncService.resolveWsCtor()
    if (!Ctor) {
      dbg('ws unavailable: no WebSocket implementation')
      return
    }
    const url = api.wsUrl(ws, this.cursor())
    if (!url) return
    try {
      dbg(`ws connecting: ${url.slice(0, 80)}...`)
      const socket = new Ctor(url)
      this.ws = socket
      socket.onopen = () => {
        this.wsBackoff = 1000
        dbg('ws OPEN')
        this.emit('ws-state', 'connected')
        void this.replayEvents().catch(() => undefined)
      }
      socket.onmessage = (msg: MessageEvent) => {
        try {
          dbg(`ws msg: ${String(msg.data).slice(0, 120)}`)
          const data = JSON.parse(String(msg.data)) as { type?: string; events?: WorkspaceEventDTO[] }
          if (data.type === 'events' && Array.isArray(data.events)) {
            this.applyEvents(ws, data.events)
            const maxId = Math.max(0, ...data.events.map((e) => e.eventId))
            if (maxId > this.cursor()) this.setCursor(maxId)
          } else if (data.type === 'hello') {
            const c = (data as { cursor?: number }).cursor
            if (typeof c === 'number' && c > this.cursor()) this.setCursor(c)
          }
        } catch {
          /* malformed frame: ignored */
        }
      }
      socket.onclose = (ev: CloseEvent) => {
        dbg(`ws CLOSE code=${ev.code}`)
        this.emit('ws-state', 'disconnected')
        this.ws = null
        this.wsTimer = setTimeout(() => {
          this.wsBackoff = Math.min(this.wsBackoff * 2, 30_000)
          this.connectWs()
          void this.pull()
        }, this.wsBackoff)
      }
      socket.onerror = () => {
        dbg('ws ERROR')
        socket.close()
      }
    } catch {
      this.emit('ws-state', 'error')
    }
  }

  disconnectWs(): void {
    if (this.wsTimer) clearTimeout(this.wsTimer)
    this.wsTimer = null
    if (this.ws) {
      try {
        this.ws.close()
      } catch {
        /* already closed */
      }
      this.ws = null
    }
  }

  /** Start the sync loop (called after hub login / workspace selection). */
  start(): void {
    this.stop()
    dbg('start()')
    void this.pull().then(() => dbg('pull done')).catch((e) => dbg(`pull FAILED ${String(e).slice(0, 200)}`))
    this.connectWs()
    // 10s bounded staleness: covers silent (half-open) websocket drops where
    // onclose never fires — a full reconnect cycle would otherwise wait for
    // the OS to notice the dead socket. GET /records is cursor-scoped, so
    // the frequent poll is cheap.
    this.pullTimer = setInterval(() => void this.pull(), 10_000)
    this.scheduleFlush(2000)
  }

  stop(): void {
    this.disconnectWs()
    if (this.pullTimer) clearInterval(this.pullTimer)
    this.pullTimer = null
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = null
  }
}
