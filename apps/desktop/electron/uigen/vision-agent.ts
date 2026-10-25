/**
 * Vision adapter: asks a vision-capable local agent (Claude Code CLI with an
 * image attachment) to describe the screenshot as a UiElementTree JSON.
 * Falls back to the deterministic local analyzer on any failure — capability
 * reporting stays honest at the Integrations level.
 */
import type { AgentRegistry } from '../agents/registry.js'
import { z } from 'zod'
import type { UiElementTree } from '@nexus/shared'
import { validateTree } from '@nexus/shared'
import { analyzeScreenshot, decodeImage } from './local-analyzer.js'

export interface VisionOutcome {
  tree: UiElementTree
  usedAgent: boolean
  note?: string
}

/**
 * The agent's payload contract: app-side fields (sourceSize, detectedBy)
 * are deliberately NOT part of it — they are attached from the real decoded
 * image after validation.
 */
const AgentTreePayload = z.object({
  rootId: z.string().min(1).optional(), // some agents omit it — default to first element
  elements: z
    .array(
      z.object({
        id: z.string().min(1).optional(), // some agents omit ids — generated below
        kind: z.string().optional(),
        type: z.string().optional(), // agent dialect alias
        name: z.string().default(''),
        rect: z
          .object({
            x: z.number(),
            y: z.number(),
            w: z.number().optional(),
            h: z.number().optional(),
            width: z.number().optional(),
            height: z.number().optional(),
          })
          .passthrough(),
        children: z.array(z.string()).default([]),
        props: z.record(z.string(), z.unknown()).default({}),
      }),
    )
    .min(1)
    .max(48),
  palette: z.array(z.array(z.number()).min(3).max(3)).default([]),
  confidence: z.number().min(0).max(1).default(0.5),
})

const VISION_PROMPT = [
  'Analyze the attached UI screenshot. Reply with ONLY one minified JSON object, no fences, no commentary:',
  '{"rootId":"r","elements":[{"id":"r","kind":"ScreenGui","name":"Gui","rect":{"x":0,"y":0,"w":1,"h":1},"children":["e1"],"props":{}},{"id":"e1","kind":"Frame|TextLabel|TextButton|ImageLabel|TextBox|ScrollingFrame","name":"meaningful name","rect":{"x":0..1,"y":0..1,"w":0..1,"h":0..1},"children":[],"props":{}}],"palette":[[r,g,b]],"confidence":0..1}',
  'Rules: rect normalized 0..1 vs image; root = one ScreenGui {0,0,1,1} containing everything; max 24 elements; palette max 6 colors.',
  'Output the JSON immediately, minimal reasoning.',
].join('\n')

export async function analyzeWithVision(
  registry: AgentRegistry,
  imagePath: string,
  imageBuffer: Buffer,
): Promise<VisionOutcome> {
  const discovered = await registry.discoverCached()
  const visionAgent = discovered.find((d) => d.installed && d.capabilities.includes('images'))
  if (!visionAgent) {
    return {
      tree: analyzeScreenshot(decodeImage(imageBuffer)),
      usedAgent: false,
      note: 'no vision-capable agent installed — used deterministic local analyzer',
    }
  }

  const events: Array<{ type: string; text?: string }> = []
  const taskId = `vision-${Date.now()}`
  try {
    await registry.run(visionAgent.kind, taskId, {
      prompt: VISION_PROMPT,
      cwd: process.cwd(),
      images: [imagePath],
      timeoutMs: 5 * 60_000,
      extraArgs: [],
      sandbox: 'read-only',
    })
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('vision agent timed out')), 5 * 60_000 + 15_000)
      const check = () => {
        const fin = registry.result(taskId)
        if (fin) {
          clearTimeout(timer)
          resolve()
          return
        }
        setTimeout(check, 500)
      }
      check()
    })
    const fin = registry.result(taskId)
    const text = fin && fin.type === 'finished' ? (fin.resultText ?? '') : ''
    const jsonText = extractJson(text)
    if (jsonText) {
      const img = decodeImage(imageBuffer)
      const result = buildTreeFromAgentJson(jsonText, { w: img.width, h: img.height })
      if ('tree' in result) return { tree: result.tree, usedAgent: true }
      return {
        tree: analyzeScreenshot(img),
        usedAgent: false,
        note: `agent JSON rejected (${result.error.slice(0, 160)}) — used local analyzer`,
      }
    }
    return {
      tree: analyzeScreenshot(decodeImage(imageBuffer)),
      usedAgent: false,
      note: 'agent returned no parsable JSON — used local analyzer',
    }
  } catch {
    return {
      tree: analyzeScreenshot(decodeImage(imageBuffer)),
      usedAgent: false,
      note: 'vision agent failed — used deterministic local analyzer',
    }
  }
}

