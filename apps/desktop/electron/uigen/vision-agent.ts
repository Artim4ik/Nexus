/**
 * Vision adapter: asks a vision-capable local agent (Claude Code CLI with an
 * image attachment) to describe the screenshot as a UiElementTree JSON.
 * Falls back to the deterministic local analyzer on any failure — capability
 * reporting stays honest at the Integrations level.
 */
import type { AgentRegistry } from '../agents/registry.js'
import { UiElementTree as UiElementTreeSchema, type UiElementTree } from '@nexus/shared'
import { analyzeScreenshot, decodeImage } from './local-analyzer.js'

export interface VisionOutcome {
  tree: UiElementTree
  usedAgent: boolean
  note?: string
}

const VISION_PROMPT = [
  'You are a UI layout analyzer. The attached image is a UI design screenshot.',
  'Return ONLY a JSON object (no markdown fences, no commentary) with this shape:',
  '{"rootId": string, "elements": [{"id": string, "kind": "ScreenGui"|"Frame"|"TextLabel"|"TextButton"|"ImageLabel"|"TextBox"|"ScrollingFrame", "name": string, "rect": {"x": number, "y": number, "w": number, "h": number}, "children": string[], "props": object}], "palette": [[r,g,b],...], "confidence": number}',
  'Rules: rect coordinates are normalized 0..1 relative to the image; root is a single ScreenGui spanning {0,0,1,1};',
  'detect buttons, labels, cards, images; give meaningful names; palette = up to 6 dominant [r,g,b] colors.',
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
      timeoutMs: 3 * 60_000,
      extraArgs: [],
      sandbox: 'read-only',
    })
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('vision agent timed out')), 200_000)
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
      const parsed = UiElementTreeSchema.safeParse(JSON.parse(jsonText))
      if (parsed.success) {
        const tree = { ...parsed.data, detectedBy: 'agent-vision' as const, sourceSize: { w: 0, h: 0 } }
        return { tree, usedAgent: true }
      }
      return {
        tree: analyzeScreenshot(decodeImage(imageBuffer)),
        usedAgent: false,
        note: 'agent JSON failed schema validation — used local analyzer',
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
