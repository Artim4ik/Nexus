/**
 * Agent Integration Protocol.
 *
 * NEXUS drives AI coding agents that are already installed and authenticated
 * on the user's machine (Claude Code, Codex, ACP-compatible agents...).
 * An AgentAdapter wraps ONE agent binary; it never stores provider credentials
 * and never sends credentials to the hub.
 */
import { z } from 'zod'

export const AgentKind = z.enum(['claude-code', 'codex', 'opencode', 'acp', 'custom-cli'])
export type AgentKind = z.infer<typeof AgentKind>

export const AgentCapability = z.enum([
  'headless-task', // run a one-shot prompt to completion
  'streaming', // stream incremental output events
  'sessions', // start/resume named sessions
  'images', // accept image attachments (vision)
  'patches', // produce file diffs
  'tools', // expose MCP tools to the agent
  'approval-gates', // surface interactive approval requests
  'cancel', // cooperative cancellation
])
export type AgentCapability = z.infer<typeof AgentCapability>

/**
 * Project policy: image/vision work (screenshot interpretation for the
 * UI Generator, any image generation/analysis tasks) is owned by CODEX.
 * Adapters that accept image attachments may change, but this constant is
 * the single source of truth — dispatchers must route image tasks here and
 * fall back to the deterministic local analyzer, never to another agent.
 */
export const VISION_AGENT_KIND = 'codex' as const

export const AgentDiscoverInfo = z.object({
  kind: AgentKind,
  /** Human label, e.g. "Claude Code" */
  label: z.string(),
  /** Executable name resolved on PATH (no full path persisted) */
  command: z.string(),
  installed: z.boolean(),
  version: z.string().optional(),
  /** Present when we could probe auth without leaking secrets */
  authenticated: z.boolean().optional(),
  authHint: z.string().optional(),
  capabilities: z.array(AgentCapability),
  notes: z.array(z.string()).default([]),
})
export type AgentDiscoverInfo = z.infer<typeof AgentDiscoverInfo>

/** Events streamed from a running agent task. */
export const AgentEvent = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('started'),
    sessionId: z.string().optional(),
    ts: z.number().int(),
  }),
  z.object({ type: z.literal('stdout'), text: z.string(), ts: z.number().int() }),
  z.object({ type: z.literal('assistant'), text: z.string(), ts: z.number().int() }),
  z.object({
    type: z.literal('tool'),
    tool: z.string(),
    input: z.string().optional(),
    ts: z.number().int(),
  }),
  z.object({
    type: z.literal('approval_request'),
    prompt: z.string(),
    /** Adapter-specific decision channel id */
    requestId: z.string(),
    ts: z.number().int(),
  }),
  z.object({ type: z.literal('error'), message: z.string(), ts: z.number().int() }),
  z.object({
    type: z.literal('finished'),
    ok: z.boolean(),
    exitCode: z.number().int().nullable(),
    resultText: z.string().optional(),
    /** Unified diff if the agent changed files */
    diff: z.string().optional(),
    cost: z.object({}).passthrough().optional(),
    ts: z.number().int(),
  }),
])
export type AgentEvent = z.infer<typeof AgentEvent>

export const AgentTaskSpec = z.object({
  prompt: z.string().min(1),
  /** Working directory for the agent */
  cwd: z.string(),
  /** Attach images (absolute paths) for vision-capable agents */
  images: z.array(z.string()).default([]),
  /** Max wall-clock seconds */
  timeoutMs: z.number().int().positive().default(15 * 60_000),
  /** Resume a previous session id where supported */
  resumeSessionId: z.string().optional(),
  /** Extra CLI args, adapter-scoped */
  extraArgs: z.array(z.string()).default([]),
  /** sandbox: read-only analysis vs workspace write */
  sandbox: z.enum(['read-only', 'workspace-write']).default('read-only'),
})
export type AgentTaskSpec = z.infer<typeof AgentTaskSpec>

export const AgentHandle = z.object({ taskId: z.string() })
export type AgentHandle = z.infer<typeof AgentHandle>
