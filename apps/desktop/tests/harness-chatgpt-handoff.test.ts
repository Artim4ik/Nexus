import { describe, expect, it } from 'vitest'
import { buildChatGptAdvisoryBrief } from '../src/lib/chatgpt-handoff'
import type { TaskRecord } from '@nexus/shared'

describe('ChatGPT manual advisory handoff', () => {
  const task = {
    title: 'Investigate a NEXUS app error',
    role: 'research',
    acceptanceCriteria: ['Explain the observed failure', 'Provide reproducible checks'],
    prompt: 'SECRET_LOCAL_PROMPT',
    cwd: 'C:/Users/Private/Secret',
    diff: 'SECRET_DIFF',
    errorText: 'SECRET_LOG',
    sessionId: 'PRIVATE_SESSION',
  } as TaskRecord

  it('prepares a useful brief for the user to review and paste', () => {
    const brief = buildChatGptAdvisoryBrief(task)
    expect(brief).toContain('Investigate a NEXUS app error')
    expect(brief).toContain('Explain the observed failure')
    expect(brief).toContain('Do not claim task completion')
    expect(brief).toContain('do NOT have access')
  })

  it('never auto-includes local paths, raw prompts, diffs, logs or session IDs', () => {
    const brief = buildChatGptAdvisoryBrief(task)
    for (const secret of ['SECRET_LOCAL_PROMPT', 'C:/Users/Private/Secret',
      'SECRET_DIFF', 'SECRET_LOG', 'PRIVATE_SESSION']) {
      expect(brief).not.toContain(secret)
    }
  })

  it('caps large title and acceptance criteria text', () => {
    const brief = buildChatGptAdvisoryBrief({
      title: 'T'.repeat(2000), role: 'qa', acceptanceCriteria: Array(100).fill('C'.repeat(1000)),
    })
    expect(brief.length).toBeLessThan(3400)
    expect(brief).toContain('Role: qa')
  })
})
