/**
 * UI Generator tests: deterministic local analyzer over synthesized PNGs,
 * Luau emission golden checks, JSON extraction for the vision adapter path.
 */
import { describe, expect, it } from 'vitest'
import { PNG } from 'pngjs'
import {
  decodeImage,
  toGrid,
  detectBlocks,
  extractPalette,
  analyzeScreenshot,
} from '../electron/uigen/local-analyzer.js'
import { emitLuauScript } from '../electron/uigen/luau-emit.js'
import { extractJson } from '../electron/uigen/vision-agent.js'
import { validateTree } from '@nexus/shared'

/** Solid background + two colored bars (a "button" and a "card"). */
function makeMockScreenshot(w = 480, h = 640): Buffer {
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
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) set(x, y, bg)
  }
  // button: 20%-80% width, 60%-68% height
  for (let y = Math.floor(h * 0.6); y < Math.floor(h * 0.68); y++) {
    for (let x = Math.floor(w * 0.2); x < Math.floor(w * 0.8); x++) set(x, y, button)
  }
  // card: 10%-90% width, 15%-40% height
  for (let y = Math.floor(h * 0.15); y < Math.floor(h * 0.4); y++) {
    for (let x = Math.floor(w * 0.1); x < Math.floor(w * 0.9); x++) set(x, y, card)
  }
  return PNG.sync.write(png)
}

describe('local analyzer', () => {
  it('decodes png and builds grid', () => {
    const img = decodeImage(makeMockScreenshot())
    expect(img.width).toBe(480)
    const grid = toGrid(img, 48, 64)
    expect(grid).toHaveLength(64)
    expect(grid[0]).toHaveLength(48)
    // background cell is dark
    expect(grid[0]![0]!.r).toBeLessThan(60)
  })

  it('detects the button and card blocks', () => {
    const img = decodeImage(makeMockScreenshot())
    const grid = toGrid(img, 48, 64)
    const blocks = detectBlocks(grid)
    expect(blocks.length).toBeGreaterThanOrEqual(2)
    // card is the taller block, button the lower saturated one
    const card = blocks.find((b) => b.h > 10)
    const button = blocks.find((b) => b.fill.b > 200 && b.fill.r < 120)
    expect(card).toBeDefined()
    expect(button).toBeDefined()
    // button roughly at y 0.6 normalized
    expect(button!.y / 64).toBeGreaterThan(0.55)
    expect(button!.y / 64).toBeLessThan(0.65)
  })

  it('extracts a palette containing the accent color', () => {
    const img = decodeImage(makeMockScreenshot())
    const palette = extractPalette(img, 6)
    expect(palette.length).toBeGreaterThanOrEqual(2)
    expect(palette.some(([, , b]) => b > 200)).toBe(true)
  })

  it('produces a valid tree with a TextButton for the saturated bar', () => {
    const img = decodeImage(makeMockScreenshot())
    const tree = analyzeScreenshot(img)
    expect(validateTree(tree)).toEqual([])
    expect(tree.detectedBy).toBe('local-analyzer')
    const button = tree.elements.find((e) => e.kind === 'TextButton')
    expect(button).toBeDefined()
    expect(button!.rect.w).toBeGreaterThan(0.3)
    // props include the detected fill color
    const fill = button!.props['BackgroundColor3'] as [number, number, number]
    expect(fill[2]).toBeGreaterThan(180)
  })
})

describe('luau emitter', () => {
  it('emits runnable Luau constructing editable instances in adaptive and offset modes', () => {
    const img = decodeImage(makeMockScreenshot())
    const tree = analyzeScreenshot(img)
    const srcAdaptive = emitLuauScript(tree, { layoutMode: 'adaptive' })
    expect(srcAdaptive).toContain('--!strict')
    expect(srcAdaptive).toContain('Instance.new("ScreenGui")')
    expect(srcAdaptive).toContain('Instance.new("TextButton")')
    expect(srcAdaptive).toContain('UDim2.fromScale(')
    expect(srcAdaptive).toContain('UIAspectRatioConstraint')
    expect(srcAdaptive).toContain('Color3.fromRGB(')
    expect(srcAdaptive).toContain('game:GetService("StarterGui")')

    const srcOffset = emitLuauScript(tree, { layoutMode: 'offset' })
    expect(srcOffset).toContain('UDim2.fromOffset(')

    // every generated element id referenced as a valid Luau identifier
    const ids = tree.elements.map((e) => e.id.replaceAll('-', '_'))
    for (const id of ids) {
      expect(srcAdaptive).toContain(`local ${id} = Instance.new`)
    }
  })
})

describe('vision adapter json extraction', () => {
  it('extracts balanced JSON from chatty agent output', () => {
    const text = 'Here is the analysis you asked for:\n```json\n{"rootId":"a","elements":[],"palette":[[1,2,3]],"confidence":0.9,"note":{"x":"}"}}\n```\nDone!'
    const json = extractJson(text)
    expect(json).toBeTruthy()
    const parsed = JSON.parse(json!) as { rootId: string }
    expect(parsed.rootId).toBe('a')
  })

  it('returns null when no JSON present', () => {
    expect(extractJson('no json here')).toBeNull()
  })
})
