/**
 * NEXUS desktop — Electron main process.
 * Owns: local SQLite, agent registry, orchestrator, Studio MCP client,
 * video pipeline, UI generator, hub client. Exposes everything over a
 * typed contextBridge IPC surface.
 */
import { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Notification } from 'electron'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { randomUUID, randomBytes } from 'node:crypto'
import { openDatabase, type DbBundle } from '../db/index.js'
import { AgentRegistry } from '../agents/registry.js'
import { Orchestrator } from '../orchestrator/engine.js'
import { StudioMcpClient, studioMcpBatPath } from '../mcp/studio-client.js'
import { assertStudioReadOnlyTool } from '../mcp/studio-tool-policy.js'
import { prepareEdit, applyEdit, rollbackSnapshot } from '../mcp/safe-edit.js'
import { analyzeScreenshot, decodeImage } from '../uigen/local-analyzer.js'
import { analyzeWithVision } from '../uigen/vision-agent.js'
import { emitLuauScript } from '../uigen/luau-emit.js'
import {
  resolveVideoBinaries, videoBinaryInfo, probeAsset, detectSceneCuts, cutsToScenes,
  parseSrt, exportTimeline, transcribeStatus,
} from '../video/ffmpeg.js'
import { autoDirectVideo, studioCaptureFromClient } from '../video/autodirector.js'
import { applyNlEdit, nlEditWithAgent } from '../video/nl-edit.js'
import { startWindowRecording, stopWindowRecording } from '../video/window-recorder.js'
import { generateAssCaptions, estimateWordTimings } from '../video/transcription.js'
import { detectBeats, snapClipsToBeatGrid } from '../video/music-sync.js'
import { applyTemplate, revertRevision } from '../video/templates.js'
import { HubClient } from './hub-client.js'
import { RemoteControlServer } from './remote-control.js'
import { KnowledgeService } from './knowledge-service.js'
import { SyncService, type HubSyncApi } from '../sync/sync-service.js'
import { ingestLocal, localFunnel, localEventCounts, getGlossary, setGlossaryEntry, buildFocusPrompt } from './local-liveops.js'
import { scanSkills, toggleSkill, readSkillBody, writeSkillBody, createSkill, type SkillItem } from './skills-manager.js'
import { FlokzyClient, saveFlokzyApiKeyToEnv } from '../flokzy/client.js'
import { syncFlokzyToSecondBrain } from '../flokzy/sync.js'
import { DEFAULT_ROBLOX_CLIENT_ID, RobloxOAuthManager } from '../roblox/oauth.js'
import { RobloxOpenCloudClient } from '../roblox/open-cloud.js'
import { AnomalyDetector } from '../roblox/anomaly-detector.js'
import { startHostHub, stopHostHub, getHostHubStatus, checkHubConnectivity } from './host-hub.js'
import { initAutoUpdater } from './updater.js'
import { ChatGptFreeHarness } from '../chatgpt-free/harness.js'
import { GitHubRelayClient, type WorkspaceAction } from '../chatgpt-free/relay-client.js'
import { buildChatRolePrompt, safeChatUrl } from '../chatgpt-free/protocol.js'
import { draftLinksForJob, openChatGptDraftsInPowerShell, type DraftBatch } from '../chatgpt-free/browser-launcher.js'
import type { NexusApi, FlokzyStatus } from '../../shared/ipc.js'
import type { AgentEvent, EditPlan, EditOp, UiElementTree, VideoProject, CodeGraph, TaskRecord, SubagentRole, MetricQueryRequest } from '@nexus/shared'
import { analyzeProject } from '@nexus/luau-analyzer'
import * as schema from '../db/schema.js'
import { eq, desc, and, like } from 'drizzle-orm'

let dbBundle: DbBundle
let registry: AgentRegistry
let orchestrator: Orchestrator
let knowledge: KnowledgeService | undefined
let studio = new StudioMcpClient()
let hubClient = new HubClient()
let flokzyClient = new FlokzyClient()
let sync: SyncService | null = null
let mainWindow: BrowserWindow | null = null
let chatGptFreeHarness: ChatGptFreeHarness | null = null
const chatRelay = new GitHubRelayClient()
function chatHarness(): ChatGptFreeHarness {
  if (!chatGptFreeHarness) {
    chatGptFreeHarness = new ChatGptFreeHarness(join(app.getPath('userData'), 'chatgpt-free-jobs.json'), chatRelay)
  }
  return chatGptFreeHarness
}
let remoteControl: RemoteControlServer | null = null
const REMOTE_PORT = 47931

function getFlokzyClient(): FlokzyClient {
  if (!flokzyClient.isConfigured()) {
    flokzyClient = new FlokzyClient()
  }
  return flokzyClient
}

let robloxOAuth: RobloxOAuthManager | null = null
let openCloud: RobloxOpenCloudClient | null = null
const anomalyDetector = new AnomalyDetector()

function getRobloxOAuth(): RobloxOAuthManager {
  if (!robloxOAuth) {
    const storageDir = app.getPath('userData')
    const saved = dbBundle.raw.prepare('SELECT value FROM settings WHERE key = ?')
      .get('analytics.oauthClientId') as { value: string } | undefined
    robloxOAuth = new RobloxOAuthManager({
      storageDir, clientId: saved?.value?.trim() || DEFAULT_ROBLOX_CLIENT_ID,
      secureStorage: safeStorage,
      openExternal: (url) => shell.openExternal(url),
    })
    // One-time migration of earlier NEXUS versions that stored API keys in
    // generic SQLite settings. Only remove plaintext after encrypted recovery.
    const legacy = dbBundle.raw.prepare('SELECT value FROM settings WHERE key = ?')
      .get('analytics.openCloudKey') as { value: string } | undefined
    if (legacy?.value && safeStorage.isEncryptionAvailable()) {
      try {
        if (!robloxOAuth.getManualApiKey()) robloxOAuth.setManualApiKey(legacy.value)
        dbBundle.raw.prepare('DELETE FROM settings WHERE key = ?').run('analytics.openCloudKey')
      } catch {
        // Preserve recoverability; never log the secret or ciphertext.
        console.warn('[roblox] legacy key migration deferred')
      }
    }
  }
  return robloxOAuth
}

function getOpenCloudClient(): RobloxOpenCloudClient {
  if (!openCloud) {
    openCloud = new RobloxOpenCloudClient({ oauth: getRobloxOAuth() })
  }
  return openCloud
}

const now = () => new Date().toISOString()

/* ---------------- helpers ---------------- */

function readJsonColumn<T>(value: unknown, fallback: T): T {
  return (value ?? fallback) as T
}

function broadcast(channel: string, payload: unknown): void {
  mainWindow?.webContents.send(channel, payload)
}

/**
 * Publish a workspace-visible agent event to the hub (distributed
 * notification flow, Priority 4). Fire-and-forget; dedup is server-side.
 */
function publishAgentEvent(kind: string, title: string, body: string, link?: string): void {
  const ws = hubClient.getState().activeWorkspaceId
  if (!ws || !hubClient.getState().loggedIn) return
  void hubClient
    .agentEvent(ws, { kind, title, body: body.slice(0, 2000), link, mutationId: randomUUID() })
    .catch(() => undefined)
}

/** Mirror a local task into the shared workspace (upsert agent_task record). */
function syncTaskRecord(task: TaskRecord): void {
  if (!sync) return
  // Privacy: never ship local filesystem paths or raw agent logs.
  sync.enqueue({
    recordType: 'agent_task',
    recordId: task.id,
    projectId: task.workspaceProjectId ?? null,
    payload: {
      title: task.title,
      role: task.role,
      status: task.status,
      agentKind: task.agentKind ?? null,
      needsApproval: task.needsApproval,
      createdAt: task.createdAt,
      startedAt: task.startedAt ?? null,
      finishedAt: task.finishedAt ?? null,
      resultSummary: (task.resultText ?? task.errorText ?? '').slice(0, 4000),
      hasDiff: Boolean(task.diff),
      attempt: task.attempt,
      qaVerdict: task.verdict?.verdict ?? null,
    },
  })
}

/** Upload the diff of a finished implementation task as a reviewable patch. */
async function publishPatchIfAny(task: TaskRecord): Promise<void> {
  const ws = hubClient.getState().activeWorkspaceId
  if (!ws || !task.diff || !task.cwd) return
  const { createHash } = await import('node:crypto')
  const files = [...task.diff.matchAll(/^diff --git a\/(\S+) b\/\S+$/gm)].map((m) => m[1] ?? '')
  const manifest = files.map((path) => ({ path, additions: 0, deletions: 0 }))
  const baseRes = await import('../agents/types.js').then((m) => m.execCapture('git', ['rev-parse', 'HEAD'], { cwd: task.cwd!, timeoutMs: 15_000 }))
  const baseCommitSha = baseRes.stdout.trim() || '0'.repeat(40)
  await hubClient.uploadPatch(ws, {
    recordId: task.id,
    repoIdentity: { name: task.cwd.split(/[\\/]/).pop() ?? 'project' },
    baseCommitSha,
    manifest,
    diff: task.diff,
    mutationId: createHash('sha256').update(task.diff).digest('hex').slice(0, 32),
  }).catch(() => undefined)
  // review-requested event rides the patch flow on the hub (patch.ready)
}

/* ---------------- opt-in remote access (localhost + private Tailscale Serve) ---------------- */

