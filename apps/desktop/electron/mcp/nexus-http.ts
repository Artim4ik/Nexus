/**
 * Authenticated Streamable HTTP transport for the NEXUS MCP server (for remote
 * clients, e.g. a teammate over Tailscale). Stateless mode: each request gets a
 * fresh server bound to the token's workspace. Binds 127.0.0.1 unless told otherwise.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { timingSafeEqual } from 'node:crypto'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { KnowledgeStore } from '../knowledge/store.js'
import { createNexusMcpServer } from './nexus-server.js'

export interface HttpGrant { token: string; workspaceId: string; actor: string }

function grantFor(req: IncomingMessage, grants: HttpGrant[]): HttpGrant | null {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')
  if (!m) return null
  const given = Buffer.from(m[1]!)
  return grants.find((g) => {
    const want = Buffer.from(g.token)
    return want.length === given.length && timingSafeEqual(want, given)
  }) ?? null
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > 4_000_000) throw new Error('request too large')
    chunks.push(c as Buffer)
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined
}

export function startNexusHttp(opts: { store: KnowledgeStore; grants: () => HttpGrant[]; port: number; host?: string }): Promise<Server> {
  const server = createServer(async (req, res) => {
    if (new URL(req.url ?? '/', 'http://x').pathname !== '/mcp') { res.writeHead(404).end(); return }
    const grant = grantFor(req, opts.grants())
    if (!grant) {
      res.writeHead(401, { 'Content-Type': 'application/json', 'WWW-Authenticate': 'Bearer' })
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized' }, id: null }))
      return
    }
    if (req.method !== 'POST') { res.writeHead(405, { Allow: 'POST' }).end(); return }
    try {
      const body = await readJson(req)
      const mcp = createNexusMcpServer({
        store: opts.store,
        workspaceId: grant.workspaceId,
        actor: grant.actor,
        // A remote workspace grant is not an owner-level machine permission.
        remoteKnowledgeOnly: true,
      })
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
      res.on('close', () => { void transport.close(); void mcp.close() })
      await mcp.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch (err) {
      if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: String(err) }, id: null }))
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.port, opts.host ?? '127.0.0.1', () => resolve(server))
  })
}
