import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir, hostname } from 'node:os'
import { join } from 'node:path'
import { KnowledgeStore } from '../electron/knowledge/store.js'
import { KnowledgeShare, type ShareSync } from '../electron/knowledge/share.js'
import { Orchestrator } from '../electron/orchestrator/engine.js'
import { AgentRegistry } from '../electron/agents/registry.js'
import { openDatabase, type DbBundle } from '../electron/db/index.js'
import { detectHostAddresses, checkHubConnectivity } from '../electron/main/host-hub.js'
import Database from 'better-sqlite3'
import type { TaskRecord } from '@nexus/shared'

describe('STEP 5: Shared Memory for Two', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'nexus-step5-test-'))
  })

  afterEach(() => {
    try {
      rmSync(tempDir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  })

  describe('1. Task Search and CLI Session Continuation', () => {
    let orchDbPath: string
    let dbBundle: DbBundle
    let orch: Orchestrator
    let registry: AgentRegistry

    beforeEach(async () => {
      orchDbPath = join(tempDir, 'orch.sqlite')
      dbBundle = openDatabase(orchDbPath)
      registry = new AgentRegistry()
      orch = new Orchestrator({
        dbBundle,
        registry,
      })
    })

    afterEach(async () => {
      orch.dispose()
      dbBundle.close()
    })

    it('searches tasks by natural language query and keywords', async () => {
      await orch.createTask({
        title: 'Investigate tutorial step 4 drop',
        role: 'research',
        prompt: 'Look into why players abandon during tutorial step 4',
      })
      await orch.createTask({
        title: 'Optimize shop rendering performance',
        role: 'implementation',
        prompt: 'Profile and reduce DrawCalls in the pet shop UI',
      })

      const matches = await orch.searchTasks('continue the tutorial step 4 drop investigation')
      expect(matches.length).toBeGreaterThan(0)
      expect(matches[0]!.title).toContain('tutorial step 4')

      const shopMatches = await orch.searchTasks('pet shop UI')
      expect(shopMatches.length).toBeGreaterThan(0)
      expect(shopMatches[0]!.title).toContain('shop')
    })

    it('continues an investigation by inheriting session ID and creating continuation task', async () => {
      const original = await orch.createTask({
        title: 'Investigate economy coin sink',
        role: 'research',
        prompt: 'Check why gold sinks are underutilized',
      })

      // Simulate an agent having started and saved a CLI session
      await (orch as any).patchTask(original.id, {
        sessionId: 'sess-claude-9988',
        status: 'done',
        resultText: 'Found that weapon repair prices are 50% below target economy balance.',
      })

      const res = await orch.continueInvestigation('continue the economy coin sink investigation', 'Propose rebalanced prices')
      expect(res.resumedFromId).toBe(original.id)
      expect(res.priorSessionId).toBe('sess-claude-9988')
      expect(res.task.title).toBe('Continue: Investigate economy coin sink')
      expect(res.task.dependsOn).toContain(original.id)
      expect(res.task.sessionId).toBe('sess-claude-9988')
    })

    it('retries directly if the target task is failed or awaiting', async () => {
      const failed = await orch.createTask({
        title: 'Fix lobby collision bug',
        role: 'implementation',
        prompt: 'Fix invisible wall at spawn',
      })
      await (orch as any).patchTask(failed.id, {
        status: 'failed',
        sessionId: 'sess-failed-123',
        errorText: 'Process timed out',
      })

      const res = await orch.continueInvestigation('lobby collision')
      expect(res.resumedFromId).toBe(failed.id)
      expect(res.priorSessionId).toBe('sess-failed-123')
      expect(res.task.id).toBe(failed.id)
      expect(res.task.status).toBe('ready')
    })
  })

  describe('2. Graphify Snapshot Sharing', () => {
    let store: KnowledgeStore
    let records: Array<{ recordType: string; recordId: string; payload: Record<string, unknown> }>
    let syncMock: ShareSync

    beforeEach(() => {
      store = new KnowledgeStore(join(tempDir, 'knowledge.sqlite'))
      records = []
      syncMock = {
        enqueue: (input) => {
          if (input.op === 'delete') {
            records = records.filter((r) => r.recordId !== input.recordId)
          } else if (input.payload) {
            records.push({ recordType: input.recordType, recordId: input.recordId, payload: input.payload })
          }
          return 'mut-1'
        },
        cachedRecords: (type) => records.filter((r) => r.recordType === type).map((r) => ({ ...r, updatedBy: null })),
      }
    })

    afterEach(() => {
      store.close()
    })

    it('publishes and mirrors graph snapshots', async () => {
      const folderPath = join(tempDir, 'my-game')
      mkdirSync(folderPath, { recursive: true })
      const folder = store.addFolder('ws-1', folderPath, { label: 'MyGame', syncPolicy: 'shared-knowledge' })

      // Create a mock served graph file
      const graphFile = join(tempDir, 'graph.nexus.json')
      writeFileSync(
        graphFile,
        JSON.stringify({
          nodes: [
            { id: 'module:ReplicatedStorage.Knit', kind: 'module', label: 'Knit' },
            { id: 'localscript:StarterPlayerScripts.Client', kind: 'localscript', label: 'Client' },
          ],
          links: [{ source: 'localscript:StarterPlayerScripts.Client', target: 'module:ReplicatedStorage.Knit', relation: 'requires' }],
        }),
      )
      store.putGraph({
        folder_id: folder.id,
        engine: 'graphify',
        version: '0.9.95',
        status: 'ready',
        graph_path: graphFile,
        built_at: new Date().toISOString(),
        duration_ms: 150,
        nodes: 2,
        edges: 1,
        warnings: '[]',
        gaps: '[]',
        error: null,
        index_rev_at_build: null,
      })

      const share = new KnowledgeShare(store, syncMock)
      const pub = share.publish('ws-1')
      expect(pub.graphSnapshots).toBe(1)

      const graphRec = records.find((r) => r.recordType === 'graph_snapshot')
      expect(graphRec).toBeDefined()
      expect(graphRec?.payload['folderId']).toBe(folder.id)
      expect(graphRec?.payload['machineName']).toBe(hostname())
      expect(Array.isArray(graphRec?.payload['nodes'])).toBe(true)

      // Simulate teammate importing the remote snapshot
      const remoteStore = new KnowledgeStore(join(tempDir, 'remote-knowledge.sqlite'), 'bob-laptop')
      const remoteShare = new KnowledgeShare(remoteStore, syncMock)
      const imp = remoteShare.importRemote('ws-1')
      expect(imp.graphSnapshots).toBe(1)

      const savedSnap = remoteStore.getRemoteGraphSnapshot(folder.id)
      expect(savedSnap).not.toBeNull()
      expect(savedSnap?.machineName).toBe(hostname())
      expect(savedSnap?.nodeCount).toBe(2)
      expect(savedSnap?.edgeCount).toBe(1)
      remoteStore.close()
    })
  })

  describe('3. Shared-Files Policy with Explicit File Selection', () => {
    let store: KnowledgeStore
    let records: Array<{ recordType: string; recordId: string; payload: Record<string, unknown> }>
    let syncMock: ShareSync

    beforeEach(() => {
      store = new KnowledgeStore(join(tempDir, 'knowledge.sqlite'))
      records = []
      syncMock = {
        enqueue: (input) => {
          if (input.op === 'delete') {
            records = records.filter((r) => r.recordId !== input.recordId)
          } else if (input.payload) {
            records.push({ recordType: input.recordType, recordId: input.recordId, payload: input.payload })
          }
          return 'mut-1'
        },
        cachedRecords: (type) => records.filter((r) => r.recordType === type).map((r) => ({ ...r, updatedBy: null })),
      }
    })

    afterEach(() => {
      store.close()
    })

    it('explicitly selects files and mirrors full contents over Hub', () => {
      const folderPath = join(tempDir, 'project-src')
      mkdirSync(folderPath, { recursive: true })
      writeFileSync(join(folderPath, 'main.luau'), 'print("Hello Multiplayer World!")\nreturn {}')
      writeFileSync(join(folderPath, 'secret.env'), 'API_SECRET=123456789')

      const folder = store.addFolder('ws-1', folderPath, { label: 'ProjectSrc', syncPolicy: 'shared-files' })

      // Explicitly select only main.luau
      store.selectSharedFile(folder.id, 'main.luau', true)
      expect(store.isSharedFile(folder.id, 'main.luau')).toBe(true)
      expect(store.isSharedFile(folder.id, 'secret.env')).toBe(false)
      expect(store.listSelectedSharedFiles(folder.id)).toEqual(['main.luau'])

      const share = new KnowledgeShare(store, syncMock)
      const pub = share.publish('ws-1')
      expect(pub.sharedFiles).toBe(1)

      const fileRec = records.find((r) => r.recordType === 'shared_file')
      expect(fileRec).toBeDefined()
      expect(fileRec?.payload['path']).toBe('main.luau')
      expect(fileRec?.payload['content']).toContain('Hello Multiplayer World!')

      // Mirror onto teammate machine
      const remoteStore = new KnowledgeStore(join(tempDir, 'teammate-knowledge.sqlite'), 'alice-pc')
      const remoteShare = new KnowledgeShare(remoteStore, syncMock)
      const imp = remoteShare.importRemote('ws-1')
      expect(imp.sharedFiles).toBe(1)

      const mirroredContent = remoteStore.getRemoteFileContent(folder.id, 'main.luau')
      expect(mirroredContent).toBe('print("Hello Multiplayer World!")\nreturn {}')

      remoteStore.close()
    })
  })

  describe('4. Multiplayer Hub Wizard & Network Health', () => {
    it('detects host network addresses including LAN and loopback', () => {
      const addrs = detectHostAddresses()
      expect(addrs.allIps.length).toBeGreaterThanOrEqual(0)
      expect(typeof addrs.lanIp).toBe('string')
      expect(addrs.tailscaleIp === null || typeof addrs.tailscaleIp === 'string').toBe(true)
    })

    it('checks hub connectivity and measures latency against endpoints', async () => {
      // Test invalid / unreachable endpoint
      const res = await checkHubConnectivity('http://127.0.0.1:59999')
      expect(res.ok).toBe(false)
      expect(typeof res.latencyMs).toBe('number')
      expect(res.error).toBeDefined()
    })
  })
})
