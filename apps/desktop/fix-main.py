import io

p = 'electron/main/index.ts'
s = io.open(p, encoding='utf8').read()
changed = []

def sub(old, new):
    global s
    assert old in s, 'MISSING: ' + old[:70]
    s = s.replace(old, new)
    changed.append(old[:40])

sub("""  const hubHandlers: Array<[string, (...args: unknown[]) => unknown]> = [
    ['hub:getState', () => hub.getState()],
    ['hub:configure', (_e, cfg) => hub.configure(cfg as { url: string; collabUrl: string })],
    ['hub:register', (_e, email, password, displayName) => hub.register(email, password, displayName)],
    ['hub:login', (_e, email, password) => hub.login(email, password)],
    ['hub:logout', () => hub.logout()],
    ['hub:createWorkspace', (_e, name) => hub.createWorkspace(name)],
    ['hub:setActiveWorkspace', (_e, id) => hub.setActiveWorkspace(id)],
    ['hub:createInvitation', (_e, role) => hub.createInvitation(role)],
    ['hub:acceptInvitation', (_e, code) => hub.acceptInvitation(code)],
    ['hub:refresh', () => hub.refresh()],
    ['hub:postActivity', (_e, kind, summary) => hub.postActivity(kind, summary)],
    ['hub:comments', (_e, targetId) => hub.comments(targetId)],
    ['hub:addComment', (_e, targetId, targetType, body) => hub.addComment(targetId, targetType, body)],
    ['hub:markNotificationRead', (_e, id) => hub.markNotificationRead(id)],
    ['hub:getIngestKey', () => hub.getIngestKey()],
  ]""",
"""  const s = (v: unknown): string => String(v)
  const hubHandlers: Array<[string, (...args: unknown[]) => unknown]> = [
    ['hub:getState', () => hub.getState()],
    ['hub:configure', (_e, cfg) => hub.configure(cfg as { url: string; collabUrl: string })],
    ['hub:register', (_e, email, password, displayName) => hub.register(s(email), s(password), s(displayName))],
    ['hub:login', (_e, email, password) => hub.login(s(email), s(password))],
    ['hub:logout', () => hub.logout()],
    ['hub:createWorkspace', (_e, name) => hub.createWorkspace(s(name))],
    ['hub:setActiveWorkspace', (_e, id) => hub.setActiveWorkspace(s(id))],
    ['hub:createInvitation', (_e, role) => hub.createInvitation(s(role))],
    ['hub:acceptInvitation', (_e, code) => hub.acceptInvitation(s(code))],
    ['hub:refresh', () => hub.refresh()],
    ['hub:postActivity', (_e, kind, summary) => hub.postActivity(s(kind), s(summary))],
    ['hub:comments', (_e, targetId) => hub.comments(s(targetId))],
    ['hub:addComment', (_e, targetId, targetType, body) => hub.addComment(s(targetId), targetType as 'document', s(body))],
    ['hub:markNotificationRead', (_e, id) => hub.markNotificationRead(s(id))],
    ['hub:getIngestKey', () => hub.getIngestKey()],
  ]""")

sub("ipcMain.handle('projects:list', () => dbBundle.db.select().from(schema.projects).all())",
    "ipcMain.handle('projects:list', async () => await dbBundle.db.select().from(schema.projects).all())")

sub("""ipcMain.handle('docs:list', (_e, projectId: string | null) =>
    projectId
      ? dbBundle.db.select().from(schema.docs).where(eq(schema.docs.projectId, projectId)).all()
      : dbBundle.db.select().from(schema.docs).all())""",
"""ipcMain.handle('docs:list', async (_e, projectId: string | null) =>
    projectId
      ? await dbBundle.db.select().from(schema.docs).where(eq(schema.docs.projectId, projectId)).all()
      : await dbBundle.db.select().from(schema.docs).all())""")

sub("""  ipcMain.handle('studio:listSnapshots', async () =>
    dbBundle.db.select().from(schema.snapshots).orderBy(desc(schema.snapshots.createdAt)).all()
      .then((rows) => rows.map((r) => ({
        id: r.id, planId: r.planId ?? undefined, entries: readJsonColumn(r.entries, []), createdAt: r.createdAt, contentHash: r.contentHash,
      }))))""",
"""  ipcMain.handle('studio:listSnapshots', async () => {
    const rows = await dbBundle.db.select().from(schema.snapshots).orderBy(desc(schema.snapshots.createdAt)).all()
    return rows.map((r) => ({
      id: r.id, planId: r.planId ?? undefined, entries: readJsonColumn(r.entries, []), createdAt: r.createdAt, contentHash: r.contentHash,
    }))
  })""")

sub("""ipcMain.handle('liveops:investigations:list', () =>
    dbBundle.db.select().from(schema.investigations).orderBy(desc(schema.investigations.updatedAt)).all())""",
"""ipcMain.handle('liveops:investigations:list', async () =>
    await dbBundle.db.select().from(schema.investigations).orderBy(desc(schema.investigations.updatedAt)).all())""")

