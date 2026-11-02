/**
 * Remote NEXUS control plane. Opt-in, loopback-only; use a mutually
 * authenticated private tunnel (e.g. Tailscale Serve) to reach another device.
 * No arbitrary shell/file endpoints and no public-network listener.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { extname, resolve, sep } from 'node:path'
import type { AddressInfo } from 'node:net'
import type { TaskRecord } from '@nexus/shared'

export interface RemoteProject { id: string; name: string }
export interface RemoteOperations {
  tasks(): Promise<TaskRecord[]>
  projects(): Promise<RemoteProject[]>
  isStopped(): boolean
  stopAll(): Promise<number>
  resume(): void
  tick(): Promise<void>
  approve(id: string): Promise<unknown>
  reject(id: string): Promise<unknown>
  cancel(id: string): Promise<unknown>
  retry(id: string): Promise<unknown>
  plan(request: string, projectId: string): Promise<{tasks: TaskRecord[]}>
}

export interface RemoteTask {
  id: string
  title: string
  role: string
  status: string
  agentKind: string | null
  needsApproval: boolean
  attempt: number
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  resultSummary: string | null
  verdict: string | null
}

/** Never send filesystem paths, agent prompts, diffs or full logs to mobile. */
export function redactRemoteTask(task: TaskRecord): RemoteTask {
  return {
    id: task.id, title: task.title.slice(0, 240), role: task.role,
    status: task.status, agentKind: task.agentKind ?? null,
    needsApproval: task.needsApproval, attempt: task.attempt,
    createdAt: task.createdAt, startedAt: task.startedAt ?? null,
    finishedAt: task.finishedAt ?? null,
    resultSummary: (task.resultText ?? task.errorText ?? '').slice(0, 400) || null,
    verdict: task.verdict?.verdict ?? null,
  }
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
}
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/
function json(res: ServerResponse, code: number, payload: unknown): void {
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  })
  res.end(JSON.stringify(payload))
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > 8192) throw new Error('body_too_large')
    chunks.push(buffer)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
  } catch {
    throw new Error('invalid_json')
  }
}

function sameOrigin(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'none') return false
  const origin = req.headers.origin
  if (!origin) return true
  try {
    const host = req.headers.host
    const parsed = new URL(origin)
    return Boolean(host && parsed.host === host &&
      (parsed.protocol === 'https:' || parsed.hostname === '127.0.0.1'))
  } catch { return false }
}

export class RemoteControlServer {
  private server: Server | null = null
  private token = ''

  constructor(
    private readonly ops: RemoteOperations,
    token: string,
    private readonly staticRoot: string,
  ) {
    this.setToken(token)
  }

  setToken(token: string): void {
    if (!/^[A-Za-z0-9_-]{40,128}$/.test(token)) throw new Error('Remote token invalid')
    this.token = token
  }

  private authenticated(req: IncomingMessage): boolean {
    const header = req.headers.authorization
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false
    const incoming = Buffer.from(header.slice(7))
    const expected = Buffer.from(this.token)
    return incoming.length === expected.length && timingSafeEqual(incoming, expected)
  }

