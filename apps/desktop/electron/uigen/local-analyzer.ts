/**
 * Deterministic local screenshot analyzer → UiElementTree.
 *
 * Pure-JS image decoding (pngjs/jpeg-js), grid downscale, row/column edge
 * profiling and color clustering. Produces editable Roblox UI trees without
 * any AI service — used as the default and as the fallback when no
 * vision-capable agent is available.
 */
import { PNG } from 'pngjs'
import jpeg from 'jpeg-js'
import type { UiElement, UiElementKind, UiElementTree } from '@nexus/shared'
import { DEFAULT_PROPS } from '@nexus/shared'
import { randomUUID } from 'node:crypto'

export interface DecodedImage {
  width: number
  height: number
  /** RGBA */
  data: Uint8Array
}

export function decodePng(buf: Buffer): DecodedImage {
  const png = PNG.sync.read(buf)
  return { width: png.width, height: png.height, data: new Uint8Array(png.data) }
}

export function decodeJpeg(buf: Buffer): DecodedImage {
  const img = jpeg.decode(buf, { useTArray: true })
  return { width: img.width, height: img.height, data: new Uint8Array(img.data) }
}

export function decodeImage(buf: Buffer): DecodedImage {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50) return decodePng(buf)
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return decodeJpeg(buf)
  throw new Error('unsupported image format (expected PNG or JPEG)')
}

/* ---------------- grid model ---------------- */

export interface Cell {
  r: number
  g: number
  b: number
}

/** Downscale to a WxH grid of average cell colors. */
export function toGrid(img: DecodedImage, gw: number, gh: number): Cell[][] {
  const grid: Cell[][] = []
  const cw = img.width / gw
  const ch = img.height / gh
  for (let gy = 0; gy < gh; gy++) {
    const row: Cell[] = []
    for (let gx = 0; gx < gw; gx++) {
      let r = 0, g = 0, b = 0, n = 0
      const x0 = Math.floor(gx * cw)
      const x1 = Math.min(Math.floor((gx + 1) * cw), img.width)
      const y0 = Math.floor(gy * ch)
      const y1 = Math.min(Math.floor((gy + 1) * ch), img.height)
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * img.width + x) * 4
          r += img.data[i]!
          g += img.data[i + 1]!
          b += img.data[i + 2]!
          n++
        }
      }
      row.push(n > 0 ? { r: Math.round(r / n), g: Math.round(g / n), b: Math.round(b / n) } : { r: 0, g: 0, b: 0 })
    }
    grid.push(row)
  }
  return grid
}

export function colorDistance(a: Cell, b: Cell): number {
  return Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b)
}

export function isDarkish(c: Cell): boolean {
  return c.r + c.g + c.b < 200
}

/**
 * Detect UI blocks: rows whose cells deviate strongly from the page
 * background (estimated as the modal row-average color). Contiguous deviant
 * rows within a column band become Frame/TextButton elements.
 */
export interface DetectedBlock {
  x: number
  y: number
  w: number
  h: number // grid units
  fill: Cell
}

export function detectBlocks(grid: Cell[][], opts = {}): DetectedBlock[] {
  const gh = grid.length
  const gw = grid[0]?.length ?? 0
  if (gw === 0 || gh === 0) return []
  const { tolerance = 60, minRows = 1 } = opts as { tolerance?: number; minRows?: number }

  // background = modal cell color (coarse 16-bucket histogram)
  const hist = new Map<string, number>()
  for (const row of grid) {
    for (const c of row) {
      const key = `${c.r >> 4},${c.g >> 4},${c.b >> 4}`
      hist.set(key, (hist.get(key) ?? 0) + 1)
    }
  }
  let bgKey = ''
  let bgCount = -1
  for (const [k, v] of hist) {
    if (v > bgCount) {
      bgCount = v
      bgKey = k
    }
  }
  const [br, bgg, bb] = bgKey.split(',').map((x) => Number(x) * 16 + 8)
  const bg: Cell = { r: br!, g: bgg!, b: bb! }

  const blocks: DetectedBlock[] = []
  // scan rows: a row is "active" when a run of cells differs from bg
  let run: { y0: number; y1: number } | null = null
  for (let y = 0; y < gh; y++) {
    const row = grid[y]!
    let deviant = 0
    let runStart = -1
    let bestRun = -1
    let bestStart = -1
    for (let x = 0; x < gw; x++) {
      if (colorDistance(row[x]!, bg) > tolerance) {
        if (runStart < 0) runStart = x
        deviant++
        if (deviant > bestRun) {
          bestRun = deviant
          bestStart = runStart
        }
      } else {
        deviant = 0
        runStart = -1
      }
    }
    const active = bestRun >= Math.max(2, Math.floor(gw * 0.08))
    if (active && !run) run = { y0: y, y1: y }
    else if (active && run) run.y1 = y
    else if (!active && run) {
      if (run.y1 - run.y0 + 1 >= minRows) blocks.push(rowsToBlock(grid, run.y0, run.y1, gw, bg, tolerance))
      run = null
    }
  }
  if (run && run.y1 - run.y0 + 1 >= minRows) blocks.push(rowsToBlock(grid, run.y0, run.y1, gw, bg, tolerance))
  return blocks
}

