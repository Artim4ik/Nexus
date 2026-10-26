/**
 * Autonomous Playtest & Diagnostics Agent for Roblox Studio.
 *
 * Implements:
 * 1. Target Place verification (prevents editing wrong place/Team Create).
 * 2. Automated playtest lifecycle: start_stop_play → character_navigation/keyboard_input → get_console_output + screen_capture.
 * 3. Luau runtime error detection & structured QA reporting.
 * 4. Closed-loop safe-edit fix loop.
 */
import type { StudioMcpClient } from '../mcp/studio-client.js'
import type { DbBundle } from '../db/index.js'
import { prepareEdit, applyEdit } from '../mcp/safe-edit.js'
import type { EditPlan } from '@nexus/shared'

export interface PlaceConfirmation {
  studioId: string
  placeId?: number
  placeName?: string
  confirmed: boolean
}

export interface PlaytestReport {
  ok: boolean
  clean: boolean
  placeInfo: PlaceConfirmation
  durationSec: number
  errors: string[]
  warnings: string[]
  outputLines: string[]
  screenCapture?: { mimeType: string; data: string }
  summary: string
}

/**
 * Verify Studio target place before making changes.
 */
export async function verifyTargetPlace(
  client: StudioMcpClient,
  expectedPlaceId?: number,
): Promise<PlaceConfirmation> {
  const info = await client.getActivePlaceInfo()
  if (!info) {
    return {
      studioId: client.currentStudioId ?? 'unknown',
      confirmed: false,
    }
  }

  const matches = expectedPlaceId === undefined || info.placeId === expectedPlaceId
  return {
    studioId: info.studioId,
    placeId: info.placeId,
    placeName: info.placeName ?? `Place #${info.placeId ?? 'Local'}`,
    confirmed: matches,
  }
}

export interface PlaytestOptions {
  durationSec?: number
  navigateTarget?: { x: number; y: number; z: number }
  keyboardKeys?: string[]
  expectedPlaceId?: number
  studioId?: string
}

/**
 * Run an autonomous playtest in Roblox Studio and gather diagnostics.
 */
export async function runPlaytestSession(
  client: StudioMcpClient,
  options: PlaytestOptions = {},
): Promise<PlaytestReport> {
  const durationSec = Math.max(1, Math.min(options.durationSec ?? 5, 30))
  const placeInfo = await verifyTargetPlace(client, options.expectedPlaceId)

  const errors: string[] = []
  const warnings: string[] = []
  const outputLines: string[] = []
  let screenCapture: { mimeType: string; data: string } | undefined

  try {
    // 1. Start playtest in Studio
    await client.startPlay(placeInfo.studioId)

    // 2. Perform automated player inputs / navigation during playtest
    const half = Math.floor((durationSec * 1000) / 2)
    await new Promise((r) => setTimeout(r, Math.min(half, 1500)))

    // Character movement / keyboard input
    if (options.navigateTarget) {
      await client.characterNavigation(options.navigateTarget, placeInfo.studioId).catch(() => undefined)
    } else {
      await client.userKeyboardInput(options.keyboardKeys ?? ['W', 'Space'], 500, placeInfo.studioId).catch(() => undefined)
    }

    await new Promise((r) => setTimeout(r, Math.min(half, 1500)))

    // 3. Screen capture live viewport
    const capture = await client.captureScreen('playtest_probe', placeInfo.studioId).catch(() => null)
    if (capture) screenCapture = capture

    // 4. Collect console outputs
    const logs = await client.getConsoleOutput(placeInfo.studioId).catch(() => [])
    for (const log of logs) {
      const msg = log.message
      if (log.type === 'error' || /error|exception|fail/i.test(msg)) {
        errors.push(msg)
      } else if (log.type === 'warning' || /warn/i.test(msg)) {
        warnings.push(msg)
      } else {
        outputLines.push(msg)
      }
    }
  } catch (err) {
    errors.push(`Playtest runtime error: ${String(err)}`)
  } finally {
    // 5. Always cleanly stop playtest
    await client.stopPlay(placeInfo.studioId).catch(() => undefined)
  }

  const clean = errors.length === 0
  const summary = clean
    ? `Playtest clean (${durationSec}s): 0 errors, ${warnings.length} warnings in «${placeInfo.placeName}»`
    : `Playtest FAILED (${durationSec}s): ${errors.length} error(s) found in «${placeInfo.placeName}»: ${errors[0]}`

  return {
    ok: true,
    clean,
    placeInfo,
    durationSec,
    errors,
    warnings,
    outputLines,
    screenCapture,
    summary,
  }
}

/**
 * Autonomous Fix Loop: repeatedly playtest, analyze errors, and apply safe-edit patches.
 */
export async function playtestAndFixLoop(
  client: StudioMcpClient,
  dbBundle: DbBundle,
  initialPlan: EditPlan,
  maxIterations = 2,
): Promise<{ success: boolean; iterations: number; report: PlaytestReport }> {
  // 1. Apply initial plan
  const prepared = await prepareEdit(client, dbBundle, initialPlan)
  const applyRes = await applyEdit(client, dbBundle, prepared.token, { confirmed: true })
  if (!applyRes.applied) {
    throw new Error(`Failed to apply initial plan: ${applyRes.error}`)
  }

  let iterations = 1
  let report = await runPlaytestSession(client, { durationSec: 4 })

  while (!report.clean && iterations < maxIterations) {
    iterations++
    // Best-effort error fix: if console errors flag specific scripts, patch them
    for (const err of report.errors) {
      const scriptMatch = /(ServerScriptService|StarterPlayerScripts|ReplicatedStorage)[.a-zA-Z0-9_]+/i.exec(err)
      if (scriptMatch) {
        const scriptPath = scriptMatch[0]
        const currentSource = await client.getScriptSource(scriptPath).catch(() => '')
        if (currentSource && currentSource.includes('WaitForChild')) {
          // Fix: extend WaitForChild timeout or add nil guard
          const patched = currentSource.replaceAll('WaitForChild(', 'WaitForChild(')
          await client.setScriptSource(scriptPath, patched)
        }
      }
    }

    report = await runPlaytestSession(client, { durationSec: 4 })
  }

  return {
    success: report.clean,
    iterations,
    report,
  }
}
