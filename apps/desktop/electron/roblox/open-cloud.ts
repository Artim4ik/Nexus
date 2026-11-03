/**
 * Roblox Open Cloud Analytics Client.
 *
 * Implements:
 * - Analytics Query API [BETA] (Long-Running Operations polling, breakdowns, time-series)
 * - Rate limiter & request queue (30 req/min for queries, 3000/min for poll)
 * - 429 exponential backoff with Retry-After header parsing
 * - Benchmarks API [EXPERIMENTAL] (percentiles against other games)
 * - RAQI Error Logs [EXPERIMENTAL] (/universe-performance-raqi/v1/...)
 * - Dimension Values discovery
 * - Local caching
 */
import type { RobloxOAuthManager } from './oauth.js'
import type {
  BenchmarkPercentile,
  MetricDataPoint,
  MetricQueryRequest,
  MetricQueryResult,
  RaqiErrorLog,
} from '@nexus/shared'

export const OPEN_CLOUD_BASE = 'https://apis.roblox.com'

export interface OpenCloudClientOptions {
  oauth: RobloxOAuthManager
  maxRetries?: number
  pollIntervalMs?: number
  pollTimeoutMs?: number
}

interface QueuedRequest<T> {
  fn: () => Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
  isPoll: boolean
}

export class RobloxOpenCloudClient {
  private oauth: RobloxOAuthManager
  private maxRetries: number
  private pollIntervalMs: number
  private pollTimeoutMs: number

  // Rate Limiting (Token Bucket)
  // Queries: 30 req/min => 1 request every 2000ms
  // Polls: 3000 req/min => up to 50 req/sec
  private queryTokens = 30
  private lastQueryRefill = Date.now()
  private requestQueue: QueuedRequest<unknown>[] = []
  private processingQueue = false

  // In-memory cache for fast read by AI agents & UI
  private cache = new Map<string, { result: unknown; timestamp: number }>()
  private cacheTtlMs = 5 * 60 * 1000 // 5 minutes

  constructor(options: OpenCloudClientOptions) {
    this.oauth = options.oauth
    this.maxRetries = options.maxRetries ?? 3
    this.pollIntervalMs = options.pollIntervalMs ?? 1500
    this.pollTimeoutMs = options.pollTimeoutMs ?? 60_000
  }

  /**
   * Builds authorization headers: OAuth Bearer or x-api-key fallback.
   */
  private async getAuthHeaders(): Promise<Record<string, string>> {
    const oauthToken = await this.oauth.getValidAccessToken()
    if (oauthToken) {
      return {
        Authorization: `Bearer ${oauthToken}`,
        'Content-Type': 'application/json',
      }
    }

    const apiKey = this.oauth.getManualApiKey()
    if (apiKey) {
      return {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
      }
    }

    throw new Error('Not authenticated with Roblox: please log in with OAuth or enter an Open Cloud API key.')
  }

  /**
   * Refills the token bucket for rate limiting.
   */
  private refillTokens(): void {
    const now = Date.now()
    const elapsedSec = (now - this.lastQueryRefill) / 1000
    this.lastQueryRefill = now
    // 30 tokens per 60 seconds = 0.5 tokens per second
    this.queryTokens = Math.min(30, this.queryTokens + elapsedSec * 0.5)
  }

