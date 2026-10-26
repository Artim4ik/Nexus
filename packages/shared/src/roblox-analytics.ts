/**
 * Roblox Open Cloud Analytics, OAuth 2.0 PKCE, and LiveOps telemetry schemas.
 *
 * Covers:
 * - OAuth 2.0 PKCE authentication & user profiles
 * - Open Cloud Analytics Query API [BETA] (time-series, breakdowns, filters)
 * - Benchmarks API [EXPERIMENTAL] (category percentiles)
 * - Universe Performance RAQI Error Logs [EXPERIMENTAL]
 * - Anomaly detection (release regressions, segment disparities, confidence)
 */
import { z } from 'zod'

/* ----------------- OAuth & Authentication ----------------- */

export const RobloxOAuthTokens = z.object({
  accessToken: z.string(),
  refreshToken: z.string().optional(),
  expiresAt: z.number(), // epoch timestamp in ms
  tokenType: z.string().default('Bearer'),
  scope: z.string(),
})
export type RobloxOAuthTokens = z.infer<typeof RobloxOAuthTokens>

export const RobloxUserInfo = z.object({
  sub: z.string(), // Roblox user ID
  name: z.string().optional(),
  nickname: z.string().optional(),
  preferredUsername: z.string().optional(),
  profileUrl: z.string().optional(),
  pictureUrl: z.string().optional(),
  createdAt: z.string().optional(),
})
export type RobloxUserInfo = z.infer<typeof RobloxUserInfo>

export const RobloxUniverseSummary = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  rootPlaceId: z.string().optional(),
  isActive: z.boolean().optional(),
})
export type RobloxUniverseSummary = z.infer<typeof RobloxUniverseSummary>

export const RobloxAuthStatus = z.object({
  authenticated: z.boolean(),
  authMethod: z.enum(['none', 'oauth', 'api-key']),
  user: RobloxUserInfo.optional(),
  activeUniverseId: z.string().optional(),
  availableUniverses: z.array(RobloxUniverseSummary).default([]),
})
export type RobloxAuthStatus = z.infer<typeof RobloxAuthStatus>

/* ----------------- Open Cloud Analytics Query API ----------------- */

export const ROBLOX_METRIC_TYPES = [
  // Retention & Engagement
  'ForwardD1Retention',
  'ForwardD7Retention',
  'ForwardD30Retention',
  'DailyCohortRetention',
  'DauMauStickiness',
  'DailyActiveUsers',
  'MonthlyActiveUsers',
  'AveragePlayTimeMinutesPerDAU',
  'AverageSessionLengthMinutes',
  'Visits',
  'TotalSessionsEndedInBucket',
  // Monetization
  'DailyRevenue',
  'AverageRevenuePerPayingUser',
  'PayingUsersCVR',
  'ItemMonetizationRevenue',
  // Discover Funnel
  'ImpressionCVR',
  'ClickCVR',
  'EndToEndCVR',
  'QualifiedEndToEndCVR',
  'RFYDuration0To60',
  // Performance
  'ClientCrashRate15m',
  'ClientFps',
  'ClientMemory',
  'ServerFrameRate',
  'ServerCrashCount',
  'PeakConcurrentPlayers',
  // Economy & Custom Funnels
  'EconomyTransactionCount',
  'EconomyTransactionVolume',
  'FunnelStepChurnRate',
  'FunnelStepCompletionRate',
  'CustomEvent',
] as const

export type RobloxMetricType = (typeof ROBLOX_METRIC_TYPES)[number]

export const ROBLOX_DIMENSIONS = [
  'Platform',
  'OperatingSystem',
  'Country',
  'Locale',
  'AgeGroupV2',
  'IsNewUser',
  'AcquisitionSource',
  'PayerStatus',
  'PlaceVersion',
  'CustomField1',
  'CustomField2',
  'CustomField3',
] as const

export type RobloxDimension = (typeof ROBLOX_DIMENSIONS)[number]

export const MetricGranularity = z.enum(['Hourly', 'Daily', 'Weekly', 'Monthly'])
export type MetricGranularity = z.infer<typeof MetricGranularity>

export const MetricQueryRequest = z.object({
  universeId: z.string(),
  metricType: z.string(),
  granularity: MetricGranularity.default('Daily'),
  breakdowns: z.array(z.string()).default([]),
  filters: z.record(z.string(), z.array(z.string())).optional(),
  startTime: z.string(), // ISO 8601
  endTime: z.string(), // ISO 8601
})
export type MetricQueryRequest = z.infer<typeof MetricQueryRequest>

export const MetricDataPoint = z.object({
  timestamps: z.array(z.string()),
  values: z.array(z.number()),
  breakdownValues: z.record(z.string(), z.string()).optional(),
})
export type MetricDataPoint = z.infer<typeof MetricDataPoint>

export const MetricQueryResult = z.object({
  universeId: z.string(),
  metricType: z.string(),
  granularity: MetricGranularity,
  dataPoints: z.array(MetricDataPoint),
  fetchedAt: z.string(),
  cached: z.boolean().default(false),
})
export type MetricQueryResult = z.infer<typeof MetricQueryResult>

/* ----------------- Benchmarks [EXPERIMENTAL] ----------------- */

export const BenchmarkPercentile = z.object({
  metricType: z.string(),
  currentValue: z.number(),
  p25: z.number(),
  p50: z.number(),
  p75: z.number(),
  p90: z.number(),
  status: z.enum(['lagging', 'average', 'leading']),
  genre: z.string().optional(),
})
export type BenchmarkPercentile = z.infer<typeof BenchmarkPercentile>

/* ----------------- RAQI Error Logs [EXPERIMENTAL] ----------------- */

export const RaqiErrorLog = z.object({
  id: z.string(),
  universeId: z.string(),
  placeVersion: z.number(),
  errorType: z.string(),
  message: z.string(),
  stackTrace: z.string().optional(),
  count: z.number(),
  firstSeen: z.string(),
  lastSeen: z.string(),
})
export type RaqiErrorLog = z.infer<typeof RaqiErrorLog>

/* ----------------- Anomaly Detection ----------------- */

export const MetricAnomaly = z.object({
  id: z.string(),
  universeId: z.string(),
  metricType: z.string(),
  segment: z.record(z.string(), z.string()).optional(),
  placeVersion: z.number().optional(),
  kind: z.enum(['regression', 'drop', 'spike', 'positive_win']),
  severity: z.enum(['critical', 'warn', 'info', 'positive']),
  changePercent: z.number(),
  currentValue: z.number(),
  baselineValue: z.number(),
  confidence: z.number(), // 0.0 - 1.0 (z-score derived confidence)
  sampleSize: z.number(),
  summary: string(),
  possibleCauses: z.array(z.string()).default([]),
  detectedAt: z.string(),
})
export type MetricAnomaly = z.infer<typeof MetricAnomaly>

function string() {
  return z.string()
}