/** Common agent kind dialect → canonical UiElementKind. */
const KIND_SYNONYMS: Record<string, string> = {
  screengui: 'ScreenGui',
  frame: 'Frame',
  button: 'TextButton',
  textbutton: 'TextButton',
  label: 'TextLabel',
  textlabel: 'TextLabel',
  text: 'TextLabel',
  image: 'ImageLabel',
  imagelabel: 'ImageLabel',
  textbox: 'TextBox',
  input: 'TextBox',
  scroll: 'ScrollingFrame',
  scrollingframe: 'ScrollingFrame',
  list: 'ScrollingFrame',
}

/**
 * Validate the agent's raw JSON payload (app-side fields like sourceSize and
 * detectedBy are NOT part of the agent contract — they are attached here from
 * the real decoded image), normalize kind dialect and rect ranges, and return
 * a schema-complete tree or null.
 */
export function buildTreeFromAgentJson(
  jsonText: string,
  sourceSize: { w: number; h: number },
): { tree: UiElementTree } | { error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(jsonText)
  } catch {
    return { error: 'JSON.parse failed' }
  }
  const parsed = AgentTreePayload.safeParse(raw)
  if (!parsed.success) {
    // Many agents freestyle their own analysis format (pixel coords, type
    // names, hex fills) despite the schema prompt — canonicalize it.
    const freestyle = canonicalizeFreestyle(raw, sourceSize)
    if (freestyle) return { tree: freestyle }
    const issue = parsed.error.issues[0]
    const sample = JSON.stringify(raw).slice(0, 180)
    return { error: `schema: ${issue ? issue.path.join('.') + ': ' + issue.message : 'unknown'} | raw: ${sample}` }
  }
  const data = parsed.data
  const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))
  const elements = data.elements.map((el, idx) => {
    const w = el.rect.w ?? el.rect.width ?? 0
    const h = el.rect.h ?? el.rect.height ?? 0
    // some agents answer in pixel coordinates — normalize by the source size
    const pixelSpace = el.rect.x > 1 || el.rect.y > 1 || w > 1 || h > 1
    const rx = pixelSpace ? el.rect.x / sourceSize.w : el.rect.x
    const ry = pixelSpace ? el.rect.y / sourceSize.h : el.rect.y
    const rw = pixelSpace ? w / sourceSize.w : w
    const rh = pixelSpace ? h / sourceSize.h : h
    const kindRaw = el.kind ?? el.type ?? 'Frame'
    return {
      id: el.id ?? `e${idx}`,
      kind: (KIND_SYNONYMS[kindRaw.toLowerCase()] ?? 'Frame') as UiElementTree['elements'][number]['kind'],
      name: el.name.trim() || kindRaw,
      rect: { x: clamp01(rx), y: clamp01(ry), w: clamp01(rw), h: clamp01(rh) },
      children: el.children,
      props: el.props,
    }
  })
  const tree: UiElementTree = {
    rootId: (data.rootId && elements.some((e) => e.id === data.rootId) ? data.rootId : elements[0]!.id) ?? 'e0',
    elements,
    sourceSize: { w: Math.round(sourceSize.w), h: Math.round(sourceSize.h) },
    palette: data.palette.map((c) => [c[0], c[1], c[2]] as [number, number, number]),
    detectedBy: 'agent-vision',
    confidence: data.confidence,
  }
  const structural = validateTree(tree)
  if (structural.length > 0) return { error: `structure: ${structural[0]}` }
  return { tree }
}

/* ---------------- freestyle agent format canonicalization ---------------- */

const FreestylePayload = z.object({
  width: z.number().optional(),
  height: z.number().optional(),
  elements: z
    .array(
      z
        .object({
          type: z.string().optional(),
          kind: z.string().optional(),
          name: z.string().nullish(),
          text: z.string().nullish(),
          x: z.number().optional(),
          y: z.number().optional(),
          w: z.number().optional(),
          h: z.number().optional(),
          width: z.number().optional(),
          height: z.number().optional(),
          fill: z.union([z.string(), z.array(z.number())]).nullish(),
        })
        .passthrough(),
    )
    .min(1)
    .max(48),
  palette: z.array(z.array(z.number()).min(3).max(3)).optional(),
})

