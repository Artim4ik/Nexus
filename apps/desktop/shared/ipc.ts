/**
 * Typed IPC contract between the Electron main process, preload bridge and
 * the React renderer. Both sides import from this file.
 */
import type {
  ActivityItem,
  AgentDiscoverInfo,
  AgentEvent,
  AgentTaskSpec,
  CodeGraph,
  Comment,
  EditPlan,
  FlokzyKnowledgeContext,
  FlokzyKnowledgeHit,
  FlokzyKnowledgePageDetail,
  FlokzyProject,
  FlokzyTask,
  FlokzyWhoAmI,
  Invitation,
  Member,
  SnapshotRecord,
  StudioConnection,
  TaskEvent,
  TaskRecord,
  TeamNotification,
  UiElementTree,
  VideoAsset,
  VideoProject,
  WorkspaceSummary,
  RobloxAuthStatus,
  RobloxOAuthTokens,
  RobloxUserInfo,
  MetricQueryRequest,
  MetricQueryResult,
  MetricAnomaly,
  BenchmarkPercentile,
  RaqiErrorLog,
} from '@nexus/shared'
import type { KnowledgeApi } from './knowledge-ipc.js'
import type { ChatHarnessJob } from '../electron/chatgpt-free/protocol.js'
import type { WorkspaceAction, RelayReceipt } from '../electron/chatgpt-free/relay-client.js'

export interface StudioPendingEdit {
  token: string
  cls: 'benign' | 'consequential' | 'forbidden'
  reasons: string[]
  createdAt: string
  rationale: string
  operations: Array<{ op: string; path: string }>
}

export interface UpdateStatus {
  state: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'
  version?: string
  releaseNotes?: string
  progressPercent?: number
  error?: string
}

export interface UpdaterApi {
  check(): Promise<UpdateStatus>
  download(): Promise<{ ok: boolean; error?: string }>
  install(): Promise<void>
  getStatus(): Promise<UpdateStatus>
}

export interface RobloxApi {
  getAuthStatus(): Promise<RobloxAuthStatus>
  login(): Promise<{ tokens: RobloxOAuthTokens; user: RobloxUserInfo }>
  logout(): Promise<void>
  setApiKey(key: string | null): Promise<void>
  setActiveUniverse(universeId: string | null): Promise<void>
  queryMetrics(req: MetricQueryRequest, forceFresh?: boolean): Promise<MetricQueryResult>
  getAnomalies(universeId?: string, metricTypes?: string[], zThreshold?: number): Promise<{ universeId: string; count: number; anomalies: MetricAnomaly[] }>
  getBenchmarks(universeId?: string, metrics?: string[]): Promise<{ universeId: string; benchmarks: BenchmarkPercentile[]; anomalies: MetricAnomaly[] }>
  getErrorLogs(universeId?: string, placeVersion?: number): Promise<RaqiErrorLog[]>
}

export interface IpcError {
  message: string
  code?: string
}

/* ---------- Projects ---------- */
export interface ProjectRow {
  id: string
  name: string
  rootPath: string
  /** e.g. place name read from Rojo project if present */
  placeName: string | null
  createdAt: string
}

/* ---------- Documents (Second Brain) ---------- */
export interface DocRow {
  id: string
  projectId: string | null
  parentId: string | null
  kind: 'document' | 'kanban' | 'folder'
  title: string
  body: string
  createdAt: string
  updatedAt: string
}

/* ---------- UI generation ---------- */
export interface UiProjectRow {
  id: string
  name: string
  screenshotPath: string | null
  tree: UiElementTree | null
  createdAt: string
  updatedAt: string
}

/* ---------- Investigations (LiveOps) ---------- */
export interface InvestigationRow {
  id: string
  projectId: string | null
  title: string
  funnelStepEvent: string | null
  status: 'open' | 'diagnosing' | 'fix_ready' | 'verified' | 'closed'
  summary: string
  /** linked TaskRecord ids produced by the orchestrator */
  taskIds: string[]
  createdAt: string
  updatedAt: string
}

/* ---------- Hub (collaboration) ---------- */
export interface HubConfig {
  url: string
  collabUrl: string
}
export interface HubMe {
  user: { id: string; email: string; displayName: string }
  token: string
}
export interface HubState {
  configured: boolean
  loggedIn: boolean
  me: HubMe | null
  workspaces: Array<WorkspaceSummary & { role: string }>
  activeWorkspaceId: string | null
  members: Member[]
  invitations: Invitation[]
  activity: ActivityItem[]
  notifications: TeamNotification[]
  error: string | null
}

