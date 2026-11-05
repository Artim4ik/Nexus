import { afterEach, describe, expect, it } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { ChatGptFreeHarness } from '../electron/chatgpt-free/harness'

const children = new Set<ChildProcessWithoutNullStreams>()
const roots: string[] = []
afterEach(() => {
  for (const child of children) child.kill()
  children.clear()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'nexus-harness-multiprocess-'))
  roots.push(root)
  const file = join(root, 'jobs.json')
  const harness = new ChatGptFreeHarness(file)
  const input = (title: string) => ({ title, goal: 'concurrent persistence', projectRoot: root, createFolder: false, workerCount: 1 })
  return { file, harness, input }
}

async function holdLock(file: string): Promise<ChildProcessWithoutNullStreams> {
  // The lock is held by an actual second OS process, not by a simulated mkdir in the test process.
  const script = `
    const fs = require('node:fs');
    fs.mkdirSync(process.argv[1]);
    process.stdout.write('READY\\n');
    process.stdin.once('data', () => { fs.rmdirSync(process.argv[1]); process.exit(0); });
    process.stdin.resume();
  `
  const child = spawn(process.execPath, ['-e', script, file + '.lock'], { stdio: ['pipe', 'pipe', 'pipe'] })
  children.add(child)
  const ready = await Promise.race([
    once(child.stdout, 'data').then(([data]) => String(data)),
    once(child, 'exit').then(([code]) => { throw Error('Lock holder exited before READY: ' + code) }),
    new Promise<never>((_, reject) => setTimeout(() => reject(Error('Timed out waiting for child lock holder')), 5000)),
  ])
  expect(ready).toContain('READY')
  expect(existsSync(file + '.lock')).toBe(true)
  return child
}

describe('ChatGPT Free actual cross-process lock lifecycle', () => {
  it('fails closed during another process lock, then commits without lost jobs after release', async () => {
    const { file, harness, input } = setup()
    const first = harness.create(input('first'))
    const child = await holdLock(file)
    const before = readFileSync(file, 'utf8')
    expect(() => harness.create(input('blocked'))).toThrow(/locked/)
    expect(readFileSync(file, 'utf8')).toBe(before)
    child.stdin.write('release\\n')
    await once(child, 'exit')
    children.delete(child)
    expect(existsSync(file + '.lock')).toBe(false)
    const second = harness.create(input('second'))
    expect(harness.list().map(job => job.id).sort()).toEqual([first.id, second.id].sort())
  }, 10000)

  it('does not steal an orphaned lock after the actual holder process is killed', async () => {
    const { file, harness, input } = setup()
    harness.create(input('durable'))
    const child = await holdLock(file)
    const before = readFileSync(file, 'utf8')
    child.kill('SIGKILL')
    await once(child, 'exit')
    children.delete(child)
    expect(existsSync(file + '.lock')).toBe(true)
    expect(() => harness.create(input('must not steal'))).toThrow(/locked/)
    expect(readFileSync(file, 'utf8')).toBe(before)
    // Explicit recovery is safe here only because the test itself observed child exit.
    rmSync(file + '.lock', { recursive: true })
    harness.create(input('recovered'))
    expect(harness.list()).toHaveLength(2)
  }, 10000)
})
