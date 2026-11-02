import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const freeHarness = readFileSync(new URL('../src/components/ChatGptFreeHarness.tsx', import.meta.url), 'utf8')
const analytics = readFileSync(new URL('../src/views/AnalyticsSetup.tsx', import.meta.url), 'utf8')
const integrations = readFileSync(new URL('../src/views/Integrations.tsx', import.meta.url), 'utf8')

describe('NEXUS manual chat vs executable CLI boundary', () => {
  it('uses only real discovered CLI executors with a separate persistent workflow', () => {
    expect(freeHarness).toContain('window.nexus.agents.discover()')
    expect(freeHarness).toContain('window.nexus.tasks.plan(')
    expect(freeHarness).toContain('window.nexus.tasks.tick()')
    expect(freeHarness).toContain('harness.cliFromChat.')
    expect(freeHarness).toContain('ChatGPT browser chats remain manual')
    expect(freeHarness).toContain('Plan & run this goal with CLI agents')
  })
  it('does not swallow failed Roblox Studio handshake errors', () => {
    expect(integrations).toContain('const connectStudioStdio = async () =>')
    expect(integrations).toContain('setStudioError(error instanceof Error ? error.message : String(error))')
    expect(integrations).toContain('window.nexus.studio.getStatus().catch(() => null)')
    expect(integrations).toContain('role="alert"')
    expect(integrations).toContain('Файл mcp.bat сам по себе не означает успешное подключение')
  })
  it('saves the entered OAuth Client ID before initiating browser login', () => {
    const save = analytics.indexOf("await window.nexus.settings.set('analytics.oauthClientId', id)", analytics.indexOf('const handleRobloxLogin'))
    const login = analytics.indexOf('await window.nexus.roblox.login()', analytics.indexOf('const handleRobloxLogin'))
    expect(save).toBeGreaterThan(0)
    expect(login).toBeGreaterThan(save)
    expect(analytics).toContain('NEXUS does not ship a shared Roblox OAuth Client ID')
  })
})
