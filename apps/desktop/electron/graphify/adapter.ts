/**
 * GraphifyAdapter: Graphify graph.json → NEXUS views and queries, keeping
 * provenance. Graphify's own confidence labels (EXTRACTED / INFERRED /
 * AMBIGUOUS) are passed through unchanged; NEXUS_VERIFIED is only ever set by
 * NEXUS when a relation is independently confirmed by the native analyzer.
 */
import type { CodeGraph } from '@nexus/shared'
import type { GraphifyGraph, GraphifyLink, GraphifyNode } from './runtime.js'

export type Provenance = 'EXTRACTED' | 'INFERRED' | 'AMBIGUOUS' | 'NEXUS_VERIFIED' | 'NEXUS_NATIVE'

export interface ViewNode { id: string; kind: string; name: string; filePath?: string; line?: number; source: 'native' | 'graphify' | 'both' }
export interface ViewEdge { from: string; to: string; kind: string; provenance: Provenance; filePath?: string; line?: number }
export interface ViewGraph { nodes: ViewNode[]; edges: ViewEdge[]; conflicts: string[]; warnings: string[] }

const lineOf = (loc?: string) => (loc && /^L(\d+)/.test(loc) ? Number(loc.slice(1).split(/\D/)[0]) : undefined)
const isFileNode = (n: GraphifyNode) => !!n.source_file && n.label === n.source_file.split('/').pop()

/** Graphify-only overlay. */
export function graphifyView(g: GraphifyGraph): ViewGraph {
  return {
    nodes: g.nodes.map((n) => ({
      id: `gfy:${n.id}`, kind: isFileNode(n) ? 'file' : n.file_type === 'code' ? 'symbol' : n.file_type ?? 'concept',
      name: n.label, filePath: n.source_file || undefined, line: lineOf(n.source_location), source: 'graphify',
    })),
    edges: g.links.map((e) => ({ from: `gfy:${e.source}`, to: `gfy:${e.target}`, kind: e.relation, provenance: e.confidence, filePath: e.source_file, line: lineOf(e.source_location) })),
    conflicts: [],
    warnings: [],
  }
}

/**
 * Combined overlay: native NEXUS graph is the base (Roblox semantics: remotes,
 * services, datastores, analytics); Graphify file nodes merge into native file
 * nodes with the same path; Graphify symbols hang off them. File→file
 * dependencies found by only one side are listed as conflicts, not hidden.
 */
export function combinedView(native: CodeGraph, g: GraphifyGraph): ViewGraph {
  const nodes = new Map<string, ViewNode>()
  const nativeByPath = new Map<string, string>()
  for (const n of native.nodes) {
    nodes.set(n.id, { id: n.id, kind: n.kind, name: n.name, filePath: n.filePath, source: 'native' })
    if (n.filePath) nativeByPath.set(n.filePath, n.id)
  }
  const map = new Map<string, string>() // graphify id → view id
  for (const n of g.nodes) {
    const nativeId = isFileNode(n) && n.source_file ? nativeByPath.get(n.source_file) : undefined
    if (nativeId) {
      map.set(n.id, nativeId)
      nodes.get(nativeId)!.source = 'both'
    } else {
      const id = `gfy:${n.id}`
      map.set(n.id, id)
      nodes.set(id, { id, kind: isFileNode(n) ? 'file' : 'symbol', name: n.label, filePath: n.source_file || undefined, line: lineOf(n.source_location), source: 'graphify' })
    }
  }

  const fileOf = (viewId: string) => nodes.get(viewId)?.filePath
  const nativeDeps = new Set(native.edges.filter((e) => e.kind === 'requires').map((e) => `${fileOf(e.from)}→${fileOf(e.to)}`))
  const gfyDeps = new Set(g.links.filter((e) => e.relation === 'imports' || e.relation === 'imports_from').map((e) => `${fileOf(map.get(e.source)!)}→${fileOf(map.get(e.target)!)}`))

  const edges: ViewEdge[] = native.edges.map((e) => ({
    from: e.from, to: e.to, kind: e.kind, filePath: e.source?.filePath, line: e.source?.line,
    provenance: e.kind === 'requires' && gfyDeps.has(`${fileOf(e.from)}→${fileOf(e.to)}`) ? 'NEXUS_VERIFIED' : 'NEXUS_NATIVE',
  }))
  for (const e of g.links) {
    const from = map.get(e.source)
    const to = map.get(e.target)
    if (!from || !to || from === to) continue
    edges.push({ from, to, kind: e.relation, provenance: e.confidence, filePath: e.source_file, line: lineOf(e.source_location) })
  }

  const conflicts: string[] = []
  for (const d of nativeDeps) if (!gfyDeps.has(d) && !d.includes('undefined')) conflicts.push(`native requires ${d} — not found by Graphify`)
  for (const e of g.links) {
    if (e.relation !== 'imports') continue
    const t = g.nodes.find((n) => n.id === e.target)
    if (t && !t.source_file) conflicts.push(`Graphify import "${t.label}" from ${e.source_file} is unresolved (no file)`)
  }
  return { nodes: [...nodes.values()], edges, conflicts, warnings: native.warnings.map((w) => w.message) }
}

/**
 * Luau coverage: functions NEXUS's own symbol pass finds in a file that Graphify
 * did not extract. A missing entry means "Graphify did not see it", never
 * "the function does not exist".
 */
export function luauCoverageGaps(g: GraphifyGraph, nexusSymbols: Array<{ path: string; name: string; line: number; kind: string }>): Array<{ path: string; name: string; line: number }> {
  const seen = new Set(g.nodes.map((n) => `${n.source_file}|${n.label.replace(/\(\)$/, '').split(/[.:]/).pop()}`))
  return nexusSymbols
    .filter((s) => s.kind === 'function' && /\.luau?$/.test(s.path))
    .filter((s) => !seen.has(`${s.path}|${s.name.split(/[.:]/).pop()}`))
    .map(({ path, name, line }) => ({ path, name, line }))
}

/** Focused subgraph for agents: nodes matching `query` plus `depth` hops of neighbours. */
export function neighborhood(g: GraphifyGraph, query: string, depth = 1, limit = 60): { matches: GraphifyNode[]; nodes: GraphifyNode[]; edges: GraphifyLink[] } {
  const q = query.toLowerCase()
  const matches = g.nodes.filter((n) => n.label.toLowerCase().includes(q) || n.source_file?.toLowerCase() === q).slice(0, 10)
  const keep = new Set(matches.map((n) => n.id))
  let frontier = [...keep]
  for (let d = 0; d < depth && keep.size < limit; d++) {
    const next: string[] = []
    for (const e of g.links) {
      for (const [a, b] of [[e.source, e.target], [e.target, e.source]] as const) {
        if (frontier.includes(a) && !keep.has(b) && keep.size < limit) { keep.add(b); next.push(b) }
      }
    }
    frontier = next
  }
  return {
    matches,
    nodes: g.nodes.filter((n) => keep.has(n.id)),
    edges: g.links.filter((e) => keep.has(e.source) && keep.has(e.target)),
  }
}
