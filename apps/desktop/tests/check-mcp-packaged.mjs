/**
 * Windows packaging smoke: run the ACTUAL installed NEXUS.exe in Electron's
 * supported Node mode against its own asar MCP entry; exercise MCP initialize
 * and tools/list, not an in-memory fake or a source-tree Node process.
 * Run only after electron-builder produced release/win-unpacked.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const exe = resolve('release/win-unpacked/NEXUS.exe')
const archive = resolve('release/win-unpacked/resources/app.asar')
const entry = resolve('release/win-unpacked/resources/app.asar/out/main/nexus-mcp.js')
if (process.platform !== 'win32') throw Error('Packaged MCP smoke must run on Windows')
// Node's fs cannot see individual virtual asar entries. Only verify the actual
// archive exists; the Electron child resolves its internal path at runtime.
for (const path of [exe, archive]) {
  if (!existsSync(path)) throw Error('Packaged NEXUS MCP runtime missing: ' + path)
}
const temp = mkdtempSync(join(tmpdir(), 'nexus-packaged-mcp-'))
const client = new Client({ name: 'nexus-packaged-smoke', version: '1.0.0' })
const transport = new StdioClientTransport({
  command: exe,
  args: [entry],
  env: {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
    NEXUS_KNOWLEDGE_DB: join(temp, 'knowledge.sqlite'),
    NEXUS_WORKSPACE_ID: 'packaged-smoke-test',
  },
  stderr: 'pipe',
})
let stderr = ''
const drain = () => {
  transport.stderr?.on('data', chunk => { stderr = (stderr + String(chunk)).slice(-6000) })
}
try {
  const connecting = client.connect(transport, { timeout: 20_000 })
  drain()
  await connecting
  const tools = (await client.listTools(undefined, { timeout: 20_000 })).tools
  const names = tools.map(t => t.name)
  for (const name of ['nexus_list_folders', 'nexus_get_index_status', 'nexus_search_knowledge', 'nexus_studio_status']) {
    if (!names.includes(name)) throw Error('Missing packaged MCP tool ' + name)
  }

  // Tool discovery alone does not prove that the installed executable can
  // dispatch calls through its bundled asar server and native SQLite module.
  // Exercise two local, read-only tool calls against this isolated workspace.
  for (const name of ['nexus_list_folders', 'nexus_get_index_status']) {
    const result = await client.callTool({ name, arguments: {} })
    if (result.isError) throw Error('Packaged MCP tool call failed: ' + name)
    const text = result.content?.find(item => item.type === 'text')?.text
    if (typeof text !== 'string') throw Error('Missing packaged MCP tool result: ' + name)
    const payload = JSON.parse(text)
    if (payload.workspaceId !== 'packaged-smoke-test') {
      throw Error('Packaged MCP tool returned the wrong workspace: ' + name)
    }
    if (name === 'nexus_list_folders' && !Array.isArray(payload.folders)) {
      throw Error('Packaged MCP folder tool returned invalid data')
    }
  }
  console.log('Packaged NEXUS MCP initialized: ' + names.length +
    ' real tools; two read-only tools/call requests succeeded')
} catch (error) {
  // This CI-only diagnostic is intentionally bounded; it is not sent to renderer.
  throw new Error('Installed NEXUS.exe MCP handshake failed: ' + String(error) +
    '\nChild stderr: ' + stderr.slice(0, 3000))
} finally {
  await client.close().catch(() => undefined)
  rmSync(temp, { recursive: true, force: true })
}
