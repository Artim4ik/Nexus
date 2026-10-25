/**
 * Knowledge sharing over the NEXUS Hub (existing shared-records sync: outbox,
 * idempotent mutations, version-conflict detection, offline queue).
 *
 * Policy per folder:
 *   local             → nothing leaves this machine (and a previous share is withdrawn)
 *   shared-metadata   → project-relative paths, kinds, sizes, revisions, hashes
 *   shared-knowledge  → + symbols, + knowledge entries citing only shared folders
 *   shared-files      → treated as shared-knowledge here; full-file sharing is not implemented
 * Absolute paths and file contents are never sent. Secret/excluded files never enter the index, so never leave.
 */
import { isRemoteFolder, type FolderRow, type KnowledgeEntry, type KnowledgeStore, type SyncPolicy } from './store.js'

export interface ShareSync {
  enqueue(input: { op?: 'upsert' | 'delete'; recordType: string; recordId: string; projectId?: string | null; payload?: Record<string, unknown> }): string
  cachedRecords(recordType: string): Array<{ recordId: string; payload: Record<string, unknown>; updatedBy: string | null }>
}

const MAX_PAYLOAD = 240 * 1024 // Hub caps a record at 256 KiB
const RANK: Record<SyncPolicy, number> = { local: 0, 'shared-metadata': 1, 'shared-knowledge': 2, 'shared-files': 2 }

export class KnowledgeShare {
  private published = new Map<string, string>() // recordId → fingerprint, to skip no-op mutations

  constructor(private store: KnowledgeStore, private sync: ShareSync) {}

  /** Folder metadata record, trimmed to the Hub's payload cap. */
  private folderPayload(f: FolderRow): Record<string, unknown> {
    const withSymbols = RANK[f.sync_policy] >= 2
    const symbols = withSymbols ? this.store.symbolsForFolder(f.id) : []
    const byPath = new Map<string, Array<{ name: string; kind: string; line: number }>>()
    for (const s of symbols) (byPath.get(s.path) ?? byPath.set(s.path, []).get(s.path)!).push({ name: s.name, kind: s.kind, line: s.line })
    const rows = this.store.raw.prepare(`SELECT rel_path, kind, size, revision, hash FROM files WHERE folder_id = ? AND status IN ('indexed', 'metadata-only') ORDER BY rel_path`)
      .all(f.id) as Array<{ rel_path: string; kind: string; size: number; revision: number; hash: string }>
    const files: Array<Record<string, unknown>> = []
    let size = 2000
    let truncated = false
    for (const r of rows) {
      const entry = { path: r.rel_path, kind: r.kind, size: r.size, revision: r.revision, hash: r.hash, ...(withSymbols ? { symbols: byPath.get(r.rel_path) ?? [] } : {}) }
      size += JSON.stringify(entry).length
      if (size > MAX_PAYLOAD) { truncated = true; break }
      files.push(entry)
    }
    return { folderId: f.id, label: f.label, machineId: f.machine_id, syncPolicy: f.sync_policy, lastIndexedAt: f.last_indexed_at, files, truncated, totalFiles: rows.length }
  }

  private put(recordType: string, recordId: string, payload: Record<string, unknown> | null, projectId: string | null = null): void {
    const fp = payload ? JSON.stringify(payload) : 'deleted'
    if (this.published.get(recordId) === fp) return
    if (!payload && !this.published.has(recordId) && !this.sync.cachedRecords(recordType).some((r) => r.recordId === recordId)) return
    this.sync.enqueue(payload ? { recordType, recordId, projectId, payload } : { op: 'delete', recordType, recordId })
    this.published.set(recordId, fp)
  }

  /** Can this entry leave the machine? Every cited folder must be shared at knowledge level, and agent guesses need a citation. */
  private shareable(workspaceId: string, e: KnowledgeEntry): boolean {
    if (e.sourceRefs.length === 0) return e.author === 'user'
    return e.sourceRefs.every((r) => {
      const f = this.store.getFolder(workspaceId, r.folderId)
      return !!f && !isRemoteFolder(f) && RANK[f.sync_policy] >= 2
    })
  }

  /** Push this machine's shareable state; idempotent, call after indexing / policy changes / periodically. */
  publish(workspaceId: string): { folders: number; knowledge: number } {
    let folders = 0
    let knowledge = 0
    for (const f of this.store.listFolders(workspaceId)) {
      if (isRemoteFolder(f)) continue
      const id = `folder:${f.id}`
      if (f.sync_policy === 'local') this.put('folder_index', id, null)
      else { this.put('folder_index', id, this.folderPayload(f), f.project_id); folders++ }
    }
    for (const e of this.store.listKnowledge(workspaceId, { limit: 1000 })) {
      if (e.author.startsWith('hub:')) continue // mirrored from a teammate, not ours to publish
      const id = `knowledge:${e.id}`
      if (this.shareable(workspaceId, e)) {
        const { staleRefs: _s, ...rest } = e
        this.put('knowledge_entry', id, rest as unknown as Record<string, unknown>)
        knowledge++
      } else this.put('knowledge_entry', id, null)
    }
    return { folders, knowledge }
  }

  /** Mirror teammates' shared folders and knowledge from the local sync cache (works offline from the last pull). */
  importRemote(workspaceId: string): { folders: number; knowledge: number } {
    const remoteFolderIds = new Set<string>()
    for (const r of this.sync.cachedRecords('folder_index')) {
      const p = r.payload as { folderId: string; machineId: string; label: string; syncPolicy: SyncPolicy; lastIndexedAt: string | null; files: never[] }
      const local = this.store.getFolder(workspaceId, p.folderId)
      if (local && !isRemoteFolder(local)) continue // our own record echoed back
      this.store.upsertRemoteFolder(workspaceId, p)
      remoteFolderIds.add(p.folderId)
    }
    for (const f of this.store.listFolders(workspaceId)) if (isRemoteFolder(f) && !remoteFolderIds.has(f.id)) this.store.removeRemoteFolder(workspaceId, f.id)
    let knowledge = 0
    const live = new Set<string>()
    for (const r of this.sync.cachedRecords('knowledge_entry')) {
      const e = r.payload as unknown as Omit<KnowledgeEntry, 'staleRefs'>
      live.add(e.id)
      const mine = this.store.getKnowledge(workspaceId, e.id)
      if (mine && !mine.author.startsWith('hub:')) continue
      this.store.upsertRemoteKnowledge(workspaceId, { ...e, author: `hub:${e.author}` })
      knowledge++
    }
    // a teammate withdrew the share (or set the folder back to local): drop our mirror
    for (const e of this.store.listKnowledge(workspaceId, { limit: 5000 })) {
      if (e.author.startsWith('hub:') && !live.has(e.id)) this.store.deleteKnowledge(workspaceId, e.id)
    }
    return { folders: remoteFolderIds.size, knowledge }
  }
}