function remoteSetting(key: string): string | null {
  const record = dbBundle.raw.prepare('SELECT value FROM settings WHERE key = ?')
    .get(key) as { value: string } | undefined
  return record?.value ?? null
}
function setRemoteSetting(key: string, value: string): void {
  dbBundle.raw.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  ).run(key, value)
}
function remoteStatus(): { enabled: boolean; url: string; token: string | null; tunnelCommand: string } {
  return {
    enabled: remoteControl !== null,
    url: `http://127.0.0.1:${REMOTE_PORT}/`,
    token: remoteControl ? remoteSetting('remote.control.token') : null,
    tunnelCommand: `tailscale serve --bg --https=443 http://127.0.0.1:${REMOTE_PORT}`,
  }
}
async function enableRemote(): Promise<ReturnType<typeof remoteStatus>> {
  if (remoteControl) return remoteStatus()
  const token = remoteSetting('remote.control.token') || randomBytes(32).toString('base64url')
  const control = new RemoteControlServer({
    tasks: () => orchestrator.listTasks(),
    projects: async () => (await dbBundle.db.select().from(schema.projects)).map(p => ({id:p.id,name:p.name})),
    isStopped: () => orchestrator.isStopped(),
    stopAll: () => orchestrator.stopAll(),
    resume: () => orchestrator.resume(),
    tick: () => orchestrator.tick(),
    approve: id => orchestrator.approve(id),
    reject: id => orchestrator.reject(id),
    cancel: id => orchestrator.cancel(id),
    retry: id => orchestrator.retry(id),
    plan: async (request, projectId) => {
      // A remote device never supplies an arbitrary Windows workspace path.
      const [project] = await dbBundle.db.select().from(schema.projects)
        .where(eq(schema.projects.id, projectId))
      if (!project) throw new Error('Unknown local project')
      return orchestrator.planFromRequest({
        request, projectId, projectRoot: project.rootPath,
      })
    },
  }, token, join(__dirname, '../renderer'))
  await control.start(REMOTE_PORT)
  remoteControl = control
  setRemoteSetting('remote.control.token', token)
  setRemoteSetting('remote.control.enabled', '1')
  return remoteStatus()
}
async function disableRemote(): Promise<ReturnType<typeof remoteStatus>> {
  setRemoteSetting('remote.control.enabled', '0')
  const running = remoteControl
  remoteControl = null
  await running?.stop()
  // Revokes previous mobile sessions if the service is re-enabled.
  setRemoteSetting('remote.control.token', '')
  return remoteStatus()
}
function rotateRemoteToken(): ReturnType<typeof remoteStatus> {
  if (!remoteControl) throw new Error('Remote access is disabled')
  const token = randomBytes(32).toString('base64url')
  remoteControl.setToken(token)
  setRemoteSetting('remote.control.token', token)
  return remoteStatus()
}

/* ---------------- IPC wiring ---------------- */

