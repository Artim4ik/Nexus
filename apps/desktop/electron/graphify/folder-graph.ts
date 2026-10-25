/** Build/refresh the Graphify graph of one connected folder and record it in the knowledge store. */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FolderRow, GraphRow, KnowledgeStore } from '../knowledge/store.js'
import { isExcludedRelPath } from '../knowledge/policy.js'
import { luauCoverageGaps } from './adapter.js'
import { readGraph, type GraphifyGraph, type GraphifyRuntime } from './runtime.js'

/** The graph NEXUS serves (agents, Graphify MCP, Visual Brain): Graphify's output minus anything the index policy keeps out. */
export const SERVED_GRAPH = 'graph.nexus.json'

/**
 * Graphify scans the raw folder with its own rules; drop nodes from files the
 * NEXUS index excluded or skipped as secret (and edges touching them), so the
 * graph never reveals names/paths the knowledge policy hides.
 */
export function filterGraph(graph: GraphifyGraph, store: KnowledgeStore, folder: FolderRow): GraphifyGraph {
  let excludes: string[] = []
  try { excludes = JSON.parse(folder.excludes) as string[] } catch { /* default rules only */ }
  const allowed = (path: string | undefined) => {
    if (!path) return true // concept nodes have no file
    if (isExcludedRelPath(path, excludes)) return false
    const f = store.getFile(folder.id, path)
    return !f || f.status === 'indexed' || f.status === 'metadata-only' // unindexed kinds (e.g. .go) stay; secrets/errors go
  }
  const nodes = graph.nodes.filter((n) => allowed(n.source_file))
  const keep = new Set(nodes.map((n) => n.id))
  return { ...graph, nodes, links: graph.links.filter((l) => keep.has(l.source) && keep.has(l.target)) }
}

export async function buildFolderGraph(store: KnowledgeStore, runtime: GraphifyRuntime, folder: FolderRow, graphsRoot: string, version: string | null): Promise<GraphRow> {
  const outDir = join(graphsRoot, folder.id)
  const prev = store.getGraph(folder.workspace_id, folder.id)
  const indexRev = store.getFolder(folder.workspace_id, folder.id)?.last_indexed_at ?? null
  const base: GraphRow = {
    folder_id: folder.id, engine: 'graphify', version, status: 'building', graph_path: join(outDir, SERVED_GRAPH),
    built_at: prev?.built_at ?? null, duration_ms: prev?.duration_ms ?? null, nodes: prev?.nodes ?? 0, edges: prev?.edges ?? 0,
    warnings: prev?.warnings ?? '[]', gaps: prev?.gaps ?? '[]', error: null, index_rev_at_build: prev?.index_rev_at_build ?? null,
  }
  store.putGraph(base)
  // --force: files deleted from the folder must leave the graph (Graphify otherwise refuses to shrink graph.json)
  const res = await runtime.update(folder.root_path, outDir, { force: true })
  const raw = readGraph(outDir)
  const graph = raw ? filterGraph(raw, store, folder) : null
  if (graph) writeFileSync(join(outDir, SERVED_GRAPH), JSON.stringify(graph))
  const gaps = graph ? luauCoverageGaps(graph, store.symbolsForFolder(folder.id)) : []
  const partial = gaps.length > 0 || res.warnings.some((w) => /partially extracted|syntax error/i.test(w))
  const row: GraphRow = res.ok && graph
    ? { ...base, status: partial ? 'partial' : 'ready', built_at: new Date().toISOString(), duration_ms: res.durationMs, nodes: graph.nodes.length, edges: graph.links.length, warnings: JSON.stringify(res.warnings), gaps: JSON.stringify(gaps), index_rev_at_build: indexRev }
    : { ...base, status: 'error', error: res.error ?? 'graph.json missing or unreadable', warnings: JSON.stringify(res.warnings) }
  store.putGraph(row)
  return row
}
