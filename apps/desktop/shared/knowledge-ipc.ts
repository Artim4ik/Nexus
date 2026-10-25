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

export interface KnowledgeApi {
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
