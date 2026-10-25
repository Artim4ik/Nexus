/**
 * Live probe for the real vision-capable agent path (Screenshot → UI tree).
 *
 * Run directly (no vitest):  npx tsx tests/vision-live-probe.ts
 *
 * Generates a synthetic-but-real UI screenshot, then drives the EXACT app
 * code path (AgentRegistry discovery → analyzeWithVision → the headless
 * vision-capable CLI). If no vision-capable agent is installed/authenticated,
 * exits politely with an honest "NOT AVAILABLE" verdict — success is NEVER
 * simulated. A fallback to the local analyzer is reported as FALLBACK, not
 * as agent vision.
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { AgentRegistry } from '../electron/agents/registry.js'
import { analyzeWithVision } from '../electron/uigen/vision-agent.js'
import { validateTree } from '@nexus/shared'
import type { UiElementTree } from '@nexus/shared'

function renderMockScreenshot(path: string): { w: number; h: number } {
  const w = 480
  const h = 640
  const png = new PNG({ width: w, height: h })
  const set = (x: number, y: number, rgb: [number, number, number]) => {
    const i = (png.width * y + x) << 2
    png.data[i] = rgb[0]
    png.data[i + 1] = rgb[1]
    png.data[i + 2] = rgb[2]
    png.data[i + 3] = 255
  }
  const bg: [number, number, number] = [24, 24, 30]
  const button: [number, number, number] = [64, 130, 255]
  const card: [number, number, number] = [46, 46, 56]
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) set(x, y, bg)
  for (let y = Math.floor(h * 0.6); y < Math.floor(h * 0.68); y++)
    for (let x = Math.floor(w * 0.2); x < Math.floor(w * 0.8); x++) set(x, y, button)
  for (let y = Math.floor(h * 0.15); y < Math.floor(h * 0.4); y++)
    for (let x = Math.floor(w * 0.1); x < Math.floor(w * 0.9); x++) set(x, y, card)
  writeFileSync(path, PNG.sync.write(png))
  return { w, h }
}

async function main(): Promise<void> {
  const registry = new AgentRegistry()
  console.log('[vision-probe] discovering installed agents...')
  const discovered = await registry.discover()
  for (const d of discovered) {
    console.log(`[vision-probe] ${d.label}: installed=${d.installed} caps=${d.capabilities.join(',') || 'none'}`)
  }
  const visionAgent = discovered.find((d) => d.installed && d.capabilities.includes('images'))
  if (!visionAgent) {
    console.log('VISION-LIVE: NOT AVAILABLE — no installed agent advertises image input')
    writeFileSync(join(__dirname, 'vision-live-probe.result.txt'), 'NOT AVAILABLE — no vision-capable agent installed\n')
    return
  }
  console.log(`[vision-probe] vision agent: ${visionAgent.label} (${visionAgent.kind}) — running REAL analysis`)

  const dir = mkdtempSync(join(tmpdir(), 'nexus-vision-probe-'))
  const shotPath = join(dir, 'mock-ui.png')
  const { w, h } = renderMockScreenshot(shotPath)
  console.log(`[vision-probe] synthetic screenshot ${w}x${h} at ${shotPath}`)

  const { readFileSync } = await import('node:fs')
  const buffer = readFileSync(shotPath)

  const started = Date.now()
  const outcome = await analyzeWithVision(registry, shotPath, buffer)
  const elapsed = ((Date.now() - started) / 1000).toFixed(1)

  const tree = outcome.tree as UiElementTree
  const structuralErrors = validateTree(tree)
  const kinds = [...new Set(tree.elements.map((e) => e.kind))].join(', ')

  console.log(`[vision-probe] analysis done in ${elapsed}s via ${outcome.usedAgent ? `agent (${tree.detectedBy})` : 'local analyzer'}`)
  console.log(`[vision-probe] note: ${outcome.note ?? 'none'}`)
  console.log(`[vision-probe] elements=${tree.elements.length} kinds=[${kinds}] palette=${tree.palette.length} structuralErrors=${structuralErrors.length}`)
  if (structuralErrors.length > 0) {
    for (const err of structuralErrors) console.log(`[vision-probe]   ! ${err}`)
  }

  let verdict: string
  if (outcome.usedAgent && structuralErrors.length === 0 && tree.elements.length >= 2) {
    verdict = `VERIFIED — real vision agent (${visionAgent.kind}) produced a schema-valid tree in ${elapsed}s`
  } else if (outcome.usedAgent) {
    verdict = `PARTIAL — agent responded but tree invalid (errors=${structuralErrors.length})`
  } else {
    verdict = `FALLBACK — agent path failed, local analyzer used (${outcome.note ?? 'no note'})`
  }
  console.log(`VISION-LIVE: ${verdict}`)
  writeFileSync(join(__dirname, 'vision-live-probe.result.txt'), `${verdict}\n`)
}

void main().catch((e) => {
  console.error('[vision-probe] crashed:', String(e).split('\n')[0])
  console.log('VISION-LIVE: NOT AVAILABLE — probe crashed, live path not verified')
})
