/**
 * Harness V2 Worker C — pure least-privilege decisions.
 * This module does NOT execute tools, authenticate grants, resolve symlinks or
 * approve external effects. Host adapters must authenticate the manifest/grants,
 * canonicalize real filesystem paths and enforce every decision at the gateway.
 */
export type CapabilityAction = 'read' | 'edit' | 'test' | 'render' | 'external'
export type AgentRole = 'planner' | 'researcher' | 'developer' | 'reviewer' | 'renderer' | 'operator'
export type CapabilityDenyReason =
  | 'unknown_tool' | 'tool_action_denied' | 'grant_missing' | 'grant_action_denied'
  | 'project_denied' | 'path_required' | 'path_denied' | 'approval_required'
  | 'invalid_request' | 'untrusted_request'

export interface ToolCapability {
  id: string
  actions: readonly CapabilityAction[]
  /** Project IDs are trusted identifiers, not user-supplied filesystem paths. */
  projectIds: readonly string[]
  /** Canonical absolute paths; empty only for non-filesystem tools. */
  roots: readonly string[]
}
export interface CapabilityManifest {
  agentId: string
  role: AgentRole
  tools: readonly ToolCapability[]
}
export interface CapabilityGrant {
  id: string
  agentId: string
  toolId: string
  projectId: string
  actions: readonly CapabilityAction[]
  roots: readonly string[]
  /** Host-authenticated, Unix milliseconds. No expiration if omitted. */
  expiresAt?: number
}
export interface CapabilityRequest {
  toolId: string
  projectId: string
  action: CapabilityAction
  /** Required for any tool/grant with filesystem roots. */
  targetPath?: string
  /** Agent-authored prose cannot authorize tool calls. */
  origin: 'gateway' | 'agent_text'
}
export interface CapabilityPolicyContext {
  now: number
  /** IDs from host-verified, single-action external approval receipts. */
  approvedExternalGrantIds?: readonly string[]
}
export interface CapabilityDecision {
  allowed: boolean
  reason: 'allowed' | CapabilityDenyReason
  audit: {
    agentId: string
    role: AgentRole
    toolId: string
    action: CapabilityAction
    projectId: string
    grantId?: string
    decision: 'allow' | 'deny'
    reason: 'allowed' | CapabilityDenyReason
  }
}

const ACTIONS: readonly CapabilityAction[] = ['read', 'edit', 'test', 'render', 'external']
const ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/

/** Lexical check only. Realpath/junction verification is the host's responsibility. */
export function canonicalCapabilityPath(input: string): string {
  if (typeof input !== 'string' || input.length < 1 || input.length > 4096 ||
      input.includes('\0') || input.includes('%') || input.startsWith('\\\\')) {
    throw new Error('Invalid absolute path')
  }
  const normalized = input.replace(/\\/g, '/')
  if (!/^(?:[A-Za-z]:\/|\/)/.test(normalized) || normalized.startsWith('//')) {
    throw new Error('Absolute local path required')
  }
  const drive = /^[A-Za-z]:\//.test(normalized)
  const segments = normalized.split('/').filter(Boolean)
  if (segments.some(s => s === '..' || s === '.')) throw new Error('Path traversal denied')
  // Win32 aliases can bypass lexical path scopes: alternate data streams,
  // device names and trailing dots/spaces must not be accepted as paths.
  if (drive && segments.slice(1).some(s =>
    s.includes(':') || /[. ]$/.test(s) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(s))) {
    throw new Error('Unsafe Windows path segment')
  }
  const clean = (drive ? segments.map(s => s.toLowerCase()) : segments).join('/')
  return (drive ? '' : '/') + clean
}
function isWithin(root: string, target: string): boolean {
  const a = canonicalCapabilityPath(root).replace(/\/$/, '')
  const b = canonicalCapabilityPath(target).replace(/\/$/, '')
  return b === a || b.startsWith(a + '/')
}
function scopeMatches(roots: readonly string[], target: string): boolean {
  return roots.some(root => isWithin(root, target))
}
function validId(id: string): boolean { return typeof id === 'string' && ID.test(id) }
function validAction(action: CapabilityAction): boolean { return ACTIONS.includes(action) }
function validGrant(grant: CapabilityGrant, agentId: string, now: number): boolean {
  return Boolean(grant) && validId(grant.id) && grant.agentId === agentId &&
    validId(grant.toolId) && validId(grant.projectId) &&
    Array.isArray(grant.actions) && grant.actions.every(validAction) &&
    Array.isArray(grant.roots) && grant.roots.every(root => typeof root === 'string') &&
    (grant.expiresAt === undefined ||
      (Number.isSafeInteger(grant.expiresAt) && grant.expiresAt > now))
}