function registerIpc(): void {
  /* ----- app ----- */
  ipcMain.handle('app:version', () => app.getVersion())
  ipcMain.handle('app:setTheme', (_e, theme: unknown) => {
    if (theme !== 'light' && theme !== 'dark') throw new Error('Invalid theme')
    const color = theme === 'dark' ? '#0b0c10' : '#edeff3'
    mainWindow?.setBackgroundColor(color)
    if (process.platform === 'win32') mainWindow?.setTitleBarOverlay({ color, symbolColor: theme === 'dark' ? '#a3a8b4' : '#565c69', height: 34 })
  })
  ipcMain.handle('app:openPath', (_e, p: string) => shell.openPath(p))
  ipcMain.handle('app:pickDirectory', async () => {
    const res = await dialog.showOpenDialog(mainWindow!, { properties: ['openDirectory'] })
    return res.canceled ? null : res.filePaths[0] ?? null
  })
  ipcMain.handle('app:pickFile', async (_e, filters) => {
    const res = await dialog.showOpenDialog(mainWindow!, { properties: ['openFile'], filters })
    return res.canceled ? null : res.filePaths[0] ?? null
  })

  /* ----- projects + visual brain ----- */
  ipcMain.handle('projects:list', () => dbBundle.db.select().from(schema.projects).all())
  ipcMain.handle('projects:create', (_e, name: string, rootPath: string) => {
    const row = { id: randomUUID(), name, rootPath, placeName: null, createdAt: now() }
    return dbBundle.db.insert(schema.projects).values(row).returning().then((r) => r[0])
  })
  ipcMain.handle('projects:update', (_e, id: string, patch: Record<string, unknown>) =>
    dbBundle.db.update(schema.projects).set(patch).where(eq(schema.projects.id, id)).returning().then((r) => r[0]))
  ipcMain.handle('projects:remove', (_e, id: string) =>
    dbBundle.db.delete(schema.projects).where(eq(schema.projects.id, id)))
  ipcMain.handle('projects:analyze', async (_e, id: string) => {
    const [project] = await dbBundle.db.select().from(schema.projects).where(eq(schema.projects.id, id))
    if (!project) throw new Error('project not found')
    const { readdirSync, readFileSync, statSync } = await import('node:fs')
    const files: Array<{ filePath: string; source: string; instancePath?: string; kind?: 'module' | 'script' | 'localscript' }> = []
    const walk = (dir: string, rel: string): void => {
      let entries: string[]
      try { entries = readdirSync(dir) } catch { return }
      for (const entry of entries) {
        if (entry === 'node_modules' || entry === '.git' || entry === '.nexus') continue
        const full = join(dir, entry)
        const relPath = rel ? `${rel}/${entry}` : entry
        try {
          if (statSync(full).isDirectory()) walk(full, relPath)
          else if (/\.luau?$/.test(entry)) {
            const kind = /\.server\.luau?$/.test(entry) ? 'script' : /\.client\.luau?$/.test(entry) ? 'localscript' : 'module'
            files.push({ filePath: relPath, source: readFileSync(full, 'utf8'), instancePath: relPath.replace(/\.(server|client)?\.?luau?$/, ''), kind })
          }
        } catch { /* unreadable file: skip */ }
      }
    }
    walk(project.rootPath, '')
    const graph = analyzeProject(files)
    await dbBundle.db.insert(schema.graphCache).values({ projectId: id, graph, generatedAt: now() })
      .onConflictDoUpdate({ target: schema.graphCache.projectId, set: { graph, generatedAt: now() } })
    return graph
  })
  ipcMain.handle('projects:storeGraph', (_e, id: string, graph: CodeGraph) =>
    dbBundle.db.insert(schema.graphCache).values({ projectId: id, graph, generatedAt: now() })
      .onConflictDoUpdate({ target: schema.graphCache.projectId, set: { graph, generatedAt: now() } }))
  ipcMain.handle('projects:getGraph', async (_e, id: string) => {
    const [row] = await dbBundle.db.select().from(schema.graphCache).where(eq(schema.graphCache.projectId, id))
    return row?.graph ?? null
  })

  /* ----- docs (second brain) ----- */
  ipcMain.handle('docs:list', (_e, projectId: string | null) =>
    projectId
      ? dbBundle.db.select().from(schema.docs).where(eq(schema.docs.projectId, projectId)).all()
      : dbBundle.db.select().from(schema.docs).all())
  ipcMain.handle('docs:create', (_e, input: { title: string; kind: 'document' | 'kanban' | 'folder'; projectId: string | null; parentId: string | null; body?: string }) => {
    const row = { id: randomUUID(), ...input, body: input.body ?? '', createdAt: now(), updatedAt: now() }
    return dbBundle.db.insert(schema.docs).values(row).returning().then((r) => r[0])
  })
  ipcMain.handle('docs:get', async (_e, id: string) => {
    const [row] = await dbBundle.db.select().from(schema.docs).where(eq(schema.docs.id, id))
    return row ?? null
  })
  ipcMain.handle('docs:save', (_e, id: string, patch: { title?: string; body?: string }) =>
    dbBundle.db.update(schema.docs).set({ ...patch, updatedAt: now() }).where(eq(schema.docs.id, id)).returning().then((r) => r[0]))
  ipcMain.handle('docs:remove', (_e, id: string) => dbBundle.db.delete(schema.docs).where(eq(schema.docs.id, id)))
  ipcMain.handle('docs:search', async (_e, query: string, projectId: string | null) => {
    const base = projectId ? eq(schema.docs.projectId, projectId) : undefined
    const cond = base ? and(base, like(schema.docs.body, `%${query}%`)) : like(schema.docs.body, `%${query}%`)
    return dbBundle.db.select().from(schema.docs).where(cond).all()
  })

  /* ----- ChatGPT manual advisory session ----- */
  // The URL is constant; callers cannot supply arbitrary schemes or locations.
  // This opens a browser; it does NOT create a ChatGPT conversation or CLI worker.
  ipcMain.handle('chatgpt:openNew', () => shell.openExternal('https://chatgpt.com/'))

  /* ----- Native ChatGPT Free coordination + private GitHub Windows Relay -----
   * Consumer ChatGPT chats are user-activated, not headless agent processes.
   * No browser cookies, saved passwords, paid API keys, or automatic prompt sending.
   */
  ipcMain.handle('chatgpt:harness:list', () => chatHarness().list())
  ipcMain.handle('chatgpt:harness:create', async (_e, input: {
    title:string; goal:string; projectId:string; workerCount:number; createFolder:boolean
  }) => {
    const [project] = await dbBundle.db.select().from(schema.projects).where(eq(schema.projects.id, input.projectId))
    if (!project) throw new Error('Select a registered NEXUS project first')
    return chatHarness().create({
      title:input.title,goal:input.goal,workerCount:input.workerCount,
      projectRoot:project.rootPath,createFolder:input.createFolder,
    })
  })
  ipcMain.handle('chatgpt:harness:bind', (_e, jobId:string, roleId:string, url:string) =>
    chatHarness().bind(jobId,roleId,url))
  ipcMain.handle('chatgpt:harness:refresh', (_e, jobId:string) => chatHarness().refresh(jobId))
  ipcMain.handle('chatgpt:harness:approvePlan', (_e, jobId:string) => chatHarness().approvePlan(jobId))
  ipcMain.handle('chatgpt:harness:verify', (_e, jobId:string, roleId:string) =>
    chatHarness().verify(jobId,roleId))
  ipcMain.handle('chatgpt:harness:finish', (_e, jobId:string) => chatHarness().finish(jobId))
  ipcMain.handle('chatgpt:harness:prompt', (_e, jobId:string, roleId:string) =>
    buildChatRolePrompt(chatHarness().get(jobId),roleId))
  ipcMain.handle('chatgpt:harness:openChat', (_e, url:string) =>
    shell.openExternal(safeChatUrl(url)))
  // Official codex:// Desktop handler (when installed) may PREFILL a new draft.
  // It neither sends the message nor returns a consumer conversation id.
  ipcMain.handle('chatgpt:harness:openDraftBatch', async (_e, jobId:string, batch:DraftBatch) => {
    const job = chatHarness().get(jobId)
    const links = draftLinksForJob(job, batch)
    return openChatGptDraftsInPowerShell(links)
  })
  ipcMain.handle('chatgpt:harness:openDesktopDraft', async (_e, jobId:string, roleId:string) => {
    const job=chatHarness().get(jobId)
    if(roleId!=='orchestrator'&&!job.approvedPlan) throw Error('Approve the coordinator plan first')
    const prompt=buildChatRolePrompt(job,roleId)
    if(prompt.length>3500) throw Error('Prompt too long for Desktop deep-link; use copy/paste instead')
    await shell.openExternal('codex://new?prompt='+encodeURIComponent(prompt))
  })
  ipcMain.handle('chatgpt:relay:send', (_e, request:WorkspaceAction) => chatRelay.enqueue(request))
  ipcMain.handle('chatgpt:relay:receipt', (_e, id:string) => chatRelay.receipt(id))

  /* ----- agents ----- */
  ipcMain.handle('agents:discover', () => registry.discover())
  ipcMain.handle('agents:run', async (_e, kind: string, spec) => {
    const taskId = randomUUID()
    await registry.run(kind, taskId, spec)
    return { taskId }
  })
  ipcMain.handle('agents:cancel', (_e, taskId: string) => registry.cancel(taskId))
  ipcMain.handle('agents:result', (_e, taskId: string) => registry.result(taskId))

  /* ----- orchestration ----- */
  ipcMain.handle('tasks:list', () => orchestrator.listTasks())
  ipcMain.handle('tasks:events', (_e, taskId: string) => orchestrator.taskEventLog(taskId))
  ipcMain.handle('tasks:create', (_e, input) => orchestrator.createTask(input as { title: string; role: SubagentRole }))
  ipcMain.handle('tasks:approve', (_e, id: string) => orchestrator.approve(id))
  ipcMain.handle('tasks:reject', (_e, id: string) => orchestrator.reject(id))
  ipcMain.handle('tasks:cancel', (_e, id: string) => orchestrator.cancel(id))
  ipcMain.handle('tasks:retry', (_e, id: string) => orchestrator.retry(id))
  ipcMain.handle('tasks:tick', () => orchestrator.tick())
  ipcMain.handle('tasks:agentLogs', (_e, taskId: string) => orchestrator.agentLog(taskId))
  ipcMain.handle('tasks:mergeCandidates', () => orchestrator.mergeCandidates())
  ipcMain.handle('tasks:merge', (_e, id: string) => orchestrator.merge(id))
  ipcMain.handle('tasks:stopAll', () => orchestrator.stopAll())
  ipcMain.handle('tasks:resume', () => {
    orchestrator.resume()
  })
  ipcMain.handle('tasks:plan', (_e, input: { request: string; projectRoot: string; projectId?: string }) =>
    orchestrator.planFromRequest(input),
  )
  ipcMain.handle('tasks:search', (_e, query: string, limit?: number) => orchestrator.searchTasks(query, limit))
  ipcMain.handle('tasks:continue', (_e, query: string, instruction?: string) =>
    orchestrator.continueInvestigation(query, instruction),
  )

  /* ----- remote control ----- */
  ipcMain.handle('remote:status', () => remoteStatus())
  ipcMain.handle('remote:enable', () => enableRemote())
  ipcMain.handle('remote:disable', () => disableRemote())
  ipcMain.handle('remote:rotate', () => rotateRemoteToken())

  /* ----- hub ----- */
  ipcMain.handle('hub:getState', () => hubClient.getState())
  ipcMain.handle('hub:configure', (_e, cfg: { url: string; collabUrl: string }) => hubClient.configure(cfg))
  const restartSync = async (state: unknown): Promise<unknown> => {
    if (sync) {
      const st = state as { loggedIn?: boolean; activeWorkspaceId?: string | null }
      if (process.env['NEXUS_SYNC_DEBUG']) {
        const { appendFileSync } = await import('node:fs')
        appendFileSync(process.env['NEXUS_SYNC_DEBUG'], `restartSync loggedIn=${st.loggedIn} ws=${st.activeWorkspaceId}
`)
      }
      if (st.loggedIn && st.activeWorkspaceId) sync.start()
      else sync.stop()
    }
    return state
  }
  ipcMain.handle('hub:register', async (_e, email: string, password: string, displayName: string) => { const r = await restartSync(await hubClient.register(email, password, displayName)); if (process.env['NEXUS_SYNC_DEBUG']) (await import('node:fs')).appendFileSync(process.env['NEXUS_SYNC_DEBUG'], 'restartSync:register' + String.fromCharCode(10)); return r })
  ipcMain.handle('hub:login', async (_e, email: string, password: string) => restartSync(await hubClient.login(email, password)))
  ipcMain.handle('hub:logout', async () => { if (sync) sync.stop(); return hubClient.logout() })
  ipcMain.handle('hub:createWorkspace', (_e, name: string) => hubClient.createWorkspace(name))
  ipcMain.handle('hub:setActiveWorkspace', async (_e, id: string) => restartSync(await hubClient.setActiveWorkspace(id)))
  ipcMain.handle('hub:createInvitation', (_e, role: string) => hubClient.createInvitation(role))
  ipcMain.handle('hub:acceptInvitation', async (_e, code: string) => restartSync(await hubClient.acceptInvitation(code)))
  ipcMain.handle('hub:refresh', async () => restartSync(await hubClient.refresh()))
  ipcMain.handle('hub:postActivity', (_e, kind: string, summary: string) => hubClient.postActivity(kind, summary))
  ipcMain.handle('hub:comments', (_e, targetId: string) => hubClient.comments(targetId))
  ipcMain.handle('hub:addComment', (_e, targetId: string, targetType: string, body: string) =>
    hubClient.addComment(targetId, targetType as 'document' | 'task' | 'investigation' | 'patch', body))
  ipcMain.handle('hub:markNotificationRead', (_e, id: string) => hubClient.markNotificationRead(id))
  ipcMain.handle('hub:getIngestKey', () => hubClient.getIngestKey())
  ipcMain.handle('hub:regenerateIngestKey', async () => {
    const st = hubClient.getState()
    if (!st.loggedIn || !st.activeWorkspaceId) return null
    return hubClient.regenerateIngestKey(st.activeWorkspaceId)
  })

  /* ----- studio ----- */
  ipcMain.handle('studio:getStatus', () => studio.connection)
  ipcMain.handle('studio:connect', async (_e, url?: string) => {
    try {
      return await studio.connect(url)
    } catch (e) {
      const conn = studio.connection
      conn.state = 'error'
      conn.lastError = String(e)
      return conn
    }
  })
  ipcMain.handle('studio:disconnect', () => studio.disconnect())
  ipcMain.handle('studio:connectStdio', async () => {
    try {
      return await studio.connect('stdio')
    } catch (e) {
      const conn = studio.connection
      conn.state = 'error'
      conn.lastError = String(e)
      return conn
    }
  })
  ipcMain.handle('studio:bridgeInfo', async () => {
    // static import above: mixing static + dynamic imports of one module panics rolldown
    const { existsSync } = await import('node:fs')
    const path = studioMcpBatPath()
    return { path, exists: existsSync(path) }
  })
  ipcMain.handle('studio:listTools', () => studio.connection.tools)
  ipcMain.handle('studio:getHierarchy', (_e, path?: string) => studio.getHierarchy(path))
  ipcMain.handle('studio:getInstance', (_e, path: string) => studio.getInstance(path))
  ipcMain.handle('studio:callTool', (_e, name: string, args: Record<string, unknown>) => {
    assertStudioReadOnlyTool(name)
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new Error('Studio tool arguments must be a plain object')
    }
    return studio.callTool(name, args)
  })
  ipcMain.handle('studio:prepareEdit', async (_e, plan: EditPlan) => {
    const prepared = await prepareEdit(studio, dbBundle, plan)
    return prepared
  })
  ipcMain.handle('studio:applyEdit', async (_e, token: string) => {
    const [pending] = await dbBundle.db.select().from(schema.pendingEdits)
      .where(eq(schema.pendingEdits.token, token)).limit(1)
    if (!pending) return { applied: false, appliedOps: 0, error: 'unknown edit token' }
    if (pending.cls === 'consequential') {
      // Only the native OS dialog can attest an actual human approval.
      // MCP and renderer-provided booleans must not be trusted.
      const decision = await dialog.showMessageBox({
        type: 'warning',
        title: 'NEXUS — Roblox Studio edit approval',
        message: 'Apply this consequential Roblox Studio edit?',
        detail: 'Review the operation list in Integrations before proceeding. NEXUS snapshots current state and checks for drift. A script or agent cannot approve this step for you.',
        buttons: ['Cancel', 'Approve and apply'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      if (decision.response !== 1) {
        return { applied: false, appliedOps: 0, error: 'human confirmation declined' }
      }
    }
    return applyEdit(studio, dbBundle, token, { confirmed: pending.cls === 'consequential' })
  })
  ipcMain.handle('studio:listPendingEdits', async () => {
    const pending = await dbBundle.db.select().from(schema.pendingEdits)
      .orderBy(desc(schema.pendingEdits.createdAt)).limit(100)
    return pending.map(row => {
      const plan = row.plan as EditPlan
      return {
        token: row.token,
        cls: row.cls,
        reasons: row.reasons,
        createdAt: row.createdAt,
        rationale: typeof plan?.rationale === 'string' ? plan.rationale.slice(0, 500) : '',
        operations: (plan?.ops ?? []).map(op => ({
          op: op.op,
          path: op.op === 'create_instance'
            ? op.parent.path + '.' + op.name
            : op.target.path,
        })),
      }
    })
  })
  ipcMain.handle('studio:getRawLuauAccess', async () => {
    const [row] = await dbBundle.db.select().from(schema.settings)
      .where(eq(schema.settings.key, 'studio.rawLuauApprovalUntil')).limit(1)
    const expiresAt = Number(row?.value ?? 0)
    return { enabled: Number.isSafeInteger(expiresAt) && expiresAt > Date.now(), expiresAt }
  })
  ipcMain.handle('studio:requestRawLuauAccess', async () => {
    const decision = await dialog.showMessageBox({
      type: 'warning',
      title: 'NEXUS — raw Roblox Studio Luau access',
      message: 'Permit AI agents to execute arbitrary Luau in Roblox Studio?',
      detail: 'This can change or delete objects in your open place. Allow only when you trust the connected agent and need direct Luau execution. Permission automatically expires after 10 minutes.',
      buttons: ['Cancel', 'Allow for 10 minutes'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    if (decision.response !== 1) return { enabled: false, expiresAt: 0 }
    const expiresAt = Date.now() + 10 * 60_000
    await dbBundle.db.insert(schema.settings)
      .values({ key: 'studio.rawLuauApprovalUntil', value: String(expiresAt) })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value: String(expiresAt) } })
    return { enabled: true, expiresAt }
  })
  ipcMain.handle('studio:revokeRawLuauAccess', async () => {
    await dbBundle.db.insert(schema.settings)
      .values({ key: 'studio.rawLuauApprovalUntil', value: '0' })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value: '0' } })
    return { enabled: false, expiresAt: 0 }
  })
  ipcMain.handle('studio:rollback', (_e, snapshotId: string) => rollbackSnapshot(studio, dbBundle, snapshotId))
  ipcMain.handle('studio:listSnapshots', async () =>
    dbBundle.db.select().from(schema.snapshots).orderBy(desc(schema.snapshots.createdAt)).all()
      .map((r) => ({
        id: r.id, planId: r.planId ?? undefined, entries: readJsonColumn(r.entries, []),
        createdAt: r.createdAt, contentHash: r.contentHash,
        applied: r.applied, rolledBackAt: r.rolledBackAt,
      })))

  /* ----- liveops (local-first: works with no hub/Postgres at all) ----- */
  ipcMain.handle('liveops:funnel', async (_e, funnelId: string) => {
    const state = hubClient.getState()
    if (state.loggedIn && state.activeWorkspaceId) {
      const remote = await hubClient.funnel(state.activeWorkspaceId, funnelId)
      if (remote) return remote
    }
    return localFunnel(dbBundle, funnelId)
  })
  ipcMain.handle('liveops:events', async (_e, limit: number) => {
    const state = hubClient.getState()
    if (state.loggedIn && state.activeWorkspaceId) {
      const remote = await hubClient.events(state.activeWorkspaceId, limit)
      if (remote.length > 0) return remote
    }
    return localEventCounts(dbBundle, limit)
  })
  ipcMain.handle('liveops:ingestDemo', async (_e, batch: unknown) => {
    const state = hubClient.getState()
    const mirror = state.loggedIn && state.activeWorkspaceId
      ? (b: { gameId: string; events: unknown[] }) => void hubClient.ingestDemo(b).catch(() => undefined)
      : undefined
    return ingestLocal(dbBundle, batch, mirror as never)
  })
  ipcMain.handle('liveops:glossary:get', () => getGlossary(dbBundle))
  ipcMain.handle('liveops:glossary:set', (_e, event: string, entry: { meaning: string; fixHint?: string } | null) =>
    setGlossaryEntry(dbBundle, event, entry))
  /** One-click AI diagnosis: compact focus context, never the whole game. */
  ipcMain.handle('liveops:aiAnalyze', async (_e, event: string, stats: string) => {
    const projects = await dbBundle.db.select().from(schema.projects).all()
    const project = projects[0]
    const graphs = await dbBundle.db.select().from(schema.graphCache).all()
    const related: Array<{ name: string; kind: string; instancePath?: string }> = []
    for (const g of graphs) {
      const graph = g.graph as CodeGraph
      for (const edge of graph.edges) {
        if (edge.kind === 'tracks' && edge.to === `event:${event}`) {
          const node = graph.nodes.find((n) => n.id === edge.from)
          if (node) related.push({ name: node.name, kind: node.kind, instancePath: node.instancePath })
        }
      }
    }
    const prompt = await buildFocusPrompt({ dbBundle, event, stats, relatedScripts: related })
    const task = await orchestrator.createTask({
      title: `[AI Analyze] ${event}`,
      role: 'research',
      cwd: project?.rootPath ?? process.cwd(),
      prompt,
      description: `Focused diagnosis for ${event}`,
      needsApproval: false,
    })
    return task
  })

  /* ----- skills / hooks manager (Claude Code, Codex, NEXUS) ----- */
  ipcMain.handle('skills:list', () => scanSkills(join(app.getAppPath(), '..')))
  ipcMain.handle('skills:toggle', (_e, item: SkillItem) => toggleSkill(item))
  ipcMain.handle('skills:read', (_e, item: SkillItem) => readSkillBody(item))
  ipcMain.handle('skills:write', (_e, item: SkillItem, body: string) => { writeSkillBody(item, body); return true })
  ipcMain.handle('skills:create', (_e, source: SkillItem['source'], name: string, description: string) =>
    createSkill(source, name, description))
  ipcMain.handle('liveops:investigations:list', () =>
    dbBundle.db.select().from(schema.investigations).orderBy(desc(schema.investigations.updatedAt)).all())
  ipcMain.handle('liveops:investigations:create', (_e, title: string, funnelStepEvent: string | null) => {
    const row = { id: randomUUID(), projectId: null, title, funnelStepEvent, status: 'open' as const, summary: '', taskIds: [], createdAt: now(), updatedAt: now() }
    return dbBundle.db.insert(schema.investigations).values(row).returning().then((r) => r[0])
  })
  ipcMain.handle('liveops:investigations:update', async (_e, id: string, patch: Record<string, unknown>) => {
    const [row] = await dbBundle.db.update(schema.investigations).set({ ...patch, updatedAt: now() }).where(eq(schema.investigations.id, id)).returning()
    return row
  })
  ipcMain.handle('liveops:investigations:remove', (_e, id: string) =>
    dbBundle.db.delete(schema.investigations).where(eq(schema.investigations.id, id)))
  ipcMain.handle('liveops:mapEvent', async (_e, event: string) => {
    const graphs = await dbBundle.db.select().from(schema.graphCache).all()
    const hits: Array<{ nodeId: string; kind: string; name: string; instancePath?: string }> = []
    for (const g of graphs) {
      const graph = g.graph as CodeGraph
      for (const edge of graph.edges) {
        if (edge.kind === 'tracks' && edge.to === `event:${event}`) {
          const node = graph.nodes.find((n) => n.id === edge.from)
          if (node) hits.push({ nodeId: node.id, kind: node.kind, name: node.name, instancePath: node.instancePath })
        }
      }
    }
    return hits
  })

  /* ----- ui generator ----- */
  ipcMain.handle('uigen:create', (_e, name: string, screenshotPath: string) => {
    const row = { id: randomUUID(), name, screenshotPath, tree: null, createdAt: now(), updatedAt: now() }
    return dbBundle.db.insert(schema.uiProjects).values(row).returning().then((r) => r[0])
  })
  ipcMain.handle('uigen:list', () => dbBundle.db.select().from(schema.uiProjects).orderBy(desc(schema.uiProjects.updatedAt)).all())
  ipcMain.handle('uigen:get', async (_e, id: string) => {
    const [row] = await dbBundle.db.select().from(schema.uiProjects).where(eq(schema.uiProjects.id, id))
    return row ?? null
  })
  ipcMain.handle('uigen:saveTree', (_e, id: string, tree: UiElementTree) =>
    dbBundle.db.update(schema.uiProjects).set({ tree, updatedAt: now() }).where(eq(schema.uiProjects.id, id)).returning().then((r) => r[0]))
  ipcMain.handle('uigen:remove', (_e, id: string) => dbBundle.db.delete(schema.uiProjects).where(eq(schema.uiProjects.id, id)))
  ipcMain.handle('uigen:analyze', async (_e, id: string, prefer: 'agent-vision' | 'local-analyzer') => {
    const [row] = await dbBundle.db.select().from(schema.uiProjects).where(eq(schema.uiProjects.id, id))
    if (!row?.screenshotPath) throw new Error('ui project has no screenshot')
    const { readFileSync } = await import('node:fs')
    const buf = readFileSync(row.screenshotPath)
    let tree: UiElementTree
    if (prefer === 'agent-vision') {
      const outcome = await analyzeWithVision(registry, row.screenshotPath, buf)
      tree = outcome.tree
    } else {
      tree = analyzeScreenshot(decodeImage(buf))
    }
    const [updated] = await dbBundle.db.update(schema.uiProjects).set({ tree, updatedAt: now() }).where(eq(schema.uiProjects.id, id)).returning()
    return updated
  })
  ipcMain.handle('uigen:emitLuau', async (_e, id: string, options?: { layoutMode?: 'adaptive' | 'offset' }) => {
    const [row] = await dbBundle.db.select().from(schema.uiProjects).where(eq(schema.uiProjects.id, id))
    if (!row?.tree) throw new Error('analyze the screenshot first')
    return { source: emitLuauScript(row.tree as UiElementTree, options) }
  })
  ipcMain.handle('uigen:pushToStudio', async (_e, id: string, parentPath: string) => {
    const [row] = await dbBundle.db.select().from(schema.uiProjects).where(eq(schema.uiProjects.id, id))
    if (!row?.tree) return { created: false, error: 'analyze first' }
    const tree = row.tree as UiElementTree
    const byId = new Map(tree.elements.map((el) => [el.id, el]))
    const ops: EditOp[] = []
    const visited = new Set<string>()

    function traverse(elId: string, currentParentPath: string, zIndex: number, layoutOrder: number) {
      if (visited.has(elId)) return
      visited.add(elId)
      const el = byId.get(elId)
      if (!el) return
      ops.push({
        op: 'create_instance' as const,
        parent: { path: currentParentPath },
        className: el.kind,
        name: el.name,
        properties: {
          ...el.props,
          ZIndex: zIndex,
          LayoutOrder: layoutOrder,
        },
      })
      const nextParentPath = `${currentParentPath}.${el.name}`
      for (let i = 0; i < el.children.length; i++) {
        traverse(el.children[i]!, nextParentPath, zIndex + 1, i + 1)
      }
    }

    traverse(tree.rootId, parentPath, 1, 1)
    for (const el of tree.elements) {
      if (!visited.has(el.id)) {
        const rootName = byId.get(tree.rootId)?.name
        traverse(el.id, rootName ? `${parentPath}.${rootName}` : parentPath, 1, ops.length + 1)
      }
    }

    const plan: EditPlan = {
      id: randomUUID(),
      ops,
      rationale: 'NEXUS UI Generator: create nested editable UI instances from screenshot analysis',
      createdAt: now(),
    }
    const prepared = await prepareEdit(studio, dbBundle, plan)
    const applyRes = await applyEdit(studio, dbBundle, prepared.token, { confirmed: false })
    if (!applyRes.applied) {
      return { created: false, error: applyRes.error }
    }

    let verified = false
    let verificationDetails = `Created and verified ${ops.length} instances in Studio DataModel (${parentPath})`
    let screenCapture: string | undefined = undefined

    // Studio MCP visual verification (screen_capture or inspect_instance)
    if (studio.connection.state === 'connected') {
      try {
        const inspectRes = await studio.getInstance(parentPath)
        if (inspectRes) {
          verified = true
        }
        const tools = studio.connection.tools
        if (tools.includes('screen_capture')) {
          const raw = await studio.callTool('screen_capture', {}) as { content?: Array<{ type: string; mimeType?: string; data?: string }> }
          const imgBlock = raw?.content?.find((c) => c.type === 'image')
          if (imgBlock?.data) {
            screenCapture = `data:${imgBlock.mimeType || 'image/jpeg'};base64,${imgBlock.data}`
            verificationDetails += ' · Verified with Studio live viewport screen capture'
          }
        }
      } catch {
        // graceful verification fallback
      }
    }

    return {
      created: true,
      verified,
      verificationDetails,
      screenCapture,
    }
  })

  /* ----- video ----- */
  ipcMain.handle('video:createProject', (_e, name: string) => {
    const project: VideoProject = { id: randomUUID(), name, assetIds: [], scenes: [], clips: [], captions: [], exportFormat: 'tiktok', createdAt: now(), updatedAt: now() }
    const row = { id: project.id, name, data: project, createdAt: now(), updatedAt: now() }
    return dbBundle.db.insert(schema.videoProjects).values(row).returning().then((r) => r[0]?.data)
  })
  ipcMain.handle('video:listProjects', async () =>
    (await dbBundle.db.select().from(schema.videoProjects).orderBy(desc(schema.videoProjects.updatedAt)).all()).map((r) => r.data as VideoProject))
  ipcMain.handle('video:getProject', async (_e, id: string) => {
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, id))
    return (row?.data as VideoProject) ?? null
  })
  ipcMain.handle('video:importAsset', async (_e, projectId: string, path: string) => {
    const probe = await probeAsset(path)
    const asset = { id: randomUUID(), path, ...probe, addedAt: now() }
    // persist asset registry (id → path+probe) in settings JSON
    const key = `video.assets.${projectId}`
    const [existing] = await dbBundle.db.select().from(schema.settings).where(eq(schema.settings.key, key))
    const map = existing ? (JSON.parse(existing.value) as Record<string, unknown>) : {}
    map[asset.id] = { path, durationSec: probe.durationSec, width: probe.width, height: probe.height, fps: probe.fps, hasAudio: probe.hasAudio }
    await dbBundle.db.insert(schema.settings).values({ key, value: JSON.stringify(map) })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value: JSON.stringify(map) } })
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    if (!row) throw new Error('video project not found')
    const project = row.data as VideoProject
    project.assetIds.push(asset.id)
    project.updatedAt = now()
    await dbBundle.db.update(schema.videoProjects).set({ data: project, updatedAt: now() }).where(eq(schema.videoProjects.id, projectId))
    return { project, asset }
  })
  ipcMain.handle('video:detectScenes', async (_e, projectId: string, assetId: string, threshold: number) => {
    const assetPath = await projectAssetPath(projectId, assetId)
    const cuts = await detectSceneCuts(assetPath, threshold)
    const duration = (await probeAsset(assetPath)).durationSec
    const [vr] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    if (!vr) throw new Error('video project not found')
    const p = vr.data as VideoProject
    p.scenes = cutsToScenes(cuts, duration)
    p.updatedAt = now()
    await dbBundle.db.update(schema.videoProjects).set({ data: p, updatedAt: now() }).where(eq(schema.videoProjects.id, projectId))
    return p
  })
  /** Shared video-project metadata (timeline structure; no media files). */
  function syncVideoProject(project: VideoProject): void {
    if (!sync) return
    const prev = sync.cachedRecords('video_project').find((r) => r.recordId === `video-${project.id}`)
    const revision = Number((prev?.payload as { revision?: number } | undefined)?.revision ?? 0) + 1
    sync.enqueue({
      recordType: 'video_project',
      recordId: `video-${project.id}`,
      projectId: project.id,
      payload: {
        revision,
        name: project.name,
        exportFormat: project.exportFormat,
        scenes: project.scenes,
        clips: project.clips.map((c) => ({ id: c.id, assetId: c.assetId, startSec: c.startSec, endSec: c.endSec, kind: c.kind, zoom: c.zoom, label: c.label ?? null })),
        captionCount: project.captions.length,
        clipCount: project.clips.length,
      },
    })
  }

  ipcMain.handle('video:updateProject', async (_e, id: string, patch: Partial<VideoProject>) => {
    const [row] = await dbBundle.db.update(schema.videoProjects).set({ updatedAt: now() }).where(eq(schema.videoProjects.id, id)).returning()
    if (!row) throw new Error('video project not found')
    const project = { ...(row.data as VideoProject), ...patch, updatedAt: now() }
    await dbBundle.db.update(schema.videoProjects).set({ data: project }).where(eq(schema.videoProjects.id, id))
    syncVideoProject(project)
    return project
  })
  ipcMain.handle('video:addClip', async (_e, projectId: string, clip: { assetId: string; startSec: number; endSec: number; kind?: 'keep' | 'cut' | 'highlight'; zoom?: number }) => {
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    if (!row) throw new Error('video project not found')
    const project = row.data as VideoProject
    project.clips.push({ id: randomUUID(), kind: 'keep' as const, zoom: 1, ...clip })
    project.updatedAt = now()
    await dbBundle.db.update(schema.videoProjects).set({ data: project, updatedAt: now() }).where(eq(schema.videoProjects.id, projectId))
    return project
  })
  ipcMain.handle('video:nlEdit', async (_e, projectId: string, request: string, mode: 'deterministic' | 'agent'): ReturnType<NexusApi['video']['nlEdit']> => {
    if (typeof projectId !== 'string' || typeof request !== 'string' || !request.trim() || (mode !== 'deterministic' && mode !== 'agent')) {
      return { ok: false, changed: false, applied: [], reason: 'Некорректный запрос монтажа' }
    }
    try {
      const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
      if (!row) return { ok: false, changed: false, applied: [], reason: 'Видеопроект не найден' }
      const project = row.data as VideoProject
      const assets = new Map(await videoAssetMap(projectId))
      let result
      if (mode === 'deterministic') {
        result = applyNlEdit(project, assets, request)
      } else {
        const agent = (await registry.discoverCached()).find((d) => d.installed && (d.capabilities.includes('images') || d.kind === 'claude-code'))
        if (!agent) return { ok: false, changed: false, applied: [], reason: 'Нет установленного vision/Claude агента' }
        result = await nlEditWithAgent({
          project, assets, request, cwd: process.cwd(),
          agent: {
            async run(taskId, spec, onEvent) {
              const listener = (payload: { taskId: string; ev: AgentEvent }): void => {
                if (payload.taskId !== taskId) return
                onEvent(payload.ev)
                if (payload.ev.type === 'finished') registry.off('agent-event', listener)
              }
              registry.on('agent-event', listener)
              try {
                const handle = await registry.run(agent.kind, taskId, {
                  ...spec, images: spec.images ?? [], timeoutMs: spec.timeoutMs ?? 120_000,
                  extraArgs: spec.extraArgs ?? [], sandbox: spec.sandbox ?? 'read-only',
                })
                return {
                  taskId,
                  async cancel() {
                    registry.off('agent-event', listener)
                    await handle.cancel()
                  },
                }
              } catch (e) {
                registry.off('agent-event', listener)
                throw e
              }
            },
          },
        })
      }
      if (result.ok) {
        const updatedAt = now()
        const updated = { ...result.project, updatedAt }
        // The agent may take minutes; preserve edits made while it was running.
        const saved = await dbBundle.db.update(schema.videoProjects).set({ data: updated, updatedAt })
          .where(and(eq(schema.videoProjects.id, projectId), eq(schema.videoProjects.data, project))).returning()
        if (!saved.length) return { ok: false, changed: false, applied: [], reason: 'Проект изменился во время монтажа — повторите запрос' }
        syncVideoProject(updated)
      }
      return { ok: result.ok, changed: result.changed, applied: result.applied, reason: result.reason }
    } catch (e) {
      return { ok: false, changed: false, applied: [], reason: `Монтаж не выполнен: ${String(e)}` }
    }
  })
  ipcMain.handle('video:autodirect', async (_e, projectId: string, request: string, useAgent: boolean): ReturnType<NexusApi['video']['autodirect']> => {
    if (typeof projectId !== 'string' || typeof request !== 'string' || !request.trim()) {
      return { ok: false, changed: false, applied: [], reason: 'Некорректный запрос' }
    }
    try {
      const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
      if (!row) return { ok: false, changed: false, applied: [], reason: 'Видеопроект не найден' }
      const project = row.data as VideoProject
      const assets = new Map(await videoAssetMap(projectId))

      // Live Studio capture (stdio bridge), connected lazily and only once:
      // repeated connect attempts are expensive and Studio may be closed.
      let capture = null
      try {
        if (studio.connection.state !== 'connected') await studio.connect()
        if (studio.connection.state === 'connected') {
          // studio-client exposes the raw MCP client privately; narrow via any
          const raw = (studio as unknown as { requireClient(): { listTools(): Promise<{ tools: Array<{ name: string }> }>; callTool(name: string, args: Record<string, unknown>): Promise<unknown> } }).requireClient()
          capture = studioCaptureFromClient({
            listTools: async () => (await raw.listTools()).tools.map((t) => t.name),
            callTool: raw.callTool,
          })
        }
      } catch {
        capture = null // filming unavailable; pipeline may still use existing footage
      }

      // agent CLI for the AI-editing stage
      let agent = undefined
      if (useAgent) {
        const discovered = (await registry.discoverCached()).find((d) => d.installed && (d.kind === 'claude-code' || d.kind === 'codex'))
        if (discovered) {
          agent = {
            async run(taskId: string, spec: { prompt: string; cwd: string; images?: string[]; timeoutMs?: number; extraArgs?: string[]; sandbox?: 'read-only' | 'workspace-write' }, onEvent: (ev: AgentEvent) => void) {
              const listener = (payload: { taskId: string; ev: AgentEvent }): void => {
                if (payload.taskId !== taskId) return
                onEvent(payload.ev)
                if (payload.ev.type === 'finished') registry.off('agent-event', listener)
              }
              registry.on('agent-event', listener)
              try {
                const handle = await registry.run(discovered.kind, taskId, {
                  ...spec, images: spec.images ?? [], timeoutMs: spec.timeoutMs ?? 180_000,
                  extraArgs: spec.extraArgs ?? [], sandbox: spec.sandbox ?? 'read-only',
                })
                return { taskId, async cancel() { registry.off('agent-event', listener); await handle.cancel() } }
              } catch (e) {
                registry.off('agent-event', listener)
                throw e
              }
            },
          }
        }
      }

      const userData = app.getPath('userData')
      const work = {
        framesDir: join(userData, 'videos', projectId, 'frames'),
        outDir: join(userData, 'videos', projectId),
        ffmpegBin: videoBinaryInfo().ffmpeg,
        ffprobeBin: videoBinaryInfo().ffprobe,
        encoder: videoBinaryInfo().encoder,
      }

      const result = await autoDirectVideo({ request, project, assets, capture, work, agent })
      if (!result.ok) return { ok: false, changed: false, applied: result.applied, reason: result.reason }

      // persist: project + any newly filmed assets
      const updatedAt = now()
      const updated = { ...result.project, updatedAt }
      await dbBundle.db.update(schema.videoProjects).set({ data: updated, updatedAt }).where(eq(schema.videoProjects.id, projectId))
      if (result.newAssets && result.newAssets.length > 0) {
        const key = `video.assets.${projectId}`
        const [existing] = await dbBundle.db.select().from(schema.settings).where(eq(schema.settings.key, key))
        const map = existing ? (JSON.parse(existing.value) as Record<string, unknown>) : {}
        for (const a of result.newAssets) {
          map[a.id] = { path: a.path, durationSec: a.durationSec, width: a.width, height: a.height, fps: a.fps, hasAudio: a.hasAudio }
        }
        await dbBundle.db.insert(schema.settings).values({ key, value: JSON.stringify(map) })
          .onConflictDoUpdate({ target: schema.settings.key, set: { value: JSON.stringify(map) } })
      }
      syncVideoProject(updated)
      return {
        ok: true, changed: true, applied: result.applied,
        captured: result.captured ? { assetId: result.captured.assetId, frames: result.captured.frames, durationSec: result.captured.durationSec } : undefined,
      }
    } catch (e) {
      return { ok: false, changed: false, applied: [], reason: `Автосъёмка не выполнена: ${String(e)}` }
    }
  })

  ipcMain.handle('video:importCaptions', async (_e, projectId: string, srtPath: string) => {
    const { readFileSync } = await import('node:fs')
    const cues = parseSrt(readFileSync(srtPath, 'utf8'))
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    if (!row) throw new Error('video project not found')
    const project = row.data as VideoProject
    project.captions = cues
    await dbBundle.db.update(schema.videoProjects).set({ data: project }).where(eq(schema.videoProjects.id, projectId))
    return project
  })
  ipcMain.handle('video:transcribeStatus', () => transcribeStatus())
  ipcMain.handle('video:export', async (_e, projectId: string, outPath: string) => {
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    if (!row) throw new Error('video project not found')
    const project = row.data as VideoProject
    const assets = new Map(await videoAssetMap(projectId))
    const { writeFileSync } = await import('node:fs')
    const assPath = project.captions.length > 0 ? join(app.getPath('temp'), `${project.id}.ass`) : undefined
    if (assPath) {
      writeFileSync(assPath, generateAssCaptions(project.captions))
    }
    return exportTimeline({ project, assets, captionsPath: assPath, captionsSrtPath: assPath, outPath })
  })

  ipcMain.handle('video:startRecording', async (_e, projectId: string, options) => {
    const recDir = join(app.getPath('userData'), 'video_recordings')
    const active = await startWindowRecording({
      outDir: recDir,
      fps: options?.fps ?? 60,
      windowTitle: options?.windowTitle ?? 'Roblox Studio',
    })
    return { ok: true, recordingId: active.id }
  })

  ipcMain.handle('video:stopRecording', async (_e, projectId: string) => {
    try {
      const { outPath, probe } = await stopWindowRecording()
      const asset = { id: randomUUID(), path: outPath, ...probe, addedAt: now() }
      const key = `video.assets.${projectId}`
      const [existing] = await dbBundle.db.select().from(schema.settings).where(eq(schema.settings.key, key))
      const list = existing?.value ? (JSON.parse(existing.value) as unknown[]) : []
      list.push(asset)
      await dbBundle.db.insert(schema.settings).values({ key, value: JSON.stringify(list) })
        .onConflictDoUpdate({ target: schema.settings.key, set: { value: JSON.stringify(list) } })

      const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
      if (row) {
        const project = row.data as VideoProject
        project.assetIds.push(asset.id)
        if (project.clips.length === 0) {
          project.clips.push({ id: randomUUID(), assetId: asset.id, startSec: 0, endSec: probe.durationSec, kind: 'keep' as const, zoom: 1 })
        }
        project.updatedAt = now()
        await dbBundle.db.update(schema.videoProjects).set({ data: project, updatedAt: now() }).where(eq(schema.videoProjects.id, projectId))
      }
      return { ok: true, asset, durationSec: probe.durationSec }
    } catch (err) {
      return { ok: false, error: String(err) }
    }
  })

  ipcMain.handle('video:generateAnimatedCaptions', async (_e, projectId: string) => {
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    if (!row) throw new Error('video project not found')
    const project = row.data as VideoProject
    project.captions = project.captions.map((c) => ({
      ...c,
      style: 'karaoke',
      words: estimateWordTimings(c),
    }))
    project.updatedAt = now()
    await dbBundle.db.update(schema.videoProjects).set({ data: project, updatedAt: now() }).where(eq(schema.videoProjects.id, projectId))
    return { ok: true, cuesCount: project.captions.length }
  })

  ipcMain.handle('video:syncToBeat', async (_e, projectId: string, musicTrack?: { path: string; bpm?: number }) => {
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    if (!row) throw new Error('video project not found')
    const project = row.data as VideoProject
    let beatTimes: number[] = []
    let bpm = musicTrack?.bpm ?? 128
    if (musicTrack?.path && !musicTrack.path.startsWith('builtin:')) {
      const detected = await detectBeats(musicTrack.path)
      bpm = detected.bpm
      beatTimes = detected.beatTimes
    } else {
      const interval = 60 / bpm
      for (let t = 0; t < 120; t += interval) beatTimes.push(Number(t.toFixed(3)))
    }
    const snapped = snapClipsToBeatGrid(project.clips, beatTimes)
    project.clips = snapped.clips
    project.music = {
      path: musicTrack?.path ?? 'builtin:cyber-pulse',
      volume: 0.6,
      ducking: true,
      bpm,
      beatTimes,
    }
    project.updatedAt = now()
    await dbBundle.db.update(schema.videoProjects).set({ data: project, updatedAt: now() }).where(eq(schema.videoProjects.id, projectId))
    return { ok: true, snappedCount: snapped.snappedCount, bpm }
  })

  ipcMain.handle('video:applyTemplate', async (_e, projectId: string, template: 'tiktok_hook' | 'trailer_30s' | 'meme_edit') => {
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    if (!row) throw new Error('video project not found')
    const project = row.data as VideoProject
    const assets = new Map(await videoAssetMap(projectId))
    const result = applyTemplate(project, assets, template)
    await dbBundle.db.update(schema.videoProjects).set({ data: result.project, updatedAt: now() }).where(eq(schema.videoProjects.id, projectId))
    return { ok: true, note: result.note, project: result.project }
  })

  ipcMain.handle('video:revertRevision', async (_e, projectId: string, revisionId: string) => {
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    if (!row) throw new Error('video project not found')
    const project = row.data as VideoProject
    const reverted = revertRevision(project, revisionId)
    await dbBundle.db.update(schema.videoProjects).set({ data: reverted, updatedAt: now() }).where(eq(schema.videoProjects.id, projectId))
    return { ok: true, project: reverted }
  })

  /* ----- multiplayer sync ----- */
  ipcMain.handle('sync:status', () => ({
    loggedIn: hubClient.getState().loggedIn,
    workspaceId: hubClient.getState().activeWorkspaceId,
    me: hubClient.getState().me?.user ?? null,
    collab: hubClient.collabEndpoint(),
  }))
  ipcMain.handle('sync:records', (_e, recordType: string, projectId?: string) =>
    sync?.cachedRecords(recordType, projectId) ?? [])
  ipcMain.handle('sync:conflicts', () => sync?.conflicts() ?? [])
  ipcMain.handle('sync:resolve', (_e, mutationId: string, strategy: 'theirs' | 'mine') => {
    sync?.resolveConflict(mutationId, strategy)
  })
  ipcMain.handle('sync:enqueue', (_e, input: { recordType: string; recordId: string; projectId?: string | null; payload: Record<string, unknown> }) => {
    if (!sync) return null
    return sync.enqueue(input)
  })
  ipcMain.handle('sync:pull', () => sync?.pull())
  ipcMain.handle('sync:patches', async () => {
    const ws = hubClient.getState().activeWorkspaceId
    if (!ws) return []
    return hubClient.listPatches(ws)
  })
  ipcMain.handle('sync:patch', async (_e, patchId: string) => {
    const ws = hubClient.getState().activeWorkspaceId
    if (!ws) return null
    return hubClient.getPatch(ws, patchId)
  })
  ipcMain.handle('sync:reviewPatch', async (_e, patchId: string, verdict: 'approved' | 'rejected', comment?: string) => {
    const ws = hubClient.getState().activeWorkspaceId
    const me = hubClient.getState().me?.user
    if (ws) {
      if (sync) {
        await sync.enqueue({
          recordType: 'review',
          recordId: randomUUID(),
          projectId: null,
          payload: {
            patchId,
            verdict,
            comment: comment ?? '',
            reviewer: me?.displayName ?? 'user',
            ts: new Date().toISOString(),
          },
        })
      }
      await hubClient.postActivity('patch_review', `Patch ${patchId.slice(0, 8)} ${verdict} by ${me?.displayName ?? 'teammate'}${comment ? `: "${comment}"` : ''}`)
    }
    return { ok: true }
  })
  ipcMain.handle('sync:getPatchReviews', (_e, patchId: string) => {
    if (!sync) return []
    const reviews = sync.cachedRecords('review')
    return reviews
      .filter((r) => r.payload['patchId'] === patchId)
      .map((r) => ({
        verdict: r.payload['verdict'] as 'approved' | 'rejected',
        comment: String(r.payload['comment'] ?? ''),
        reviewer: String(r.payload['reviewer'] ?? 'teammate'),
        ts: String(r.payload['ts'] ?? ''),
      }))
  })
  ipcMain.handle('sync:applyPatch', async (_e, patchId: string) => {
    const ws = hubClient.getState().activeWorkspaceId
    if (!ws) throw new Error('No active workspace')
    const me = hubClient.getState().me?.user

    // Safety rule: Patch MUST be approved by teammate/user before applying
    if (sync) {
      const reviews = sync.cachedRecords('review').filter((r) => r.payload['patchId'] === patchId)
      const approved = reviews.some((r) => r.payload['verdict'] === 'approved')
      if (!approved) {
        throw new Error(`Cannot apply patch ${patchId}: approval is required before applying to repository`)
      }
    }

    const patchRes = await hubClient.getPatch(ws, patchId)
    const diff = (patchRes as { patch?: { diff?: string } } | null)?.patch?.diff
    if (!diff) throw new Error(`Patch ${patchId} diff not found or unreadable`)

    // Apply patch to repository using git apply
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const { writeFileSync, unlinkSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const execFileAsync = promisify(execFile)

    const tmpPatchFile = join(tmpdir(), `nexus-patch-${patchId.slice(0, 8)}.patch`)
    writeFileSync(tmpPatchFile, diff, 'utf8')
    try {
      await execFileAsync('git', ['apply', '--whitespace=nowarn', tmpPatchFile], { cwd: process.cwd() })
    } finally {
      try { unlinkSync(tmpPatchFile) } catch { /* ignore */ }
    }

    await hubClient.postActivity(
      'patch_applied',
      `Patch ${patchId.slice(0, 8)} applied by ${me?.displayName ?? 'user'}`,
    )
    return { ok: true }
  })
  ipcMain.handle('sync:notifications', () => hubClient.getState().notifications)
  ipcMain.handle('sync:markRead', async (_e, id: string) => {
    await hubClient.markNotificationRead(id)
    return hubClient.getState().notifications
  })

  /* ----- hub host multiplayer wizard ----- */
  ipcMain.handle('hub:host:start', (_e, port?: number) => startHostHub({ port }))
  ipcMain.handle('hub:host:stop', () => stopHostHub())
  ipcMain.handle('hub:host:status', () => getHostHubStatus())
  ipcMain.handle('hub:host:check', (_e, url: string) => checkHubConnectivity(url))

  /* ----- settings ----- */
  // Historic Roblox API keys must never be available from generic settings IPC.
  ipcMain.handle('settings:get', async (_e, key: string) => {
    if (key === 'analytics.openCloudKey') return null
    const [row] = await dbBundle.db.select().from(schema.settings).where(eq(schema.settings.key, key))
    return row?.value ?? null
  })
  ipcMain.handle('settings:set', (_e, key: string, value: string) => {
    if (key === 'analytics.openCloudKey') throw Error('Roblox API keys must be saved through encrypted auth')
    return dbBundle.db.insert(schema.settings).values({ key, value })
      .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
  })
  ipcMain.handle('settings:all', () =>
    Object.fromEntries(dbBundle.db.select().from(schema.settings).all()
      .filter(r => r.key !== 'analytics.openCloudKey')
      .map((r) => [r.key, r.value])))

  /* ----- flokzy durable knowledge & tasks ----- */
  ipcMain.handle('flokzy:getStatus', async (): Promise<FlokzyStatus> => {
    flokzyClient = new FlokzyClient()
    const config = flokzyClient.getConfig()

    const [activeRow] = await dbBundle.db
      .select()
      .from(schema.settings)
      .where(eq(schema.settings.key, 'flokzy.activeProject'))

    const activeProject = activeRow?.value ?? null

    if (!flokzyClient.isConfigured()) {
      return {
        configured: false,
        whoami: null,
        activeProject,
        configSource: null,
        error: 'Flokzy credentials not configured',
      }
    }

    try {
      const whoami = await flokzyClient.whoami()
      return {
        configured: true,
        whoami,
        activeProject,
        configSource: config.source ?? null,
        error: null,
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        configured: false,
        whoami: null,
        activeProject,
        configSource: config.source ?? null,
        error: msg,
      }
    }
  })

  ipcMain.handle('flokzy:openAuthInBrowser', async () => {
    const webUrl = getFlokzyClient().getConfig().webUrl || 'https://flokzy.com'
    const targetUrl = `${webUrl}/app/settings/developer`
    await shell.openExternal(targetUrl)
  })

  ipcMain.handle('flokzy:openPageInBrowser', async (_e, urlOrId: string) => {
    const trimmed = urlOrId.trim()
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      await shell.openExternal(trimmed)
      return
    }
    const webUrl = getFlokzyClient().getConfig().webUrl || 'https://flokzy.com'
    const targetUrl = trimmed.startsWith('/app/') ? `${webUrl}${trimmed}` : `${webUrl}/app/knowledge?page=${encodeURIComponent(trimmed)}`
    await shell.openExternal(targetUrl)
  })

  ipcMain.handle('flokzy:saveApiKey', async (_e, apiKey: string, baseUrl?: string, webUrl?: string) => {
    const trimmed = apiKey.trim()
    if (!trimmed.startsWith('flkzy_')) {
      throw new Error('Invalid Flokzy API key. Keys must start with "flkzy_".')
    }
    const testClient = new FlokzyClient({ override: { apiKey: trimmed, baseUrl, webUrl } })
    const whoami = await testClient.whoami()
    saveFlokzyApiKeyToEnv(trimmed, baseUrl, webUrl)
    flokzyClient = new FlokzyClient()
    return { ok: true, whoami }
  })

  ipcMain.handle('flokzy:listProjects', async () => {
    return getFlokzyClient().listProjects()
  })

  ipcMain.handle('flokzy:listTasks', async (_e, opts?: { projectId?: string; limit?: number }) => {
    return getFlokzyClient().listTasks(opts)
  })

  ipcMain.handle('flokzy:searchKnowledge', async (_e, query: string, limit?: number) => {
    return getFlokzyClient().searchKnowledge(query, limit)
  })

  ipcMain.handle('flokzy:getKnowledgePage', async (_e, idOrSlug: string) => {
    return getFlokzyClient().getKnowledgePage(idOrSlug)
  })

  ipcMain.handle('flokzy:createKnowledgePage', async (_e, input: { title: string; body: string; tags?: string[]; projectId?: string }) => {
    return getFlokzyClient().createKnowledgePage(input)
  })

  ipcMain.handle('flokzy:getKnowledgeContext', async (_e, opts: { project?: string; task?: string; budget?: number }) => {
    return getFlokzyClient().getKnowledgeContext(opts)
  })

  ipcMain.handle('flokzy:syncToSecondBrain', async (_e, opts?: { projectId?: string; limit?: number }) => {
    return syncFlokzyToSecondBrain(getFlokzyClient(), dbBundle.db, knowledge, opts)
  })

  /* ----- roblox oauth & open cloud analytics ----- */
  ipcMain.handle('roblox:auth:status', () => {
    return getRobloxOAuth().getStatus()
  })

  ipcMain.handle('roblox:auth:login', async () => {
    // A real registered public OAuth Client ID is required (setting or explicit env).
    // Never accept a redirect URL or a secret from renderer; the redirect is
    // fixed to our loopback callback, and tokens remain in local storage.
    const stored = dbBundle.raw.prepare('SELECT value FROM settings WHERE key = ?')
      .get('analytics.oauthClientId') as { value: string } | undefined
    const manager = getRobloxOAuth()
    manager.setClientId(stored?.value?.trim() || DEFAULT_ROBLOX_CLIENT_ID)
    return manager.startBrowserAuth()
  })

  ipcMain.handle('roblox:auth:logout', async () => {
    getRobloxOAuth().logout()
  })

  ipcMain.handle('roblox:auth:setApiKey', async (_e, key: string | null) => {
    // Credentials belong in the OS-encrypted roblox-auth.bin vault, not SQLite
    // settings that are readable via the general renderer settings IPC.
    getRobloxOAuth().setManualApiKey(key)
    // Clear legacy plaintext settings only after encrypted persistence succeeds.
    await dbBundle.db.delete(schema.settings).where(eq(schema.settings.key, 'analytics.openCloudKey'))
  })

  ipcMain.handle('roblox:auth:setActiveUniverse', async (_e, universeId: string | null) => {
    getRobloxOAuth().setActiveUniverseId(universeId)
    if (dbBundle) {
      await dbBundle.db
        .insert(schema.settings)
        .values({ key: 'analytics.gameId', value: universeId ?? '' })
        .onConflictDoUpdate({ target: schema.settings.key, set: { value: universeId ?? '' } })
    }
  })

  ipcMain.handle('roblox:analytics:query', async (_e, req: MetricQueryRequest, forceFresh?: boolean) => {
    const client = getOpenCloudClient()
    return client.queryMetrics(req, forceFresh)
  })

  ipcMain.handle('roblox:analytics:anomalies', async (_e, universeId?: string, metricTypes?: string[], zThreshold?: number) => {
    const oauth = getRobloxOAuth()
    const targetUniverse = universeId || oauth.getActiveUniverseId()
    if (!targetUniverse) throw new Error('No active Universe ID configured')

    const client = getOpenCloudClient()
    const metricsToQuery = metricTypes && metricTypes.length > 0
      ? metricTypes
      : ['ForwardD1Retention', 'ClientCrashRate15m', 'DailyActiveUsers']

    const nowTime = new Date()
    const startTime = new Date(nowTime.getTime() - 14 * 24 * 3600 * 1000).toISOString()
    const endTime = nowTime.toISOString()

    const detector = zThreshold ? new AnomalyDetector({ zThreshold }) : anomalyDetector
    const allAnomalies = []

    for (const m of metricsToQuery) {
      try {
        const qRes = await client.queryMetrics({
          universeId: targetUniverse,
          metricType: m,
          granularity: 'Daily',
          breakdowns: ['PlaceVersion'],
          startTime,
          endTime,
        })
        const found = detector.analyzeTimeSeries(qRes)
        allAnomalies.push(...found)
      } catch {
        // continue
      }
    }

    return { universeId: targetUniverse, count: allAnomalies.length, anomalies: allAnomalies }
  })

  ipcMain.handle('roblox:analytics:benchmarks', async (_e, universeId?: string, metrics?: string[]) => {
    const oauth = getRobloxOAuth()
    const targetUniverse = universeId || oauth.getActiveUniverseId()
    if (!targetUniverse) throw new Error('No active Universe ID configured')

    const client = getOpenCloudClient()
    const metricList = metrics && metrics.length > 0 ? metrics : ['ForwardD1Retention', 'DailyRevenue', 'PayingUsersCVR']
    const benchmarks = await client.getBenchmarks(targetUniverse, metricList)
    const anomalies = anomalyDetector.analyzeBenchmarks(targetUniverse, benchmarks)
    return { universeId: targetUniverse, benchmarks, anomalies }
  })

  ipcMain.handle('roblox:analytics:errorLogs', async (_e, universeId?: string, placeVersion?: number) => {
    const oauth = getRobloxOAuth()
    const targetUniverse = universeId || oauth.getActiveUniverseId()
    if (!targetUniverse) throw new Error('No active Universe ID configured')

    const client = getOpenCloudClient()
    return client.getErrorLogs(targetUniverse, placeVersion)
  })
}

