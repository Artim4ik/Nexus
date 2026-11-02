import { afterEach, describe, expect, it } from 'vitest'
import { request as httpRequest } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TaskRecord } from '@nexus/shared'
import { RemoteControlServer, redactRemoteTask, type RemoteOperations } from '../electron/main/remote-control'

const token = 'A'.repeat(48)
const sampleTask = {
  id: 'task-1', title: 'Scoped worker', role: 'implementation', status: 'awaiting_approval',
  needsApproval: true, attempt: 1, createdAt: '2026-11-02T00:00:00Z',
  cwd: 'C:/Users/private/secret', prompt: 'DO NOT SEND', diff: 'secret diff',
  resultText: 'Visible result', logIds: ['private-log'],
} as TaskRecord
const servers: RemoteControlServer[] = []
const tempDirectories: string[] = []
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop()
  for (const dir of tempDirectories.splice(0)) rmSync(dir, {recursive: true, force: true})
})

function fixture(staticRoot = '.') {
  const invoked: Array<[string, string?]> = []
  const ops: RemoteOperations = {
    tasks: async () => [sampleTask],
    projects: async () => [{id: 'p1', name: 'Nexus'}],
    isStopped: () => false,
    stopAll: async () => { invoked.push(['stopAll']); return 1 },
    resume: () => { invoked.push(['resume']) },
    tick: async () => { invoked.push(['run']) },
    approve: async id => { invoked.push(['approve', id]) },
    reject: async id => { invoked.push(['reject', id]) },
    cancel: async id => { invoked.push(['cancel', id]) },
    retry: async id => { invoked.push(['retry', id]) },
    plan: async (text, project) => {
      invoked.push(['plan', project])
      if (!text.includes('build')) throw new Error('unexpected plan')
      return {tasks: [sampleTask]}
    },
  }
  const server = new RemoteControlServer(ops, token, staticRoot)
  servers.push(server)
  return {server, invoked}
}
async function connect(staticRoot = '.') {
  const f = fixture(staticRoot)
  const port = await f.server.start(0)
  return {...f, url: `http://127.0.0.1:${port}`}
}
function headers(extra: Record<string, string> = {}): Record<string, string> {
  return {authorization: `Bearer ${token}`, ...extra}
}
function post(url: string, body: unknown, extra: Record<string, string> = {}) {
  return fetch(url, {
    method: 'POST', headers: headers({'content-type':'application/json', ...extra}),
    body: JSON.stringify(body),
  })
}
describe('remote NEXUS control plane', () => {
  it('redacts local paths, prompts, diffs and logs from mobile task snapshots', () => {
    const snap = redactRemoteTask(sampleTask)
    expect(snap.resultSummary).toBe('Visible result')
    for (const secret of ['cwd', 'prompt', 'diff', 'logIds']) {
      expect(secret in snap).toBe(false)
    }
  })
  it('binds to loopback and denies anonymous access', async () => {
    const f = await connect()
    expect((await fetch(f.url + '/health')).status).toBe(200)
    const response = await fetch(f.url + '/api/tasks')
    expect(response.status).toBe(401)
    const wrong = await fetch(f.url + '/api/tasks', {headers: {authorization:'Bearer wrong'}})
    expect(wrong.status).toBe(401)
    const ok = await fetch(f.url + '/api/tasks', {headers: headers()})
    const body = await ok.json() as {tasks: unknown[]}
    expect(ok.status).toBe(200)
    expect(body.tasks).toHaveLength(1)
    expect(JSON.stringify(body)).not.toContain('secret')
    expect(JSON.stringify(body)).not.toContain('DO NOT SEND')
  })
  it('serves the built remote UI and scripts but never arbitrary local files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nexus-remote-ui-'))
    tempDirectories.push(dir)
    mkdirSync(join(dir, 'assets'))
    writeFileSync(join(dir, 'remote.html'), '<div id="remote-root"></div>')
    writeFileSync(join(dir, 'assets', 'remote.js'), 'console.log("remote")')
    writeFileSync(join(dir, 'private.txt'), 'DO NOT SERVE')

    const f = await connect(dir)
    const home = await fetch(f.url + '/')
    expect(home.status).toBe(200)
    expect(await home.text()).toContain('remote-root')
    expect(home.headers.get('content-security-policy')).toContain("default-src 'self'")
    expect(home.headers.get('cache-control')).toBe('no-store')
    const script = await fetch(f.url + '/assets/remote.js')
    expect(script.status).toBe(200)
    expect(script.headers.get('content-type')).toContain('text/javascript')
    expect(await script.text()).toContain('remote')
    const head = await fetch(f.url + '/remote.html', {method: 'HEAD'})
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    expect((await fetch(f.url + '/private.txt')).status).toBe(404)
    expect((await fetch(f.url + '/assets/no-such-file.js')).status).toBe(404)
  })

  it('blocks cross-origin attempts even when a token is supplied', async () => {
    const f = await connect()
    expect((await post(f.url + '/api/control', {action:'stopAll'},
      {origin:'https://attacker.example'})).status).toBe(403)
    expect((await post(f.url + '/api/control', {action:'stopAll'},
      {'sec-fetch-site':'cross-site'})).status).toBe(403)
    expect(f.invoked).toEqual([])
  })
  it('allows only deliberate controls and rejects arbitrary execution', async () => {
    const f = await connect()
    expect((await post(f.url + '/api/control', {action:'shell', command:'whoami'})).status).toBe(400)
    expect((await post(f.url + '/api/control', {action:'approve', taskId:'../../foo'})).status).toBe(400)
    expect((await post(f.url + '/api/control', {action:'stopAll'})).status).toBe(200)
    expect((await post(f.url + '/api/control', {action:'approve', taskId:'task-1'})).status).toBe(200)
    expect((await post(f.url + '/api/control', {action:'resume'})).status).toBe(200)
    expect((await post(f.url + '/api/control', {action:'run'})).status).toBe(200)
    expect(f.invoked).toEqual([['stopAll'], ['approve', 'task-1'], ['resume'], ['run']])
  })
  it('constrains remote plans to server-side project ids and input lengths', async () => {
    const f = await connect()
    expect((await post(f.url + '/api/plan', {
      request:'x', projectId:'p1', projectRoot:'C:/Users/Admin',
    })).status).toBe(400)
    expect((await post(f.url + '/api/plan', {request:'Please build a site', projectId:'../etc'})).status).toBe(400)
    const r = await post(f.url + '/api/plan', {request:'Please build a site', projectId:'p1'})
    expect(r.status).toBe(200)
    expect(f.invoked).toEqual([['plan', 'p1']])
    const planned = await r.json() as {tasks: unknown[]}
    expect(planned.tasks[0]).not.toHaveProperty('cwd')
  })
  it('decodes Cyrillic JSON correctly when UTF-8 code points arrive in separate TCP writes', async () => {
    const f = await connect()
    const payload = Buffer.from(JSON.stringify({
      request: 'Пожалуйста build a safe game tool', projectId: 'p1',
    }), 'utf8')
    const boundary = payload.indexOf(Buffer.from('Пожалуйста', 'utf8')) + 1
    const code = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(f.url + '/api/plan', {
        method: 'POST',
        headers: {authorization: `Bearer ${token}`, 'content-type': 'application/json'},
      }, res => {
        res.resume()
        res.on('end', () => resolve(res.statusCode ?? 0))
      })
      req.on('error', reject)
      req.write(payload.subarray(0, boundary))
      req.end(payload.subarray(boundary))
    })
    expect(code).toBe(200)
    expect(f.invoked).toContainEqual(['plan', 'p1'])
  })

  it('exposes projects and queue status without leaking provider config', async () => {
    const f = await connect()
    const status = await (await fetch(f.url + '/api/status', {headers: headers()})).json()
    expect(status).toMatchObject({stopped:false, total:1, counts:{awaiting_approval:1}})
    const projects = await (await fetch(f.url + '/api/projects', {headers: headers()})).json()
    expect(projects).toEqual({projects:[{id:'p1', name:'Nexus'}]})
  })
  it('fails closed on malformed auth tokens and unknown routes', async () => {
    expect(() => new RemoteControlServer(fixture().server as unknown as RemoteOperations, 'abc', '.')).toThrow()
    const f = await connect()
    expect((await fetch(f.url + '/api/nonexistent', {headers: headers()})).status).toBe(405)
    expect((await fetch(f.url + '/../private.txt')).status).toBe(404)
  })
})
