import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Workflow path filters are part of the release gate. A runtime-only PR must
// never silently skip the Harness V2 checks because no test file was touched.
const workflow = readFileSync(new URL('../../../.github/workflows/harness-v2.yml', import.meta.url), 'utf8')
const pullRequestPaths = workflow.split('pull_request:')[1]?.split('permissions:')[0] ?? ''

const requiredRuntimePaths = [
  'apps/hub/**',
  'packages/luau-analyzer/**',
  'apps/desktop/electron/orchestrator/**',
  'apps/desktop/electron/chatgpt-free/**',
  'apps/desktop/electron/agents/**',
  'apps/desktop/electron/roblox/**',
  'apps/desktop/electron/mcp/**',
  'apps/desktop/electron/main/**',
  'apps/desktop/electron/db/**',
  'apps/desktop/shared/**',
  'apps/desktop/src/components/ChatGptFreeHarness.tsx',
  'apps/desktop/src/views/Integrations.tsx',
  'apps/desktop/src/views/AnalyticsSetup.tsx',
] as const

describe('Harness V2 GitHub Actions runtime change gate', () => {
  it('retains pull_request and main-branch push triggers', () => {
    expect(pullRequestPaths).toContain('paths:')
    expect(workflow).toMatch(/push:\s*\n\s*branches:\s*\[main,/)
  })

  it.each(requiredRuntimePaths)('executes on runtime-only changes matching %s', (path) => {
    expect(pullRequestPaths).toContain(`- '${path}'`)
  })
  it('runs Hub and Luau suites on PRs, not just desktop Harness tests', () => {
    expect(workflow).toContain('test-platform-packages:')
    expect(workflow).toContain('pnpm --filter @nexus/luau-analyzer test')
    expect(workflow).toContain('pnpm --filter @nexus/hub test')
  })

})