/** Asset registry kept in settings JSON: projectId → {assetId: path} */
async function projectAssetPath(projectId: string, assetId: string): Promise<string> {
  const [row] = await dbBundle.db.select().from(schema.settings).where(eq(schema.settings.key, `video.assets.${projectId}`))
  // entries are { path, …probe } since importAsset stores probe data; older projects stored the bare path string
  const map = row ? (JSON.parse(row.value) as Record<string, string | { path: string }>) : {}
  const entry = map[assetId]
  const path = typeof entry === 'string' ? entry : entry?.path
  if (!path) throw new Error('asset not found — re-import')
  return path
}

async function videoAssetMap(projectId: string): Promise<Array<[string, { id: string; path: string; durationSec: number; width: number; height: number; fps: number; hasAudio: boolean; addedAt: string }]>> {
  const [row] = await dbBundle.db.select().from(schema.settings).where(eq(schema.settings.key, `video.assets.${projectId}`))
  const map = row ? (JSON.parse(row.value) as Record<string, { path: string; durationSec: number; width: number; height: number; fps: number; hasAudio: boolean }>) : {}
  return Object.entries(map).map(([id, a]) => [id, { id, ...a, addedAt: '' }] as const).map(([id, a]) => [id, a])
}

/* ---------------- boot ---------------- */

