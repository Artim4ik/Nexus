/**
 * NEXUS LiveOps telemetry protocol.
 *
 * The Luau client (roblox/nexus-telemetry) batches events and ships them to the
 * NEXUS ingestion endpoint (or falls back to Roblox AnalyticsService). These
 * schemas validate every batch server-side.
 */
import { z } from 'zod'

export const TELEMETRY_EVENT_NAMES = [
  // Canonical onboarding/funnel set (spec §6)
  'session_start',
  'tutorial_start',
  'tutorial_step',
  'tutorial_abandon',
  'tutorial_complete',
  'training_start',
  'first_throw',
  'first_reward',
  'upgrade_interact',
  'world_transition',
  'rebirth',
  'purchase_interact',
  'client_error',
  'server_error',
  // Deep player-action tracking (full activity taxonomy; mirrors the Luau
  // registry in roblox/nexus-telemetry/src/events.luau)
  'ui_click',
  'input_action',
  'zone_enter',
  'distance_milestone',
  'friend_invite',
  'thumbnail_click',
  'mechanic_use',
  'world_visit',
  'donate_prompt',
  'purchase_complete',
  'session_heartbeat',
  'idle_timeout',
  'social_open',
] as const
export type TelemetryEventName = (typeof TELEMETRY_EVENT_NAMES)[number]

/** Projects may register additional custom events; names must stay snake_case. */
export const CustomEventName = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-z][a-z0-9_]*$/, 'event names must be snake_case')

export const TelemetryEvent = z.object({
  /** Monotonic within a session; used for ordering */
  seq: z.number().int().nonnegative(),
  name: z.string(),
  ts: z.number().int().positive(), // unix ms, client clock
  playerId: z.string().uuid(),
  sessionId: z.string().uuid(),
  placeId: z.number().int().positive().optional(),
  jobId: z.string().optional(),
  /** Structured, project-specific payload */
  data: z.record(z.string(), z.unknown()).default({}),
})
export type TelemetryEvent = z.infer<typeof TelemetryEvent>

export const TelemetryBatch = z.object({
  schema: z.literal(1),
  gameId: z.string().min(1),
  events: z.array(TelemetryEvent).min(1).max(128),
  clientVersion: z.string().default('0'),
})
export type TelemetryBatch = z.infer<typeof TelemetryBatch>

export const TelemetryAck = z.object({
  accepted: z.number().int(),
  rejected: z.number().int(),
  /** First validation error, if any (for client-side diagnostics) */
  error: z.string().optional(),
})
export type TelemetryAck = z.infer<typeof TelemetryAck>

/** Funnel definitions used by the retention debugger. */
export const FunnelStepDef = z.object({
  /** Event name that marks a user as having completed this step */
  event: z.string(),
  label: z.string().optional(),
})
export type FunnelStepDef = z.infer<typeof FunnelStepDef>

export const FunnelDef = z.object({
  id: z.string(),
  name: z.string(),
  steps: z.array(FunnelStepDef).min(2),
})
export type FunnelDef = z.infer<typeof FunnelDef>

export const DEFAULT_FUNNELS: FunnelDef[] = [
  {
    id: 'onboarding',
    name: 'Onboarding',
    steps: [
      { event: 'session_start', label: 'Session start' },
      { event: 'tutorial_start', label: 'Tutorial start' },
      { event: 'tutorial_step', label: 'Core tutorial steps' },
      { event: 'training_start', label: 'Training' },
      { event: 'first_throw', label: 'First throw' },
      { event: 'first_reward', label: 'First reward' },
      { event: 'upgrade_interact', label: 'First upgrade' },
      { event: 'rebirth', label: 'First rebirth' },
    ],
  },
]
