import { describe, expect, it } from 'vitest'
import {
  canonicalCapabilityPath, decideCapability, intersectSubagentGrants,
  type CapabilityManifest, type CapabilityGrant, type CapabilityRequest,
} from '../electron/orchestrator/capabilities-v2'

const manifest: CapabilityManifest = {
  agentId: 'worker-c', role: 'developer',
  tools: [
    {id: 'workspace', actions: ['read', 'edit', 'test'], projectIds: ['nexus', 'blender'], roots: ['C:/Projects/Nexus']},
    {id: 'blender', actions: ['read', 'render'], projectIds: ['blender'], roots: []},
    {id: 'telegram', actions: ['external'], projectIds: ['nexus'], roots: []},
  ],
}
const grant: CapabilityGrant = {
  id: 'grant-edit', agentId: 'worker-c', toolId: 'workspace',
  projectId: 'nexus', actions: ['read', 'edit', 'test'],
  roots: ['C:/Projects/Nexus/apps/desktop'], expiresAt: 1000,
}
const request: CapabilityRequest = {
  toolId: 'workspace', projectId: 'nexus', action: 'edit',
  targetPath: 'C:/Projects/Nexus/apps/desktop/src/App.tsx', origin: 'gateway',
}
const check = (
  r: CapabilityRequest,
  grants: CapabilityGrant[] = [grant],
  approvedExternalGrantIds: string[] = [],
) => decideCapability(manifest, grants, r, {now: 100, approvedExternalGrantIds})