/* ---------- Studio (Roblox MCP) ---------- */
export interface StudioSnapshotBundle {
  snapshot: SnapshotRecord
  plan: EditPlan
  /** classification result for UI display */
  safety: { cls: 'benign' | 'consequential' | 'forbidden'; reasons: string[] }
}

/* ---------- Flokzy (Durable Knowledge & Tasks) ---------- */
export interface FlokzyStatus {
  configured: boolean
  whoami: FlokzyWhoAmI | null
  activeProject: string | null
  configSource: string | null
  error: string | null
}

export interface FlokzyApi {
  getStatus(): Promise<FlokzyStatus>
  openAuthInBrowser(): Promise<void>
  openPageInBrowser(urlOrId: string): Promise<void>
  saveApiKey(apiKey: string, baseUrl?: string, webUrl?: string): Promise<{ ok: boolean; whoami: FlokzyWhoAmI }>
  listProjects(): Promise<FlokzyProject[]>
  listTasks(opts?: { projectId?: string; limit?: number }): Promise<FlokzyTask[]>
  searchKnowledge(query: string, limit?: number): Promise<FlokzyKnowledgeHit[]>
  getKnowledgePage(idOrSlug: string): Promise<FlokzyKnowledgePageDetail>
  createKnowledgePage(input: { title: string; body: string; tags?: string[]; projectId?: string }): Promise<FlokzyKnowledgePageDetail>
  getKnowledgeContext(opts: { project?: string; task?: string; budget?: number }): Promise<FlokzyKnowledgeContext>
  syncToSecondBrain(opts?: { projectId?: string; limit?: number }): Promise<{ imported: number; updated: number; pages: string[] }>
}

/* ---------- The full API surface exposed over the preload bridge ---------- */
export interface RemoteControlStatus {
  enabled: boolean
  url: string
  token: string | null
  tunnelCommand: string
}

export interface NexusApi {
  /* app */
  appVersion(): Promise<string>
  setTheme(theme: 'light' | 'dark'): Promise<void>
  openPath(path: string): Promise<void>
  pickDirectory(): Promise<string | null>
  pickFile(filters: Array<{ name: string; extensions: string[] }>): Promise<string | null>

  /* knowledge index + NEXUS MCP */
  knowledge: KnowledgeApi

  /* projects */
  projects: {
    list(): Promise<ProjectRow[]>
    create(name: string, rootPath: string): Promise<ProjectRow>
    update(id: string, patch: Partial<Pick<ProjectRow, 'name' | 'rootPath' | 'placeName'>>): Promise<ProjectRow>
    remove(id: string): Promise<void>
    /** index the project's Luau sources into a CodeGraph */
    analyze(id: string): Promise<CodeGraph>
    storeGraph(id: string, graph: CodeGraph): Promise<void>
    getGraph(id: string): Promise<CodeGraph | null>
  }

  /* documents */
  docs: {
    list(projectId: string | null): Promise<DocRow[]>
    create(input: { title: string; kind: DocRow['kind']; projectId: string | null; parentId: string | null; body?: string }): Promise<DocRow>
    get(id: string): Promise<DocRow | null>
    save(id: string, patch: Partial<Pick<DocRow, 'title' | 'body'>>): Promise<DocRow>
    remove(id: string): Promise<void>
    search(query: string, projectId: string | null): Promise<DocRow[]>
  }

  /* ChatGPT browser advisory handoff (manual: never a CLI worker) */
  chatgpt: {
    openNew(): Promise<void>
    harness: {
      list(): Promise<ChatHarnessJob[]>
      create(input: { title:string; goal:string; projectId:string; workerCount:number; createFolder:boolean }): Promise<ChatHarnessJob>
      bind(jobId:string,roleId:string,url:string): Promise<ChatHarnessJob>
      refresh(jobId:string): Promise<ChatHarnessJob>
      approvePlan(jobId:string): Promise<ChatHarnessJob>
      verify(jobId:string,roleId:string): Promise<ChatHarnessJob>
      finish(jobId:string): Promise<ChatHarnessJob>
      prompt(jobId:string,roleId:string): Promise<string>
      openChat(url:string): Promise<void>
      openDesktopDraft(jobId:string,roleId:string): Promise<void>
      /** Opens ChatGPT prompt draft URLs using a fixed Windows PowerShell launcher.
       * Does not submit messages, link conversations or run agents. */
      openDraftBatch(jobId:string,batch:'coordinator'|'workers'|'all'): Promise<{opened:number; roles:string[]; submitted:false}>
    }
    relay: {
      send(action:WorkspaceAction): Promise<{id:string}>
      receipt(id:string): Promise<RelayReceipt|null>
    }
  }

