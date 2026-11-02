import { describe, expect, it } from 'vitest'
import { resolveRoleAgent } from '../electron/orchestrator/role-agent-selection'

const agents = [
  {kind: 'claude-code' as const, installed: true, authenticated: true},
  {kind: 'codex' as const, installed: true, authenticated: true},
]

describe('CLI orchestrator and subagent selection', () => {
  it('allows explicitly selecting Codex as master orchestrator', () => {
    expect(resolveRoleAgent('orchestrator', 'codex', agents)).toBe('codex')
  })
  it('allows explicitly selecting a different CLI for each worker role', () => {
    expect(resolveRoleAgent('research', 'codex', agents)).toBe('codex')
    expect(resolveRoleAgent('implementation', 'claude-code', agents)).toBe('claude-code')
    expect(resolveRoleAgent('qa', 'codex', agents)).toBe('codex')
  })
  it('keeps existing default to Claude for planner and research', () => {
    expect(resolveRoleAgent('orchestrator', '', agents)).toBe('claude-code')
    expect(resolveRoleAgent('research', null, agents)).toBe('claude-code')
  })
  it('rejects stale preferences instead of silently running a different agent', () => {
    expect(() => resolveRoleAgent('orchestrator', 'unknown', agents)).toThrow('not installed')
    expect(() => resolveRoleAgent('qa', 'codex', [{kind: 'codex', installed: false}])).toThrow('not installed')
  })
  it('requires the real installed CLI and its own authentication', () => {
    expect(() => resolveRoleAgent('orchestrator', 'claude-code', [{kind: 'claude-code', installed: true, authenticated: false}])).toThrow('not authenticated')
    expect(() => resolveRoleAgent('qa', '', [{kind: 'codex', installed: false}])).toThrow('No installed')
    expect(resolveRoleAgent('qa', '', [{kind: 'claude-code', installed: true, authenticated: false}, {kind: 'codex', installed: true, authenticated: true}])).toBe('codex')
  })
})
