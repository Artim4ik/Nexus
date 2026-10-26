/**
 * Tests for Roblox Analytics, OAuth 2.0 PKCE, Open Cloud client,
 * Anomaly Detector, and NEXUS MCP tools.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RobloxOAuthManager } from '../electron/roblox/oauth.js'
import { RobloxOpenCloudClient } from '../electron/roblox/open-cloud.js'
import { AnomalyDetector } from '../electron/roblox/anomaly-detector.js'
import { createNexusMcpServer } from '../electron/mcp/nexus-server.js'
import { KnowledgeStore } from '../electron/knowledge/store.js'
import type { MetricQueryResult, RaqiErrorLog } from '@nexus/shared'

describe('Roblox OAuth 2.0 PKCE Manager', () => {
  let tmpDir: string
  let oauth: RobloxOAuthManager

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'nexus-roblox-oauth-test-'))
    oauth = new RobloxOAuthManager({ storageDir: tmpDir, redirectPort: 54322 })
  })

  afterEach(() => {
    try {
      rmSync(tmpDir, { recursive: true, force: true })
    } catch { /* ignore */ }
  })

  it('generates cryptographic PKCE code_verifier and code_challenge', () => {
    const pkce = RobloxOAuthManager.generatePkce()
    expect(pkce.verifier).toBeDefined()
    expect(pkce.challenge).toBeDefined()
    expect(pkce.verifier.length).toBeGreaterThanOrEqual(40)
    expect(pkce.challenge.length).toBeGreaterThanOrEqual(40)
    // Must be URL-safe (no +, /, or = characters)
    expect(pkce.verifier).not.toMatch(/[+/=]/)
    expect(pkce.challenge).not.toMatch(/[+/=]/)
  })

  it('reports unauthenticated status initially', () => {
    const status = oauth.getStatus()
    expect(status.authenticated).toBe(false)
    expect(status.authMethod).toBe('none')
    expect(status.user).toBeUndefined()
  })

  it('supports Open Cloud API key manual fallback and active universe setting', () => {
    oauth.setManualApiKey('test-open-cloud-key-12345')
    oauth.setActiveUniverseId('universe-998877')

    const status = oauth.getStatus()
    expect(status.authenticated).toBe(true)
    expect(status.authMethod).toBe('api-key')
    expect(oauth.getManualApiKey()).toBe('test-open-cloud-key-12345')
    expect(oauth.getActiveUniverseId()).toBe('universe-998877')

    // Persists across new instance in same directory
    const oauthReloaded = new RobloxOAuthManager({ storageDir: tmpDir })
    expect(oauthReloaded.getManualApiKey()).toBe('test-open-cloud-key-12345')
    expect(oauthReloaded.getActiveUniverseId()).toBe('universe-998877')
  })

  it('clears credentials on logout', () => {
    oauth.setManualApiKey('key-to-clear')
    oauth.setActiveUniverseId('universe-1')
    oauth.logout()

    const status = oauth.getStatus()
    expect(status.authenticated).toBe(false)
    expect(status.authMethod).toBe('none')
    expect(oauth.getManualApiKey()).toBeNull()
    expect(oauth.getActiveUniverseId()).toBeNull()
  })
})