  /* agents */
  agents: {
    discover(): Promise<AgentDiscoverInfo[]>
    run(agentKind: string, spec: AgentTaskSpec): Promise<{ taskId: string }>
    cancel(taskId: string): Promise<void>
    /** resolve after finish: returns final AgentEvent */
    result(taskId: string): Promise<AgentEvent | null>
  }

  /* orchestration */
  tasks: {
    list(): Promise<TaskRecord[]>
    events(taskId: string): Promise<TaskEvent[]>
    create(input: Partial<TaskRecord> & { title: string; role: TaskRecord['role'] }): Promise<TaskRecord>
    approve(id: string): Promise<TaskRecord>
    reject(id: string): Promise<TaskRecord>
    cancel(id: string): Promise<TaskRecord>
    retry(id: string): Promise<TaskRecord>
    /** run the scheduler tick manually (also runs automatically) */
    tick(): Promise<void>
    agentLogs(taskId: string): Promise<AgentEvent[]>
    /** implementation tasks whose QA chain returned PASS and can be merged */
    mergeCandidates(): Promise<TaskRecord[]>
    /** merge a QA-approved implementation worktree into the main checkout */
    merge(id: string): Promise<{ merged: boolean; message: string }>
    /** global stop: cancel running tasks and pause the queue */
    stopAll(): Promise<number>
    /** lift the global stop and continue the queue */
    resume(): Promise<void>
    /** orchestrator agent: decompose a request into a pending task DAG (review, then tick) */
    plan(input: { request: string; projectRoot: string; projectId?: string }): Promise<{ tasks: TaskRecord[]; raw: string }>
    search(query: string, limit?: number): Promise<TaskRecord[]>
    continue(query: string, instruction?: string): Promise<{ task: TaskRecord; resumedFromId: string; priorSessionId: string | null }>
  }

  /* opt-in remote controller */
  remote: {
    status(): Promise<RemoteControlStatus>
    enable(): Promise<RemoteControlStatus>
    disable(): Promise<RemoteControlStatus>
    rotate(): Promise<RemoteControlStatus>
  }

  /* hub */
  hub: {
    getState(): Promise<HubState>
    configure(cfg: HubConfig): Promise<HubState>
    register(email: string, password: string, displayName: string): Promise<HubState>
    login(email: string, password: string): Promise<HubState>
    logout(): Promise<HubState>
    createWorkspace(name: string): Promise<HubState>
    setActiveWorkspace(id: string): Promise<HubState>
    createInvitation(role: string): Promise<HubState>
    acceptInvitation(code: string): Promise<HubState>
    refresh(): Promise<HubState>
    postActivity(kind: string, summary: string): Promise<void>
    comments(targetId: string): Promise<Comment[]>
    addComment(targetId: string, targetType: Comment['targetType'], body: string): Promise<Comment>
    markNotificationRead(id: string): Promise<HubState>
    getIngestKey(): Promise<string | null>
    /** owner-only: rotate the workspace ingest key */
    regenerateIngestKey(): Promise<string | null>
  }

  /* studio MCP */
  studio: {
    getStatus(): Promise<StudioConnection>
    connect(url?: string): Promise<StudioConnection>
    /** connect over the real Roblox Studio mcp.bat stdio bridge */
    connectStdio(): Promise<StudioConnection>
    /** path of the local mcp.bat bridge + whether it exists */
    bridgeInfo(): Promise<{ path: string; exists: boolean }>
    disconnect(): Promise<StudioConnection>
    /** list tools actually exposed by Studio */
    listTools(): Promise<string[]>
    getHierarchy(path?: string): Promise<unknown>
    getInstance(path: string): Promise<unknown>
    callTool(name: string, args: Record<string, unknown>): Promise<unknown>
    /** safe pipeline: snapshot → classify → (approval in UI) → apply */
    prepareEdit(plan: EditPlan): Promise<StudioSnapshotBundle>
    /** Consequential edits must pass a native user-approval dialog. */
    applyEdit(bundleToken: string): Promise<{ applied: boolean; error?: string }>
    listPendingEdits(): Promise<StudioPendingEdit[]>
    getRawLuauAccess(): Promise<{ enabled: boolean; expiresAt: number }>
    /** Opens a native OS dialog; access is never granted merely by MCP input. */
    requestRawLuauAccess(): Promise<{ enabled: boolean; expiresAt: number }>
    revokeRawLuauAccess(): Promise<{ enabled: boolean; expiresAt: number }>
    rollback(snapshotId: string): Promise<{ restored: number }>
    listSnapshots(): Promise<SnapshotRecord[]>
  }

