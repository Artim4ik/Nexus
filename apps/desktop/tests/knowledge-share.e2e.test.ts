/**
 * Two "machines" (separate knowledge stores, local DBs, Hub sessions) against a
 * REAL hub (embedded PostgreSQL + Fastify). Proves policy-gated sharing of folder
 * metadata, symbols and knowledge; no absolute paths or contents cross; remote
 * content is reported unavailable; switching back to local withdraws the share.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { openDatabase } from '../electron/db/index'
import { HubClient } from '../electron/main/hub-client'
import { SyncService, type HubSyncApi } from '../electron/sync/sync-service'
import { KnowledgeStore } from '../electron/knowledge/store'
import { FolderIndexer } from '../electron/knowledge/indexer'
import { KnowledgeShare } from '../electron/knowledge/share'
import { createNexusMcpServer } from '../electron/mcp/nexus-server'

let startHubHarness: () => Promise<{ restUrl: string; collabUrl: string; stop(): Promise<void> }>
let tmp: string
let hub: Awaited<ReturnType<typeof startHubHarness>>

interface Machine { hub: HubClient; sync: SyncService; store: KnowledgeStore; share: KnowledgeShare }

function machine(name: string): Machine {
  const hubClient = new HubClient()
  const sync = new SyncService({
    dbBundle: openDatabase(':memory:'),
    api: () => (hubClient.getState().loggedIn ? (hubClient as unknown as HubSyncApi) : null),
    activeWorkspace: () => hubClient.getState().activeWorkspaceId,
  })
  const store = new KnowledgeStore(join(tmp, `${name}.db`), `${name}-PC`)
  return { hub: hubClient, sync, store, share: new KnowledgeShare(store, sync) }
}

async function until(fn: () => boolean | Promise<boolean>, ms = 15_000) {
  const t0 = Date.now()
  while (!(await fn())) {
    if (Date.now() - t0 > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 200))
  }
}

describe('knowledge sharing through the Hub', () => {
  let A: Machine
  let B: Machine
  let ws: string
  let folderId: string

  beforeAll(async () => {
    ;({ startHubHarness } = (await import('../../hub/tests/embedded-harness.js')) as never)
    tmp = mkdtempSync(join(tmpdir(), 'nexus-share-'))
    hub = await startHubHarness()
    A = machine('alice')
    B = machine('bob')
    for (const [m, email] of [[A, 'alice@example.test'], [B, 'bob@example.test']] as const) {
      await m.hub.configure({ url: hub.restUrl, collabUrl: hub.collabUrl })
      await m.hub.register(email, 'correct-horse-battery', email.split('@')[0]!)
    }
    await A.hub.createWorkspace('Share Test')
    ws = A.hub.getState().workspaces[0]!.id
    await A.hub.setActiveWorkspace(ws)
    await A.hub.createInvitation('editor')
    const st = A.hub.getState()
    const code = st.invitations[0]?.code
    if (!code) throw new Error(`no invitation: ${st.error} ${JSON.stringify(st.invitations)}`)
    await B.hub.acceptInvitation(code)
    await B.hub.setActiveWorkspace(ws)
    expect(B.hub.getState().activeWorkspaceId).toBe(ws)

    const root = join(tmp, 'alice-game')
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'Shop.luau'), 'local Shop = {}\nfunction Shop.grantStarterPack(player)\n\t-- SECRET_BALANCING_VALUE = 100\nend\nreturn Shop\n')
    const folder = A.store.addFolder(ws, root)
    folderId = folder.id
    await new FolderIndexer(A.store).scan(folder)
  }, 180_000)

  afterAll(async () => {
    A?.store.close()
    B?.store.close()
    await hub?.stop()
    for (let i = 0; i < 20; i++) { try { rmSync(tmp, { recursive: true, force: true }); break } catch { await new Promise((r) => setTimeout(r, 300)) } }
  }, 60_000)

  it('local-only folders and uncited agent notes never leave the machine', async () => {
    A.store.saveKnowledge(ws, { title: 'agent guess', body: 'maybe the shop is slow', sourceRefs: [], author: 'agent' })
    expect(A.share.publish(ws)).toEqual({ folders: 0, knowledge: 0 })
    await A.sync.flush()
    await B.sync.pull()
    expect(B.share.importRemote(ws)).toEqual({ folders: 0, knowledge: 0 })
  })

  it('shared-knowledge: teammate gets paths, revisions, symbols and cited knowledge — not contents or absolute paths', async () => {
    A.store.updateFolder(ws, folderId, { syncPolicy: 'shared-knowledge' })
    A.store.saveKnowledge(ws, { title: 'Starter pack grant', body: 'Shop.grantStarterPack gives the first-join reward', sourceRefs: [{ folderId, path: 'src/Shop.luau', line: 2, revision: 1 }], author: 'agent' })
    // agent notes that quote this machine's absolute path or a private key never leave it, even with a valid citation
    const ref = [{ folderId, path: 'src/Shop.luau', line: 2, revision: 1 }]
    A.store.saveKnowledge(ws, { title: 'Where the shop lives', body: `See ${join(tmp, 'alice-game', 'src', 'Shop.luau')}`, sourceRefs: ref, author: 'agent' })
    A.store.saveKnowledge(ws, { title: 'Deploy key', body: 'found -----BEGIN OPENSSH PRIVATE KEY----- in a script', sourceRefs: ref, author: 'agent' })
    expect(A.share.publish(ws)).toEqual({ folders: 1, knowledge: 1 })
    await A.sync.flush()

    await until(async () => { await B.sync.pull(); return B.share.importRemote(ws).folders === 1 })
    const raw = JSON.stringify(B.sync.cachedRecords('folder_index'))
    expect(raw).not.toContain(JSON.stringify(join(tmp, 'alice-game')).slice(1, -1)) // no absolute path (the folder label is shared by design)
    expect(raw).not.toContain(tmp.replaceAll('\\', '/'))
    expect(raw).not.toContain('SECRET_BALANCING_VALUE') // no file content

    const remote = B.store.listFolders(ws)[0]!
    expect(remote).toMatchObject({ id: folderId, root_path: '', machine_id: 'alice-PC', sync_policy: 'shared-knowledge' })
    expect(B.store.search(ws, 'grantStarterPack')[0]).toMatchObject({ type: 'symbol', path: 'src/Shop.luau', line: 2 })
    const k = B.store.searchKnowledge(ws, 'starter pack')
    expect(k[0]).toMatchObject({ type: 'knowledge', title: 'Starter pack grant' })
    expect(B.store.getKnowledge(ws, k[0]!.knowledgeId!)).toMatchObject({ author: 'hub:agent', verified: false })

    // Bob's agent asks for the source: it lives on Alice's PC and must not be invented or read from Bob's disk
    const [a, b] = InMemoryTransport.createLinkedPair()
    await createNexusMcpServer({ store: B.store, workspaceId: ws, actor: 'bob-agent' }).connect(a)
    const c = new Client({ name: 't', version: '0' })
    await c.connect(b)
    const read = (await c.callTool({ name: 'nexus_read_source', arguments: { folderId, path: 'src/Shop.luau' } })) as { isError?: boolean; content: { text: string }[] }
    expect(read.isError).toBe(true)
    expect(read.content[0]!.text).toMatch(/alice-PC/)
    await c.close()
  }, 60_000)

  it('verification by a person propagates; switching back to local withdraws the share', async () => {
    const id = A.store.listKnowledge(ws).find((e) => e.title === 'Starter pack grant')!.id
    A.store.setVerified(ws, id, true)
    A.share.publish(ws)
    await A.sync.flush()
    await B.sync.pull()
    await until(async () => { await B.sync.pull(); B.share.importRemote(ws); return B.store.getKnowledge(ws, id)?.verified === true })

    A.store.updateFolder(ws, folderId, { syncPolicy: 'local' })
    A.share.publish(ws)
    await A.sync.flush()
    await B.sync.pull()
    await until(async () => { await B.sync.pull(); B.share.importRemote(ws); return B.store.listFolders(ws).length === 0 })
    expect(B.store.search(ws, 'grantStarterPack')).toEqual([])
  }, 60_000)
})
