import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../src/views/CommandCenter.tsx', import.meta.url), 'utf8')

describe('ChatGPT Free is selectable as the Master Orchestrator', () => {
  it('exposes a distinct ChatGPT Free provider instead of pretending it is a CLI binary', () => {
    expect(source).toContain('Master Orchestrator provider')
    expect(source).toContain('<option value="chatgpt-free">ChatGPT Free')
    expect(source).toContain("masterMode === 'chatgpt-free' && <ChatGptFreeHarnessPanel projects={projects} />")
    expect(source).toContain("masterMode === 'cli' && <>")
  })
  it('persists user-selected master mode without changing the Claude/Codex CLI preferences', () => {
    expect(source).toContain("settings.get('harness.masterMode')")
    expect(source).toContain("settings.set('harness.masterMode', mode)")
    expect(source).toContain('agentPreferences.orchestrator')
    expect(source).toContain('window.nexus.tasks.plan')
  })
  it('does not claim ChatGPT consumer tabs run unattended', () => {
    expect(source).toContain('Browser chats require a real user turn')
    expect(source).toContain('they are not autonomous CLI processes')
  })
})