  /* liveops */
  liveops: {
    /** funnel from hub if connected, else from local synthetic/demo data */
    funnel(funnelId: string): Promise<{ totalSessions: number; steps: Array<{ index: number; event: string; label: string; reached: number; droppedHere: number; dropRate: number; conversionFromStart: number }> } | null>
    events(limit: number): Promise<Array<{ name: string; count: number }>>
    ingestDemo(batch: unknown): Promise<{ accepted: number; rejected: number; error?: string }>
    investigations: {
      list(): Promise<InvestigationRow[]>
      create(title: string, funnelStepEvent: string | null): Promise<InvestigationRow>
      update(id: string, patch: Partial<InvestigationRow>): Promise<InvestigationRow>
      remove(id: string): Promise<void>
    }
    /** map an analytics event name to graph nodes (event→scripts) */
    mapEvent(event: string): Promise<Array<{ nodeId: string; kind: string; name: string; instancePath?: string }>>
    glossary: {
      get(): Promise<Record<string, { meaning: string; fixHint?: string }>>
      set(event: string, entry: { meaning: string; fixHint?: string } | null): Promise<Record<string, { meaning: string; fixHint?: string }>>
    }
    /** one-click focused AI diagnosis; returns the created research task */
    aiAnalyze(event: string, stats: string): Promise<{ id: string; title: string }>
  }

  /* ---------- skills / prompts / hooks manager ---------- */
  skills: {
    list(): Promise<{
      items: Array<{ id: string; source: 'claude-skills' | 'codex-prompts' | 'nexus-skills' | 'claude-hooks'; name: string; path: string; enabled: boolean; description: string }>
      hooks: Array<{ event: string; summary: string }>
      roots: Record<string, string>
    }>
    toggle(item: { id: string; source: 'claude-skills' | 'codex-prompts' | 'nexus-skills' | 'claude-hooks'; name: string; path: string; enabled: boolean; description: string }): Promise<{ enabled: boolean; path: string }>
    read(item: { id: string; source: 'claude-skills' | 'codex-prompts' | 'nexus-skills' | 'claude-hooks'; name: string; path: string; enabled: boolean; description: string }): Promise<string>
    write(item: { id: string; source: 'claude-skills' | 'codex-prompts' | 'nexus-skills' | 'claude-hooks'; name: string; path: string; enabled: boolean; description: string }, body: string): Promise<boolean>
    create(source: 'claude-skills' | 'codex-prompts' | 'nexus-skills', name: string, description: string): Promise<{ id: string; name: string; path: string; enabled: boolean }>
  }

  /* ui generator */
  uigen: {
    create(name: string, screenshotPath: string): Promise<UiProjectRow>
    list(): Promise<UiProjectRow[]>
    get(id: string): Promise<UiProjectRow | null>
    saveTree(id: string, tree: UiElementTree): Promise<UiProjectRow>
    remove(id: string): Promise<void>
    /** run analysis: vision agent when available, local analyzer otherwise */
    analyze(id: string, prefer: 'agent-vision' | 'local-analyzer'): Promise<UiProjectRow>
    emitLuau(id: string, options?: { layoutMode?: 'adaptive' | 'offset' }): Promise<{ source: string }>
    /** optional: build instances directly in Studio via MCP (approval-gated with visual verification) */
    pushToStudio(id: string, parentPath: string): Promise<{ created: boolean; error?: string; verified?: boolean; verificationDetails?: string; screenCapture?: string }>
  }

