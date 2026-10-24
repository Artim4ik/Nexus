/**
 * @nexus/luau-analyzer — Luau static analysis for the Visual Brain code graph.
 *
 * `analyzeProject` turns a set of Luau source files into a CodeGraph: file /
 * remote / datastore / event / service nodes plus requires, fires, listens,
 * invokes, handles, creates, tracks, reads, writes and uses_service edges.
 */
import type { CodeGraph, CodeNode, CodeNodeKind } from '@nexus/shared'
import { GraphBuilder } from './graph.js'
import {
  buildProjectIndex,
  createGlobalSymbols,
  runDeclarationPass,
  runUsagePass,
  type FileScan,
  type GlobalSymbols,
  type ProjectIndex,
  type ScanSink,
} from './detectors.js'

export interface SourceFile {
  /** Rojo-style path on disk; drives the `file:` node id and kind-by-extension defaults. */
  filePath: string
  source: string
  /** Studio instance path (e.g. `ReplicatedStorage/Shared/Config`); enables require resolution. */
  instancePath?: string
  kind?: 'module' | 'script' | 'localscript'
}

export function analyzeProject(files: SourceFile[]): CodeGraph {
  const builder = new GraphBuilder()
  const index: ProjectIndex = buildProjectIndex(files)
  const globals: GlobalSymbols = createGlobalSymbols()

  // File nodes first, with base kinds; kinds are finalized after all passes.
  for (const scan of index.scans) {
    const node: CodeNode = {
      id: scan.fileId,
      kind: scan.baseKind,
      name: scan.displayName,
      filePath: scan.file.filePath,
      lines: scan.lines.length,
    }
    if (scan.file.instancePath !== undefined) node.instancePath = scan.file.instancePath
    builder.addNode(node)
  }

  // Phase 1 (per file): bindings, requires, creations — fills global symbol sets.
  for (const scan of index.scans) {
    runDeclarationPass(scan, index, globals, makeSink(builder, scan))
  }
  // Phase 2 (per file): usages, with project-wide knowledge of remote/datastore names.
  for (const scan of index.scans) {
    runUsagePass(scan, globals, makeSink(builder, scan))
  }
  // Phase 3: finalize file kinds (ui_controller / gameplay_system overrides).
  for (const scan of index.scans) {
    const incomingRequires = builder.countEdgesTo(scan.fileId, 'requires')
    builder.setNodeKind(scan.fileId, finalFileKind(scan, incomingRequires))
  }

  return builder.build()
}

function makeSink(builder: GraphBuilder, scan: FileScan): ScanSink {
  return {
    addNode: (node) => {
      builder.addNode(node)
    },
    addEdge: (from, to, kind, line) => {
      builder.addEdge({ from, to, kind, source: { filePath: scan.file.filePath, line } })
    },
    addWarning: (message, line) => {
      builder.addWarning({ message, filePath: scan.file.filePath, line })
    },
  }
}

/**
 * Final node kind for a file:
 *  - LocalScripts that create UI or touch PlayerGui become ui_controller;
 *  - server Scripts under ServerScriptService with no incoming requires become
 *    gameplay_system when named *Service/*System or when they require >= 3 modules.
 */
function finalFileKind(scan: FileScan, incomingRequires: number): CodeNodeKind {
  if (scan.baseKind === 'localscript' && (scan.createsUI || scan.touchesPlayerGui)) {
    return 'ui_controller'
  }
  if (scan.baseKind === 'script' && scan.instanceParts[0] === 'ServerScriptService' && incomingRequires === 0) {
    const name = scan.displayName.toLowerCase()
    if (name.endsWith('service') || name.endsWith('system') || scan.requiredFileIds.size >= 3) {
      return 'gameplay_system'
    }
  }
  return scan.baseKind
}
