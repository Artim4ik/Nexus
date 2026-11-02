import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

// A source-level UI contract smoke test: prevent the new coordinator panel from
// silently removing PR #35's independent, user-reviewed task-specific handoff.
const source = readFileSync(new URL('../src/views/CommandCenter.tsx', import.meta.url), 'utf8')

describe('Command Center ChatGPT handoff compatibility', () => {
  it('keeps the existing task brief action and explicit review/copy/send boundary', () => {
    expect(source).toContain('buildChatGptAdvisoryBrief(t)')
    expect(source).toContain('ChatGPT advisory handoff (manual)')
    expect(source).toContain('Review the text before sharing with ChatGPT')
    expect(source).toContain('await navigator.clipboard.writeText(chatGptDraft)')
    expect(source).toContain('await window.nexus.chatgpt.openNew()')
    expect(source).toContain('paste/send')
  })
  it('also retains the new human-assisted coordinator without counting tabs as agents', () => {
    expect(source).toContain('<ChatGptFreeHarnessPanel projects={projects} />')
    expect(source).toContain('ChatGPT browser tabs do not count as running workers')
  })
})