describe('Harness V2 least-privilege capability policy', () => {
  it('allows a trusted scoped edit and emits an audit decision', () => {
    const decision = check(request)
    expect(decision.allowed).toBe(true)
    expect(decision.audit).toMatchObject({
      agentId: 'worker-c', role: 'developer', grantId: 'grant-edit',
      decision: 'allow', reason: 'allowed',
    })
  })
  it('denies unknown tools, ungranted actions and missing grants', () => {
    expect(check({...request, toolId: 'shell'}).reason).toBe('unknown_tool')
    expect(check({...request, action: 'render'}).reason).toBe('tool_action_denied')
    expect(check(request, []).reason).toBe('grant_missing')
    expect(check({...request, action: 'test'}, [{...grant, actions: ['read']}]).reason)
      .toBe('grant_action_denied')
  })
  it('denies overlapping project scopes even with the same path', () => {
    expect(check({...request, projectId: 'blender'}).reason).toBe('grant_missing')
    expect(check(request, [{...grant, projectId: 'blender'}]).reason).toBe('grant_missing')
  })
  it('rejects nested traversal, sibling prefixes and unscoped paths', () => {
    expect(check({...request, targetPath: 'C:/Projects/Nexus/apps/desktop/../secrets.txt'}).reason)
      .toBe('path_denied')
    expect(check({...request, targetPath: 'C:/Projects/Nexus/apps/desktop-other/file.ts'}).reason)
      .toBe('path_denied')
    expect(check({...request, targetPath: 'C:/Windows/System32/config'}).reason).toBe('path_denied')
    expect(check({...request, targetPath: undefined}).reason).toBe('path_required')
    expect(() => canonicalCapabilityPath('..\\secret')).toThrow('Absolute')
    expect(() => canonicalCapabilityPath('\\\\server\\share')).toThrow('Invalid')
  })
  it('handles Windows case-insensitive paths and POSIX roots deterministically', () => {
    expect(check({...request, targetPath: 'c:\\projects\\nexus\\apps\\desktop\\src\\file.ts'}).allowed)
      .toBe(true)
    expect(canonicalCapabilityPath('/workspace/src/file.ts')).toBe('/workspace/src/file.ts')
  })
  it('never treats agent-authored instructions as permission', () => {
    expect(check({...request, origin: 'agent_text'}).reason).toBe('untrusted_request')
    expect(check({...request, action: 'external', origin: 'agent_text'}).allowed).toBe(false)
  })
  it('does not turn non-filesystem tools into arbitrary file access', () => {
    const render: CapabilityGrant = {
      id: 'render-only', agentId: 'worker-c', toolId: 'blender',
      projectId: 'blender', actions: ['render'], roots: [],
    }
    expect(check({
      toolId: 'blender', projectId: 'blender', action: 'render',
      targetPath: 'C:/Windows/System32/config', origin: 'gateway',
    }, [render]).reason).toBe('path_denied')
  })
  it('requires a host-verifiable approval for an external message', () => {
    const external: CapabilityGrant = {
      id: 'grant-send', agentId: 'worker-c', toolId: 'telegram',
      projectId: 'nexus', actions: ['external'], roots: [],
    }
    const send: CapabilityRequest = {
      toolId: 'telegram', projectId: 'nexus', action: 'external', origin: 'gateway',
    }
    expect(check(send, [external]).reason).toBe('approval_required')
    expect(check(send, [external], ['grant-send']).allowed).toBe(true)
  })
  it('rejects expired grants and malformed requests', () => {
    expect(check(request, [{...grant, expiresAt: 100}]).reason).toBe('grant_missing')
    expect(check({...request, toolId: '../bad'}).reason).toBe('invalid_request')
  })
  it('intersects delegated actions, paths and expiration', () => {
    const child = intersectSubagentGrants([grant], 'subagent-1', [{
      id: 'child-grant', toolId: 'workspace', projectId: 'nexus',
      actions: ['read', 'edit', 'external'],
      roots: ['C:/Projects/Nexus/apps/desktop/src'], expiresAt: 600,
    }], 100)
    expect(child).toHaveLength(1)
    expect(child[0]).toMatchObject({
      agentId: 'subagent-1', actions: ['read', 'edit'],
      roots: ['c:/projects/nexus/apps/desktop/src'], expiresAt: 600,
    })
  })
  it('does not delegate wider paths, other projects or expired access', () => {
    const requested = [
      {id: 'outside', toolId: 'workspace', projectId: 'nexus',
        actions: ['edit'] as const, roots: ['C:/Projects/Nexus/secrets']},
      {id: 'different', toolId: 'workspace', projectId: 'blender',
        actions: ['read'] as const, roots: ['C:/Projects/Nexus/apps/desktop']},
      {id: 'unscoped', toolId: 'workspace', projectId: 'nexus',
        actions: ['read'] as const, roots: []},
    ]
    expect(intersectSubagentGrants([grant], 'subagent-1', requested, 100)).toEqual([])
    expect(intersectSubagentGrants([grant], 'subagent-1', requested, 1000)).toEqual([])
  })
  it('fails closed on malformed persisted grants and tool metadata', () => {
    const badActions = {...grant, actions: null} as unknown as CapabilityGrant
    const badRoots = {...grant, roots: null} as unknown as CapabilityGrant
    const nullGrant = null as unknown as CapabilityGrant
    expect(check(request, [badActions]).reason).toBe('grant_missing')
    expect(check(request, [badRoots]).reason).toBe('grant_missing')
    expect(check(request, [nullGrant]).reason).toBe('grant_missing')
    const badManifest: CapabilityManifest = {
      ...manifest,
      tools: [{...manifest.tools[0]!, actions: null} as unknown as CapabilityManifest['tools'][number]],
    }
    expect(decideCapability(badManifest, [grant], request, {now: 100}).allowed).toBe(false)
  })
  it('rejects malformed subagent requests and invalid delegated expiration', () => {
    const wanted = {
      id: 'child', toolId: 'workspace', projectId: 'nexus',
      actions: ['read'] as const, roots: ['C:/Projects/Nexus/apps/desktop/src'],
    }
    const malformed = {...wanted, actions: null} as unknown as Omit<CapabilityGrant, 'agentId'>
    const badExpiry = {...wanted, expiresAt: Number.NaN}
    expect(intersectSubagentGrants([grant], 'subagent-1', [malformed], 100)).toEqual([])
    expect(intersectSubagentGrants([grant], 'subagent-1', [badExpiry], 100)).toEqual([])
    const invalidParent = {...grant, roots: null} as unknown as CapabilityGrant
    expect(intersectSubagentGrants([invalidParent], 'subagent-1', [wanted], 100)).toEqual([])
  })
  it('does not allow an inherited grant to escape the child manifest', () => {
    const childManifest: CapabilityManifest = {
      agentId: 'subagent-1', role: 'reviewer',
      tools: [{id: 'workspace', actions: ['read'], projectIds: ['nexus'], roots: ['C:/Projects/Nexus/apps/desktop']}],
    }
    const childGrant: CapabilityGrant = {...grant, id: 'child', agentId: 'subagent-1'}
    const denied = decideCapability(childManifest, [childGrant], request, {now: 100})
    expect(denied.reason).toBe('tool_action_denied')
  })

  it('rejects Win32 alternate streams, device names and trailing aliases', () => {
    for (const segment of ['file.txt:stream', 'CON', 'nul.txt', 'COM1.log', 'LPT9', 'folder.', 'folder ']) {
      expect(() => canonicalCapabilityPath('C:/Projects/Nexus/apps/desktop/' + segment)).toThrow()
      expect(check({...request, targetPath: 'C:/Projects/Nexus/apps/desktop/' + segment}).allowed).toBe(false)
    }
    expect(canonicalCapabilityPath('C:/Projects/Nexus/apps/desktop/valid.ts'))
      .toBe('c:/projects/nexus/apps/desktop/valid.ts')
  })
  it('fails closed on malformed manifest, request and grant envelopes', () => {
    const malformed = [
      decideCapability({...manifest, tools: null} as unknown as CapabilityManifest, [grant], request, {now: 100}),
      decideCapability({...manifest, tools: [null]} as unknown as CapabilityManifest, [grant], request, {now: 100}),
      decideCapability(manifest, null as unknown as CapabilityGrant[], request, {now: 100}),
      decideCapability(null as unknown as CapabilityManifest, [grant], request, {now: 100}),
      decideCapability(manifest, [grant], null as unknown as CapabilityRequest, {now: 100}),
      decideCapability(manifest, [grant], request, null as unknown as {now: number}),
    ]
    expect(malformed.every(result => result.allowed === false && result.reason === 'invalid_request' ||
      result.allowed === false && result.reason === 'unknown_tool')).toBe(true)
  })
  it('never accepts string-shaped external approvals or malformed delegation arrays', () => {
    const external: CapabilityGrant = {
      id: 'grant-send', agentId: 'worker-c', toolId: 'telegram',
      projectId: 'nexus', actions: ['external'], roots: [],
    }
    const send: CapabilityRequest = {
      toolId: 'telegram', projectId: 'nexus', action: 'external', origin: 'gateway',
    }
    const malformedApproval = {now: 100, approvedExternalGrantIds: 'grant-send'} as unknown as {now: number; approvedExternalGrantIds: string[]}
    expect(decideCapability(manifest, [external], send, malformedApproval).reason).toBe('approval_required')
    expect(intersectSubagentGrants(null as unknown as CapabilityGrant[], 'child', [], 100)).toEqual([])
    expect(intersectSubagentGrants([grant], 'child', null as unknown as Omit<CapabilityGrant, 'agentId'>[], 100)).toEqual([])
  })
})
