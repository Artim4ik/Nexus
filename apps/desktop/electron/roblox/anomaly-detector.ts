/**
 * Roblox Analytics Anomaly Detector.
 *
 * Detects:
 * - Time-series drops / spikes vs rolling baselines
 * - Release regressions by PlaceVersion (crash rate spikes, retention cliff)
 * - Segment disparities (high performing "good segments" vs underperforming ones)
 * - Benchmark lagging metrics
 *
 * Employs sample size gating and Z-score confidence scoring to reject noise.
 */
import type { MetricAnomaly, MetricQueryResult, BenchmarkPercentile, RaqiErrorLog } from '@nexus/shared'

export interface AnomalyDetectionOptions {
  zThreshold?: number // Default: 2.0 (approx. 95% confidence)
  minSampleSize?: number // Default: 30 sessions / users
  minDropPercent?: number // Default: 15%
}

export class AnomalyDetector {
  private zThreshold: number
  private minSampleSize: number
  private minDropPercent: number

  constructor(options: AnomalyDetectionOptions = {}) {
    this.zThreshold = options.zThreshold ?? 2.0
    this.minSampleSize = options.minSampleSize ?? 30
    this.minDropPercent = options.minDropPercent ?? 15
  }

  /**
   * Evaluates time-series data for sudden drops or spikes.
   */
  public analyzeTimeSeries(result: MetricQueryResult): MetricAnomaly[] {
    const anomalies: MetricAnomaly[] = []
    const isHigherBetter = !result.metricType.toLowerCase().includes('crash') &&
      !result.metricType.toLowerCase().includes('churn')

    for (const dp of result.dataPoints) {
      const values = dp.values
      if (values.length < 4) continue // Need at least 3 baseline points + 1 current

      const current = values[values.length - 1]
      if (current === undefined) continue
      const baselinePoints = values.slice(0, values.length - 1)
      const n = baselinePoints.length

      const mean = baselinePoints.reduce((acc, v) => acc + v, 0) / n
      const variance = baselinePoints.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / (n - 1 || 1)
      const stdDev = Math.sqrt(variance)

      // Guard against zero variance
      const effectiveStdDev = stdDev > 0.0001 ? stdDev : 0.05 * Math.abs(mean) || 0.01
      const zScore = (current - mean) / effectiveStdDev
      const absZ = Math.abs(zScore)
      const changePercent = mean !== 0 ? ((current - mean) / Math.abs(mean)) * 100 : 0

      // Approximate confidence from Z-score (logistic approximation of erf)
      const confidence = Math.min(0.999, Math.max(0.5, 1 / (1 + Math.exp(-0.8 * absZ))))

      // Is it a statistically significant deviation?
      if (absZ >= this.zThreshold && Math.abs(changePercent) >= this.minDropPercent) {
        const isPositive = (isHigherBetter && changePercent > 0) || (!isHigherBetter && changePercent < 0)

        const severity: 'critical' | 'warn' | 'positive' = isPositive
          ? 'positive'
          : Math.abs(changePercent) > 35 || absZ > 3.0
          ? 'critical'
          : 'warn'

        const kind = isPositive ? 'positive_win' : changePercent < 0 ? 'drop' : 'spike'

        const segmentStr = dp.breakdownValues
          ? Object.entries(dp.breakdownValues).map(([k, v]) => `${k}=${v}`).join(', ')
          : 'Overall'

        const direction = changePercent > 0 ? 'increased' : 'dropped'
        const summary = isPositive
          ? `Positive Win: ${result.metricType} ${direction} by ${Math.abs(changePercent).toFixed(1)}% (${current.toFixed(2)} vs baseline ${mean.toFixed(2)}) in ${segmentStr}`
          : `Defect: ${result.metricType} ${direction} by ${Math.abs(changePercent).toFixed(1)}% (${current.toFixed(2)} vs baseline ${mean.toFixed(2)}) in ${segmentStr}`

        const possibleCauses: string[] = []
        if (!isPositive) {
          if (dp.breakdownValues?.PlaceVersion) {
            possibleCauses.push(`New PlaceVersion deployment ${dp.breakdownValues.PlaceVersion}`)
          }
          if (dp.breakdownValues?.Platform) {
            possibleCauses.push(`Platform-specific regression on ${dp.breakdownValues.Platform}`)
          }
          if (result.metricType.includes('Retention')) {
            possibleCauses.push('Early onboarding tutorial friction or core loop balance change')
          }
          if (result.metricType.includes('Crash')) {
            possibleCauses.push('Client memory leak or script runtime unhandled exception')
          }
        }

        anomalies.push({
          id: `anomaly-${result.metricType}-${dp.breakdownValues ? Object.values(dp.breakdownValues).join('-') : 'all'}-${Date.now()}`,
          universeId: result.universeId,
          metricType: result.metricType,
          segment: dp.breakdownValues,
          placeVersion: dp.breakdownValues?.PlaceVersion ? parseInt(dp.breakdownValues.PlaceVersion, 10) : undefined,
          kind,
          severity,
          changePercent: Number(changePercent.toFixed(2)),
          currentValue: Number(current.toFixed(3)),
          baselineValue: Number(mean.toFixed(3)),
          confidence: Number(confidence.toFixed(3)),
          sampleSize: n,
          summary,
          possibleCauses,
          detectedAt: new Date().toISOString(),
        })
      }
    }

    return anomalies
  }