sub("ipcMain.handle('uigen:list', () => dbBundle.db.select().from(schema.uiProjects).orderBy(desc(schema.uiProjects.updatedAt)).all())",
    "ipcMain.handle('uigen:list', async () => await dbBundle.db.select().from(schema.uiProjects).orderBy(desc(schema.uiProjects.updatedAt)).all())")

sub("""  ipcMain.handle('settings:all', () =>
    dbBundle.db.select().from(schema.settings).all().then((rows) => Object.fromEntries(rows.map((r) => [r.key, r.value]))))""",
"""  ipcMain.handle('settings:all', async () => {
    const rows = await dbBundle.db.select().from(schema.settings).all()
    return Object.fromEntries(rows.map((r) => [r.key, r.value]))
  })""")

sub("""  ipcMain.handle('video:detectScenes', async (_e, projectId: string, assetId: string, threshold: number) => {
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    const project = row.data as VideoProject
    const assetRow = project.assetIds[0]
    void assetRow
    // asset metadata lives outside the project; probe the clip path from clips or a lookup
    const cuts = await detectSceneCuts(projectAssetPath(projectId, assetId), threshold)
    const [vr] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    const p = vr.data as VideoProject
    p.scenes = cutsToScenes(cuts, await probeAsset(projectAssetPath(projectId, assetId)).then((r) => r.durationSec))
    p.updatedAt = now()
    await dbBundle.db.update(schema.videoProjects).set({ data: p, updatedAt: now() }).where(eq(schema.videoProjects.id, projectId))
    return p
  })""",
"""  ipcMain.handle('video:detectScenes', async (_e, projectId: string, assetId: string, threshold: number) => {
    const assetPath = await projectAssetPath(projectId, assetId)
    const cuts = await detectSceneCenesSafe(assetPath, threshold)
    const probe = await probeAsset(assetPath)
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    if (!row) throw new Error('project not found')
    const p = row.data as VideoProject
    p.scenes = cutsToScenes(cuts, probe.durationSec)
    p.updatedAt = now()
    await dbBundle.db.update(schema.videoProjects).set({ data: p, updatedAt: now() }).where(eq(schema.videoProjects.id, projectId))
    return p
  })""")

sub("""    const [row] = await dbBundle.db.update(schema.videoProjects).set({ updatedAt: now() }).where(eq(schema.videoProjects.id, id)).returning()
    const project = { ...(row.data as VideoProject), ...patch, updatedAt: now() }""",
"""    const [row] = await dbBundle.db.update(schema.videoProjects).set({ updatedAt: now() }).where(eq(schema.videoProjects.id, id)).returning()
    if (!row) throw new Error('project not found')
    const project = { ...(row.data as VideoProject), ...patch, updatedAt: now() }""")

sub("""    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    const project = row.data as VideoProject
    project.clips.push({ id: randomUUID(), kind: 'keep', zoom: 1, ...clip })""",
"""    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    if (!row) throw new Error('project not found')
    const project = row.data as VideoProject
    project.clips.push({ id: randomUUID(), kind: 'keep', zoom: 1, ...clip })""")

sub("""    const [row] = await dbBundle.db.update(schema.videoProjects).set({ updatedAt: now() }).where(eq(schema.videoProjects.id, projectId)).returning()
    const project = row.data as VideoProject
    project.captions = cues""",
"""    const [row] = await dbBundle.db.update(schema.videoProjects).set({ updatedAt: now() }).where(eq(schema.videoProjects.id, projectId)).returning()
    if (!row) throw new Error('project not found')
    const project = row.data as VideoProject
    project.captions = cues""")

sub("""  ipcMain.handle('video:export', async (_e, projectId: string, outPath: string) => {
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    const project = row.data as VideoProject""",
"""  ipcMain.handle('video:export', async (_e, projectId: string, outPath: string) => {
    const [row] = await dbBundle.db.select().from(schema.videoProjects).where(eq(schema.videoProjects.id, projectId))
    if (!row) throw new Error('project not found')
    const project = row.data as VideoProject""")

sub("""import {
  resolveVideoBinaries, videoBinaryInfo, probeAsset, detectSceneCuts, cutsToScenes,
  parseSrt, exportTimeline, transcribeStatus,
} from '../video/ffmpeg.js'""",
"""import {
  resolveVideoBinaries, videoBinaryInfo, probeAsset, detectSceneCuts, cutsToScenes,
  parseSrt, exportTimeline, transcribeStatus,
} from '../video/ffmpeg.js'

async function detectSceneCenesSafe(path: string, threshold: number) {
  return detectSceneCuts(path, threshold)
}""")

io.open(p, 'w', encoding='utf8').write(s)
print('applied', len(changed), 'patches')