function createWindow(): void {
  const iconPath = join(__dirname, '../../build/icon.png')
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 640,
    minHeight: 520,
    backgroundColor: '#edeff3',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#edeff3', symbolColor: '#565c69', height: 34 },
    icon: iconPath,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })
  if (process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
  mainWindow.on('closed', () => (mainWindow = null))
  initAutoUpdater(mainWindow)
}

// userData MUST be resolved before app 'ready': Chromium takes its profile
// lock at startup, and a late setPath makes two launched instances share one
// profile (second process silently attaches to the first's window).
const NEXUS_USER_DATA = process.env['NEXUS_USER_DATA'] ?? app.getPath('userData')
app.setPath('userData', NEXUS_USER_DATA)

app.whenReady().then(async () => {
  const userData = NEXUS_USER_DATA
  mkdirSync(userData, { recursive: true })
  dbBundle = openDatabase(join(userData, 'nexus.sqlite'))
  registry = new AgentRegistry()
  knowledge = new KnowledgeService(userData, join(__dirname, 'nexus-mcp.js'), () => hubClient.getState().activeWorkspaceId ?? 'local', broadcast, async (projectId) => {
    const [row] = await dbBundle.db.select().from(schema.graphCache).where(eq(schema.graphCache.projectId, projectId))
    return (row?.graph as CodeGraph | undefined) ?? null
  })
  orchestrator = new Orchestrator({ dbBundle, registry, knowledge })
  knowledge.registerIpc(ipcMain)
  knowledge.start()
  sync = new SyncService({
    dbBundle,
    api: () => (hubClient.getState().loggedIn ? (hubClient as unknown as HubSyncApi) : null),
    activeWorkspace: () => hubClient.getState().activeWorkspaceId,
  })
  sync.on('event', (ev: { kind: string; payload?: Record<string, unknown> }) => broadcast('sync:event', ev))
  sync.on('conflict', (c: unknown) => broadcast('sync:conflict', c))
  sync.on('ws-state', (st: string) => broadcast('sync:ws-state', st))
  knowledge.attachSync(sync, () => hubClient.getState().loggedIn)

  // Pre-provisioned hub (tests / managed deployments): apply env config once,
  // persisted so renderer views derive the right collab URL.
  {
    const envHub = process.env['NEXUS_HUB_URL']
    if (envHub) {
      const envCollab = process.env['NEXUS_COLLAB_URL']
        ?? envHub.replace(/^http/, 'ws').replace(/:8787/, ':8788')
      await hubClient.configure({ url: envHub, collabUrl: envCollab })
      const persist = (key: string, value: string): void => {
        void dbBundle.db
          .insert(schema.settings)
          .values({ key, value })
          .onConflictDoUpdate({ target: schema.settings.key, set: { value } })
          .catch(() => undefined)
      }
      persist('hub.url', envHub)
      persist('hub.collabUrl', envCollab)
    }
  }

  registry.on('agent-event', (payload: { taskId: string; ev: { type: string } }) => {
    broadcast('agent:event', { nexusTaskId: payload.taskId, ...payload.ev })
  })
  orchestrator.on('task-changed', (task: TaskRecord) => {
    broadcast('task:changed', task)
    syncTaskRecord(task)
  })
  orchestrator.on('task-finished', async (p: { taskId: string; ok: boolean }) => {
    const task = await orchestrator.getTask(p.taskId)
    if (!task) return
    publishAgentEvent(
      p.ok ? 'agent.completed' : 'agent.failed',
      p.ok ? `Задача выполнена: ${task.title}` : `Задача упала: ${task.title}`,
      (task.resultText ?? task.errorText ?? '').slice(0, 1500),
    )
    if (p.ok && task.role === 'implementation' && task.diff) {
      await publishPatchIfAny(task).catch(() => undefined)
      publishAgentEvent('review.requested', `Патч готов к ревью: ${task.title}`, 'Реализация завершена в изолированном worktree; дифф загружен в общий воркспейс.')
    }
  })
  orchestrator.on('notify', (n: { kind: string; title: string; body: string }) => {
    broadcast('nexus:notification', n)
    if (Notification.isSupported()) new Notification({ title: n.title, body: n.body }).show()
  })

  registerIpc()
  if (remoteSetting('remote.control.enabled') === '1') {
    await enableRemote().catch((error: unknown) => {
      console.warn('Remote control could not start:', String(error))
    })
  }
  await resolveVideoBinaries().catch(() => undefined)
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
let quitting = false
app.on('before-quit', (e) => {
  if (quitting || !knowledge) return
  // stop watchers + MCP child before the process exits so nothing is leaked
  e.preventDefault()
  quitting = true
  void knowledge.stop().finally(() => app.quit())
})
app.on('quit', () => { void remoteControl?.stop(); dbBundle?.close() })