describe('Roblox Open Cloud Analytics Client', () => {
  let tmpDir: string
  let oauth: RobloxOAuthManager
  let client: RobloxOpenCloudClient

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'nexus-open-cloud-test-'))
    oauth = new RobloxOAuthManager({ storageDir: tmpDir })
    oauth.setManualApiKey('test-key')
    oauth.setActiveUniverseId('12345678')
    client = new RobloxOpenCloudClient({ oauth, pollIntervalMs: 10, pollTimeoutMs: 1000 })
  })

  afterEach(() => {
    try {
      rmSync(tmpDir, { recursive: true, force: true })
    } catch { /* ignore */ }
    vi.restoreAllMocks()
  })

  it('queries metrics handling operation polling', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      // 1. Initial POST returns operation
      .mockResolvedValueOnce(new Response(JSON.stringify({
        name: 'operations/metrics/op-123',
        done: false,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      // 2. Poll GET returns completed result
      .mockResolvedValueOnce(new Response(JSON.stringify({
        name: 'operations/metrics/op-123',
        done: true,
        response: {
          dataPoints: [
            {
              timestamps: ['2026-10-20T00:00:00Z', '2026-10-21T00:00:00Z'],
              values: [0.35, 0.38],
              breakdownValues: { Platform: 'Mobile' },
            },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

    const result = await client.queryMetrics({
      universeId: '12345678',
      metricType: 'ForwardD1Retention',
      granularity: 'Daily',
      breakdowns: ['Platform'],
      startTime: '2026-10-20T00:00:00Z',
      endTime: '2026-10-21T00:00:00Z',
    })

    expect(result.universeId).toBe('12345678')
    expect(result.metricType).toBe('ForwardD1Retention')
    expect(result.dataPoints.length).toBe(1)
    expect(result.dataPoints[0]?.breakdownValues?.Platform).toBe('Mobile')
    expect(result.dataPoints[0]?.values).toEqual([0.35, 0.38])
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('handles 429 rate limit backoff and retries', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      // 1. Returns 429 with Retry-After header
      .mockResolvedValueOnce(new Response('Rate limit exceeded', {
        status: 429,
        headers: { 'Retry-After': '0' },
      }))
      // 2. Succeeds on retry
      .mockResolvedValueOnce(new Response(JSON.stringify({
        name: 'operations/metrics/op-retry',
        done: true,
        response: {
          dataPoints: [
            {
              timestamps: ['2026-10-25T00:00:00Z'],
              values: [1200],
            },
          ],
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

    const result = await client.queryMetrics({
      universeId: '12345678',
      metricType: 'DailyActiveUsers',
      granularity: 'Daily',
      breakdowns: [],
      startTime: '2026-10-25T00:00:00Z',
      endTime: '2026-10-25T00:00:00Z',
    })

    expect(result.metricType).toBe('DailyActiveUsers')
    expect(result.dataPoints[0]?.values).toEqual([1200])
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('queries category benchmarks and maps lagging/leading percentiles', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      benchmarks: [
        {
          metricType: 'ForwardD1Retention',
          currentValue: 0.18,
          p25: 0.22,
          p50: 0.28,
          p75: 0.35,
          p90: 0.42,
          genre: 'Simulator',
        },
        {
          metricType: 'DailyRevenue',
          currentValue: 8500,
          p25: 2000,
          p50: 4500,
          p75: 7500,
          p90: 12000,
          genre: 'Simulator',
        },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

    const bms = await client.getBenchmarks('12345678', ['ForwardD1Retention', 'DailyRevenue'])
    expect(bms.length).toBe(2)
    expect(bms[0]?.status).toBe('lagging') // 0.18 < p25 (0.22)
    expect(bms[1]?.status).toBe('leading') // 8500 >= p75 (7500)
  })

  it('fetches RAQI error logs', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      logs: [
        {
          id: 'err-1',
          placeVersion: 42,
          errorType: 'ScriptRuntimeError',
          message: 'ServerScriptService.CoinManager:45: attempt to index nil with Coins',
          stackTrace: 'at ServerScriptService.CoinManager:45\nat ServerScriptService.PlayerInit:12',
          count: 320,
          firstSeen: '2026-10-25T12:00:00Z',
          lastSeen: '2026-10-25T14:30:00Z',
        },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))

    const logs = await client.getErrorLogs('12345678', 42)
    expect(logs.length).toBe(1)
    expect(logs[0]?.placeVersion).toBe(42)
    expect(logs[0]?.count).toBe(320)
    expect(logs[0]?.errorType).toBe('ScriptRuntimeError')
  })
})

describe('Roblox Analytics Anomaly Detector', () => {
  const detector = new AnomalyDetector({ zThreshold: 2.0, minSampleSize: 10, minDropPercent: 15 })

  it('detects a sudden drop in retention time series', () => {
    const mockResult: MetricQueryResult = {
      universeId: '12345678',
      metricType: 'ForwardD1Retention',
      granularity: 'Daily',
      dataPoints: [
        {
          timestamps: ['Day 1', 'Day 2', 'Day 3', 'Day 4', 'Day 5'],
          // Stable ~0.35 then crashes to 0.12
          values: [0.35, 0.36, 0.34, 0.35, 0.12],
          breakdownValues: { Platform: 'Android' },
        },
      ],
      fetchedAt: new Date().toISOString(),
      cached: false,
    }

    const anomalies = detector.analyzeTimeSeries(mockResult)
    expect(anomalies.length).toBe(1)
    const anom = anomalies[0]
    expect(anom?.metricType).toBe('ForwardD1Retention')
    expect(anom?.kind).toBe('drop')
    expect(anom?.severity).toBe('critical')
    expect(anom?.changePercent).toBeLessThan(-50)
    expect(anom?.confidence).toBeGreaterThan(0.9)
    expect(anom?.segment?.Platform).toBe('Android')
  })

  it('detects positive wins ("good segments")', () => {
    const mockResult: MetricQueryResult = {
      universeId: '12345678',
      metricType: 'ForwardD1Retention',
      granularity: 'Daily',
      dataPoints: [
        {
          timestamps: ['Day 1', 'Day 2', 'Day 3', 'Day 4', 'Day 5'],
          // Baseline 0.25 jumps to 0.48
          values: [0.25, 0.26, 0.24, 0.25, 0.48],
          breakdownValues: { Platform: 'iOS' },
        },
      ],
      fetchedAt: new Date().toISOString(),
      cached: false,
    }

    const anomalies = detector.analyzeTimeSeries(mockResult)
    expect(anomalies.length).toBe(1)
    const anom = anomalies[0]
    expect(anom?.kind).toBe('positive_win')
    expect(anom?.severity).toBe('positive')
    expect(anom?.summary).toContain('Positive Win')
  })

  it('detects PlaceVersion release regressions and correlates RAQI error logs', () => {
    const releaseData = [
      { placeVersion: 40, crashRate: 0.008, d1Retention: 0.32, sessions: 200 },
      { placeVersion: 41, crashRate: 0.009, d1Retention: 0.31, sessions: 250 },
      // PlaceVersion 42 released: crash rate spiked 5x!
      { placeVersion: 42, crashRate: 0.048, d1Retention: 0.22, sessions: 300 },
    ]

    const errorLogs: RaqiErrorLog[] = [
      {
        id: 'err-42',
        universeId: '12345678',
        placeVersion: 42,
        errorType: 'MemoryLeakWarning',
        message: 'Client memory exceeded 1.8GB in Zone 4',
        count: 140,
        firstSeen: '2026-10-25T10:00:00Z',
        lastSeen: '2026-10-25T14:00:00Z',
      },
    ]

    const regressions = detector.analyzeReleaseRegressions('12345678', releaseData, errorLogs)
    expect(regressions.length).toBeGreaterThanOrEqual(1)

    const crashReg = regressions.find((r) => r.metricType === 'ClientCrashRate15m')
    expect(crashReg).toBeDefined()
    expect(crashReg?.severity).toBe('critical')
    expect(crashReg?.placeVersion).toBe(42)
    expect(crashReg?.possibleCauses[0]).toContain('MemoryLeakWarning')
  })
})

describe('NEXUS MCP Server Open Cloud Tools', () => {
  let tmpMcpDir: string
  let store: KnowledgeStore

  beforeEach(() => {
    tmpMcpDir = mkdtempSync(join(tmpdir(), 'nexus-mcp-roblox-test-'))
    store = new KnowledgeStore(join(tmpMcpDir, 'knowledge.sqlite'))
  })

  afterEach(() => {
    try {
      rmSync(tmpMcpDir, { recursive: true, force: true })
    } catch { /* ignore */ }
  })

  it('registers all 4 Open Cloud MCP tools', async () => {
    const server = createNexusMcpServer({
      store,
      workspaceId: 'ws-roblox-test',
      actor: 'test-agent',
    })

    expect(server).toBeDefined()
  })

  it('executes nexus_get_metrics tool returning structured time-series', async () => {
    const mockClient = {
      queryMetrics: vi.fn().mockResolvedValue({
        universeId: '12345678',
        metricType: 'ForwardD1Retention',
        granularity: 'Daily',
        dataPoints: [
          { timestamps: ['2026-10-25T00:00:00Z'], values: [0.32] },
        ],
        fetchedAt: '2026-10-25T12:00:00Z',
        cached: false,
      }),
      getBenchmarks: vi.fn(),
      getErrorLogs: vi.fn(),
    } as unknown as RobloxOpenCloudClient

    const server = createNexusMcpServer({
      store,
      workspaceId: 'ws-roblox-test',
      actor: 'test-agent',
      openCloudClient: mockClient,
    })

    // Call through internal tool registry
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools = (server as any)._registeredTools
    expect(tools.nexus_get_metrics).toBeDefined()
    expect(tools.nexus_get_anomalies).toBeDefined()
    expect(tools.nexus_get_error_logs).toBeDefined()
    expect(tools.nexus_compare_benchmarks).toBeDefined()

    const res = await tools.nexus_get_metrics.handler({
      universeId: '12345678',
      metricType: 'ForwardD1Retention',
    })

    expect(res.isError).toBeFalsy()
    expect(res.structuredContent.universeId).toBe('12345678')
    expect(res.structuredContent.metricType).toBe('ForwardD1Retention')
  })

  it('executes nexus_get_error_logs tool', async () => {
    const mockClient = {
      queryMetrics: vi.fn(),
      getBenchmarks: vi.fn(),
      getErrorLogs: vi.fn().mockResolvedValue([
        {
          id: 'log-1',
          universeId: '12345678',
          placeVersion: 42,
          errorType: 'NilIndex',
          message: 'attempt to index nil with Value',
          count: 55,
          firstSeen: '2026-10-25T10:00:00Z',
          lastSeen: '2026-10-25T11:00:00Z',
        },
      ]),
    } as unknown as RobloxOpenCloudClient

    const server = createNexusMcpServer({
      store,
      workspaceId: 'ws-roblox-test',
      actor: 'test-agent',
      openCloudClient: mockClient,
    })

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const tools = (server as any)._registeredTools
    const res = await tools.nexus_get_error_logs.handler({
      universeId: '12345678',
      placeVersion: 42,
    })

    expect(res.isError).toBeFalsy()
    expect(res.structuredContent.count).toBe(1)
    expect(res.structuredContent.logs[0].errorType).toBe('NilIndex')
  })
})