  /**
   * Analyzes PlaceVersion releases to detect release regressions.
   */
  public analyzeReleaseRegressions(
    universeId: string,
    placeVersionData: Array<{ placeVersion: number; crashRate: number; d1Retention?: number; sessions: number }>,
    errorLogs: RaqiErrorLog[] = [],
  ): MetricAnomaly[] {
    if (placeVersionData.length < 2) return []

    // Sort ascending by version
    const sorted = [...placeVersionData].sort((a, b) => a.placeVersion - b.placeVersion)
    const latest = sorted[sorted.length - 1]
    const previous = sorted[sorted.length - 2]
    if (!latest || !previous) return []

    const anomalies: MetricAnomaly[] = []

    // Crash Rate Check
    if (latest.crashRate > previous.crashRate * 1.5 && latest.sessions >= this.minSampleSize) {
      const changePercent = ((latest.crashRate - previous.crashRate) / (previous.crashRate || 0.01)) * 100
      const relatedErrors = errorLogs.filter((e) => e.placeVersion === latest.placeVersion)

      const possibleCauses = relatedErrors.map((e) => `RAQI Error [${e.errorType}]: ${e.message} (${e.count} hits)`)
      if (possibleCauses.length === 0) {
        possibleCauses.push(`Crash rate jumped from ${(previous.crashRate * 100).toFixed(1)}% to ${(latest.crashRate * 100).toFixed(1)}%`)
      }

      anomalies.push({
        id: `reg-crash-v${latest.placeVersion}`,
        universeId,
        metricType: 'ClientCrashRate15m',
        placeVersion: latest.placeVersion,
        kind: 'regression',
        severity: 'critical',
        changePercent: Number(changePercent.toFixed(2)),
        currentValue: Number(latest.crashRate.toFixed(4)),
        baselineValue: Number(previous.crashRate.toFixed(4)),
        confidence: 0.95,
        sampleSize: latest.sessions,
        summary: `Release Regression: PlaceVersion ${latest.placeVersion} crash rate increased by ${changePercent.toFixed(0)}% vs v${previous.placeVersion}`,
        possibleCauses,
        detectedAt: new Date().toISOString(),
      })
    }

    // D1 Retention Check
    if (latest.d1Retention !== undefined && previous.d1Retention !== undefined) {
      if (latest.d1Retention < previous.d1Retention * 0.8 && latest.sessions >= this.minSampleSize) {
        const dropPercent = ((latest.d1Retention - previous.d1Retention) / previous.d1Retention) * 100
        anomalies.push({
          id: `reg-retention-v${latest.placeVersion}`,
          universeId,
          metricType: 'ForwardD1Retention',
          placeVersion: latest.placeVersion,
          kind: 'drop',
          severity: 'critical',
          changePercent: Number(dropPercent.toFixed(2)),
          currentValue: Number(latest.d1Retention.toFixed(3)),
          baselineValue: Number(previous.d1Retention.toFixed(3)),
          confidence: 0.92,
          sampleSize: latest.sessions,
          summary: `Release Cliff: D1 Retention dropped by ${Math.abs(dropPercent).toFixed(1)}% in PlaceVersion ${latest.placeVersion}`,
          possibleCauses: ['Core gameplay balance or early drop-off blocker introduced in this release'],
          detectedAt: new Date().toISOString(),
        })
      }
    }

    return anomalies
  }

  /**
   * Cross-references metrics against category benchmarks.
   */
  public analyzeBenchmarks(universeId: string, benchmarks: BenchmarkPercentile[]): MetricAnomaly[] {
    const anomalies: MetricAnomaly[] = []

    for (const b of benchmarks) {
      if (b.status === 'lagging') {
        const gap = ((b.currentValue - b.p50) / (b.p50 || 1)) * 100
        anomalies.push({
          id: `bm-lag-${b.metricType}`,
          universeId,
          metricType: b.metricType,
          kind: 'drop',
          severity: 'warn',
          changePercent: Number(gap.toFixed(1)),
          currentValue: b.currentValue,
          baselineValue: b.p50,
          confidence: 0.88,
          sampleSize: 100,
          summary: `Benchmark Lag: ${b.metricType} is in bottom 25% percentile (${b.currentValue} vs median ${b.p50} in ${b.genre ?? 'genre'})`,
          possibleCauses: [`Monetization/funnel tuning lag behind genre standard`],
          detectedAt: new Date().toISOString(),
        })
      } else if (b.status === 'leading') {
        const lead = ((b.currentValue - b.p50) / (b.p50 || 1)) * 100
        anomalies.push({
          id: `bm-lead-${b.metricType}`,
          universeId,
          metricType: b.metricType,
          kind: 'positive_win',
          severity: 'positive',
          changePercent: Number(lead.toFixed(1)),
          currentValue: b.currentValue,
          baselineValue: b.p50,
          confidence: 0.92,
          sampleSize: 100,
          summary: `Benchmark Outperformer: ${b.metricType} is in top 25% percentile (${b.currentValue} vs median ${b.p50} in ${b.genre ?? 'genre'})`,
          possibleCauses: [`Strong core gameplay engagement`],
          detectedAt: new Date().toISOString(),
        })
      }
    }

    return anomalies
  }
}