  /* video */
  video: {
    createProject(name: string): Promise<VideoProject>
    listProjects(): Promise<VideoProject[]>
    getProject(id: string): Promise<VideoProject | null>
    importAsset(projectId: string, path: string): Promise<{ project: VideoProject; asset: { id: string; path: string; durationSec: number; width: number; height: number; fps: number; hasAudio: boolean } }>
    detectScenes(projectId: string, assetId: string, threshold: number): Promise<VideoProject>
    updateProject(id: string, patch: Partial<VideoProject>): Promise<VideoProject>
    nlEdit(projectId: string, request: string, mode: 'deterministic' | 'agent'): Promise<{ ok: boolean; changed: boolean; applied: string[]; reason?: string }>
    /** Fully autonomous: capture in Studio if needed, then edit per the request */
    autodirect(projectId: string, request: string, useAgent: boolean): Promise<{ ok: boolean; changed: boolean; applied: string[]; reason?: string; captured?: { assetId: string; frames: number; durationSec: number } }>
    addClip(projectId: string, clip: { assetId: string; startSec: number; endSec: number; kind?: 'keep' | 'cut' | 'highlight'; zoom?: number }): Promise<VideoProject>
    importCaptions(projectId: string, srtPath: string): Promise<VideoProject>
    transcribeStatus(): Promise<{ available: boolean; engine: string | null }>
    export(projectId: string, outPath: string): Promise<{ ok: boolean; path?: string; error?: string; durationMs?: number }>
    startRecording(projectId: string, options?: { fps?: number; windowTitle?: string }): Promise<{ ok: boolean; recordingId: string }>
    stopRecording(projectId: string): Promise<{ ok: true; asset: VideoAsset; durationSec: number } | { ok: false; error: string }>
    generateAnimatedCaptions(projectId: string): Promise<{ ok: boolean; cuesCount: number }>
    syncToBeat(projectId: string, musicTrack?: { path: string; bpm?: number }): Promise<{ ok: boolean; snappedCount: number; bpm: number }>
    applyTemplate(projectId: string, template: 'tiktok_hook' | 'trailer_30s' | 'meme_edit'): Promise<{ ok: boolean; note: string; project: VideoProject }>
    revertRevision(projectId: string, revisionId: string): Promise<{ ok: boolean; project: VideoProject }>
  }

  /* settings */
  settings: {
    get(key: string): Promise<string | null>
    set(key: string, value: string): Promise<void>
    all(): Promise<Record<string, string>>
  }

  /* flokzy durable knowledge & tasks */
  flokzy: FlokzyApi

  /* roblox open cloud analytics & oauth */
  roblox: RobloxApi

  /* multiplayer sync */
  sync: {
    status(): Promise<{ loggedIn: boolean; workspaceId: string | null; me: { id: string; displayName: string } | null; collab: { url: string; token: string | null } }>
    records(recordType: string, projectId?: string): Promise<Array<{ recordType: string; recordId: string; projectId: string | null; version: number; payload: Record<string, unknown>; updatedBy: string | null; updatedAt: string }>>
    conflicts(): Promise<Array<{ mutationId: string; recordType: string; recordId: string; current: Record<string, unknown>; ourPayload: Record<string, unknown> | null }>>
    resolve(mutationId: string, strategy: 'theirs' | 'mine'): Promise<void>
    enqueue(input: { recordType: string; recordId: string; projectId?: string | null; payload: Record<string, unknown> }): Promise<string | null>
    pull(): Promise<void>
    patches(): Promise<Array<Record<string, unknown>>>
    patch(patchId: string): Promise<Record<string, unknown> | null>
    reviewPatch(patchId: string, verdict: 'approved' | 'rejected', comment?: string): Promise<{ ok: boolean }>
    getPatchReviews(patchId: string): Promise<Array<{ verdict: 'approved' | 'rejected'; comment: string; reviewer: string; ts: string }>>
    applyPatch(patchId: string): Promise<{ ok: boolean; error?: string }>
    notifications(): Promise<TeamNotification[]>
    markRead(id: string): Promise<TeamNotification[]>
    hostHubStart(port?: number): Promise<{ running: boolean; restUrl?: string; collabUrl?: string; tailscaleIp?: string | null; lanIp?: string; error?: string }>
    hostHubStop(): Promise<{ ok: boolean }>
    hostHubStatus(): Promise<{ running: boolean; restUrl?: string; collabUrl?: string; tailscaleIp?: string | null; lanIp?: string }>
    hostHubCheck(url: string): Promise<{ ok: boolean; latencyMs: number; error?: string }>
  }

  /* auto updater */
  updater: UpdaterApi
}

/** Push events from main → renderer. */
export interface NexusEvents {
  onAgentEvent(handler: (ev: AgentEvent & { nexusTaskId: string }) => void): () => void
  onTaskChanged(handler: (task: TaskRecord) => void): () => void
  onStudioChanged(handler: (state: StudioConnection) => void): () => void
  onNotification(handler: (n: TeamNotification) => void): () => void
  onSyncEvent(handler: (ev: { kind: string; payload?: Record<string, unknown> }) => void): () => void
  onSyncConflict(handler: (c: unknown) => void): () => void
  onUpdateStatus(handler: (status: UpdateStatus) => void): () => void
}
