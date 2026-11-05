import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { openDatabase, type DbBundle } from '../electron/db/index'
import { tasks } from '../electron/db/schema'
import { KnowledgeStore } from '../electron/knowledge/store'
import { createNexusMcpServer } from '../electron/mcp/nexus-server'

let temp: string
let bundle: DbBundle
let store: KnowledgeStore
let client: Client

beforeEach(async () => {
  temp = mkdtempSync(join(tmpdir(), 'nexus-mcp-task-dag-'))
  bundle = openDatabase(join(temp, 'tasks.sqlite'))
  store = new KnowledgeStore(join(temp, 'knowledge.sqlite'))
  const server = createNexusMcpServer({
    store, dbBundle: bundle, workspaceId: 'task-dag', actor: 'test-agent',
  })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  client = new Client({ name: 'task-dag-check', version: '1' })
  await client.connect(clientTransport)
})

afterEach(async () => {
  await client.close()
  store.close()
  bundle.close()
  rmSync(temp, { recursive: true, force: true })
})

async function createTask(title: string, dependsOn: string[] = []) {
  return await client.callTool({ name: 'nexus_create_task', arguments: {
    title, role: 'research', prompt: 'Review the task DAG', dependsOn,
  } }) as any
}

describe('MCP task creation cannot poison the persistent task graph', () => {
  it('rejects unknown dependency without persisting the task', async () => {
    const response = await createTask('Orphan task', ['unknown-id'])
    expect(response.isError).toBe(true)
    expect(await bundle.db.select().from(tasks)).toHaveLength(0)
  })

  it('rejects duplicate IDs instead of inserting an invalid DAG', async () => {
    const parent = await createTask('Parent task')
    const id = JSON.parse(parent.content[0].text).task.id as string
    const response = await createTask('Duplicated edge', [id, id])
    expect(response.isError).toBe(true)
    expect(await bundle.db.select().from(tasks)).toHaveLength(1)
  })

  it('persists a valid chain with exact parent task ID', async () => {
    const parent = await createTask('Parent task')
    const id = JSON.parse(parent.content[0].text).task.id as string
    const child = await createTask('Dependent task', [id])
    expect(child.isError).not.toBe(true)
    const childId = JSON.parse(child.content[0].text).task.id as string
    const [row] = await bundle.db.select().from(tasks).where(eq(tasks.id, childId))
    expect(row?.dependsOn).toEqual([id])
    expect(await bundle.db.select().from(tasks)).toHaveLength(2)
  })
})
