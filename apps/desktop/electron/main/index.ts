/**
 * NEXUS desktop — Electron main process.
 * Owns: local SQLite, agent registry, orchestrator, Studio MCP client,
 * video pipeline, UI generator, hub client. Exposes everything over a
 * typed contextBridge IPC surface.
 */
import { app, BrowserWindow, ipcMain, dialog, shell, Notification } from 'electron'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { openDatabase, type DbBundle } from '../db/index.js'
import { AgentRegistry } from '../agents/registry.js'
import { Orchestrator } from '../orchestrator/engine.js'
import { StudioMcpClient } from '../mcp/studio-client.js'
import { prepareEdit, applyEdit, rollbackSnapshot } from '../mcp/safe-edit.js'
import { analyzeScreenshot, decodeImage } from '../uigen/local-analyzer.js'
import { analyzeWithVision } from '../uigen/vision-agent.js'
import { emitLuauScript } from '../uigen/luau-emit.js'
import {
  resolveVideoBinaries, videoBinaryInfo, probeAsset, detectSceneCuts, cutsToScenes,
  parseSrt, exportTimeline, transcribeStatus,
} from '../video/ffmpeg.js'
import { HubClient } from './hub-client.js'
import { KnowledgeService } from './knowledge-service.js'
import { ingestLocal, localFunnel, localEventCounts, getGlossary, setGlossaryEntry, buildFocusPrompt } from './local-liveops.js'
import { scanSkills, toggleSkill, readSkillBody, writeSkillBody, createSkill, type SkillItem } from './skills-manager.js'
import type { NexusApi } from '../../shared/ipc.js'
import type { EditPlan, UiElementTree, VideoProject, CodeGraph, TaskRecord, SubagentRole } from '@nexus/shared'
import { analyzeProject } from '@nexus/luau-analyzer'
import * as schema from '../db/schema.js'
import { eq, desc, and, like } from 'drizzle-orm'

let dbBundle: DbBundle
let registry: AgentRegistry
let orchestrator: Orchestrator
let knowledge: KnowledgeService | undefined
let studio = new StudioMcpClient()
let hubClient = new HubClient()
let mainWindow: BrowserWindow | null = null

const now = () => new Date().toISOString()

/* ---------------- helpers ---------------- */

function readJsonColumn<T>(value: unknown, fallback: T): T {
  return (value ?? fallback) as T
}

function broadcast(channel: string, payload: unknown): void {
  mainWindow?.webContents.send(channel, payload)
}

/* ---------------- IPC wiring ---------------- */

