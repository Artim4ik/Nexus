/**
 * Host Hub Wizard: run an embedded Fastify + PostgreSQL Hub on this machine
 * so two developers can collaborate over Tailscale or LAN without external Docker setup.
 */
import { networkInterfaces } from 'node:os'
import { execSync } from 'node:child_process'
import type { HubHarness } from '../../../hub/tests/embedded-harness.js'

export interface HostHubAddresses {
  tailscaleIp: string | null
  lanIp: string
  allIps: string[]
}

export interface HostHubStatus {
  running: boolean
  restUrl?: string
  collabUrl?: string
  tailscaleIp?: string | null
  lanIp?: string
  error?: string
}

let activeHarness: HubHarness | null = null
let currentStatus: HostHubStatus = { running: false }

/**
 * Detect available IPv4 network addresses, prioritizing Tailscale CGNAT addresses (100.64.0.0/10)
 * and local network interfaces (192.168.x.x, 10.x.x.x, 172.16-31.x.x).
 */
export function detectHostAddresses(): HostHubAddresses {
  const ifaces = networkInterfaces()
  const allIps: string[] = []
  let tailscaleIp: string | null = null
  let lanIp = '127.0.0.1'

  // 1. Try detecting Tailscale via CLI if installed
  try {
    const tsOut = execSync('tailscale ip -4', { timeout: 1500, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (/^100\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(tsOut)) {
      tailscaleIp = tsOut
    }
  } catch {
    /* Tailscale CLI not in PATH or not running */
  }

  // 2. Scan OS network interfaces
  for (const [name, netList] of Object.entries(ifaces)) {
    if (!netList) continue
    for (const net of netList) {
      if (net.family === 'IPv4' && !net.internal) {
        allIps.push(net.address)
        const isTs =
          name.toLowerCase().includes('tailscale') ||
          (net.address.startsWith('100.') &&
            (() => {
              const octet = parseInt(net.address.split('.')[1] ?? '0', 10)
              return octet >= 64 && octet <= 127
            })())
        if (isTs && !tailscaleIp) {
          tailscaleIp = net.address
        } else if (lanIp === '127.0.0.1' && (net.address.startsWith('192.168.') || net.address.startsWith('10.') || net.address.startsWith('172.'))) {
          lanIp = net.address
        }
      }
    }
  }

  return { tailscaleIp, lanIp, allIps }
}

/**
 * Start the self-contained Hub (embedded PostgreSQL + Fastify REST + Hocuspocus Collab) on this PC.
 */
export async function startHostHub(opts: { port?: number } = {}): Promise<HostHubStatus> {
  if (activeHarness) {
    return currentStatus
  }

  const addrs = detectHostAddresses()
  try {
    const { startHubHarness } = (await import('../../../hub/tests/embedded-harness.js')) as {
      startHubHarness: () => Promise<HubHarness>
    }
    activeHarness = await startHubHarness()

    // Replace loopback host with best reachable IP (Tailscale preferred for remote friend, then LAN)
    const primaryIp = addrs.tailscaleIp ?? (addrs.lanIp !== '127.0.0.1' ? addrs.lanIp : '127.0.0.1')
    const restUrl = activeHarness.restUrl.replace('127.0.0.1', primaryIp)
    const collabUrl = activeHarness.collabUrl.replace('127.0.0.1', primaryIp)

    currentStatus = {
      running: true,
      restUrl,
      collabUrl,
      tailscaleIp: addrs.tailscaleIp,
      lanIp: addrs.lanIp,
    }
    return currentStatus
  } catch (e) {
    const error = String((e as Error).message ?? e)
    currentStatus = { running: false, error }
    return currentStatus
  }
}

/**
 * Cleanly shut down the embedded Hub and PostgreSQL instance.
 */
export async function stopHostHub(): Promise<{ ok: boolean }> {
  if (activeHarness) {
    try {
      await activeHarness.stop()
    } finally {
      activeHarness = null
      currentStatus = { running: false }
    }
  }
  return { ok: true }
}

export function getHostHubStatus(): HostHubStatus {
  return currentStatus
}

/**
 * Test connectivity and measure round-trip latency to a target Hub URL.
 */
export async function checkHubConnectivity(url: string): Promise<{ ok: boolean; latencyMs: number; status?: number; error?: string }> {
  const target = `${url.replace(/\/+$/, '')}/health`
  const start = Date.now()
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 4000)
    const res = await fetch(target, { signal: controller.signal })
    clearTimeout(timer)
    const latencyMs = Date.now() - start
    if (res.ok) {
      return { ok: true, latencyMs, status: res.status }
    }
    return { ok: false, latencyMs, status: res.status, error: `HTTP ${res.status} ${res.statusText}` }
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - start, error: String((e as Error).message ?? e) }
  }
}
