import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { GitHubRelayClient } from '../electron/chatgpt-free/relay-client'

vi.mock('node:child_process', async importOriginal => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn(),
}))

afterEach(() => vi.resetAllMocks())

const action = {
  type: 'workspace.read' as const,
  root: 'project',
  path: 'src/test.txt',
  purpose: 'Inspect scoped project file',
}

function mockGhProcess() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => true),
  })
  vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>)
  return child
}

describe('GitHub Relay gh subprocess response safety', () => {
  it('rejects malformed successful gh output without an uncaught EventEmitter exception', async () => {
    const child = mockGhProcess()
    const request = new GitHubRelayClient().enqueue(action)
    child.stdout.emit('data', Buffer.from('{not valid JSON'))
    child.emit('close', 0)
    await expect(request).rejects.toThrow('gh api returned invalid JSON')
  })

  it('rejects gh stdin EPIPE without an unhandled stream error', async () => {
    const child = mockGhProcess()
    const request = new GitHubRelayClient().enqueue(action)
    child.stdin.emit('error', Object.assign(new Error('broken pipe'), { code: 'EPIPE' }))
    await expect(request).rejects.toThrow('gh api request input failed')
    expect(child.kill).toHaveBeenCalled()
  })

  it('accepts a valid gh JSON response and returns the generated scoped request ID', async () => {
    const child = mockGhProcess()
    const request = new GitHubRelayClient().enqueue(action)
    child.stdout.emit('data', Buffer.from('{"content":{"sha":"example"}}'))
    child.emit('close', 0)
    await expect(request).resolves.toMatchObject({ id: expect.stringMatching(/^nexus-[0-9a-f-]{36}$/) })
  })
})
