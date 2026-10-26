/**
 * Orchestrator run policies: per-role timeouts, launch concurrency, transient
 * error retries with backoff, QA feedback iterations. Overridable per
 * Orchestrator instance (settings-backed overrides land with the IPC layer).
 */
import type { SubagentRole } from '@nexus/shared'

export interface OrchestratorPolicies {
  /** max simultaneously running agent tasks */
  maxConcurrent: number
  /** wall-clock timeout per dispatch, by role */
  timeoutMs: Record<SubagentRole, number>
  /** automatic re-dispatches of a task after a TRANSIENT failure */
  maxTransientRetries: number
  /** backoff before a transient retry (doubles per attempt, capped) */
  retryBackoffMs: number
  /** QA FAIL → automatic re-implementation rounds before escalating to a human */
  maxQaIterations: number
  /**
   * A finish that matches any pattern is transient (rate limit, network,
   * transport) — retried with backoff. Anything else (test failures, verdict
   * FAIL, bad output) is a real failure: no auto-retry.
   */
  transientPatterns: RegExp[]
}

export const DEFAULT_POLICIES: OrchestratorPolicies = {
  maxConcurrent: 2,
  timeoutMs: {
    research: 20 * 60_000,
    implementation: 30 * 60_000,
    qa: 20 * 60_000,
    orchestrator: 10 * 60_000,
  },
  maxTransientRetries: 2,
  retryBackoffMs: 15_000,
  maxQaIterations: 2,
  transientPatterns: [
    /rate ?limit/i,
    /\b429\b/,
    /overloaded/i,
    /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND/,
    /network (?:error|timeout)/i,
    /socket hang ?up/i,
    /timeout: agent killed/,
  ],
}

export function isTransientError(policies: OrchestratorPolicies, errorText: string): boolean {
  return policies.transientPatterns.some((re) => re.test(errorText))
}
