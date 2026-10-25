/**
 * Folder indexer: full scan, hash-based incremental reindex, and a recursive
 * fs.watch for background change detection. Read-only on the source tree —
 * it only ever opens files for reading.
 */
import { createHash } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { extname, join, relative } from 'node:path'
import { containsSecret, isExcludedDir, isExcludedFile, isExcludedRelPath, toPosix } from './policy.js'
import type { ChunkInput, FolderRow, KnowledgeStore, SymbolInput } from './store.js'
import { docxToText } from './docx.js'

const TEXT_KINDS: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
  '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
  '.lua': 'luau', '.luau': 'luau', '.py': 'python',
  '.json': 'json', '.yaml': 'yaml', '.yml': 'yaml', '.toml': 'toml',
  '.md': 'markdown', '.mdx': 'markdown', '.txt': 'text', '.html': 'html', '.htm': 'html', '.css': 'css',
  '.srt': 'transcript', '.vtt': 'transcript',
}
// binaries are indexed as metadata only (path, size, hash) — except DOCX, whose text is extracted (see textOf)
const BINARY_KINDS: Record<string, string> = {
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image', '.webp': 'image', '.svg': 'image', '.psd': 'image',
  '.pdf': 'pdf', '.docx': 'docx', '.mp4': 'video', '.mov': 'video', '.mkv': 'video', '.webm': 'video',
  '.rbxl': 'roblox-place', '.rbxlx': 'roblox-place', '.rbxm': 'roblox-model', '.rbxmx': 'roblox-model',
}

const MAX_TEXT_BYTES = 1_000_000
const CHUNK_LINES = 60

export function classify(relPath: string): { kind: string; text: boolean } | null {
  const ext = extname(relPath).toLowerCase()
  if (TEXT_KINDS[ext]) return { kind: TEXT_KINDS[ext], text: true }
  if (BINARY_KINDS[ext]) return { kind: BINARY_KINDS[ext], text: false }
  return null
}

const SYMBOL_RULES: Record<string, { re: RegExp; kind: string }[]> = {
  typescript: [
    { re: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][\w$]*)/, kind: 'function' },
    { re: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
    { re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: 'interface' },
    { re: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*[=<]/, kind: 'type' },
    { re: /^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/, kind: 'enum' },
    { re: /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/, kind: 'function' },
  ],
  python: [
    { re: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, kind: 'function' },
    { re: /^\s*class\s+([A-Za-z_]\w*)/, kind: 'class' },
  ],
  luau: [
    { re: /^\s*(?:local\s+)?function\s+([A-Za-z_][\w.:]*)/, kind: 'function' },
    { re: /^\s*(?:local\s+)?([A-Za-z_][\w.]*)\s*=\s*function\b/, kind: 'function' },
    { re: /^\s*(?:export\s+)?type\s+([A-Za-z_]\w*)/, kind: 'type' },
  ],
}
SYMBOL_RULES.javascript = SYMBOL_RULES.typescript!

export function extractSymbols(kind: string, lines: string[]): SymbolInput[] {
  const rules = SYMBOL_RULES[kind]
  if (!rules) return []
  const out: SymbolInput[] = []
  lines.forEach((line, i) => {
    for (const { re, kind: k } of rules) {
      const m = re.exec(line)
      if (m?.[1]) { out.push({ name: m[1], kind: k, line: i + 1 }); break }
    }
  })
  return out
}

/** Searchable text of a file, or null when only metadata can be indexed. */
function textOf(cls: { kind: string; text: boolean }, buf: Buffer): string | null {
  if (buf.length === 0) return null
  if (cls.kind === 'docx') return docxToText(buf)
  // shortcut: PDF text is not extracted (needs a parser dependency); PDFs are indexed as metadata only
  if (!cls.text || buf.subarray(0, 8192).includes(0)) return null
  return buf.toString('utf8')
}

function chunk(lines: string[]): ChunkInput[] {
  const out: ChunkInput[] = []
  for (let i = 0; i < lines.length; i += CHUNK_LINES) out.push({ lineStart: i + 1, text: lines.slice(i, i + CHUNK_LINES).join('\n') })
  return out
}

export interface IndexProgress { folderId: string; scanned: number; changed: number; removed: number; done: boolean }

export class FolderIndexer {
  private watchers = new Map<string, FSWatcher>()
  private pending = new Map<string, Set<string>>()
  private timers = new Map<string, NodeJS.Timeout>()

  constructor(private store: KnowledgeStore, private onProgress: (p: IndexProgress) => void = () => {}) {}

  private excludes(folder: FolderRow): string[] {
    try { return JSON.parse(folder.excludes) as string[] } catch { return [] }
  }

