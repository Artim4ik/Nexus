/**
 * Screenshot → Roblox UI generation model.
 *
 * A vision adapter (native vision-capable agent or the deterministic local
 * analyzer) converts a screenshot into a UiElementTree; NEXUS renders a live
 * preview, lets the user edit properties, and emits editable Studio instances
 * (never baked assets).
 */
import { z } from 'zod'

export const Rgb = z.tuple([z.number().int(), z.number().int(), z.number().int()])

export const UiElementKind = z.enum([
  'ScreenGui',
  'Frame',
  'TextLabel',
  'TextButton',
  'ImageLabel',
  'TextBox',
  'ScrollingFrame',
])
export type UiElementKind = z.infer<typeof UiElementKind>

/** Position/size in normalized [0..1] coordinates of the source screenshot. */
export const Rect = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1),
  h: z.number().min(0).max(1),
})

export const UiElement = z.object({
  id: z.string(),
  kind: UiElementKind,
  name: z.string(),
  rect: Rect,
  children: z.array(z.string()).default([]), // child ids
  /** Kind-specific properties (maps to Roblox instance properties) */
  props: z.record(z.string(), z.unknown()).default({}),
})
export type UiElement = z.infer<typeof UiElement>

export const UiElementTree = z.object({
  rootId: z.string(),
  elements: z.array(UiElement),
  /** Source screenshot dimensions */
  sourceSize: z.object({ w: z.number().int(), h: z.number().int() }),
  palette: z.array(Rgb).default([]),
  detectedBy: z.enum(['agent-vision', 'local-analyzer']),
  confidence: z.number().min(0).max(1).default(0.5),
})
export type UiElementTree = z.infer<typeof UiElementTree>

/** Default props helpers used by both preview and Luau emitter. */
export const DEFAULT_PROPS: Record<UiElementKind, Record<string, unknown>> = {
  ScreenGui: { ResetOnSpawn: false, IgnoreGuiInset: true },
  Frame: { BackgroundColor3: [30, 30, 36], BorderSizePixel: 0 },
  TextLabel: {
    BackgroundTransparency: 1,
    TextColor3: [235, 235, 240],
    TextSize: 18,
    Font: 'GothamMedium',
    TextXAlignment: 'Center',
    TextYAlignment: 'Center',
  },
  TextButton: {
    BackgroundColor3: [64, 120, 255],
    TextColor3: [255, 255, 255],
    TextSize: 18,
    Font: 'GothamBold',
    AutoButtonColor: true,
  },
  ImageLabel: { BackgroundTransparency: 1 },
  TextBox: {
    BackgroundColor3: [24, 24, 28],
    TextColor3: [235, 235, 240],
    TextSize: 16,
    Font: 'Gotham',
    ClearTextOnFocus: false,
  },
  ScrollingFrame: { BackgroundColor3: [24, 24, 28], BorderSizePixel: 0 },
}

/** Validate a tree: unique ids, root exists, children reference existing ids. */
export function validateTree(tree: UiElementTree): string[] {
  const errors: string[] = []
  const ids = new Set(tree.elements.map((e) => e.id))
  if (!ids.has(tree.rootId)) errors.push(`rootId ${tree.rootId} not in elements`)
  const childOf = new Set<string>()
  for (const el of tree.elements) {
    for (const c of el.children) {
      if (!ids.has(c)) errors.push(`element ${el.id} references missing child ${c}`)
      if (childOf.has(c)) errors.push(`element ${c} has multiple parents`)
      childOf.add(c)
    }
    if (el.id !== tree.rootId && !childOf.has(el.id)) {
      errors.push(`element ${el.id} is orphaned (not root, no parent)`)
    }
  }
  return errors
}