  private async request(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    if (req.method === 'GET' && pathname === '/health') {
      json(res, 200, {ok: true})
      return
    }
    if (pathname.startsWith('/api/')) {
      if (!this.authenticated(req)) {
        json(res, 401, {error: 'unauthorized'})
        return
      }
      if (!sameOrigin(req)) {
        json(res, 403, {error: 'origin_denied'})
        return
      }
      if (req.method === 'GET' && pathname === '/api/status') {
        const tasks = await this.ops.tasks()
        const counts: Record<string, number> = {}
        for (const task of tasks) counts[task.status] = (counts[task.status] ?? 0) + 1
        json(res, 200, {stopped: this.ops.isStopped(), total: tasks.length, counts})
        return
      }
      if (req.method === 'GET' && pathname === '/api/tasks') {
        json(res, 200, {tasks: (await this.ops.tasks()).map(redactRemoteTask)})
        return
      }
      if (req.method === 'GET' && pathname === '/api/projects') {
        json(res, 200, {projects: await this.ops.projects()})
        return
      }
      if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0] !== 'application/json') {
        json(res, 405, {error: 'unsupported_method'})
        return
      }
      const body = await readBody(req)
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        json(res, 400, {error: 'invalid_body'}); return
      }
      const input = body as Record<string, unknown>
      if (pathname === '/api/control') {
        const action = input.action
        if (action === 'stopAll') {
          json(res, 200, {ok: true, stoppedCount: await this.ops.stopAll()}); return
        }
        if (action === 'resume') {
          this.ops.resume()
          json(res, 200, {ok: true}); return
        }
        if (action === 'run') {
          await this.ops.tick()
          json(res, 200, {ok: true}); return
        }
        const taskId = input.taskId
        if (typeof taskId !== 'string' || !SAFE_ID.test(taskId)) {
          json(res, 400, {error: 'invalid_task_id'}); return
        }
        if (action === 'approve') await this.ops.approve(taskId)
        else if (action === 'reject') await this.ops.reject(taskId)
        else if (action === 'cancel') await this.ops.cancel(taskId)
        else if (action === 'retry') await this.ops.retry(taskId)
        else { json(res, 400, {error: 'invalid_action'}); return }
        json(res, 200, {ok: true}); return
      }
      if (pathname === '/api/plan') {
        const request = input.request
        const projectId = input.projectId
        if (typeof request !== 'string' || request.trim().length < 8 ||
            request.length > 4000 || typeof projectId !== 'string' || !SAFE_ID.test(projectId)) {
          json(res, 400, {error: 'invalid_plan'}); return
        }
        const plan = await this.ops.plan(request.trim(), projectId)
        json(res, 200, {ok: true, tasks: plan.tasks.map(redactRemoteTask)})
        return
      }
      json(res, 404, {error: 'unknown_api'})
      return
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      json(res, 405, {error: 'unsupported_method'}); return
    }
    // Renderer bundle is served statically; no source paths or directories.
    const allowed = pathname === '/' || pathname === '/remote.html' ||
      /^\/assets\/[a-zA-Z0-9_.-]+$/.test(pathname)
    if (!allowed) { json(res, 404, {error: 'not_found'}); return }
    const name = pathname === '/' ? 'remote.html' : pathname.slice(1)
    const root = resolve(this.staticRoot)
    const file = resolve(root, name)
    if ((!file.startsWith(root + sep) && file !== root) ||
        !existsSync(file) || !statSync(file).isFile()) {
      json(res, 404, {error: 'remote_ui_not_built'}); return
    }
    res.writeHead(200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    })
    if (req.method === 'HEAD') { res.end(); return }
    createReadStream(file).pipe(res)
  }

  async start(port = 47931): Promise<number> {
    if (this.server) throw new Error('Remote control is already running')
    const server = createServer((req, res) => {
      void this.request(req, res).catch((error: unknown) => {
        if (res.headersSent) { res.destroy(); return }
        const msg = error instanceof Error ? error.message : ''
        json(res, msg === 'invalid_json' ? 400 : msg === 'body_too_large' ? 413 : 500,
          {error: msg === 'invalid_json' || msg === 'body_too_large' ? msg : 'request_failed'})
      })
    })
    try {
      await new Promise<void>((done, fail) => {
        server.once('error', fail)
        server.listen(port, '127.0.0.1', () => {
          server.off('error', fail)
          done()
        })
      })
    } catch (error) { server.close(); throw error }
    this.server = server
    return (server.address() as AddressInfo).port
  }

  async stop(): Promise<void> {
    const server = this.server
    if (!server) return
    this.server = null
    await new Promise<void>((done, fail) => server.close((error) => error ? fail(error) : done()))
  }
}
