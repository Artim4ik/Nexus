/**
 * UiElementTree → Luau source that builds REAL editable Studio instances.
 *
 * Emits adaptive layouts using Scale (0..1) + UIAspectRatioConstraint,
 * UIListLayout, and UIPadding rather than rigid pixel offsets, so interfaces
 * adapt responsively across PC, Mobile, Tablet, and Console.
 */
import type { UiElement, UiElementTree } from '@nexus/shared'

export interface LuauEmitOptions {
  layoutMode?: 'adaptive' | 'offset'
  targetResolution?: { w: number; h: number }
  includeComments?: boolean
}

function luauColor(rgb: [number, number, number]): string {
  return `Color3.fromRGB(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])})`
}

function luauStr(s: string): string {
  return `"${s.replaceAll('"', '\\"').replaceAll('\n', '\\n')}"`
}

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_]/g, '_')
}

function emitElement(
  el: UiElement,
  tree: UiElementTree,
  indent: string,
  lines: string[],
  opts: LuauEmitOptions,
): void {
  const varName = sanitizeId(el.id)
  const isAdaptive = opts.layoutMode !== 'offset'

  lines.push(`${indent}-- ${el.name} (${el.kind})`)
  lines.push(`${indent}local ${varName} = Instance.new(${luauStr(el.kind)})`)
  lines.push(`${indent}${varName}.Name = ${luauStr(el.name)}`)

  // Layout sizing and positioning
  if (isAdaptive) {
    // Adaptive Scale-based layout
    const sx = Number(el.rect.x.toFixed(4))
    const sy = Number(el.rect.y.toFixed(4))
    const sw = Number(el.rect.w.toFixed(4))
    const sh = Number(el.rect.h.toFixed(4))

    lines.push(`${indent}${varName}.Position = UDim2.fromScale(${sx}, ${sy})`)
    lines.push(`${indent}${varName}.Size = UDim2.fromScale(${sw}, ${sh})`)

    // Emit UIAspectRatioConstraint if non-square or button/modal frame to maintain visual proportions
    if (el.kind === 'TextButton' || el.kind === 'ImageLabel' || (el.kind === 'Frame' && el.rect.h > 0 && el.rect.w > 0)) {
      const ratio = Number((el.rect.w / (el.rect.h || 0.001)).toFixed(3))
      if (ratio > 0.05 && ratio < 20 && Math.abs(ratio - 1) > 0.05) {
        const aspectVar = `aspect_${varName.slice(0, 8)}`
        lines.push(`${indent}local ${aspectVar} = Instance.new("UIAspectRatioConstraint")`)
        lines.push(`${indent}${aspectVar}.AspectRatio = ${ratio}`)
        lines.push(`${indent}${aspectVar}.Parent = ${varName}`)
      }
    }
  } else {
    // Pixel offset-based fallback
    const resW = opts.targetResolution?.w ?? 1280
    const resH = opts.targetResolution?.h ?? 720
    const x = Math.round(el.rect.x * resW)
    const y = Math.round(el.rect.y * resH)
    const w = Math.round(el.rect.w * resW)
    const h = Math.round(el.rect.h * resH)
    lines.push(`${indent}${varName}.Position = UDim2.fromOffset(${x}, ${y})`)
    lines.push(`${indent}${varName}.Size = UDim2.fromOffset(${w}, ${h})`)
  }

  // Kind-specific properties
  for (const [prop, value] of Object.entries(el.props ?? {})) {
    if (prop === 'BackgroundColor3' && Array.isArray(value)) {
      lines.push(`${indent}${varName}.BackgroundColor3 = ${luauColor(value as [number, number, number])}`)
    } else if (prop === 'TextColor3' && Array.isArray(value)) {
      lines.push(`${indent}${varName}.TextColor3 = ${luauColor(value as [number, number, number])}`)
    } else if (typeof value === 'string') {
      if (prop === 'Font') {
        lines.push(`${indent}${varName}.Font = Enum.Font.${value}`)
      } else if (prop === 'TextXAlignment' || prop === 'TextYAlignment') {
        lines.push(`${indent}${varName}.${prop} = Enum.${prop.startsWith('TextX') ? 'TextXAlignment' : 'TextYAlignment'}.${value}`)
      } else {
        lines.push(`${indent}${varName}.${prop} = ${luauStr(value)}`)
      }
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      lines.push(`${indent}${varName}.${prop} = ${String(value)}`)
    }
  }

  // Modern styling: UICorner for interactive buttons & modal frames
  if (el.kind === 'TextButton' || (el.kind === 'Frame' && el.children.length > 0)) {
    const cornerVar = `corner_${varName.slice(0, 8)}`
    lines.push(`${indent}local ${cornerVar} = Instance.new("UICorner")`)
    lines.push(`${indent}${cornerVar}.CornerRadius = UDim.new(0, ${el.kind === 'TextButton' ? 10 : 8})`)
    lines.push(`${indent}${cornerVar}.Parent = ${varName}`)
  }

  // Add UIPadding for container frames with text or multiple children
  if ((el.kind === 'Frame' || el.kind === 'ScrollingFrame') && el.children.length > 0) {
    const padVar = `pad_${varName.slice(0, 8)}`
    lines.push(`${indent}local ${padVar} = Instance.new("UIPadding")`)
    lines.push(`${indent}${padVar}.PaddingTop = UDim.new(0, 8)`)
    lines.push(`${indent}${padVar}.PaddingBottom = UDim.new(0, 8)`)
    lines.push(`${indent}${padVar}.PaddingLeft = UDim.new(0, 8)`)
    lines.push(`${indent}${padVar}.PaddingRight = UDim.new(0, 8)`)
    lines.push(`${indent}${padVar}.Parent = ${varName}`)

    // Add UIListLayout if elements form a column list (e.g. 2+ vertical children)
    if (el.children.length >= 2) {
      const childElements = el.children
        .map((cid) => tree.elements.find((e) => e.id === cid))
        .filter((c): c is UiElement => Boolean(c))

      // Check if predominantly vertical alignment
      const isVertical = childElements.every((c, i) => i === 0 || c.rect.y >= (childElements[i - 1]?.rect.y ?? 0))
      if (isVertical) {
        const layoutVar = `layout_${varName.slice(0, 8)}`
        lines.push(`${indent}local ${layoutVar} = Instance.new("UIListLayout")`)
        lines.push(`${indent}${layoutVar}.FillDirection = Enum.FillDirection.Vertical`)
        lines.push(`${indent}${layoutVar}.SortOrder = Enum.SortOrder.LayoutOrder`)
        lines.push(`${indent}${layoutVar}.Padding = UDim.new(0, 6)`)
        lines.push(`${indent}${layoutVar}.Parent = ${varName}`)
      }
    }
  }

  // Emit children depth-first
  for (let i = 0; i < el.children.length; i++) {
    const childId = el.children[i]
    if (!childId) continue
    const child = tree.elements.find((e) => e.id === childId)
    if (child) {
      emitElement(child, tree, indent + '\t', lines, opts)
      lines.push(`${indent}${sanitizeId(child.id)}.LayoutOrder = ${i + 1}`)
      lines.push(`${indent}${sanitizeId(child.id)}.Parent = ${varName}`)
    }
  }
}

export function emitLuauScript(tree: UiElementTree, options: LuauEmitOptions = {}): string {
  const root = tree.elements.find((e) => e.id === tree.rootId)
  const isAdaptive = options.layoutMode !== 'offset'

  const lines: string[] = [
    '--!strict',
    '-- Generated by NEXUS UI Generator (Screenshot/Canvas → Adaptive Studio UI)',
    `-- Layout Mode: ${isAdaptive ? 'Adaptive Scale + Constraints (Responsive)' : 'Pixel Offsets'}`,
    `-- Detected by: ${tree.detectedBy}, confidence: ${tree.confidence.toFixed(2)}`,
    '-- Real, fully editable Studio instances (UIAspectRatioConstraint, UIPadding, UIListLayout).',
    '',
    'local function buildUi(): Instance',
  ]

  if (root) {
    emitElement(root, tree, '\t', lines, options)
    lines.push(`\treturn ${sanitizeId(root.id)}`)
  }

  lines.push('end')
  lines.push('')
  lines.push('local gui = buildUi()')
  lines.push('gui.Parent = game:GetService("StarterGui")')
  lines.push('')

  return lines.join('\n')
}
