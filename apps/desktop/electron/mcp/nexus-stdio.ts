/**
 * Stdio entry for the NEXUS MCP server. Launched by NEXUS's own agent runtime
 * and by external clients (Claude Code, Codex) via their MCP config, using the
 * app's bundled runtime:
 *   ELECTRON_RUN_AS_NODE=1 NEXUS_KNOWLEDGE_DB=<userData>/knowledge.db NEXUS_WORKSPACE_ID=<id> <NEXUS.exe> out/main/nexus-mcp.js
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { KnowledgeStore } from '../knowledge/store.js'
import { createNexusMcpServer } from './nexus-server.js'

const dbPath = process.env.NEXUS_KNOWLEDGE_DB
const workspaceId = process.env.NEXUS_WORKSPACE_ID
if (!dbPath || !workspaceId) {
  process.stderr.write('nexus-mcp: NEXUS_KNOWLEDGE_DB and NEXUS_WORKSPACE_ID are required\n')
  process.exit(2)
}

const store = new KnowledgeStore(dbPath)
const server = createNexusMcpServer({ store, workspaceId, actor: process.env.NEXUS_ACTOR ?? 'mcp-client' })
const shutdown = () => { store.close(); process.exit(0) }
process.stdin.on('close', shutdown)
process.on('SIGTERM', shutdown)
server.connect(new StdioServerTransport()).catch((err) => {
  process.stderr.write(`nexus-mcp: ${String(err)}\n`)
  process.exit(1)
})
