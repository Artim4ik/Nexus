import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Empty, Select, Spinner } from '../components/ui'
import type { CodeGraph } from '@nexus/shared'

const KIND_COLORS: Record<string, string> = {
  module: '#5b8cff',
  script: '#3ecf8e',
  localscript: '#8b5bff',
  remote_event: '#ffb454',
  remote_function: '#ff9f45',
  ui_controller: '#ff6bd6',
  gameplay_system: '#3ecf8e',
  datastore: '#ff6b7a',
  analytics_event: '#ffd454',
  service: '#4a5264',
  file: '#9aa3b2',
}

/** Lightweight SVG force-free layout: group nodes radially by kind. */
function GraphSvg({ graph, onSelect, selected }: { graph: CodeGraph; onSelect: (id: string) => void; selected: string | null }) {
  const byKind = new Map<string, string[]>()
  for (const n of graph.nodes) {
    const arr = byKind.get(n.kind) ?? []
    arr.push(n.id)
    byKind.set(n.kind, arr)
  }
  const pos = new Map<string, { x: number; y: number }>()
  const cx = 400
  const cy = 300
  let ring = 0
  for (const [kind, ids] of byKind) {
    const radius = 80 + ring * 90
    ids.forEach((id, i) => {
      const angle = (i / ids.length) * Math.PI * 2 + ring * 0.7
      pos.set(id, { x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) })
    })
    ring++
  }
  return (
    <svg viewBox="0 0 800 600" className="w-full rounded-lg bg-bg">
      {graph.edges.map((e, i) => {
        const a = pos.get(e.from)
        const b = pos.get(e.to)
        if (!a || !b) return null
        return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#232836" strokeWidth={1} />
      })}
      {graph.nodes.map((n) => {
        const p = pos.get(n.id)
        if (!p) return null
        const r = n.kind === 'analytics_event' || n.kind === 'remote_event' ? 5 : 7
        return (
          <g key={n.id} onClick={() => onSelect(n.id)} className="cursor-pointer">
            <circle cx={p.x} cy={p.y} r={selected === n.id ? r + 3 : r} fill={KIND_COLORS[n.kind] ?? '#9aa3b2'} opacity={selected && selected !== n.id ? 0.35 : 1} />
            <text x={p.x} y={p.y - 10} textAnchor="middle" fontSize={8} fill="#9aa3b2">{n.name.slice(0, 22)}</text>
          </g>
        )
      })}
    </svg>
  )
}

export function VisualBrainView() {
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([])
  const [projectId, setProjectId] = useState('')
  const [graph, setGraph] = useState<CodeGraph | null>(null)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)

  useEffect(() => {
    void window.nexus.projects.list().then((ps) => {
      setProjects(ps as never)
      if (ps[0]) setProjectId(ps[0].id)
    })
  }, [])

  useEffect(() => {
    if (!projectId) return
    void window.nexus.projects.getGraph(projectId).then((g) => setGraph(g as CodeGraph | null))
  }, [projectId])

  const analyze = async () => {
    if (!projectId) return
    setBusy(true)
    try {
      setGraph((await window.nexus.projects.analyze(projectId)) as CodeGraph)
    } finally {
      setBusy(false)
    }
  }

  const selectedNode = graph?.nodes.find((n) => n.id === selected)

  return (
    <div className="flex flex-col gap-4 max-w-5xl">
      <div className="flex items-end gap-2">
        <Select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <Button variant="primary" onClick={() => void analyze()} disabled={!projectId || busy}>
          {busy ? <Spinner /> : 'Re-index project'}
        </Button>
        {graph && <Badge tone="accent">{graph.nodes.length} nodes · {graph.edges.length} edges</Badge>}
        {graph && graph.warnings.length > 0 && <Badge tone="warn">{graph.warnings.length} warnings</Badge>}
      </div>

      <Panel title="Dependency graph">
        {!graph ? (
          <Empty icon="✳" title="No index yet" hint="Index a project to map Luau requires, RemoteEvents, DataStores and analytics events" />
        ) : (
          <GraphSvg graph={graph} onSelect={setSelected} selected={selected} />
        )}
      </Panel>

      {selectedNode && (
        <Panel title={`Node — ${selectedNode.name}`}>
          <div className="grid grid-cols-2 gap-2 text-[13px]">
            <div className="text-dim">kind</div><div><Badge>{selectedNode.kind}</Badge></div>
            {selectedNode.instancePath && (<><div className="text-dim">instance path</div><div className="font-mono text-[12px]">{selectedNode.instancePath}</div></>)}
            {selectedNode.filePath && (<><div className="text-dim">file</div><div className="font-mono text-[12px]">{selectedNode.filePath}</div></>)}
          </div>
          {graph && (
            <div className="mt-3 flex flex-col gap-1">
              <div className="text-[11px] uppercase text-dim">connections</div>
              {graph.edges.filter((e) => e.from === selected || e.to === selected).map((e, i) => {
                const other = graph.nodes.find((n) => n.id === (e.from === selected ? e.to : e.from))
                return (
                  <div key={i} className="text-[12px] text-dim flex gap-2 items-center">
                    <Badge tone="accent">{e.kind}</Badge>
                    <span className="cursor-pointer hover:text-text" onClick={() => setSelected(e.from === selected ? e.to : e.from)}>{other?.name}</span>
                  </div>
                )
              })}
            </div>
          )}
        </Panel>
      )}
    </div>
  )
}
