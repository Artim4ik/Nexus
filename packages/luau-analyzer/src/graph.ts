/**
 * Graph construction helpers: stable node ids, path normalization and a
 * deduplicating graph builder.
 *
 * Nodes are deduplicated by id (first definition wins); edges are unique by
 * the (from, to, kind) triple (first occurrence wins, including its source
 * location). Insertion order is preserved so output is deterministic for a
 * given input order.
 */
import type { CodeEdge, CodeEdgeKind, CodeGraph, CodeNode, CodeNodeKind } from '@nexus/shared'

export type GraphWarning = CodeGraph['warnings'][number]

/** Normalize a file path for stable ids: forward slashes, collapsed duplicates, no leading "./". */
export function normalizeFilePath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\.\//, '')
}

/**
 * Normalize a Studio instance path for matching: strips a leading `game.`
 * (or `game/`) and converts both `.` and `\` separators to `/` segments.
 * Matching against this form is case-sensitive by design.
 */
export function normalizeInstancePath(instancePath: string): string {
  let p = instancePath.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  if (p.startsWith('game.')) p = p.slice('game.'.length)
  else if (p.startsWith('game/')) p = p.slice('game/'.length)
  p = p.replace(/\./g, '/')
  p = p.replace(/\/{2,}/g, '/')
  while (p.startsWith('/')) p = p.slice(1)
  while (p.endsWith('/')) p = p.slice(0, -1)
  return p
}

/** Stable id for a source-file node. */
export function fileIdFor(filePath: string): string {
  return `file:${normalizeFilePath(filePath)}`
}

/** Display name for a file node: instance-path leaf when known, else file basename. */
export function fileDisplayName(file: { filePath: string; instancePath?: string }): string {
  if (file.instancePath !== undefined && file.instancePath !== '') {
    const parts = normalizeInstancePath(file.instancePath).split('/')
    const leaf = parts[parts.length - 1]
    if (leaf !== undefined && leaf !== '') return leaf
  }
  const norm = normalizeFilePath(file.filePath)
  const base = norm.split('/').pop() ?? norm
  return base.replace(/\.(luau|lua)$/i, '')
}

/** Dedup key for an edge: the (from, to, kind) triple. */
export function edgeKey(from: string, to: string, kind: CodeEdgeKind): string {
  return `${from}\u0000${to}\u0000${kind}`
}

export class GraphBuilder {
  private readonly nodes = new Map<string, CodeNode>()
  private readonly edges = new Map<string, CodeEdge>()
  private readonly warnings: GraphWarning[] = []

  addNode(node: CodeNode): void {
    if (!this.nodes.has(node.id)) this.nodes.set(node.id, node)
  }

  hasNode(id: string): boolean {
    return this.nodes.has(id)
  }

  /** Patch a node's kind (used to finalize file-node kinds after analysis). */
  setNodeKind(id: string, kind: CodeNodeKind): void {
    const node = this.nodes.get(id)
    if (node !== undefined) node.kind = kind
  }

  /** Add an edge unless an identical (from, to, kind) edge exists. Returns true when inserted. */
  addEdge(edge: CodeEdge): boolean {
    const key = edgeKey(edge.from, edge.to, edge.kind)
    if (this.edges.has(key)) return false
    this.edges.set(key, edge)
    return true
  }

  addWarning(warning: GraphWarning): void {
    this.warnings.push(warning)
  }

  /** Number of edges of `kind` pointing at `to` (used for incoming-require counts). */
  countEdgesTo(to: string, kind: CodeEdgeKind): number {
    let count = 0
    for (const edge of this.edges.values()) {
      if (edge.to === to && edge.kind === kind) count++
    }
    return count
  }

  build(): CodeGraph {
    return {
      nodes: [...this.nodes.values()],
      edges: [...this.edges.values()],
      warnings: [...this.warnings],
      generatedAt: new Date().toISOString(),
    }
  }
}
