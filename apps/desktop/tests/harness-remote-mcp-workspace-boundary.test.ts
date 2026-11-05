import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { openDatabase } from '../electron/db/index'
import { docs, tasks } from '../electron/db/schema'
import { KnowledgeStore } from '../electron/knowledge/store'
import { startNexusHttp } from '../electron/mcp/nexus-http'

const previousDbPath = process.env.NEXUS_DB_PATH
afterEach(() => {
  if (previousDbPath === undefined) delete process.env.NEXUS_DB_PATH
  else process.env.NEXUS_DB_PATH = previousDbPath
})

describe('Authenticated remote MCP workspace isolation', () => {
  it('allows only workspace knowledge reads, never device-global tasks, docs, Studio or integrations', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nexus-remote-mcp-scope-'))
    const store = new KnowledgeStore(join(root, 'knowledge.sqlite'))
    const ownerDbPath = join(root, 'owner.sqlite')
    const owner = openDatabase(ownerDbPath)
    const now = new Date().toISOString()
    await owner.db.insert(tasks).values({
      id: 'private-owner-task', title: 'Sensitive owner task', role: 'research',
      status: 'done', createdAt: now,
    })
    await owner.db.insert(docs).values({
      id: 'private-owner-doc', kind: 'document', title: 'Private document',
      body: 'Sensitive local information', createdAt: now, updatedAt: now,
    })
    owner.close()
    process.env.NEXUS_DB_PATH = ownerDbPath

    const alphaDir = join(root, 'alpha-project')
    const betaDir = join(root, 'beta-project')
    mkdirSync(alphaDir)
    mkdirSync(betaDir)
    const alphaFolder = store.addFolder('alpha', alphaDir)
    const betaFolder = store.addFolder('beta', betaDir)

    const http = await startNexusHttp({
      store, port: 0,
      grants: () => [
        { token: 'alpha-grant', workspaceId: 'alpha', actor: 'alpha-teammate' },
        { token: 'beta-grant', workspaceId: 'beta', actor: 'beta-teammate' },
      ],
    })
    const url = new URL('http://127.0.0.1:' + (http.address() as { port: number }).port + '/mcp')
    const clients: Client[] = []
    const connect = async (token: string) => {
      const client = new Client({ name: 'remote-scope-test', version: '1' })
      await client.connect(new StreamableHTTPClientTransport(url, {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
      }))
      clients.push(client)
      return client
    }
    try {
      const alpha = await connect('alpha-grant')
      const beta = await connect('beta-grant')
      const list = async (client: Client) => await client.callTool({
        name: 'nexus_list_folders', arguments: {},
      }) as any
      const a = JSON.parse((await list(alpha)).content[0].text)
      const b = JSON.parse((await list(beta)).content[0].text)
      expect(a.folders.map((folder: { id: string }) => folder.id)).toContain(alphaFolder.id)
      expect(a.folders.map((folder: { id: string }) => folder.id)).not.toContain(betaFolder.id)
      expect(b.folders.map((folder: { id: string }) => folder.id)).toContain(betaFolder.id)
      expect(b.folders.map((folder: { id: string }) => folder.id)).not.toContain(alphaFolder.id)

      const forbidden = [
        { name: 'nexus_list_tasks', arguments: {} },
        { name: 'nexus_get_task_details', arguments: { taskId: 'private-owner-task' } },
        { name: 'nexus_list_docs', arguments: {} },
        { name: 'nexus_get_doc', arguments: { id: 'private-owner-doc' } },
        { name: 'nexus_create_task', arguments: {
          title: 'unwanted remote task', role: 'research', prompt: 'Must not be persisted',
        } },
        { name: 'nexus_studio_execute_luau', arguments: { code: 'print("blocked")' } },
        { name: 'nexus_list_flokzy_projects', arguments: {} },
      ]
      for (const call of forbidden) {
        const response = await alpha.callTool(call) as any
        expect(response.isError, call.name).toBe(true)
        expect(response.content[0]?.text, call.name).toMatch(/not available to remote/)
      }

      const checked = openDatabase(ownerDbPath)
      try {
        const localTasks = await checked.db.select().from(tasks)
        const localDocs = await checked.db.select().from(docs)
        expect(localTasks.map(t => t.id)).toEqual(['private-owner-task'])
        expect(localDocs.map(d => d.id)).toEqual(['private-owner-doc'])
      } finally {
        checked.close()
      }
    } finally {
      await Promise.all(clients.map(c => c.close().catch(() => undefined)))
      await new Promise<void>(resolve => http.close(() => resolve()))
      store.close()
      rmSync(root, { recursive: true, force: true })
    }
  }, 30_000)
})
