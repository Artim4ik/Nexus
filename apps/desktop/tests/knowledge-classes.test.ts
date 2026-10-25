/** Prompt registry, knowledge classes/dedup/staleness, agent memory, MCP prompts and DOCX extraction. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateRawSync, crc32 } from 'node:zlib'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { KnowledgeStore } from '../electron/knowledge/store'
import { FolderIndexer } from '../electron/knowledge/indexer'
import { PromptRegistry } from '../electron/knowledge/prompt-registry'
import { docxToText } from '../electron/knowledge/docx'
import { isExcludedRelPath } from '../electron/knowledge/policy'
import { createNexusMcpServer } from '../electron/mcp/nexus-server'

const WS = 'ws-k'
let tmp: string
let dbPath: string

/** Minimal real DOCX (zip, deflate) containing word/document.xml. */
function makeDocx(paragraphs: string[]): Buffer {
  const xml = `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${paragraphs.map((p) => `<w:p><w:r><w:t>${p.replace(/&/g, '&amp;')}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`
  const name = Buffer.from('word/document.xml')
  const raw = Buffer.from(xml)
  const data = deflateRawSync(raw)
  const crc = crc32(raw)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8)
  local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10)
  central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(name.length, 28)
  central.writeUInt32LE(0, 42)
  const cdOffset = local.length + name.length + data.length
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(central.length + name.length, 12); eocd.writeUInt32LE(cdOffset, 16)
  return Buffer.concat([local, name, data, central, name, eocd])
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'nexus-classes-'))
  dbPath = join(tmp, 'k.db')
})
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

describe('exclusion policy', () => {
  it('matches excluded dirs and user exclusions case-insensitively (Windows filesystems)', () => {
    expect(isExcludedRelPath('.SSH/known_hosts')).toBe(true)
    expect(isExcludedRelPath('Node_Modules/lib/index.js')).toBe(true)
    expect(isExcludedRelPath('src/Private/a.ts', ['private'])).toBe(true)
    expect(isExcludedRelPath('src/main.ts')).toBe(false)
  })
})

describe('DOCX extraction', () => {
  it('extracts paragraphs from a real deflated DOCX and indexes them', async () => {
    const buf = makeDocx(['Tutorial design doc', 'Players drop at step 3 & skip the dash lesson'])
    expect(docxToText(buf)).toBe('Tutorial design doc\nPlayers drop at step 3 & skip the dash lesson')
    expect(docxToText(Buffer.from('not a zip'))).toBeNull()

    const root = join(tmp, 'docs')
    mkdirSync(root)
    writeFileSync(join(root, 'design.docx'), buf)
    const store = new KnowledgeStore(dbPath)
    await new FolderIndexer(store).scan(store.addFolder(WS, root))
    expect(store.search(WS, 'dash lesson')[0]).toMatchObject({ type: 'chunk', path: 'design.docx' })
    store.close()
  })
})

describe('Prompt registry', () => {
  it('seeds four core templates once, applies workspace overrides and restores without rewriting history', () => {
    const store = new KnowledgeStore(dbPath)
    const reg = new PromptRegistry(store)
    for (const r of ['orchestrator', 'research', 'implementation', 'qa'] as const) {
      expect(reg.effective(r, WS)).toMatchObject({ promptId: `nexus-${r}`, version: 1, workspaceId: null })
    }
    expect(reg.render('research', WS)).toMatch(/NEXUS Research Agent[\s\S]*Do not modify production source code/)

    const core = reg.effective('qa', WS)
    const o1 = reg.saveOverride(WS, { ...core, instructions: 'Custom QA rules for this team.' }, 'user')
    expect(o1).toMatchObject({ version: 1, workspaceId: WS })
    expect(reg.effective('qa', WS).instructions).toBe('Custom QA rules for this team.')
    expect(reg.effective('qa', 'other-ws').instructions).toBe(core.instructions) // overrides are workspace-scoped

    const restored = reg.restore(WS, core.id, 'user')
    expect(restored.version).toBe(2)
    expect(reg.effective('qa', WS).instructions).toBe(core.instructions)
    expect(reg.history('qa', WS).overrides).toHaveLength(2)
    expect(() => reg.saveOverride(WS, { ...core, instructions: '  ' }, 'user')).toThrow()
    store.close()

    // reopening does not duplicate core versions
    const again = new KnowledgeStore(dbPath)
    expect(new PromptRegistry(again).history('qa', WS).core).toHaveLength(1)
    again.close()
  })
})

describe('Knowledge classes', () => {
  it('dedupes, tracks agent memory per role, flags stale citations, verification is explicit', async () => {
    const store = new KnowledgeStore(dbPath)
    const root = join(tmp, 'src')
    mkdirSync(root)
    writeFileSync(join(root, 'a.ts'), 'export function alpha() {}\n')
    const folder = store.addFolder(WS, root)
    const indexer = new FolderIndexer(store)
    await indexer.scan(folder)

    const input = { title: 'alpha is the entry', body: 'alpha() starts things', sourceRefs: [{ folderId: folder.id, path: 'a.ts', line: 1, revision: 1 }], author: 'agent' }
    const id = store.saveKnowledge(WS, input)
    expect(store.saveKnowledge(WS, input)).toBe(id)
    expect(store.getKnowledge(WS, id)).toMatchObject({ kind: 'observation', verified: false, staleRefs: [] })

    writeFileSync(join(root, 'a.ts'), 'export function alpha() { return 1 }\n')
    await indexer.scan(folder)
    expect(store.getKnowledge(WS, id)!.staleRefs).toEqual([{ path: 'a.ts', cited: 1, current: 2 }])

    store.saveKnowledge(WS, { title: 'QA: run e2e with build', body: 'needs electron-vite build first', sourceRefs: [], author: 'agent', kind: 'agent_memory', agentRole: 'qa' })
    expect(store.listKnowledge(WS, { kind: 'agent_memory', agentRole: 'qa' })).toHaveLength(1)
    expect(store.listKnowledge(WS, { kind: 'agent_memory', agentRole: 'research' })).toHaveLength(0)

    expect(store.setVerified(WS, id, true)).toBe(true)
    expect(store.setVerified('other-ws', id, true)).toBe(false)
    store.close()
  })

  it('MCP: agents cannot write verified classes, memory round-trips, role prompts are exposed', async () => {
    const store = new KnowledgeStore(dbPath)
    const [a, b] = InMemoryTransport.createLinkedPair()
    await createNexusMcpServer({ store, workspaceId: WS, actor: 'agent-run-1' }).connect(a)
    const c = new Client({ name: 't', version: '0' })
    await c.connect(b)
    try {
      const bad = await c.callTool({ name: 'nexus_save_knowledge', arguments: { title: 'We decided X', body: 'b', kind: 'decision' } })
      expect(bad.isError).toBe(true)

      await c.callTool({ name: 'nexus_save_agent_memory', arguments: { role: 'research', title: 'Funnel events live in Analytics.luau', body: 'see TrackStep' } })
      const mem = (await c.callTool({ name: 'nexus_get_agent_memory', arguments: { role: 'research' } })) as unknown as { structuredContent: { memories: Array<{ title: string; verified: boolean }> } }
      expect(mem.structuredContent.memories[0]).toMatchObject({ title: 'Funnel events live in Analytics.luau', verified: false })

      const prompts = (await c.listPrompts()).prompts.map((p) => p.name).sort()
      expect(prompts).toEqual(['nexus-implementation', 'nexus-orchestrator', 'nexus-qa', 'nexus-research'])
      const p = await c.getPrompt({ name: 'nexus-qa', arguments: { task: 'verify PR 12' } })
      const text = (p.messages[0]!.content as { text: string }).text
      expect(text).toMatch(/nexus-qa v\d · workspace override/) // override from the registry test is live here
      expect(text).toMatch(/verify PR 12/)
    } finally {
      await c.close()
      store.close()
    }
  })
})
