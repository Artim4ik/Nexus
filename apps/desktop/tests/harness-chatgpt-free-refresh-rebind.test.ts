import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatGptFreeHarness } from '../electron/chatgpt-free/harness'
import type { GitHubRelayClient } from '../electron/chatgpt-free/relay-client'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const oldChat = 'https://chatgpt.com/c/old-chat-12345678'
const newChat = 'https://chatgpt.com/c/new-chat-12345678'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'nexus-rebind-race-'))
  roots.push(root)
  let release!: (value: unknown) => void
  const reportPending = new Promise<unknown>(resolve => { release = resolve })
  let reportRequested!: () => void
  const requested = new Promise<void>(resolve => { reportRequested = resolve })
  const relay = {
    plan: async () => null,
    report: async () => { reportRequested(); return reportPending },
  } as unknown as GitHubRelayClient
  const harness = new ChatGptFreeHarness(join(root, 'state.json'), relay)
  const job = harness.create({
    title: 'Rebinding race', goal: 'No stale evidence',
    projectRoot: root, createFolder: false, workerCount: 1,
  })
  harness.bind(job.id, 'orchestrator', oldChat)
  const evidence = {
    version: 1, job_id: job.id, worker_id: 'orchestrator',
    status: 'completed', summary: 'Evidence from old chat', evidence: ['old chat output'],
  }
  return { harness, job, release, requested, evidence }
}

describe('ChatGPT Free relay binding race', () => {
  it('discards an in-flight report if the chat was rebound before relay response', async () => {
    const { harness, job, release, requested, evidence } = setup()
    const refreshing = harness.refresh(job.id)
    await requested
    harness.bind(job.id, 'orchestrator', newChat)
    release(evidence)
    await refreshing
    const worker = harness.get(job.id).workers[0]
    expect(worker.chatUrl).toBe(newChat)
    expect(worker.report).toBeUndefined()
    expect(worker.state).toBe('linked')
  })

  it('accepts an in-flight report when the chat binding is unchanged', async () => {
    const { harness, job, release, requested, evidence } = setup()
    const refreshing = harness.refresh(job.id)
    await requested
    release(evidence)
    await refreshing
    const worker = harness.get(job.id).workers[0]
    expect(worker.chatUrl).toBe(oldChat)
    expect(worker.report?.summary).toBe('Evidence from old chat')
    expect(worker.state).toBe('reported')
  })
})
