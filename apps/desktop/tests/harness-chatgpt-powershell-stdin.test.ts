import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { openChatGptDraftsInPowerShell } from '../electron/chatgpt-free/browser-launcher'

vi.mock('node:child_process', () => ({ spawn: vi.fn() }))

const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(spawn).mockReset()
  if (platformDescriptor) Object.defineProperty(process, 'platform', platformDescriptor)
})

function fakePowerShell(mode: 'epipe' | 'success') {
  const child = new EventEmitter() as EventEmitter & {
    stdin: EventEmitter & { end: (script: string) => void }
    stdout: EventEmitter
    stderr: EventEmitter
    kill: ReturnType<typeof vi.fn>
  }
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.kill = vi.fn(() => {
    queueMicrotask(() => child.emit('close', 1))
    return true
  })
  child.stdin = Object.assign(new EventEmitter(), {
    end: vi.fn((_script: string) => {
      queueMicrotask(() => {
        if (mode === 'epipe') {
          child.stdin.emit('error', new Error('write EPIPE'))
        } else {
          child.stdout.emit('data', Buffer.from('opened:1\\n'))
          child.emit('close', 0)
        }
      })
    }),
  })
  vi.mocked(spawn).mockReturnValue(child as unknown as ChildProcessWithoutNullStreams)
  return child
}

const links = [{ roleId: 'orchestrator', url: 'https://chatgpt.com/c/12345678-1234-1234-1234-123456789abc' }]

describe('Windows ChatGPT draft launcher subprocess failures', () => {
  it('rejects an early PowerShell stdin EPIPE instead of emitting an unhandled error', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const child = fakePowerShell('epipe')
    await expect(openChatGptDraftsInPowerShell(links)).rejects.toThrow(
      'PowerShell could not receive the tab launcher script',
    )
    expect(child.kill).toHaveBeenCalled()
    expect(spawn).toHaveBeenCalledWith('powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '-'],
      expect.objectContaining({ shell: false, windowsHide: true }))
  })

  it('still reports only opened tabs, never a submitted ChatGPT prompt', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    fakePowerShell('success')
    await expect(openChatGptDraftsInPowerShell(links)).resolves.toEqual({
      opened: 1, roles: ['orchestrator'], submitted: false,
    })
  })
})