function registerIpc(): void {
  /* ----- app ----- */
  ipcMain.handle('app:version', () => app.getVersion())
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

  /* ----- hub ----- */
  ipcMain.handle('hub:getState', () => hubClient.getState())
  ipcMain.handle('hub:configure', (_e, cfg: { url: string; collabUrl: string }) => hubClient.configure(cfg))
  ipcMain.handle('hub:register', (_e, email: string, password: string, displayName: string) => hubClient.register(email, password, displayName))
  ipcMain.handle('hub:login', (_e, email: string, password: string) => hubClient.login(email, password))
  ipcMain.handle('hub:logout', () => hubClient.logout())
  ipcMain.handle('hub:createWorkspace', (_e, name: string) => hubClient.createWorkspace(name))
  ipcMain.handle('hub:setActiveWorkspace', (_e, id: string) => hubClient.setActiveWorkspace(id))
  ipcMain.handle('hub:createInvitation', (_e, role: string) => hubClient.createInvitation(role))
  ipcMain.handle('hub:acceptInvitation', (_e, code: string) => hubClient.acceptInvitation(code))
  ipcMain.handle('hub:refresh', () => hubClient.refresh())
  ipcMain.handle('hub:postActivity', (_e, kind: string, summary: string) => hubClient.postActivity(kind, summary))
  ipcMain.handle('hub:comments', (_e, targetId: string) => hubClient.comments(targetId))
  ipcMain.handle('hub:addComment', (_e, targetId: string, targetType: string, body: string) =>
    hubClient.addComment(targetId, targetType as 'document' | 'task' | 'investigation' | 'patch', body))
  ipcMain.handle('hub:markNotificationRead', (_e, id: string) => hubClient.markNotificationRead(id))
  ipcMain.handle('hub:getIngestKey', () => hubClient.getIngestKey())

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
  ipcMain.handle('studio:listTools', () => studio.connection.tools)
  ipcMain.handle('studio:getHierarchy', (_e, path?: string) => studio.getHierarchy(path))
  ipcMain.handle('studio:getInstance', (_e, path: string) => studio.getInstance(path))
  ipcMain.handle('studio:callTool', (_e, name: string, args: Record<string, unknown>) => studio.callTool(name, args))
  ipcMain.handle('studio:prepareEdit', async (_e, plan: EditPlan) => {
    const prepared = await prepareEdit(studio, dbBundle, plan)
    return prepared
  })
  ipcMain.handle('studio:applyEdit', async (_e, token: string, confirmed: boolean) =>
    applyEdit(studio, dbBundle, token, { confirmed }))
  ipcMain.handle('studio:rollback', (_e, snapshotId: string) => rollbackSnapshot(studio, dbBundle, snapshotId))
  ipcMain.handle('studio:listSnapshots', async () =>
    dbBundle.db.select().from(schema.snapshots).orderBy(desc(schema.snapshots.createdAt)).all()
      .map((r) => ({
        id: r.id, planId: r.planId ?? undefined, entries: readJsonColumn(r.entries, []), createdAt: r.createdAt, contentHash: r.contentHash,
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
  ipcMain.handle('uigen:emitLuau', async (_e, id: string) => {
    const [row] = await dbBundle.db.select().from(schema.uiProjects).where(eq(schema.uiProjects.id, id))
    if (!row?.tree) throw new Error('analyze the screenshot first')
    return { source: emitLuauScript(row.tree as UiElementTree) }
  })
  ipcMain.handle('uigen:pushToStudio', async (_e, id: string, parentPath: string) => {
    const [row] = await dbBundle.db.select().from(schema.uiProjects).where(eq(schema.uiProjects.id, id))
    if (!row?.tree) return { created: false, error: 'analyze first' }
    const tree = row.tree as UiElementTree
    const plan: EditPlan = {
      id: randomUUID(),
      ops: tree.elements.map((el) => ({
        op: 'create_instance' as const,
        parent: { path: el.id === tree.rootId ? parentPath : `${parentPath}` },
        className: el.kind,
        name: el.name,
        properties: el.props as Record<string, unknown>,
      })),
      rationale: 'NEXUS UI Generator: create editable UI instances from screenshot analysis',
      createdAt: now(),
    }
    const prepared = await prepareEdit(studio, dbBundle, plan)
    return applyEdit(studio, dbBundle, prepared.token, { confirmed: false }).then((r) => ({ created: r.applied, error: r.error }))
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
  ipcMain.handle('video:updateProject', async (_e, id: string, patch: Partial<VideoProject>) => {
    const [row] = await dbBundle.db.update(schema.videoProjects).set({ updatedAt: now() }).where(eq(schema.videoProjects.id, id)).returning()
    if (!row) throw new Error('video project not found')
    const project = { ...(row.data as VideoProject), ...patch, updatedAt: now() }
    await dbBundle.db.update(schema.videoProjects).set({ data: project }).where(eq(schema.videoProjects.id, id))
    return project
  })
  ipcMain.handle('video:addClip', async (_e, projectId: string, clip: { assetId: string; startSec: number; endSec: number; kind?: 'keep' | 'cut' | 'highlight'; zoom?: number }) => {
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    if (!row) throw new Error('video project not found')
    const project = row.data as VideoProject
    project.clips.push({ id: randomUUID(), kind: 'keep', zoom: 1, ...clip })
    project.updatedAt = now()
    await dbBundle.db.update(schema.videoProjects).set({ data: project, updatedAt: now() }).where(eq(schema.videoProjects.id, projectId))
    return project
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
    const srtPath = project.captions.length > 0 ? join(app.getPath('temp'), `${project.id}.srt`) : undefined
    if (srtPath) {
      const { cuesToSrt } = await import('../video/ffmpeg.js')
      writeFileSync(srtPath, cuesToSrt(project.captions))
    }
    return exportTimeline({ project, assets, captionsSrtPath: srtPath, outPath })
  })

  /* ----- settings ----- */
  ipcMain.handle('settings:get', async (_e, key: string) => {
    const [row] = await dbBundle.db.select().from(schema.settings).where(eq(schema.settings.key, key))
    return row?.value ?? null
  })
  ipcMain.handle('settings:set', (_e, key: string, value: string) =>
    dbBundle.db.insert(schema.settings).values({ key, value }).onConflictDoUpdate({ target: schema.settings.key, set: { value } }))
  ipcMain.handle('settings:all', () =>
    Object.fromEntries(dbBundle.db.select().from(schema.settings).all().map((r) => [r.key, r.value])))
}

/** Asset registry kept in settings JSON: projectId → {assetId: path} */
async function projectAssetPath(projectId: string, assetId: string): Promise<string> {
  const [row] = await dbBundle.db.select().from(schema.settings).where(eq(schema.settings.key, `video.assets.${projectId}`))
  const map = row ? (JSON.parse(row.value) as Record<string, string>) : {}
  const path = map[assetId]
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
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#0b0d12',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0b0d12', symbolColor: '#9aa3b2', height: 36 },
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
}

app.whenReady().then(async () => {
  const userData = app.getPath('userData')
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

  registry.on('agent-event', (payload: { taskId: string; ev: { type: string } }) => {
    broadcast('agent:event', { nexusTaskId: payload.taskId, ...payload.ev })
  })
  orchestrator.on('task-changed', (task: TaskRecord) => broadcast('task:changed', task))
  orchestrator.on('notify', (n: { kind: string; title: string; body: string }) => {
    broadcast('nexus:notification', n)
    if (Notification.isSupported()) new Notification({ title: n.title, body: n.body }).show()
  })

  registerIpc()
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
app.on('quit', () => dbBundle?.close())
