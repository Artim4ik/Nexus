/** Build/refresh the Graphify graph of one connected folder and record it in the knowledge store. */
import { join } from 'node:path'
import type { FolderRow, GraphRow, KnowledgeStore } from '../knowledge/store.js'
import { luauCoverageGaps } from './adapter.js'
import { readGraph, type GraphifyRuntime } from './runtime.js'

export async function buildFolderGraph(store: KnowledgeStore, runtime: GraphifyRuntime, folder: FolderRow, graphsRoot: string, version: string | null): Promise<GraphRow> {
  const outDir = join(graphsRoot, folder.id)
  const prev = store.getGraph(folder.workspace_id, folder.id)
  const indexRev = store.getFolder(folder.workspace_id, folder.id)?.last_indexed_at ?? null
  const base: GraphRow = {
    folder_id: folder.id, engine: 'graphify', version, status: 'building', graph_path: join(outDir, 'graph.json'),
    built_at: prev?.built_at ?? null, duration_ms: prev?.duration_ms ?? null, nodes: prev?.nodes ?? 0, edges: prev?.edges ?? 0,
    warnings: prev?.warnings ?? '[]', gaps: prev?.gaps ?? '[]', error: null, index_rev_at_build: prev?.index_rev_at_build ?? null,
  }
  store.putGraph(base)
  // --force: files deleted from the folder must leave the graph (Graphify otherwise refuses to shrink graph.json)
  const res = await runtime.update(folder.root_path, outDir, { force: true })
  const graph = readGraph(outDir)
  const gaps = graph ? luauCoverageGaps(graph, store.symbolsForFolder(folder.id)) : []
  const partial = gaps.length > 0 || res.warnings.some((w) => /partially extracted|syntax error/i.test(w))
  const row: GraphRow = res.ok && graph
    ? { ...base, status: partial ? 'partial' : 'ready', built_at: new Date().toISOString(), duration_ms: res.durationMs, nodes: res.nodes, edges: res.edges, warnings: JSON.stringify(res.warnings), gaps: JSON.stringify(gaps), index_rev_at_build: indexRev }
    : { ...base, status: 'error', error: res.error ?? 'graph.json missing or unreadable', warnings: JSON.stringify(res.warnings) }
  store.putGraph(row)
  return row
}
