/**
 * Visual Brain code-graph model.
 *
 * Nodes represent Luau modules, scripts, RemoteEvents, UI controllers,
 * gameplay systems, DataStores and analytics events discovered in a project.
 * Edges represent statically-detectable relationships (requires, fires, listens, reads...).
 */
import { z } from 'zod'

export const CodeNodeKind = z.enum([
  'module', // ModuleScript
  'script', // Script (server)
  'localscript', // LocalScript (client)
  'remote_event', // RemoteEvent instance
  'remote_function', // RemoteFunction instance
  'ui_controller', // script that creates/manages UI
  'gameplay_system', // top-level system script
  'datastore', // DataStore name
  'analytics_event', // telemetry event name
  'service', // Roblox service (Players, ReplicatedStorage, ...)
  'file', // non-Luau file (e.g. .rbxmx, JSON config)
])
export type CodeNodeKind = z.infer<typeof CodeNodeKind>

export const CodeEdgeKind = z.enum([
  'requires', // A requires B
  'fires', // A fires RemoteEvent B
  'listens', // A binds a handler to RemoteEvent B
  'invokes', // A invokes RemoteFunction B
  'handles', // A is the server handler of RemoteFunction B
  'creates', // A creates instance B
  'tracks', // A emits analytics event B
  'reads', // A reads from DataStore B
  'writes', // A writes to DataStore B
  'uses_service', // A uses Roblox service B
  'renders', // A renders/parents UI into B (ScreenGui)
])
export type CodeEdgeKind = z.infer<typeof CodeEdgeKind>

export const CodeNode = z.object({
  id: z.string(), // stable id, e.g. "module:ReplicatedStorage/Shared/Config"
  kind: CodeNodeKind,
  name: z.string(),
  /** Studio full path when known, e.g. "game.ReplicatedStorage.Shared.Config" */
  instancePath: z.string().optional(),
  /** Source file path on disk (Rojo-style projects), if applicable */
  filePath: z.string().optional(),
  lines: z.number().int().optional(),
  /** Extra kind-specific metadata */
  meta: z.record(z.string(), z.unknown()).optional(),
})
export type CodeNode = z.infer<typeof CodeNode>

export const CodeEdge = z.object({
  from: z.string(), // node id
  to: z.string(), // node id
  kind: CodeEdgeKind,
  /** Where in source: file + line(s) */
  source: z
    .object({
      filePath: z.string().optional(),
      line: z.number().int().optional(),
    })
    .optional(),
})
export type CodeEdge = z.infer<typeof CodeEdge>

export const CodeGraph = z.object({
  nodes: z.array(CodeNode),
  edges: z.array(CodeEdge),
  /** Analyzer warnings (unresolved requires, ambiguous calls...) */
  warnings: z.array(
    z.object({
      message: z.string(),
      filePath: z.string().optional(),
      line: z.number().int().optional(),
    }),
  ),
  generatedAt: z.string(),
})
export type CodeGraph = z.infer<typeof CodeGraph>