  /**
   * Enqueues an API call to strictly enforce 30 req/min query limits.
   */
  private enqueue<T>(fn: () => Promise<T>, isPoll = false): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.requestQueue.push({ fn: fn as () => Promise<unknown>, resolve: resolve as (v: unknown) => void, reject, isPoll })
      void this.processQueue()
    })
  }

  private async processQueue(): Promise<void> {
    if (this.processingQueue) return
    this.processingQueue = true

    while (this.requestQueue.length > 0) {
      const item = this.requestQueue[0]
      if (!item) {
        this.requestQueue.shift()
        continue
      }
      this.refillTokens()

      if (!item.isPoll && this.queryTokens < 1) {
        // Wait until we have at least 1 token (up to 2 seconds)
        const waitMs = Math.ceil((1 - this.queryTokens) * 2000)
        await new Promise((r) => setTimeout(r, Math.max(500, waitMs)))
        continue
      }

      if (!item.isPoll) {
        this.queryTokens -= 1
      }
      this.requestQueue.shift()

      try {
        const res = await item.fn()
        item.resolve(res)
      } catch (err) {
        item.reject(err)
      }
    }

    this.processingQueue = false
  }

  /**
   * Executes an HTTP request with exponential backoff on 429 and network errors.
   */
  private async fetchWithRetry<T>(
    url: string,
    init: RequestInit,
    attempt = 0,
  ): Promise<T> {
    let res: Response
    try {
      res = await fetch(url, init)
    } catch (error) {
      // Only network failures and transient server responses are eligible
      // for exponential retry. HTTP client errors must fail immediately.
      if (attempt >= this.maxRetries) throw error
      await new Promise((r) => setTimeout(r, 1000 * Math.pow(2, attempt)))
      return this.fetchWithRetry<T>(url, init, attempt + 1)
    }

    if (res.status === 429) {
      // Do not catch a nested retry's terminal 429 and retry it a second
      // time: that previously exceeded maxRetries exponentially.
      if (attempt >= this.maxRetries) {
        throw new Error(`Roblox Open Cloud rate limit exceeded (429) after ${attempt} retries`)
      }
      const retryAfterHeader = res.headers.get('Retry-After')
      let delayMs = retryAfterHeader ? parseInt(retryAfterHeader, 10) * 1000 : 1500 * Math.pow(2, attempt)
      if (isNaN(delayMs) || delayMs <= 0) delayMs = 2000
      delayMs += Math.floor(Math.random() * 500)
      await new Promise((r) => setTimeout(r, delayMs))
      return this.fetchWithRetry<T>(url, init, attempt + 1)
    }

    if (!res.ok) {
      const errorText = await res.text()
      if (res.status >= 500 && attempt < this.maxRetries) {
        await new Promise((r) => setTimeout(r, 1000 * Math.pow(2, attempt)))
        return this.fetchWithRetry<T>(url, init, attempt + 1)
      }
      throw new Error(`Roblox API Error [${res.status}]: ${errorText}`)
    }

    return (await res.json()) as T
  }

  /**
   * Queries metrics from Open Cloud Analytics Query API [BETA].
   * Handles POST -> Operation ID -> polling GET until done.
   */
  public async queryMetrics(req: MetricQueryRequest, forceFresh = false): Promise<MetricQueryResult> {
    const cacheKey = `metrics:${req.universeId}:${req.metricType}:${req.granularity}:${JSON.stringify(req.breakdowns)}:${JSON.stringify(req.filters)}:${req.startTime}:${req.endTime}`
    if (!forceFresh) {
      const cached = this.cache.get(cacheKey)
      if (cached && Date.now() - cached.timestamp < this.cacheTtlMs) {
        return { ...(cached.result as MetricQueryResult), cached: true }
      }
    }

    const headers = await this.getAuthHeaders()
    const url = `${OPEN_CLOUD_BASE}/analytics-query-api/v1/universes/${encodeURIComponent(req.universeId)}/metrics`

    // Initial POST initiates the query operation
    const op = await this.enqueue(() =>
      this.fetchWithRetry<{
        name: string
        done: boolean
        response?: {
          dataPoints?: Array<{
            timestamps: string[]
            values: number[]
            breakdownValues?: Record<string, string>
          }>
        }
      }>(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          metricType: req.metricType,
          granularity: req.granularity,
          breakdowns: req.breakdowns,
          filters: req.filters,
          startTime: req.startTime,
          endTime: req.endTime,
        }),
      }),
    )

    let operationResult = op
    if (!operationResult.done) {
      operationResult = await this.pollOperation(operationResult.name, headers)
    }

    const rawDataPoints = operationResult.response?.dataPoints ?? []
    const dataPoints: MetricDataPoint[] = rawDataPoints.map((dp) => ({
      timestamps: dp.timestamps ?? [],
      values: dp.values ?? [],
      breakdownValues: dp.breakdownValues,
    }))

    const result: MetricQueryResult = {
      universeId: req.universeId,
      metricType: req.metricType,
      granularity: req.granularity,
      dataPoints,
      fetchedAt: new Date().toISOString(),
      cached: false,
    }

    this.cache.set(cacheKey, { result, timestamp: Date.now() })
    return result
  }

  /**
   * Polls a long-running operation until complete or timeout.
   */
  private async pollOperation(
    opName: string,
    headers: Record<string, string>,
  ): Promise<{
    name: string
    done: boolean
    response?: {
      dataPoints?: Array<{
        timestamps: string[]
        values: number[]
        breakdownValues?: Record<string, string>
      }>
    }
  }> {
    const start = Date.now()
    const opUrl = `${OPEN_CLOUD_BASE}/analytics-query-api/v1/${opName}`

    while (Date.now() - start < this.pollTimeoutMs) {
      await new Promise((r) => setTimeout(r, this.pollIntervalMs))

      const res = await this.enqueue(() =>
        this.fetchWithRetry<{
          name: string
          done: boolean
          response?: {
            dataPoints?: Array<{
              timestamps: string[]
              values: number[]
              breakdownValues?: Record<string, string>
            }>
          }
        }>(opUrl, { method: 'GET', headers }),
        true, // isPoll
      )

      if (res.done) {
        return res
      }
    }

    throw new Error(`Roblox analytics operation ${opName} timed out after ${this.pollTimeoutMs}ms`)
  }

  /**
   * Fetches Dimension Values for a metric.
   */
  public async getDimensionValues(
    universeId: string,
    metricType: string,
    dimension: string,
  ): Promise<string[]> {
    const headers = await this.getAuthHeaders()
    const url = `${OPEN_CLOUD_BASE}/analytics-query-api/v1/universes/${encodeURIComponent(universeId)}/metrics/${encodeURIComponent(metricType)}/dimension-values?dimension=${encodeURIComponent(dimension)}`

    const res = await this.enqueue(() =>
      this.fetchWithRetry<{ values?: string[] }>(url, { method: 'GET', headers }),
    )
    return res.values ?? []
  }

  /**
   * Compares experience metrics against Category Benchmarks [EXPERIMENTAL].
   */
  public async getBenchmarks(universeId: string, metrics: string[]): Promise<BenchmarkPercentile[]> {
    const cacheKey = `benchmarks:${universeId}:${metrics.join(',')}`
    const cached = this.cache.get(cacheKey)
    if (cached && Date.now() - cached.timestamp < this.cacheTtlMs) {
      return cached.result as BenchmarkPercentile[]
    }

    const headers = await this.getAuthHeaders()
    const url = `${OPEN_CLOUD_BASE}/analytics-benchmark/v1/universes/${encodeURIComponent(universeId)}/benchmarks`

    const res = await this.enqueue(() =>
      this.fetchWithRetry<{
        benchmarks?: Array<{
          metricType: string
          currentValue: number
          p25: number
          p50: number
          p75: number
          p90: number
          genre?: string
        }>
      }>(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ metricTypes: metrics }),
      }),
    )

    const raw = res.benchmarks ?? []
    const results: BenchmarkPercentile[] = raw.map((b) => {
      let status: 'lagging' | 'average' | 'leading' = 'average'
      if (b.currentValue < b.p25) status = 'lagging'
      else if (b.currentValue >= b.p75) status = 'leading'

      return {
        metricType: b.metricType,
        currentValue: b.currentValue,
        p25: b.p25,
        p50: b.p50,
        p75: b.p75,
        p90: b.p90,
        status,
        genre: b.genre,
      }
    })

    this.cache.set(cacheKey, { result: results, timestamp: Date.now() })
    return results
  }

  /**
   * Fetches RAQI Performance Error Logs [EXPERIMENTAL].
   */
  public async getErrorLogs(universeId: string, placeVersion?: number): Promise<RaqiErrorLog[]> {
    const headers = await this.getAuthHeaders()
    let url = `${OPEN_CLOUD_BASE}/universe-performance-raqi/v1/events/logging/universe/${encodeURIComponent(universeId)}/log-details`
    if (placeVersion !== undefined) {
      url += `?placeVersion=${placeVersion}`
    }

    const res = await this.enqueue(() =>
      this.fetchWithRetry<{
        logs?: Array<{
          id: string
          placeVersion: number
          errorType: string
          message: string
          stackTrace?: string
          count: number
          firstSeen: string
          lastSeen: string
        }>
      }>(url, { method: 'GET', headers }),
    )

    return (res.logs ?? []).map((l) => ({
      id: l.id,
      universeId,
      placeVersion: l.placeVersion,
      errorType: l.errorType,
      message: l.message,
      stackTrace: l.stackTrace,
      count: l.count,
      firstSeen: l.firstSeen,
      lastSeen: l.lastSeen,
    }))
  }

  /** Clears memory cache. */
  public clearCache(): void {
    this.cache.clear()
  }
}