  /** Full scan; unchanged files (same size+mtime, or same hash) are skipped. Removes index rows for files gone from disk. */
  async scan(folder: FolderRow): Promise<IndexProgress> {
    const extra = this.excludes(folder)
    const progress: IndexProgress = { folderId: folder.id, scanned: 0, changed: 0, removed: 0, done: false }
    this.store.setFolderStatus(folder.id, 'indexing')
    try {
      const seen = new Set<string>()
      const walk = async (dir: string): Promise<void> => {
        const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
        for (const e of entries) {
          // Symlinks are never followed: no way to escape the authorized root.
          if (e.isSymbolicLink()) continue
          const abs = join(dir, e.name)
          if (e.isDirectory()) {
            if (!isExcludedDir(e.name, extra)) await walk(abs)
          } else if (e.isFile() && !isExcludedFile(e.name, extra)) {
            const rel = toPosix(relative(folder.root_path, abs))
            if (!classify(rel)) continue
            seen.add(rel)
            progress.scanned++
            if (await this.indexFile(folder, rel)) progress.changed++
            if (progress.scanned % 200 === 0) this.onProgress({ ...progress })
          }
        }
      }
      await walk(folder.root_path)
      for (const rel of this.store.listFilePaths(folder.id)) {
        if (!seen.has(rel)) { this.store.deleteFile(folder.id, rel); progress.removed++ }
      }
      this.store.setFolderStatus(folder.id, 'idle', null, true)
    } catch (err) {
      this.store.setFolderStatus(folder.id, 'error', String(err))
      throw err
    }
    progress.done = true
    this.onProgress({ ...progress })
    return progress
  }

  /** Index (or drop) one file. Returns true if the index changed. */
  async indexFile(folder: FolderRow, rel: string): Promise<boolean> {
    const extra = this.excludes(folder)
    const cls = classify(rel)
    if (!cls || isExcludedRelPath(rel, extra)) return this.store.deleteFile(folder.id, rel)
    const abs = join(folder.root_path, rel)
    const st = await lstat(abs).catch(() => null)
    if (!st || !st.isFile()) return this.store.deleteFile(folder.id, rel)

    const prev = this.store.getFile(folder.id, rel)
    if (prev && prev.size === st.size && prev.mtime_ms === Math.trunc(st.mtimeMs)) return false

    let buf: Buffer
    try {
      buf = cls.text && st.size > MAX_TEXT_BYTES ? Buffer.alloc(0) : await readFile(abs)
    } catch (err) {
      this.store.upsertFile(folder.id, rel, { kind: cls.kind, size: st.size, mtimeMs: Math.trunc(st.mtimeMs), hash: '', status: 'error', error: String(err) }, [], [])
      return true
    }
    const hash = buf.length ? createHash('sha256').update(buf).digest('hex') : `size:${st.size}:${Math.trunc(st.mtimeMs)}`
    const meta = { kind: cls.kind, size: st.size, mtimeMs: Math.trunc(st.mtimeMs), hash }
    if (prev && prev.hash === hash) {
      this.store.upsertFile(folder.id, rel, { ...meta, status: prev.status, error: prev.error }, ...this.contentFor(cls, buf))
      return false
    }
    const text = textOf(cls, buf)
    if (text === null) {
      this.store.upsertFile(folder.id, rel, { ...meta, status: 'metadata-only' }, [], [])
      return true
    }
    if (containsSecret(text)) {
      this.store.upsertFile(folder.id, rel, { ...meta, status: 'skipped-secret' }, [], [])
      return true
    }
    this.store.upsertFile(folder.id, rel, { ...meta, status: 'indexed' }, ...this.contentFor(cls, buf))
    return true
  }

  private contentFor(cls: { kind: string; text: boolean }, buf: Buffer): [ChunkInput[], SymbolInput[]] {
    const text = textOf(cls, buf)
    if (text === null || containsSecret(text)) return [[], []]
    const lines = text.split(/\r?\n/)
    return [chunk(lines), extractSymbols(cls.kind, lines)]
  }

  /** Start background change detection (debounced, coalesced per path). */
  watch(folder: FolderRow, debounceMs = 300): void {
    if (this.watchers.has(folder.id)) return
    const w = watch(folder.root_path, { recursive: true }, (_ev, name) => {
      if (!name) return
      const rel = toPosix(name.toString())
      if (isExcludedRelPath(rel, this.excludes(folder))) return
      const set = this.pending.get(folder.id) ?? new Set<string>()
      set.add(rel)
      this.pending.set(folder.id, set)
      clearTimeout(this.timers.get(folder.id))
      this.timers.set(folder.id, setTimeout(() => void this.flush(folder), debounceMs))
    })
    w.on('error', (err) => this.store.setFolderStatus(folder.id, 'error', String(err)))
    this.watchers.set(folder.id, w)
  }

  private async flush(folder: FolderRow): Promise<void> {
    const rels = [...(this.pending.get(folder.id) ?? [])]
    this.pending.delete(folder.id)
    let changed = 0
    for (const rel of rels) {
      // A changed directory name (rename/delete of a dir) → reconcile with a scan.
      if (!classify(rel)) {
        if (extname(rel) === '') { await this.scan(folder); return }
        continue
      }
      if (await this.indexFile(folder, rel)) changed++
    }
    this.store.setFolderStatus(folder.id, 'idle', null, true)
    this.onProgress({ folderId: folder.id, scanned: rels.length, changed, removed: 0, done: true })
  }

  unwatch(folderId: string): void {
    this.watchers.get(folderId)?.close()
    this.watchers.delete(folderId)
    clearTimeout(this.timers.get(folderId))
  }

  close(): void {
    for (const id of [...this.watchers.keys()]) this.unwatch(id)
  }
}
