/** IPC contract for the NEXUS knowledge index (Connected Folders, search, MCP health). */
export type SyncPolicy = 'local' | 'shared-metadata' | 'shared-knowledge' | 'shared-files'

export interface KnowledgeFolder {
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
  file_count: number
}

export interface KnowledgeHit {
  type: 'chunk' | 'symbol' | 'knowledge'
  folderId?: string
  path?: string
  line?: number
  revision?: number
  symbol?: string
  symbolKind?: string
  knowledgeId?: string
  title?: string
  snippet: string
}

export interface KnowledgeStatus {
  workspaceId: string
  folders: number
  files: number
  indexed: number
  metadataOnly: number
  skippedSecret: number
  errors: number
  symbols: number
  knowledge: number
}

export interface IndexProgress { folderId: string; scanned: number; changed: number; removed: number; done: boolean }

export interface McpHealth {
  state: 'stopped' | 'connecting' | 'ready' | 'error'
  tools: string[]
  error: string | null
  launch: { command: string; args: string[]; env: Record<string, string> } | null
}

export interface ExternalClientStatus {
  kind: 'claude-code' | 'codex'
  label: string
  installed: boolean
  version: string | null
  registered: boolean
  detail: string
}

export interface GraphInfo {
  folder_id: string
  status: 'building' | 'ready' | 'partial' | 'error'
  version: string | null
  built_at: string | null
  duration_ms: number | null
  nodes: number
  edges: number
  warnings: string
  gaps: string
  error: string | null
  stale: boolean
}

export interface GraphifyStatus {
  installed: boolean
  version: string | null
  python: string
  mcp: boolean
  error?: string
  graphs: Array<{ folderId: string; label: string; graph: GraphInfo | null }>
}

export interface ViewNode { id: string; kind: string; name: string; filePath?: string; line?: number; source: 'native' | 'graphify' | 'both' }
export interface ViewEdge { from: string; to: string; kind: string; provenance: string; filePath?: string; line?: number }
export type GraphView =
  | { available: false; reason: string }
  | { available: true; graph: GraphInfo; gaps: Array<{ path: string; name: string; line: number }>; view: { nodes: ViewNode[]; edges: ViewEdge[]; conflicts: string[]; warnings: string[] }; nativeMissing: boolean }

export interface GraphifyApi {
  status(): Promise<GraphifyStatus>
  install(): Promise<{ installed: boolean; version: string | null; error?: string }>
  rebuild(folderId: string): Promise<GraphInfo | null>
  view(projectId: string, mode: 'graphify' | 'combined'): Promise<GraphView>
  onLog(handler: (line: string) => void): () => void
  onGraph(handler: (e: { folderId: string; status: string }) => void): () => void
}

export interface KnowledgeApi {
  graphify: GraphifyApi
  httpStart(opts: { port: number; host: string; rotate?: boolean }): Promise<{ url: string; token: string }>
  httpStop(): Promise<void>
  clients(): Promise<ExternalClientStatus[]>
  clientRegister(kind: ExternalClientStatus['kind']): Promise<ExternalClientStatus>
  clientUnregister(kind: ExternalClientStatus['kind']): Promise<ExternalClientStatus>
  listFolders(): Promise<KnowledgeFolder[]>
  addFolder(rootPath: string, opts?: { projectId?: string | null; syncPolicy?: SyncPolicy }): Promise<KnowledgeFolder>
  removeFolder(id: string): Promise<boolean>
  reindex(id: string): Promise<IndexProgress>
  pause(id: string): Promise<void>
  resume(id: string): Promise<void>
  updateFolder(id: string, patch: { syncPolicy?: SyncPolicy; excludes?: string[]; projectId?: string | null }): Promise<KnowledgeFolder>
  problems(id: string): Promise<Array<{ rel_path: string; status: string; error: string | null; kind: string }>>
  status(): Promise<KnowledgeStatus>
  search(query: string, limit?: number): Promise<KnowledgeHit[]>
  readSource(folderId: string, path: string): Promise<{ path: string; revision: number; hash: string; content: string }>
  saveEntry(input: { title: string; body: string; verified?: boolean }): Promise<string>
  mcpHealth(): Promise<McpHealth>
  mcpReconnect(): Promise<McpHealth>
  onProgress(handler: (p: IndexProgress) => void): () => void
  onMcp(handler: (h: McpHealth) => void): () => void
}