function rowsToBlock(grid: Cell[][], y0: number, y1: number, gw: number, bg: Cell, tolerance: number): DetectedBlock {
  // horizontal extent: columns deviant in any row of the band
  let x0 = gw
  let x1 = -1
  let sr = 0, sg = 0, sb = 0, n = 0
  for (let y = y0; y <= y1; y++) {
    const row = grid[y]!
    for (let x = 0; x < gw; x++) {
      if (colorDistance(row[x]!, bg) > tolerance) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        sr += row[x]!.r
        sg += row[x]!.g
        sb += row[x]!.b
        n++
      }
    }
  }
  return {
    x: x0,
    y: y0,
    w: x1 - x0 + 1,
    h: y1 - y0 + 1,
    fill: n > 0 ? { r: Math.round(sr / n), g: Math.round(sg / n), b: Math.round(sb / n) } : bg,
  }
}

/** Dominant palette via coarse quantization (top `k` buckets). */
export function extractPalette(img: DecodedImage, k = 6): Array<[number, number, number]> {
  const hist = new Map<string, number>()
  const step = Math.max(1, Math.floor((img.width * img.height) / 20_000))
  for (let i = 0; i < img.width * img.height; i += step) {
    const j = i * 4
    const key = `${img.data[j]! >> 5},${img.data[j + 1]! >> 5},${img.data[j + 2]! >> 5}`
    hist.set(key, (hist.get(key) ?? 0) + 1)
  }
  return [...hist.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, k)
    .map(([key]) => {
      const [r, g, b] = key.split(',').map((x) => Number(x) * 32 + 16)
      return [Math.min(r!, 255), Math.min(g!, 255), Math.min(b!, 255)] as [number, number, number]
    })
}

/** Heuristic: saturated + mid-height + centered blocks look like buttons. */
function classifyBlock(b: DetectedBlock, gw: number): UiElementKind {
  const max = Math.max(b.fill.r, b.fill.g, b.fill.b)
  const min = Math.min(b.fill.r, b.fill.g, b.fill.b)
  const saturated = max - min > 60
  const wide = b.w > gw * 0.3
  return saturated && wide ? 'TextButton' : 'Frame'
}

/** Full analysis: image → editable UiElementTree. */
export function analyzeScreenshot(img: DecodedImage): UiElementTree {
  const GW = 48
  const GH = 64
  const grid = toGrid(img, GW, GH)
  const blocks = detectBlocks(grid)
  const palette = extractPalette(img)

  const elements: UiElement[] = []
  const rootId = randomUUID()
  elements.push({
    id: rootId,
    kind: 'ScreenGui',
    name: 'NexusGeneratedUI',
    rect: { x: 0, y: 0, w: 1, h: 1 },
    children: [],
    props: { ...DEFAULT_PROPS['ScreenGui'] },
  })

  for (const b of blocks.slice(0, 24)) {
    const kind = classifyBlock(b, GW)
    elements.push({
      id: randomUUID(),
      kind,
      name: kind === 'TextButton' ? 'ActionButton' : 'Section',
      rect: {
        x: b.x / GW,
        y: b.y / GH,
        w: b.w / GW,
        h: b.h / GH,
      },
      children: [],
      props: {
        ...DEFAULT_PROPS[kind],
        BackgroundColor3: [b.fill.r, b.fill.g, b.fill.b],
      },
    })
    elements[0]!.children.push(elements[elements.length - 1]!.id)
  }

  return {
    rootId,
    elements,
    sourceSize: { w: img.width, h: img.height },
    palette,
    detectedBy: 'local-analyzer',
    confidence: blocks.length > 0 ? 0.55 : 0.25,
  }
}
