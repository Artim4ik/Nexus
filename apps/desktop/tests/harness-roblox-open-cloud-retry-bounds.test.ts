import { afterEach, describe, expect, it, vi } from 'vitest'
import { RobloxOpenCloudClient } from '../electron/roblox/open-cloud'
import type { RobloxOAuthManager } from '../electron/roblox/oauth'

const oauth = {
  getValidAccessToken: async () => null,
  getManualApiKey: () => 'test-api-key',
} as unknown as RobloxOAuthManager

const request = {
  universeId: '12345678',
  metricType: 'DailyActiveUsers',
  granularity: 'Daily' as const,
  breakdowns: [],
  startTime: '2026-10-25T00:00:00Z',
  endTime: '2026-10-26T00:00:00Z',
}

function completedOperation() {
  return new Response(JSON.stringify({
    name: 'operations/metrics/test',
    done: true,
    response: { dataPoints: [] },
  }), { status: 200, headers: { 'content-type': 'application/json' } })
}

afterEach(() => vi.unstubAllGlobals())

describe('Roblox Open Cloud bounded retries', () => {
  it('does not repeat a non-retryable HTTP 400 analytics request', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('invalid analytics query', { status: 400 }))
      .mockResolvedValueOnce(completedOperation())
    vi.stubGlobal('fetch', fetchMock)
    const client = new RobloxOpenCloudClient({ oauth, maxRetries: 1 })

    await expect(client.queryMetrics(request)).rejects.toThrow('Roblox API Error [400]')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('stops after the configured number of 429 retries, without nested catch retries', async () => {
    const limited = () => new Response('rate limited', {
      status: 429, headers: { 'Retry-After': '1' },
    })
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(limited())
      .mockResolvedValueOnce(limited())
      .mockResolvedValueOnce(completedOperation())
    vi.stubGlobal('fetch', fetchMock)
    const client = new RobloxOpenCloudClient({ oauth, maxRetries: 1 })

    await expect(client.queryMetrics(request)).rejects.toThrow(
      'Roblox Open Cloud rate limit exceeded (429) after 1 retries',
    )
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('still retries a transient HTTP 503 and returns the recovered operation', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('temporary outage', { status: 503 }))
      .mockResolvedValueOnce(completedOperation())
    vi.stubGlobal('fetch', fetchMock)
    const client = new RobloxOpenCloudClient({ oauth, maxRetries: 1 })

    await expect(client.queryMetrics(request)).resolves.toMatchObject({
      universeId: '12345678', metricType: 'DailyActiveUsers', dataPoints: [],
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
