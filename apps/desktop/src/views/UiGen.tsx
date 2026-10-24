import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Empty, Spinner, Input } from '../components/ui'
import type { UiElement, UiElementTree } from '@nexus/shared'
import type { UiProjectRow } from '../../shared/ipc'

function rgb(v: unknown): string {
  if (!Array.isArray(v)) return '#333'
  const [r, g, b] = v as [number, number, number]
  return `rgb(${r},${g},${b})`
}

function PreviewCanvas({ tree }: { tree: UiElementTree }) {
  const byId = new Map(tree.elements.map((e) => [e.id, e]))
  const render = (el: UiElement, depth = 0): React.ReactNode => (
    <div
      key={el.id}
      style={{
        position: depth === 0 ? 'relative' : 'absolute',
        left: `${el.rect.x * 100}%`,
        top: `${el.rect.y * 100}%`,
        width: `${el.rect.w * 100}%`,
        height: `${el.rect.h * 100}%`,
        background: el.props['BackgroundColor3'] ? rgb(el.props['BackgroundColor3']) : 'transparent',
        border: el.kind === 'Frame' || el.kind === 'TextButton' ? '1px solid rgba(255,255,255,0.08)' : undefined,
        borderRadius: el.kind === 'TextButton' ? 10 : 4,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: 11,
        color: '#e6e9f0',
        opacity: el.props['BackgroundTransparency'] === 1 ? 0.9 : 1,
      }}
    >
      {el.props['Text'] !== undefined ? String(el.props['Text']) : el.name}
      {el.children.map((cid) => {
        const child = byId.get(cid)
        return child ? render(child, depth + 1) : null
      })}
    </div>
  )
  const root = byId.get(tree.rootId)
  return (
    <div className="aspect-[9/16] max-h-[480px] mx-auto rounded-xl border border-edge overflow-hidden bg-[#101318]">
      {root ? render(root) : <Empty icon="▣" title="No tree" />}
    </div>
  )
}

export function UiGenView() {
  const [projects, setProjects] = useState<UiProjectRow[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [luau, setLuau] = useState<string | null>(null)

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
  }

  const analyze = async (prefer: 'agent-vision' | 'local-analyzer') => {
    if (!activeId) return
    setBusy(true)
    try {
      await window.nexus.uigen.analyze(activeId, prefer)
      reload()
    } catch (e) {
      alert(String(e))
    } finally {
      setBusy(false)
    }
  }

  const showLuau = async () => {
    if (!activeId) return
    const res = await window.nexus.uigen.emitLuau(activeId)
    setLuau(res.source)
  }

  return (
    <div className="grid grid-cols-[300px_1fr] gap-4 max-w-6xl">
      <div className="flex flex-col gap-4">
        <Panel title="New from screenshot">
          <div className="flex flex-col gap-2">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Shop UI mock" />
            <Button variant="primary" onClick={() => void create()} disabled={!name.trim()}>Import screenshot…</Button>
          </div>
        </Panel>
        <Panel title={`Projects (${projects.length})`}>
          {projects.length === 0 ? <Empty icon="▣" title="Nothing yet" /> : (
            <ul className="flex flex-col gap-1">
              {projects.map((p) => (
                <li key={p.id}>
                  <button
                    onClick={() => { setActiveId(p.id); setLuau(null) }}
                    className={`w-full text-left px-3 py-2 rounded-lg text-[13px] ${activeId === p.id ? 'bg-accent/15 text-accent' : 'hover:bg-panel2 text-dim'}`}
                  >
                    {p.name}
                    {p.tree && <Badge tone="ok">analyzed</Badge>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <div className="flex flex-col gap-4">
        {!active ? (
          <Panel><Empty icon="▣" title="Select or create a UI project" hint="Import a UI screenshot; NEXUS detects frames, buttons and palette, then emits editable Studio instances" /></Panel>
        ) : (
          <>
            <Panel
              title={active.name}
              actions={
                <>
                  <Button onClick={() => void analyze('local-analyzer')} disabled={busy}>{busy ? <Spinner /> : 'Local analyze'}</Button>
                  <Button onClick={() => void analyze('agent-vision')} disabled={busy}>Vision agent</Button>
                  <Button onClick={() => void showLuau()}>Emit Luau</Button>
                  <Button variant="primary" onClick={async () => {
                    const parent = prompt('Studio parent path (e.g. StarterGui):', 'StarterGui')
                    if (!parent) return
                    const res = await window.nexus.uigen.pushToStudio(activeId!, parent)
                    alert(res.created ? 'Instances created in Studio (benign edits).' : `Failed: ${res.error}`)
                  }}>Push to Studio</Button>
                </>
              }
            >
              {active.tree ? (
                <div className="grid grid-cols-[auto_1fr] gap-6">
                  <PreviewCanvas tree={active.tree as UiElementTree} />
                  <div className="flex flex-col gap-2 min-w-0">
                    <div className="text-[12px] text-dim">
                      {(active.tree as UiElementTree).elements.length} elements · detected by {(active.tree as UiElementTree).detectedBy} · confidence {((active.tree as UiElementTree).confidence * 100).toFixed(0)}%
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {(active.tree as UiElementTree).palette.map((c, i) => (
                        <span key={i} className="size-6 rounded border border-edge" style={{ background: `rgb(${c[0]},${c[1]},${c[2]})` }} title={`rgb(${c.join(',')})`} />
                      ))}
                    </div>
                    <ul className="flex flex-col gap-1 mt-2 max-h-72 overflow-y-auto">
                      {(active.tree as UiElementTree).elements.map((el) => (
                        <li key={el.id} className="flex items-center gap-2 text-[12px] bg-panel2 rounded px-2 py-1">
                          <span className="size-3 rounded" style={{ background: el.props['BackgroundColor3'] ? rgb(el.props['BackgroundColor3']) : '#333' }} />
                          <span className="truncate flex-1">{el.name}</span>
                          <Badge>{el.kind}</Badge>
                          <span className="text-dim text-[10px]">{(el.rect.w * 100).toFixed(0)}×{(el.rect.h * 100).toFixed(0)}%</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              ) : (
                <Empty icon="✧" title="Not analyzed yet" hint="Run local analysis (deterministic) or the vision agent" />
              )}
            </Panel>
            {luau && (
              <Panel title="Generated Luau (paste into Studio or apply via MCP)">
                <pre className="font-mono text-[11px] whitespace-pre-wrap max-h-80 overflow-auto bg-bg rounded-lg p-3 border border-edge">{luau}</pre>
                <div className="mt-2"><Button onClick={() => void navigator.clipboard.writeText(luau)}>Copy</Button></div>
              </Panel>
            )}
          </>
        )}
      </div>
    </div>
  )
}
