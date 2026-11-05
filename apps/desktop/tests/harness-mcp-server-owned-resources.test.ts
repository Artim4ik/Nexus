import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { openDatabase, type DbBundle } from '../electron/db/index'
import { KnowledgeStore } from '../electron/knowledge/store'
import { createNexusMcpServer } from '../electron/mcp/nexus-server'

const directories: string[] = []
const previousDbPath = process.env.NEXUS_DB_PATH
afterEach(() => {
  if (previousDbPath === undefined) delete process.env.NEXUS_DB_PATH
  else process.env.NEXUS_DB_PATH = previousDbPath
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('NEXUS MCP server owned resource lifecycle', () => {
  it('reuses one lazily opened SQLite connection across multiple tools and closes it on shutdown', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'nexus-mcp-lifetime-'))
    directories.push(temp)
    process.env.NEXUS_DB_PATH = join(temp, 'tasks.sqlite')
    const store = new KnowledgeStore(join(temp, 'knowledge.sqlite'))
    const opened: DbBundle[] = []
    const mcp = createNexusMcpServer({
      store, workspaceId: 'lifecycle', actor: 'test',
      openDb: path => {
        const bundle = openDatabase(path)
        opened.push(bundle)
        return bundle
      },
    })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    const client = new Client({ name: 'mcp-lifetime-test', version: '1' })
    try {
      await mcp.connect(serverTransport)
      await client.connect(clientTransport)
      for (let i = 0; i < 3; i++) {
        const result = await client.callTool({
          name: 'nexus_list_tasks', arguments: {},
        }) as any
        expect(result.isError).not.toBe(true)
      }
      expect(opened).toHaveLength(1)
      expect(opened[0]!.raw.open).toBe(true)
    } finally {
      await mcp.close()
      await client.close().catch(() => undefined)
      store.close()
    }
    expect(opened).toHaveLength(1)
    expect(opened[0]!.raw.open).toBe(false)
    // Repeated close is safe; owned resources are released exactly once.
    await mcp.close()
  })

  it('does not close a caller-owned SQLite handle when the MCP server closes', async () => {
    const temp = mkdtempSync(join(tmpdir(), 'nexus-mcp-external-db-'))
    directories.push(temp)
    const externalDb = openDatabase(join(temp, 'external.sqlite'))
    const store = new KnowledgeStore(join(temp, 'knowledge.sqlite'))
    const mcp = createNexusMcpServer({
      store, dbBundle: externalDb, workspaceId: 'lifecycle', actor: 'test',
    })
    try {
      await mcp.close()
      expect(externalDb.raw.open).toBe(true)
    } finally {
      externalDb.close()
      store.close()
    }
  })
})
