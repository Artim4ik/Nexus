/**
 * UI Generator & Visual Canvas View.
 *
 * Provides:
 * - Screenshot import & analysis (local OpenCV-like heuristic or agent vision)
 * - Interactive visual canvas: drag to move, resize handles, reparenting, and adding instances
 * - Responsive Luau emitter (Adaptive Scale + UIAspectRatioConstraint, UIListLayout, UIPadding)
 * - Studio MCP live push with visual verification and screenshot diff
 */
import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Empty, Spinner, Input } from '../components/ui'
import { VisualUiCanvas } from '../components/VisualUiCanvas'
import type { UiElementTree } from '@nexus/shared'
import type { UiProjectRow } from '../../shared/ipc'

export function UiGenView() {
  const [projects, setProjects] = useState<UiProjectRow[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [luau, setLuau] = useState<string | null>(null)
  const [layoutMode, setLayoutMode] = useState<'adaptive' | 'offset'>('adaptive')
  const [verification, setVerification] = useState<{
    verified: boolean
    details: string
    screenCapture?: string
  } | null>(null)

  const reload = () => void window.nexus.uigen.list().then(setProjects)
  useEffect(reload, [])

  const active = projects.find((p) => p.id === activeId) ?? null

  const create = async () => {
    if (!name.trim()) return
    const path = await window.nexus.pickFile([{ name: 'Images', extensions: ['png', 'jpg', 'jpeg'] }])
    if (!path) return
    const row = await window.nexus.uigen.create(name.trim(), path)
    setName('')
    reload()
    setActiveId(row.id)
    setSelectedElementId(null)
    setVerification(null)
  }

  const analyze = async (prefer: 'agent-vision' | 'local-analyzer') => {
    if (!activeId) return
    setBusy(true)
    try {
      await window.nexus.uigen.analyze(activeId, prefer)
      reload()
      setSelectedElementId(null)
      setVerification(null)
    } catch (e) {
      alert(String(e))
    } finally {
      setBusy(false)
    }
  }

  const handleTreeChange = async (nextTree: UiElementTree) => {
    if (!activeId) return
    // Optimistic local state update
    setProjects((prev) =>
      prev.map((p) => (p.id === activeId ? { ...p, tree: nextTree } : p)),
    )
    await window.nexus.uigen.saveTree(activeId, nextTree)
  }

  const showLuau = async (mode = layoutMode) => {
    if (!activeId) return
    const res = await window.nexus.uigen.emitLuau(activeId, { layoutMode: mode })
    setLuau(res.source)
  }

  const pushToStudio = async () => {
    if (!activeId) return
    const parent = prompt('Studio parent path (e.g. StarterGui):', 'StarterGui')
    if (!parent) return
    setBusy(true)
    try {
      const res = await window.nexus.uigen.pushToStudio(activeId, parent)
      if (res.created) {
        setVerification({
          verified: res.verified ?? false,
          details: res.verificationDetails ?? 'Instances created in Studio successfully.',
          screenCapture: res.screenCapture,
        })
      } else {
        alert(`Failed to push: ${res.error}`)
      }
    } catch (err: unknown) {
      alert(`Error pushing to Studio: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="split-view split-view-compact flex gap-4">
      {/* Left Sidebar: Projects List */}
      <div className="flex flex-col gap-4 w-72 shrink-0">
        <Panel title="New from Screenshot">
          <div className="flex flex-col gap-2">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Shop UI mock / sketch"
            />
            <Button variant="primary" onClick={() => void create()} disabled={!name.trim()}>
              Import Screenshot…
            </Button>
          </div>
        </Panel>

        <Panel title={`Projects (${projects.length})`}>
          {projects.length === 0 ? (
            <Empty icon="▣" title="No projects yet" />
          ) : (
            <ul className="flex flex-col gap-1">
              {projects.map((p) => (
                <li key={p.id}>
                  <button
                    onClick={() => {
                      setActiveId(p.id)
                      setSelectedElementId(null)
                      setLuau(null)
                      setVerification(null)
                    }}
                    className={`w-full text-left px-3 py-2 rounded-lg text-[13px] flex items-center justify-between transition-colors ${
                      activeId === p.id ? 'bg-accent/15 text-accent font-semibold' : 'hover:bg-panel2 text-dim'
                    }`}
                  >
                    <span className="truncate">{p.name}</span>
                    {p.tree && <Badge tone="ok">analyzed</Badge>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* Main Workspace: Visual Canvas & Code */}
      <div className="flex-1 flex flex-col gap-4 min-w-0">
        {!active ? (
          <Panel>
            <Empty
              icon="▣"
              title="Select or create a UI project"
              hint="Import a UI screenshot or sketch; NEXUS detects frames, buttons, labels and palette, lets you visually edit the canvas, and emits responsive adaptive Studio Luau."
            />
          </Panel>
        ) : (
          <>
            <Panel
              title={active.name}
              actions={
                <div className="flex items-center gap-2 flex-wrap">
                  <Button onClick={() => void analyze('local-analyzer')} disabled={busy}>
                    {busy ? <Spinner /> : 'Heuristic Analyze'}
                  </Button>
                  <Button onClick={() => void analyze('agent-vision')} disabled={busy}>
                    Vision Agent
                  </Button>
                  <Button onClick={() => void showLuau(layoutMode)}>
                    Emit Luau
                  </Button>
                  <Button variant="primary" onClick={() => void pushToStudio()} disabled={busy}>
                    Push to Studio 🚀
                  </Button>
                </div>
              }
            >
              {active.tree ? (
                <div className="flex flex-col gap-4">
                  {/* Interactive Visual Canvas */}
                  <VisualUiCanvas
                    tree={active.tree as UiElementTree}
                    onChange={(next) => void handleTreeChange(next)}
                    screenshotUrl={active.screenshotPath ? `file://${active.screenshotPath}` : null}
                    selectedId={selectedElementId}
                    onSelect={setSelectedElementId}
                  />

                  {/* Studio Visual Verification Result Banner */}
                  {verification && (
                    <div className="p-4 rounded-xl bg-ok/10 border border-ok/30 flex flex-col gap-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Badge tone="ok">Studio Verified ✓</Badge>
                          <span className="text-[13px] font-semibold text-text">{verification.details}</span>
                        </div>
                        <Button variant="ghost" onClick={() => setVerification(null)}>Dismiss</Button>
                      </div>

                      {verification.screenCapture && (
                        <div className="flex flex-col gap-2">
                          <span className="text-[11px] font-mono text-dim">Live Studio Viewport Capture:</span>
                          <img
                            src={verification.screenCapture}
                            alt="Studio Screen Capture"
                            className="max-h-64 rounded-lg border border-line object-contain bg-black/50"
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <Empty
                  icon="✧"
                  title="Not analyzed yet"
                  hint="Run heuristic contour analysis or the vision agent above to detect UI elements."
                />
              )}
            </Panel>

            {/* Generated Luau Panel */}
            {luau && (
              <Panel
                title="Generated Adaptive Studio Luau"
                actions={
                  <div className="flex items-center gap-2">
                    <select
                      value={layoutMode}
                      onChange={(e) => {
                        const m = e.target.value as 'adaptive' | 'offset'
                        setLayoutMode(m)
                        void showLuau(m)
                      }}
                      className="bg-panel2 text-[12px] font-mono px-2 py-1 rounded-lg border border-line"
                    >
                      <option value="adaptive">Adaptive Scale + Constraints (Responsive)</option>
                      <option value="offset">Pixel Offsets (Fixed 1280x720)</option>
                    </select>
                    <Button onClick={() => void navigator.clipboard.writeText(luau)}>
                      Copy Script
                    </Button>
                  </div>
                }
              >
                <pre className="font-mono text-[12px] whitespace-pre-wrap max-h-80 overflow-auto bg-bg rounded-lg p-3 border border-line/60">
                  {luau}
                </pre>
              </Panel>
            )}
          </>
        )}
      </div>
    </div>
  )
}
