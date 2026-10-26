/**
 * Interactive Visual UI Canvas.
 *
 * Provides:
 * - Direct visual manipulation (drag to move, corner handle resize)
 * - Element tree creation (Frame, TextLabel, TextButton, ImageLabel, ScrollingFrame, TextBox)
 * - Reparenting and deletion
 * - Real-time property inspector (Text, Color, Font, Size, LayoutOrder)
 * - Visual before/after comparison with source screenshot
 */
import React, { useState, useRef, useEffect, useCallback } from 'react'
import type { UiElement, UiElementKind, UiElementTree } from '@nexus/shared'
import { Badge, Button, Input } from './ui'

export interface VisualUiCanvasProps {
  tree: UiElementTree
  onChange: (nextTree: UiElementTree) => void
  screenshotUrl?: string | null
  selectedId: string | null
  onSelect: (id: string | null) => void
}

function parseRgb(color: unknown): string {
  if (Array.isArray(color) && color.length >= 3) {
    return `rgb(${color[0]}, ${color[1]}, ${color[2]})`
  }
  return '#334155'
}

export function VisualUiCanvas({
  tree,
  onChange,
  screenshotUrl,
  selectedId,
  onSelect,
}: VisualUiCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [showScreenshot, setShowScreenshot] = useState(true)
  const [screenshotOpacity, setScreenshotOpacity] = useState(0.4)
  const [aspectRatio, setAspectRatio] = useState<'9/16' | '16/9'>('9/16')

  // Dragging & Resizing state
  const [dragState, setDragState] = useState<{
    elementId: string
    action: 'move' | 'resize'
    handle?: 'tl' | 'tr' | 'bl' | 'br'
    startX: number
    startY: number
    initRect: { x: number; y: number; w: number; h: number }
  } | null>(null)

  const byId = useMemo(() => new Map(tree.elements.map((e) => [e.id, e])), [tree.elements])
  const selectedElement = selectedId ? byId.get(selectedId) ?? null : null

  // Keyboard delete listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.key === 'Backspace' || e.key === 'Delete') && selectedId && selectedId !== tree.rootId) {
        // Prevent if typing in an input
        if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'SELECT') return
        e.preventDefault()
        deleteElement(selectedId)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [selectedId, tree])

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (!dragState || !containerRef.current) return
    const bounds = containerRef.current.getBoundingClientRect()
    const dx = (e.clientX - dragState.startX) / bounds.width
    const dy = (e.clientY - dragState.startY) / bounds.height

    const currentEl = byId.get(dragState.elementId)
    if (!currentEl) return

    let nextRect = { ...dragState.initRect }

    if (dragState.action === 'move') {
      nextRect.x = Math.max(0, Math.min(1 - nextRect.w, dragState.initRect.x + dx))
      nextRect.y = Math.max(0, Math.min(1 - nextRect.h, dragState.initRect.y + dy))
    } else if (dragState.action === 'resize') {
      const handle = dragState.handle
      if (handle === 'br') {
        nextRect.w = Math.max(0.02, Math.min(1 - nextRect.x, dragState.initRect.w + dx))
        nextRect.h = Math.max(0.02, Math.min(1 - nextRect.y, dragState.initRect.h + dy))
      } else if (handle === 'bl') {
        const newX = Math.max(0, Math.min(dragState.initRect.x + dragState.initRect.w - 0.02, dragState.initRect.x + dx))
        nextRect.w = dragState.initRect.x + dragState.initRect.w - newX
        nextRect.x = newX
        nextRect.h = Math.max(0.02, Math.min(1 - nextRect.y, dragState.initRect.h + dy))
      } else if (handle === 'tr') {
        const newY = Math.max(0, Math.min(dragState.initRect.y + dragState.initRect.h - 0.02, dragState.initRect.y + dy))
        nextRect.h = dragState.initRect.y + dragState.initRect.h - newY
        nextRect.y = newY
        nextRect.w = Math.max(0.02, Math.min(1 - nextRect.x, dragState.initRect.w + dx))
      } else if (handle === 'tl') {
        const newX = Math.max(0, Math.min(dragState.initRect.x + dragState.initRect.w - 0.02, dragState.initRect.x + dx))
        const newY = Math.max(0, Math.min(dragState.initRect.y + dragState.initRect.h - 0.02, dragState.initRect.y + dy))
        nextRect.w = dragState.initRect.x + dragState.initRect.w - newX
        nextRect.h = dragState.initRect.y + dragState.initRect.h - newY
        nextRect.x = newX
        nextRect.y = newY
      }
    }

    // Round to 3 decimals to avoid floating drift
    nextRect = {
      x: Number(nextRect.x.toFixed(3)),
      y: Number(nextRect.y.toFixed(3)),
      w: Number(nextRect.w.toFixed(3)),
      h: Number(nextRect.h.toFixed(3)),
    }

    const updatedElements = tree.elements.map((el) => (el.id === dragState.elementId ? { ...el, rect: nextRect } : el))
    onChange({ ...tree, elements: updatedElements })
  }, [dragState, byId, tree, onChange])

  const handleMouseUp = useCallback(() => {
    setDragState(null)
  }, [])

  useEffect(() => {
    if (dragState) {
      window.addEventListener('mousemove', handleMouseMove)
      window.addEventListener('mouseup', handleMouseUp)
      return () => {
        window.removeEventListener('mousemove', handleMouseMove)
        window.removeEventListener('mouseup', handleMouseUp)
      }
    }
  }, [dragState, handleMouseMove, handleMouseUp])

  const addElement = (kind: UiElementKind) => {
    const newId = `el_${kind.toLowerCase()}_${Date.now().toString(36)}`
    const parentId = selectedId || tree.rootId

    const newElement: UiElement = {
      id: newId,
      kind,
      name: `${kind}_${tree.elements.length + 1}`,
      rect: { x: 0.2, y: 0.2, w: 0.6, h: kind === 'TextButton' ? 0.08 : 0.2 },
      children: [],
      props: {
        BackgroundColor3: kind === 'TextButton' ? [64, 120, 255] : [30, 30, 36],
        TextColor3: [255, 255, 255],
        Text: kind === 'TextButton' ? 'Click Me' : kind === 'TextLabel' ? 'New Label' : undefined,
        TextSize: 18,
        Font: 'GothamMedium',
      },
    }

    // Attach to parent's children
    const updatedElements = tree.elements.map((el) => {
      if (el.id === parentId) {
        return { ...el, children: [...el.children, newId] }
      }
      return el
    })

    onChange({
      ...tree,
      elements: [...updatedElements, newElement],
    })
    onSelect(newId)
  }

  const deleteElement = (id: string) => {
    if (id === tree.rootId) return // Cannot delete root ScreenGui
    // Remove from parents
    const updatedElements = tree.elements
      .filter((el) => el.id !== id)
      .map((el) => ({
        ...el,
        children: el.children.filter((cid) => cid !== id),
      }))

    onChange({ ...tree, elements: updatedElements })
    onSelect(null)
  }

  const reparentElement = (elementId: string, newParentId: string) => {
    if (elementId === newParentId || elementId === tree.rootId) return
    const updatedElements = tree.elements.map((el) => {
      // Remove from old parent
      let children = el.children.filter((cid) => cid !== elementId)
      // Add to new parent
      if (el.id === newParentId && !children.includes(elementId)) {
        children = [...children, elementId]
      }
      return { ...el, children }
    })
    onChange({ ...tree, elements: updatedElements })
  }

  const updateProp = (prop: string, value: unknown) => {
    if (!selectedId) return
    const updated = tree.elements.map((el) => {
      if (el.id === selectedId) {
        return {
          ...el,
          props: { ...el.props, [prop]: value },
        }
      }
      return el
    })
    onChange({ ...tree, elements: updated })
  }

  const updateName = (name: string) => {
    if (!selectedId) return
    const updated = tree.elements.map((el) => (el.id === selectedId ? { ...el, name } : el))
    onChange({ ...tree, elements: updated })
  }

  const renderCanvasElement = (el: UiElement): React.ReactNode => {
    const isSelected = selectedId === el.id
    const isRoot = el.id === tree.rootId

    return (
      <div
        key={el.id}
        onClick={(e) => {
          e.stopPropagation()
          onSelect(el.id)
        }}
        onMouseDown={(e) => {
          if (isRoot) return
          e.stopPropagation()
          onSelect(el.id)
          setDragState({
            elementId: el.id,
            action: 'move',
            startX: e.clientX,
            startY: e.clientY,
            initRect: { ...el.rect },
          })
        }}
        style={{
          position: 'absolute',
          left: `${el.rect.x * 100}%`,
          top: `${el.rect.y * 100}%`,
          width: `${el.rect.w * 100}%`,
          height: `${el.rect.h * 100}%`,
          backgroundColor: el.props['BackgroundColor3'] ? parseRgb(el.props['BackgroundColor3']) : 'transparent',
          borderRadius: el.kind === 'TextButton' ? 10 : el.kind === 'Frame' ? 6 : 0,
          opacity: el.props['BackgroundTransparency'] === 1 ? 0.85 : 1,
          border: isSelected ? '2px solid #6366f1' : '1px dashed rgba(255, 255, 255, 0.15)',
          cursor: isRoot ? 'default' : 'move',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: el.props['TextColor3'] ? parseRgb(el.props['TextColor3']) : '#f8fafc',
          fontSize: typeof el.props['TextSize'] === 'number' ? Math.max(10, el.props['TextSize'] * 0.7) : 12,
          fontWeight: el.kind === 'TextButton' ? 'bold' : 'normal',
          userSelect: 'none',
          boxSizing: 'border-box',
          overflow: 'hidden',
        }}
      >
        {/* Text readout */}
        {el.props['Text'] !== undefined ? String(el.props['Text']) : el.kind !== 'Frame' ? el.name : null}

        {/* Resize Handles (if selected and not root) */}
        {isSelected && !isRoot && (
          <>
            {(['tl', 'tr', 'bl', 'br'] as const).map((handle) => (
              <div
                key={handle}
                onMouseDown={(e) => {
                  e.stopPropagation()
                  setDragState({
                    elementId: el.id,
                    action: 'resize',
                    handle,
                    startX: e.clientX,
                    startY: e.clientY,
                    initRect: { ...el.rect },
                  })
                }}
                className="w-2.5 h-2.5 bg-accent border border-white rounded-full absolute z-30"
                style={{
                  top: handle.startsWith('t') ? -5 : undefined,
                  bottom: handle.startsWith('b') ? -5 : undefined,
                  left: handle.endsWith('l') ? -5 : undefined,
                  right: handle.endsWith('r') ? -5 : undefined,
                  cursor: handle === 'tl' || handle === 'br' ? 'nwse-resize' : 'nesw-resize',
                }}
              />
            ))}
            <div className="absolute top-1 left-1 bg-accent/90 text-white font-mono text-[9px] px-1 rounded pointer-events-none z-20">
              {(el.rect.w * 100).toFixed(0)}% × {(el.rect.h * 100).toFixed(0)}%
            </div>
          </>
        )}

        {/* Children */}
        {el.children.map((cid) => {
          const child = byId.get(cid)
          return child ? renderCanvasElement(child) : null
        })}
      </div>
    )
  }

  const rootElement = byId.get(tree.rootId)

  return (
    <div className="flex flex-col lg:flex-row gap-4 w-full">
      {/* Visual Canvas Area */}
      <div className="flex-1 flex flex-col gap-2">
        {/* Canvas Toolbar */}
        <div className="flex items-center justify-between p-2 bg-panel2 rounded-xl border border-line text-[12px]">
          <div className="flex items-center gap-1.5">
            <span className="text-dim font-medium mr-1">Add:</span>
            <Button variant="default" onClick={() => addElement('Frame')}>+ Frame</Button>
            <Button variant="default" onClick={() => addElement('TextButton')}>+ Button</Button>
            <Button variant="default" onClick={() => addElement('TextLabel')}>+ Label</Button>
            <Button variant="default" onClick={() => addElement('ImageLabel')}>+ Image</Button>
            <Button variant="default" onClick={() => addElement('ScrollingFrame')}>+ Scroll</Button>
          </div>

          <div className="flex items-center gap-2">
            {screenshotUrl && (
              <label className="flex items-center gap-1.5 text-dim cursor-pointer">
                <input
                  type="checkbox"
                  checked={showScreenshot}
                  onChange={(e) => setShowScreenshot(e.target.checked)}
                />
                Screenshot Overlay
              </label>
            )}

            <button
              onClick={() => setAspectRatio((a) => (a === '9/16' ? '16/9' : '9/16'))}
              className="px-2 py-1 rounded bg-bg border border-line text-[11px] font-mono text-dim hover:text-text"
            >
              {aspectRatio === '9/16' ? '📱 Mobile 9:16' : '🖥️ PC 16:9'}
            </button>
          </div>
        </div>

        {/* Canvas Frame */}
        <div className="relative mx-auto bg-[#0b0f19] border border-line rounded-2xl overflow-hidden shadow-2xl flex items-center justify-center p-3 select-none">
          <div
            ref={containerRef}
            onClick={() => onSelect(null)}
            className={`relative overflow-hidden rounded-xl bg-[#111827] border border-line/80 shadow-inner ${
              aspectRatio === '9/16' ? 'aspect-[9/16] w-[280px] sm:w-[320px] max-h-[560px]' : 'aspect-[16/9] w-[480px] sm:w-[560px]'
            }`}
          >
            {/* Background Screenshot overlay */}
            {screenshotUrl && showScreenshot && (
              <img
                src={screenshotUrl}
                alt="Source Screenshot"
                className="absolute inset-0 w-full h-full object-cover pointer-events-none transition-opacity"
                style={{ opacity: screenshotOpacity }}
              />
            )}

            {/* Elements Layer */}
            {rootElement && renderCanvasElement(rootElement)}
          </div>
        </div>

        {/* Slider for screenshot opacity */}
        {screenshotUrl && showScreenshot && (
          <div className="flex items-center justify-center gap-3 text-[11px] text-dim pt-1">
            <span>Canvas</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={screenshotOpacity}
              onChange={(e) => setScreenshotOpacity(parseFloat(e.target.value))}
              className="w-36 cursor-pointer"
            />
            <span>Screenshot Art</span>
          </div>
        )}
      </div>

      {/* Property & Hierarchy Inspector */}
      <div className="w-full lg:w-72 flex flex-col gap-3">
        {selectedElement ? (
          <div className="p-3 bg-panel2 rounded-xl border border-line flex flex-col gap-3">
            <div className="flex items-center justify-between border-b border-line pb-2">
              <span className="text-[13px] font-bold text-text truncate">{selectedElement.name}</span>
              <Badge tone="accent">{selectedElement.kind}</Badge>
            </div>

            {/* Rename */}
            <div className="flex flex-col gap-1">
              <label className="text-[11px] text-dim uppercase tracking-wider">Instance Name</label>
              <Input
                value={selectedElement.name}
                onChange={(e) => updateName(e.target.value)}
                className="!text-[12px]"
              />
            </div>

            {/* Text property if applicable */}
            {(selectedElement.kind === 'TextLabel' || selectedElement.kind === 'TextButton' || selectedElement.kind === 'TextBox') && (
              <div className="flex flex-col gap-1">
                <label className="text-[11px] text-dim uppercase tracking-wider">Text Content</label>
                <Input
                  value={String(selectedElement.props['Text'] ?? '')}
                  onChange={(e) => updateProp('Text', e.target.value)}
                  placeholder="Button / label text"
                  className="!text-[12px]"
                />
              </div>
            )}

            {/* Background Transparency */}
            <div className="flex items-center justify-between">
              <label className="text-[12px] text-dim">Transparent Background</label>
              <input
                type="checkbox"
                checked={selectedElement.props['BackgroundTransparency'] === 1}
                onChange={(e) => updateProp('BackgroundTransparency', e.target.checked ? 1 : 0)}
              />
            </div>

            {/* Reparenting */}
            {selectedElement.id !== tree.rootId && (
              <div className="flex flex-col gap-1">
                <label className="text-[11px] text-dim uppercase tracking-wider">Parent Container</label>
                <select
                  value={tree.elements.find((el) => el.children.includes(selectedElement.id))?.id ?? tree.rootId}
                  onChange={(e) => reparentElement(selectedElement.id, e.target.value)}
                  className="bg-bg text-[12px] p-2 rounded-lg border border-line"
                >
                  {tree.elements
                    .filter((el) => el.id !== selectedElement.id && (el.kind === 'Frame' || el.kind === 'ScreenGui' || el.kind === 'ScrollingFrame'))
                    .map((el) => (
                      <option key={el.id} value={el.id}>
                        {el.name} ({el.kind})
                      </option>
                    ))}
                </select>
              </div>
            )}

            {/* Normalized Coordinates Readout */}
            <div className="p-2 bg-bg/50 rounded-lg text-[11px] font-mono text-dim flex flex-col gap-1 border border-line/40">
              <div className="flex justify-between">
                <span>Scale Position:</span>
                <span className="text-text">{selectedElement.rect.x.toFixed(2)}, {selectedElement.rect.y.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span>Scale Size:</span>
                <span className="text-text">{selectedElement.rect.w.toFixed(2)} × {selectedElement.rect.h.toFixed(2)}</span>
              </div>
            </div>

            {/* Delete element button */}
            {selectedElement.id !== tree.rootId && (
              <Button
                variant="danger"
                onClick={() => deleteElement(selectedElement.id)}
              >
                Delete Element (Del)
              </Button>
            )}
          </div>
        ) : (
          <div className="p-4 bg-panel2/50 rounded-xl border border-line text-center text-dim text-[12px]">
            Click any element on the canvas to select, drag to reposition, or drag corners to resize.
          </div>
        )}

        {/* Tree Element Hierarchy List */}
        <div className="p-3 bg-panel2 rounded-xl border border-line flex flex-col gap-2 max-h-60 overflow-y-auto">
          <span className="text-[11px] uppercase tracking-wider text-dim font-bold">Element Hierarchy</span>
          <div className="flex flex-col gap-1">
            {tree.elements.map((el) => (
              <button
                key={el.id}
                onClick={() => onSelect(el.id)}
                className={`flex items-center justify-between px-2 py-1.5 rounded-lg text-[12px] text-left transition-colors ${
                  selectedId === el.id ? 'bg-accent/20 text-accent font-semibold' : 'hover:bg-bg/50 text-dim'
                }`}
              >
                <span className="truncate">{el.name}</span>
                <Badge tone={selectedId === el.id ? 'accent' : 'dim'}>{el.kind}</Badge>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

function useMemo<T>(fn: () => T, deps: unknown[]): T {
  return React.useMemo(fn, deps)
}
