/**
 * Preload: the ONLY bridge between the sandboxed renderer and the main
 * process. Exposes a typed, minimal API — no node primitives leak.
 */
import { contextBridge, ipcRenderer } from 'electron'
import type { NexusApi } from '../../shared/ipc.js'
import type { AgentEvent, TaskRecord, StudioConnection, TeamNotification, Comment } from '@nexus/shared'

function subscribe<T>(channel: string): (handler: (payload: T) => void) => () => void {
  return (handler: (payload: T) => void) => {
    const listener = (_e: unknown, payload: T): void => handler(payload)
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.off(channel, listener)
  }
}

const api: NexusApi = {
  appVersion: () => ipcRenderer.invoke('app:version'),
  setTheme: (theme) => ipcRenderer.invoke('app:setTheme', theme),
  openPath: (p) => ipcRenderer.invoke('app:openPath', p),
  pickDirectory: () => ipcRenderer.invoke('app:pickDirectory'),
  pickFile: (filters) => ipcRenderer.invoke('app:pickFile', filters),

  projects: {
    list: () => ipcRenderer.invoke('projects:list'),
    create: (name, rootPath) => ipcRenderer.invoke('projects:create', name, rootPath),
    update: (id, patch) => ipcRenderer.invoke('projects:update', id, patch),
    remove: (id) => ipcRenderer.invoke('projects:remove', id),
    analyze: (id) => ipcRenderer.invoke('projects:analyze', id),
    storeGraph: (id, graph) => ipcRenderer.invoke('projects:storeGraph', id, graph),
    getGraph: (id) => ipcRenderer.invoke('projects:getGraph', id),
  },

  docs: {
    list: (projectId) => ipcRenderer.invoke('docs:list', projectId),
    create: (input) => ipcRenderer.invoke('docs:create', input),
    get: (id) => ipcRenderer.invoke('docs:get', id),
    save: (id, patch) => ipcRenderer.invoke('docs:save', id, patch),
    remove: (id) => ipcRenderer.invoke('docs:remove', id),
    search: (q, projectId) => ipcRenderer.invoke('docs:search', q, projectId),
  },

  chatgpt: {
    openNew: () => ipcRenderer.invoke('chatgpt:openNew'),
    harness: {
      list: () => ipcRenderer.invoke('chatgpt:harness:list'),
      create: input => ipcRenderer.invoke('chatgpt:harness:create', input),
      bind: (jobId,roleId,url) => ipcRenderer.invoke('chatgpt:harness:bind', jobId,roleId,url),
      refresh: jobId => ipcRenderer.invoke('chatgpt:harness:refresh', jobId),
      approvePlan: jobId => ipcRenderer.invoke('chatgpt:harness:approvePlan',jobId),
      verify: (jobId,roleId) => ipcRenderer.invoke('chatgpt:harness:verify',jobId,roleId),
      finish: jobId => ipcRenderer.invoke('chatgpt:harness:finish',jobId),
      prompt: (jobId,roleId) => ipcRenderer.invoke('chatgpt:harness:prompt',jobId,roleId),
      openChat: url => ipcRenderer.invoke('chatgpt:harness:openChat',url),
      openDesktopDraft: (jobId,roleId) => ipcRenderer.invoke('chatgpt:harness:openDesktopDraft',jobId,roleId),
      openDraftBatch: (jobId,batch) => ipcRenderer.invoke('chatgpt:harness:openDraftBatch',jobId,batch),
    },
    relay: {
      send: action => ipcRenderer.invoke('chatgpt:relay:send',action),
      receipt: id => ipcRenderer.invoke('chatgpt:relay:receipt',id),
    },
  },

  agents: {
    discover: () => ipcRenderer.invoke('agents:discover'),
    run: (kind, spec) => ipcRenderer.invoke('agents:run', kind, spec),
    cancel: (taskId) => ipcRenderer.invoke('agents:cancel', taskId),
    result: (taskId) => ipcRenderer.invoke('agents:result', taskId),
  },

  tasks: {
    list: () => ipcRenderer.invoke('tasks:list'),
    events: (taskId) => ipcRenderer.invoke('tasks:events', taskId),
    create: (input) => ipcRenderer.invoke('tasks:create', input),
    approve: (id) => ipcRenderer.invoke('tasks:approve', id),
    reject: (id) => ipcRenderer.invoke('tasks:reject', id),
    cancel: (id) => ipcRenderer.invoke('tasks:cancel', id),
    retry: (id) => ipcRenderer.invoke('tasks:retry', id),
    tick: () => ipcRenderer.invoke('tasks:tick'),
    agentLogs: (taskId) => ipcRenderer.invoke('tasks:agentLogs', taskId),
    mergeCandidates: () => ipcRenderer.invoke('tasks:mergeCandidates'),
    merge: (id) => ipcRenderer.invoke('tasks:merge', id),
    stopAll: () => ipcRenderer.invoke('tasks:stopAll'),
    resume: () => ipcRenderer.invoke('tasks:resume'),
    plan: (input) => ipcRenderer.invoke('tasks:plan', input),
    search: (query, limit) => ipcRenderer.invoke('tasks:search', query, limit),
    continue: (query, instruction) => ipcRenderer.invoke('tasks:continue', query, instruction),
  },

  remote: {
    status: () => ipcRenderer.invoke('remote:status'),
    enable: () => ipcRenderer.invoke('remote:enable'),
    disable: () => ipcRenderer.invoke('remote:disable'),
    rotate: () => ipcRenderer.invoke('remote:rotate'),
  },

  hub: {
    getState: () => ipcRenderer.invoke('hub:getState'),
    configure: (cfg) => ipcRenderer.invoke('hub:configure', cfg),
    register: (email, password, displayName) => ipcRenderer.invoke('hub:register', email, password, displayName),
    login: (email, password) => ipcRenderer.invoke('hub:login', email, password),
    logout: () => ipcRenderer.invoke('hub:logout'),
    createWorkspace: (name) => ipcRenderer.invoke('hub:createWorkspace', name),
    setActiveWorkspace: (id) => ipcRenderer.invoke('hub:setActiveWorkspace', id),
    createInvitation: (role) => ipcRenderer.invoke('hub:createInvitation', role),
    acceptInvitation: (code) => ipcRenderer.invoke('hub:acceptInvitation', code),
    refresh: () => ipcRenderer.invoke('hub:refresh'),
    postActivity: (kind, summary) => ipcRenderer.invoke('hub:postActivity', kind, summary),
    comments: (targetId) => ipcRenderer.invoke('hub:comments', targetId),
    addComment: (targetId, targetType, body) => ipcRenderer.invoke('hub:addComment', targetId, targetType, body),
    markNotificationRead: (id) => ipcRenderer.invoke('hub:markNotificationRead', id),
    getIngestKey: () => ipcRenderer.invoke('hub:getIngestKey'),
    regenerateIngestKey: () => ipcRenderer.invoke('hub:regenerateIngestKey'),
  },

  studio: {
    getStatus: () => ipcRenderer.invoke('studio:getStatus'),
    connect: (url) => ipcRenderer.invoke('studio:connect', url),
    connectStdio: () => ipcRenderer.invoke('studio:connectStdio'),
    bridgeInfo: () => ipcRenderer.invoke('studio:bridgeInfo'),
    disconnect: () => ipcRenderer.invoke('studio:disconnect'),
    listTools: () => ipcRenderer.invoke('studio:listTools'),
    getHierarchy: (path) => ipcRenderer.invoke('studio:getHierarchy', path),
    getInstance: (path) => ipcRenderer.invoke('studio:getInstance', path),
    callTool: (name, args) => ipcRenderer.invoke('studio:callTool', name, args),
    prepareEdit: (plan) => ipcRenderer.invoke('studio:prepareEdit', plan),
    applyEdit: (bundleToken) => ipcRenderer.invoke('studio:applyEdit', bundleToken),
    listPendingEdits: () => ipcRenderer.invoke('studio:listPendingEdits'),
    getRawLuauAccess: () => ipcRenderer.invoke('studio:getRawLuauAccess'),
    requestRawLuauAccess: () => ipcRenderer.invoke('studio:requestRawLuauAccess'),
    revokeRawLuauAccess: () => ipcRenderer.invoke('studio:revokeRawLuauAccess'),
    rollback: (snapshotId) => ipcRenderer.invoke('studio:rollback', snapshotId),
    listSnapshots: () => ipcRenderer.invoke('studio:listSnapshots'),
  },

  liveops: {
    funnel: (funnelId) => ipcRenderer.invoke('liveops:funnel', funnelId),
    events: (limit) => ipcRenderer.invoke('liveops:events', limit),
    ingestDemo: (batch) => ipcRenderer.invoke('liveops:ingestDemo', batch),
    investigations: {
      list: () => ipcRenderer.invoke('liveops:investigations:list'),
      create: (title, funnelStepEvent) => ipcRenderer.invoke('liveops:investigations:create', title, funnelStepEvent),
      update: (id, patch) => ipcRenderer.invoke('liveops:investigations:update', id, patch),
      remove: (id) => ipcRenderer.invoke('liveops:investigations:remove', id),
    },
    mapEvent: (event) => ipcRenderer.invoke('liveops:mapEvent', event),
    glossary: {
      get: () => ipcRenderer.invoke('liveops:glossary:get'),
      set: (event, entry) => ipcRenderer.invoke('liveops:glossary:set', event, entry),
    },
    aiAnalyze: (event, stats) => ipcRenderer.invoke('liveops:aiAnalyze', event, stats),
  },

  skills: {
    list: () => ipcRenderer.invoke('skills:list'),
    toggle: (item) => ipcRenderer.invoke('skills:toggle', item),
    read: (item) => ipcRenderer.invoke('skills:read', item),
    write: (item, body) => ipcRenderer.invoke('skills:write', item, body),
    create: (source, name, description) => ipcRenderer.invoke('skills:create', source, name, description),
  },

  uigen: {
    create: (name, screenshotPath) => ipcRenderer.invoke('uigen:create', name, screenshotPath),
    list: () => ipcRenderer.invoke('uigen:list'),
    get: (id) => ipcRenderer.invoke('uigen:get', id),
    saveTree: (id, tree) => ipcRenderer.invoke('uigen:saveTree', id, tree),
    remove: (id) => ipcRenderer.invoke('uigen:remove', id),
    analyze: (id, prefer) => ipcRenderer.invoke('uigen:analyze', id, prefer),
    emitLuau: (id, options) => ipcRenderer.invoke('uigen:emitLuau', id, options),
    pushToStudio: (id, parentPath) => ipcRenderer.invoke('uigen:pushToStudio', id, parentPath),
  },

  video: {
    createProject: (name) => ipcRenderer.invoke('video:createProject', name),
    listProjects: () => ipcRenderer.invoke('video:listProjects'),
    getProject: (id) => ipcRenderer.invoke('video:getProject', id),
    importAsset: (projectId, path) => ipcRenderer.invoke('video:importAsset', projectId, path),
    detectScenes: (projectId, assetId, threshold) => ipcRenderer.invoke('video:detectScenes', projectId, assetId, threshold),
    updateProject: (id, patch) => ipcRenderer.invoke('video:updateProject', id, patch),
    nlEdit: (projectId, request, mode) => ipcRenderer.invoke('video:nlEdit', projectId, request, mode),
    autodirect: (projectId, request, useAgent) => ipcRenderer.invoke('video:autodirect', projectId, request, useAgent),
    addClip: (projectId, clip) => ipcRenderer.invoke('video:addClip', projectId, clip),
    importCaptions: (projectId, srtPath) => ipcRenderer.invoke('video:importCaptions', projectId, srtPath),
    transcribeStatus: () => ipcRenderer.invoke('video:transcribeStatus'),
    export: (projectId, outPath) => ipcRenderer.invoke('video:export', projectId, outPath),
    startRecording: (projectId, options) => ipcRenderer.invoke('video:startRecording', projectId, options),
    stopRecording: (projectId) => ipcRenderer.invoke('video:stopRecording', projectId),
    generateAnimatedCaptions: (projectId) => ipcRenderer.invoke('video:generateAnimatedCaptions', projectId),
    syncToBeat: (projectId, musicTrack) => ipcRenderer.invoke('video:syncToBeat', projectId, musicTrack),
    applyTemplate: (projectId, template) => ipcRenderer.invoke('video:applyTemplate', projectId, template),
    revertRevision: (projectId, revisionId) => ipcRenderer.invoke('video:revertRevision', projectId, revisionId),
  },

  settings: {
    get: (key) => ipcRenderer.invoke('settings:get', key),
    set: (key, value) => ipcRenderer.invoke('settings:set', key, value),
    all: () => ipcRenderer.invoke('settings:all'),
  },

  flokzy: {
    getStatus: () => ipcRenderer.invoke('flokzy:getStatus'),
    openAuthInBrowser: () => ipcRenderer.invoke('flokzy:openAuthInBrowser'),
    openPageInBrowser: (urlOrId) => ipcRenderer.invoke('flokzy:openPageInBrowser', urlOrId),
    saveApiKey: (apiKey, baseUrl, webUrl) => ipcRenderer.invoke('flokzy:saveApiKey', apiKey, baseUrl, webUrl),
    listProjects: () => ipcRenderer.invoke('flokzy:listProjects'),
    listTasks: (opts) => ipcRenderer.invoke('flokzy:listTasks', opts),
    searchKnowledge: (query, limit) => ipcRenderer.invoke('flokzy:searchKnowledge', query, limit),
    getKnowledgePage: (idOrSlug) => ipcRenderer.invoke('flokzy:getKnowledgePage', idOrSlug),
    createKnowledgePage: (input) => ipcRenderer.invoke('flokzy:createKnowledgePage', input),
    getKnowledgeContext: (opts) => ipcRenderer.invoke('flokzy:getKnowledgeContext', opts),
    syncToSecondBrain: (opts) => ipcRenderer.invoke('flokzy:syncToSecondBrain', opts),
  },

  roblox: {
    getAuthStatus: () => ipcRenderer.invoke('roblox:auth:status'),
    login: () => ipcRenderer.invoke('roblox:auth:login'),
    logout: () => ipcRenderer.invoke('roblox:auth:logout'),
    setApiKey: (key) => ipcRenderer.invoke('roblox:auth:setApiKey', key),
    setActiveUniverse: (universeId) => ipcRenderer.invoke('roblox:auth:setActiveUniverse', universeId),
    queryMetrics: (req, forceFresh) => ipcRenderer.invoke('roblox:analytics:query', req, forceFresh),
    getAnomalies: (universeId, metricTypes, zThreshold) => ipcRenderer.invoke('roblox:analytics:anomalies', universeId, metricTypes, zThreshold),
    getBenchmarks: (universeId, metrics) => ipcRenderer.invoke('roblox:analytics:benchmarks', universeId, metrics),
    getErrorLogs: (universeId, placeVersion) => ipcRenderer.invoke('roblox:analytics:errorLogs', universeId, placeVersion),
  },

  knowledge: {
    listFolders: () => ipcRenderer.invoke('knowledge:listFolders'),
    addFolder: (rootPath, opts) => ipcRenderer.invoke('knowledge:addFolder', rootPath, opts),
    removeFolder: (id) => ipcRenderer.invoke('knowledge:removeFolder', id),
    reindex: (id) => ipcRenderer.invoke('knowledge:reindex', id),
    pause: (id) => ipcRenderer.invoke('knowledge:pause', id),
    resume: (id) => ipcRenderer.invoke('knowledge:resume', id),
    updateFolder: (id, patch) => ipcRenderer.invoke('knowledge:updateFolder', id, patch),
    problems: (id) => ipcRenderer.invoke('knowledge:problems', id),
    status: () => ipcRenderer.invoke('knowledge:status'),
    search: (q, limit) => ipcRenderer.invoke('knowledge:search', q, limit),
    readSource: (folderId, path) => ipcRenderer.invoke('knowledge:readSource', folderId, path),
    saveEntry: (input) => ipcRenderer.invoke('knowledge:saveEntry', input),
    mcpHealth: () => ipcRenderer.invoke('knowledge:mcpHealth'),
    mcpReconnect: () => ipcRenderer.invoke('knowledge:mcpReconnect'),
    httpStart: (opts) => ipcRenderer.invoke('knowledge:httpStart', opts),
    httpStop: () => ipcRenderer.invoke('knowledge:httpStop'),
    clients: () => ipcRenderer.invoke('knowledge:clients'),
    clientRegister: (kind) => ipcRenderer.invoke('knowledge:clientRegister', kind),
    clientUnregister: (kind) => ipcRenderer.invoke('knowledge:clientUnregister', kind),
    prompts: {
      list: () => ipcRenderer.invoke('prompts:list'),
      history: (role) => ipcRenderer.invoke('prompts:history', role),
      saveOverride: (t) => ipcRenderer.invoke('prompts:saveOverride', t),
      restore: (versionId) => ipcRenderer.invoke('prompts:restore', versionId),
      render: (role) => ipcRenderer.invoke('prompts:render', role),
    },
    listEntries: (opts) => ipcRenderer.invoke('knowledge:listEntries', opts),
    setVerified: (id, verified) => ipcRenderer.invoke('knowledge:setVerified', id, verified),
    selectSharedFile: (folderId, path, selected) => ipcRenderer.invoke('knowledge:selectSharedFile', folderId, path, selected),
    listSharedFiles: (folderId) => ipcRenderer.invoke('knowledge:listSharedFiles', folderId),
    getRemoteGraph: (folderId) => ipcRenderer.invoke('knowledge:getRemoteGraph', folderId),
    listRemoteGraphs: () => ipcRenderer.invoke('knowledge:listRemoteGraphs'),
    graphify: {
      status: () => ipcRenderer.invoke('graphify:status'),
      install: () => ipcRenderer.invoke('graphify:install'),
      rebuild: (folderId) => ipcRenderer.invoke('graphify:rebuild', folderId),
      view: (projectId, mode) => ipcRenderer.invoke('graphify:view', projectId, mode),
      onLog: subscribe('graphify:log'),
      onGraph: subscribe('knowledge:graph'),
    },
    onProgress: subscribe('knowledge:progress'),
    onMcp: subscribe('knowledge:mcp'),
  },

  sync: {
    status: () => ipcRenderer.invoke('sync:status'),
    records: (recordType, projectId) => ipcRenderer.invoke('sync:records', recordType, projectId),
    conflicts: () => ipcRenderer.invoke('sync:conflicts'),
    resolve: (mutationId, strategy) => ipcRenderer.invoke('sync:resolve', mutationId, strategy),
    enqueue: (input) => ipcRenderer.invoke('sync:enqueue', input),
    pull: () => ipcRenderer.invoke('sync:pull'),
    patches: () => ipcRenderer.invoke('sync:patches'),
    patch: (patchId) => ipcRenderer.invoke('sync:patch', patchId),
    reviewPatch: (patchId, verdict, comment) => ipcRenderer.invoke('sync:reviewPatch', patchId, verdict, comment),
    getPatchReviews: (patchId) => ipcRenderer.invoke('sync:getPatchReviews', patchId),
    applyPatch: (patchId) => ipcRenderer.invoke('sync:applyPatch', patchId),
    notifications: () => ipcRenderer.invoke('sync:notifications'),
    markRead: (id) => ipcRenderer.invoke('sync:markRead', id),
    hostHubStart: (port) => ipcRenderer.invoke('hub:host:start', port),
    hostHubStop: () => ipcRenderer.invoke('hub:host:stop'),
    hostHubStatus: () => ipcRenderer.invoke('hub:host:status'),
    hostHubCheck: (url) => ipcRenderer.invoke('hub:host:check', url),
  },

  updater: {
    check: () => ipcRenderer.invoke('updater:check'),
    download: () => ipcRenderer.invoke('updater:download'),
    install: () => ipcRenderer.invoke('updater:install'),
    getStatus: () => ipcRenderer.invoke('updater:getStatus'),
  },
}

contextBridge.exposeInMainWorld('nexus', api)
contextBridge.exposeInMainWorld('nexusEvents', {
  onAgentEvent: subscribe<AgentEvent & { nexusTaskId: string }>('agent:event'),
  onTaskChanged: subscribe<TaskRecord>('task:changed'),
  onStudioChanged: subscribe<StudioConnection>('studio:changed'),
  onNotification: subscribe<TeamNotification>('nexus:notification'),
  onSyncEvent: subscribe<{ kind: string; payload?: Record<string, unknown> }>('sync:event'),
  onSyncConflict: subscribe<unknown>('sync:conflict'),
  onUpdateStatus: subscribe<any>('updater:status'),
})

export type { Comment }