export function decideCapability(
  manifest: CapabilityManifest,
  grants: readonly CapabilityGrant[],
  request: CapabilityRequest,
  context: CapabilityPolicyContext,
): CapabilityDecision {
  let reason: CapabilityDecision['reason'] = 'invalid_request'
  let grantId: string | undefined
  const make = (): CapabilityDecision => ({
    allowed: reason === 'allowed', reason,
    audit: {
      agentId: manifest?.agentId ?? '', role: manifest?.role ?? 'operator',
      toolId: request?.toolId ?? '', action: request?.action ?? 'read',
      projectId: request?.projectId ?? '',
      ...(grantId ? {grantId} : {}),
      decision: reason === 'allowed' ? 'allow' : 'deny', reason,
    },
  })
  if (!manifest || !request || !context || !Array.isArray(manifest.tools) ||
      !Array.isArray(grants)) return make()
  if (!validId(manifest.agentId) || !validId(request.toolId) ||
      !validId(request.projectId) || !validAction(request.action) ||
      !Number.isSafeInteger(context.now) || context.now < 0) return make()
  if (request.origin !== 'gateway') { reason = 'untrusted_request'; return make() }
  const tool = manifest.tools.find(t => t && t.id === request.toolId)
  if (!tool || !Array.isArray(tool.actions) || !Array.isArray(tool.projectIds) ||
      !Array.isArray(tool.roots)) { reason = 'unknown_tool'; return make() }
  if (!tool.actions.includes(request.action)) { reason = 'tool_action_denied'; return make() }
  if (!tool.projectIds.includes(request.projectId)) { reason = 'project_denied'; return make() }
  const candidates = grants.filter(g => validGrant(g, manifest.agentId, context.now) &&
    g.toolId === request.toolId && g.projectId === request.projectId)
  if (candidates.length === 0) { reason = 'grant_missing'; return make() }
  if (!candidates.some(g => g.actions.includes(request.action))) {
    reason = 'grant_action_denied'; return make()
  }
  if ((tool.roots.length > 0 || candidates.some(g => g.roots.length > 0)) &&
      !request.targetPath) { reason = 'path_required'; return make() }
  if (request.targetPath) {
    try { canonicalCapabilityPath(request.targetPath) }
    catch { reason = 'path_denied'; return make() }
  }
  for (const grant of candidates) {
    if (!grant.actions.includes(request.action)) continue
    // Filesystem targets require two independent path scopes; a tool with no
    // filesystem capability must not become a path-access bypass.
    if (request.targetPath && (tool.roots.length === 0 || grant.roots.length === 0)) continue
    try {
      if (request.targetPath &&
          (!scopeMatches(tool.roots, request.targetPath) ||
           !scopeMatches(grant.roots, request.targetPath))) continue
    } catch { continue }
    if (tool.roots.length > 0 && grant.roots.length === 0) continue
    grantId = grant.id
    if (request.action === 'external' &&
        !(Array.isArray(context.approvedExternalGrantIds) &&
          context.approvedExternalGrantIds.includes(grant.id))) {
      reason = 'approval_required'; continue
    }
    reason = 'allowed'
    return make()
  }
  if (reason !== 'approval_required') reason = 'path_denied'
  return make()
}

/**
 * Child capabilities can only be equal to or narrower than the parent's grants.
 * Requested roots outside the parent's scopes are dropped, never expanded.
 * Host must separately authenticate the child identity and issue these grants.
 */
export function intersectSubagentGrants(
  parent: readonly CapabilityGrant[],
  childAgentId: string,
  requested: readonly Omit<CapabilityGrant, 'agentId'>[],
  now: number,
): CapabilityGrant[] {
  if (!validId(childAgentId) || !Number.isSafeInteger(now) || now < 0) {
    throw new Error('Invalid child or timestamp')
  }
  const result: CapabilityGrant[] = []
  if (!Array.isArray(parent) || !Array.isArray(requested)) return result
  for (const wanted of requested as readonly Omit<CapabilityGrant, 'agentId'>[]) {
    if (!wanted || !validId(wanted.id) || !validId(wanted.toolId) || !validId(wanted.projectId) ||
        !Array.isArray(wanted.actions) || !Array.isArray(wanted.roots) ||
        (wanted.expiresAt !== undefined &&
          (!Number.isSafeInteger(wanted.expiresAt) || wanted.expiresAt <= now))) continue
    for (const existing of parent as readonly CapabilityGrant[]) {
      if (!existing || existing.toolId !== wanted.toolId || existing.projectId !== wanted.projectId ||
          !Array.isArray(existing.actions) || !Array.isArray(existing.roots) ||
          (existing.expiresAt !== undefined &&
            (!Number.isSafeInteger(existing.expiresAt) || existing.expiresAt <= now))) continue
      const actions = wanted.actions.filter(a => validAction(a) && existing.actions.includes(a))
      if (actions.length === 0) continue
      const roots: string[] = []
      for (const root of wanted.roots) {
        try {
          if (existing.roots.some(p => isWithin(p, root))) roots.push(canonicalCapabilityPath(root))
        } catch { /* Untrusted path cannot widen a grant. */ }
      }
      // A path-scoped parent cannot delegate unscoped access.
      if (existing.roots.length > 0 && roots.length === 0) continue
      if (existing.roots.length === 0 && wanted.roots.length > 0) continue
      const expiresAt = existing.expiresAt === undefined ? wanted.expiresAt :
        wanted.expiresAt === undefined ? existing.expiresAt :
          Math.min(existing.expiresAt, wanted.expiresAt)
      if (expiresAt !== undefined && expiresAt <= now) continue
      result.push({
        id: wanted.id, agentId: childAgentId, toolId: wanted.toolId,
        projectId: wanted.projectId, actions: [...new Set(actions)], roots,
        ...(expiresAt === undefined ? {} : {expiresAt}),
      })
    }
  }
  return result
}
