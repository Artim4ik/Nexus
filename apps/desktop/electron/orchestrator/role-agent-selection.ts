import type { AgentDiscoverInfo, SubagentRole } from '@nexus/shared'

/** A role preference is a CLI adapter id, not a ChatGPT browser tab. */
export function resolveRoleAgent(
  role: SubagentRole,
  preferredKind: string | null | undefined,
  candidates: ReadonlyArray<Pick<AgentDiscoverInfo, 'kind' | 'installed' | 'authenticated'>>,
): string {
  const installed = candidates.filter(candidate => candidate.installed)
  if (preferredKind) {
    const target = candidates.find(candidate => candidate.kind === preferredKind)
    if (!target || !target.installed) {
      throw new Error(
        `Configured ${role} CLI "${preferredKind}" is not installed. Choose an available CLI in Command Center.`,
      )
    }
    if (target.authenticated === false) {
      throw new Error(
        `Configured ${role} CLI "${preferredKind}" is not authenticated. Sign in through its official CLI.`,
      )
    }
    return target.kind
  }
  const eligible = installed.filter(candidate => candidate.authenticated !== false)
  if (!eligible.length) {
    throw new Error('No installed and authenticated agent CLI available (see Integrations)')
  }
  const claude = role === 'research' || role === 'orchestrator'
    ? eligible.find(candidate => candidate.kind === 'claude-code')
    : undefined
  return (claude ?? eligible[0]!).kind
}