const FREESTYLE_KINDS: Record<string, UiElementTree['elements'][number]['kind']> = {
  rectangle: 'Frame',
  rect: 'Frame',
  frame: 'Frame',
  panel: 'Frame',
  card: 'Frame',
  container: 'Frame',
  text: 'TextLabel',
  label: 'TextLabel',
  textlabel: 'TextLabel',
  button: 'TextButton',
  textbutton: 'TextButton',
  image: 'ImageLabel',
  imagelabel: 'ImageLabel',
  input: 'TextBox',
  textbox: 'TextBox',
  list: 'ScrollingFrame',
  scrollingframe: 'ScrollingFrame',
}

const NAMED_COLORS: Record<string, [number, number, number]> = {
  black: [20, 20, 22],
  white: [255, 255, 255],
  gray: [120, 120, 128],
  grey: [120, 120, 128],
  red: [235, 80, 90],
  green: [80, 200, 120],
  blue: [64, 130, 255],
  'bright blue': [64, 130, 255],
  dark: [28, 28, 34],
  'dark charcoal': [24, 24, 30],
}

function parseColor(value: string | Array<number> | null | undefined): [number, number, number] | null {
  if (Array.isArray(value) && value.length >= 3) {
    return [Math.round(value[0]!), Math.round(value[1]!), Math.round(value[2]!)]
  }
  if (typeof value !== 'string') return null
  const hex = /^#?([0-9a-f]{6})$/i.exec(value.trim())
  if (hex) {
    const n = parseInt(hex[1]!, 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  return NAMED_COLORS[value.trim().toLowerCase()] ?? null
}

/** Canonicalize a freestyle agent analysis (pixel coords, type names, hex fills). */
export function canonicalizeFreestyle(raw: unknown, sourceSize: { w: number; h: number }): UiElementTree | null {
  const parsed = FreestylePayload.safeParse(raw)
  if (!parsed.success) return null
  const data = parsed.data
  const sceneW = data.width ?? sourceSize.w
  const sceneH = data.height ?? sourceSize.h
  if (sceneW <= 0 || sceneH <= 0) return null
  const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))

  const palette: Array<[number, number, number]> = (data.palette ?? [])
    .filter((c) => c.length >= 3)
    .map((c) => [Math.round(c[0]!), Math.round(c[1]!), Math.round(c[2]!)])
  const elements = data.elements.slice(0, 24).map((el, idx) => {
    const w = el.w ?? el.width ?? 0
    const h = el.h ?? el.height ?? 0
    const x = el.x ?? 0
    const y = el.y ?? 0
    const kindRaw = el.kind ?? el.type ?? 'Frame'
    const kind = FREESTYLE_KINDS[kindRaw.toLowerCase()] ?? 'Frame'
    const fill = parseColor(el.fill)
    const props: Record<string, unknown> = {}
    if (fill) props['BackgroundColor3'] = fill
    if (el.text) props['Text'] = el.text
    const name = el.name?.trim() || (el.text?.trim() || kindRaw)
    if (!palette.some((c) => c[0] === fill?.[0] && c[1] === fill?.[1] && c[2] === fill?.[2])) {
      if (fill) palette.push(fill)
    }
    return {
      id: `e${idx}`,
      kind,
      name,
      rect: { x: clamp01(x / sceneW), y: clamp01(y / sceneH), w: clamp01(w / sceneW), h: clamp01(h / sceneH) },
      children: [] as string[],
      props,
    }
  })
  if (elements.length === 0) return null

  const rootId = 'root'
  const tree: UiElementTree = {
    rootId,
    elements: [
      { id: rootId, kind: 'ScreenGui', name: 'NexusGeneratedUI', rect: { x: 0, y: 0, w: 1, h: 1 }, children: elements.map((e) => e.id), props: {} },
      ...elements,
    ],
    sourceSize: { w: Math.round(sourceSize.w), h: Math.round(sourceSize.h) },
    palette: palette.slice(0, 6),
    detectedBy: 'agent-vision',
    confidence: 0.6,
  }
  return validateTree(tree).length === 0 ? tree : null
}

/** Extract the first balanced JSON object from arbitrary agent text. */
export function extractJson(text: string): string | null {
  const start = text.indexOf('{')
  if (start === -1) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]!
    if (escaped) {
      escaped = false
      continue
    }
    if (ch === '\\') {
      escaped = true
      continue
    }
    if (ch === '"') inString = !inString
    if (inString) continue
    if (ch === '{') depth++
    if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return null
}
