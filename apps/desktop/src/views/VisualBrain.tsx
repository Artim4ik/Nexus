import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Empty, Select, Spinner } from '../components/ui'
import type { CodeGraph } from '@nexus/shared'
import type { GraphView } from '../../shared/knowledge-ipc'

type Mode = 'native' | 'graphify' | 'combined' | 'teammate'
/** Common shape for the three overlays; provenance only exists on Graphify/combined edges. */
interface Shown {
  nodes: Array<{ id: string; kind: string; name: string; filePath?: string; instancePath?: string; line?: number; source?: string }>
  edges: Array<{ from: string; to: string; kind: string; provenance?: string; filePath?: string; line?: number }>
}
const PROV_COLORS: Record<string, string> = { EXTRACTED: 'var(--graph-line)', INFERRED: 'var(--graph-inferred)', AMBIGUOUS: 'var(--graph-ambiguous)', NEXUS_VERIFIED: 'var(--graph-verified)', NEXUS_NATIVE: 'var(--graph-line)' }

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
  symbol: '#6f7dff',
  concept: '#4a5264',
}

/** Lightweight SVG force-free layout: group nodes radially by kind. */
function GraphSvg({ graph, onSelect, selected }: { graph: Shown; onSelect: (id: string) => void; selected: string | null }) {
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
        return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={PROV_COLORS[e.provenance ?? 'NEXUS_NATIVE'] ?? 'var(--graph-line)'} strokeWidth={1} strokeDasharray={e.provenance === 'INFERRED' || e.provenance === 'AMBIGUOUS' ? '3 2' : undefined} />
      })}
      {graph.nodes.map((n) => {
        const p = pos.get(n.id)
        if (!p) return null
        const r = n.kind === 'analytics_event' || n.kind === 'remote_event' ? 5 : 7
        return (
          <g key={n.id} onClick={() => onSelect(n.id)} className="cursor-pointer">
            <circle cx={p.x} cy={p.y} r={selected === n.id ? r + 3 : r} fill={KIND_COLORS[n.kind] ?? '#9aa3b2'} opacity={selected && selected !== n.id ? 0.35 : 1} stroke={n.source === 'both' ? '#fff' : undefined} strokeWidth={n.source === 'both' ? 1.2 : 0} />
            <text x={p.x} y={p.y - 10} textAnchor="middle" fontSize={8} fill="var(--color-dim)">{n.name.slice(0, 22)}</text>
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
  const [mode, setMode] = useState<Mode>('native')
  const [overlay, setOverlay] = useState<GraphView | null>(null)
  const [remoteSnapshot, setRemoteSnapshot] = useState<{ machineName: string; nodes: any[]; edges: any[] } | null>(null)

  useEffect(() => {
    void window.nexus.projects.list().then((ps) => {
      setProjects(ps as never)
      if (ps[0]) setProjectId(ps[0].id)
    })
  }, [])

  useEffect(() => {
    if (!projectId) return
    void window.nexus.projects.getGraph(projectId).then((g) => setGraph(g as CodeGraph | null))
    void window.nexus.knowledge.getRemoteGraph(projectId).then((s) => setRemoteSnapshot(s as any))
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

  useEffect(() => {
    setOverlay(null)
    if (!projectId || mode === 'native' || mode === 'teammate') return
    void window.nexus.knowledge.graphify.view(projectId, mode).then(setOverlay)
  }, [projectId, mode])

  const teammateShown: Shown | null = remoteSnapshot
    ? {
        nodes: remoteSnapshot.nodes.map((n: any) => ({
          id: String(n.id ?? n.name),
          kind: String(n.kind ?? 'module'),
          name: String(n.name ?? n.label ?? n.id),
          filePath: n.filePath ?? n.source_file,
          instancePath: n.instancePath,
          source: 'teammate',
        })),
        edges: remoteSnapshot.edges.map((e: any) => ({
          from: String(e.from ?? e.source),
          to: String(e.to ?? e.target),
          kind: String(e.kind ?? e.relation ?? 'dependency'),
          provenance: 'EXTRACTED',
        })),
      }
    : null

  const shown: Shown | null =
    mode === 'native'
      ? graph
      : mode === 'teammate'
      ? teammateShown
      : overlay?.available
      ? overlay.view
      : null
  const selectedNode = shown?.nodes.find((n) => n.id === selected)

  return (
    <div className="view-stack">
      <div className="flex items-end gap-2">
        <Select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </Select>
        <Button variant="primary" onClick={() => void analyze()} disabled={!projectId || busy}>
          {busy ? <Spinner /> : 'Re-index project'}
        </Button>
        <Select value={mode} onChange={(e) => { setSelected(null); setMode(e.target.value as Mode) }}>
          <option value="native">Native NEXUS graph</option>
          <option value="graphify">Graphify graph</option>
          <option value="combined">Combined</option>
          {remoteSnapshot && <option value="teammate">Teammate graph (from {remoteSnapshot.machineName})</option>}
        </Select>
        {remoteSnapshot && <Badge tone="accent">from {remoteSnapshot.machineName}</Badge>}
        {shown && <Badge tone="accent">{shown.nodes.length} nodes · {shown.edges.length} edges</Badge>}
        {overlay?.available && <Badge tone={overlay.graph.status === 'ready' ? 'ok' : 'warn'}>graphify {overlay.graph.status}{overlay.graph.stale ? ' · stale' : ''}</Badge>}
        {graph && graph.warnings.length > 0 && <Badge tone="warn">{graph.warnings.length} warnings</Badge>}
      </div>

      <Panel title="Dependency graph">
        {!shown ? (
          <Empty icon="✳" title={mode === 'native' ? 'No index yet' : 'No Graphify graph'} hint={mode === 'native' ? 'Index a project to map Luau requires, RemoteEvents, DataStores and analytics events' : overlay && !overlay.available ? overlay.reason : 'Loading…'} />
        ) : (
          <GraphSvg graph={shown} onSelect={setSelected} selected={selected} />
        )}
        {overlay?.available && overlay.nativeMissing && <div className="text-[12px] text-warn mt-2">Native graph not indexed yet — combined view shows Graphify only. Click Re-index project.</div>}
        {overlay?.available && overlay.gaps.length > 0 && <div className="text-[12px] text-warn mt-2">Graphify missed {overlay.gaps.length} function(s) NEXUS found (incomplete Luau extraction): {overlay.gaps.slice(0, 6).map((g) => g.name).join(', ')}</div>}
        {overlay?.available && overlay.view.conflicts.length > 0 && (
          <details className="text-[12px] text-dim mt-2"><summary className="cursor-pointer text-warn">{overlay.view.conflicts.length} conflicting relationship(s)</summary>{overlay.view.conflicts.map((c, i) => <div key={i}>{c}</div>)}</details>
        )}
        {mode !== 'native' && <div className="text-[12px] text-dim mt-2">Edges: solid = EXTRACTED / native, dashed = INFERRED or AMBIGUOUS (Graphify labels), green = NEXUS_VERIFIED (native analyzer and Graphify agree). White ring = node found by both.</div>}
      </Panel>

      {selectedNode && (
        <Panel title={`Node — ${selectedNode.name}`}>
          <div className="grid grid-cols-2 gap-2 text-[13px]">
            <div className="text-dim">kind</div><div><Badge>{selectedNode.kind}</Badge></div>
            {selectedNode.instancePath && (<><div className="text-dim">instance path</div><div className="font-mono text-[12px]">{selectedNode.instancePath}</div></>)}
            {selectedNode.filePath && (<><div className="text-dim">file</div><div className="font-mono text-[12px]">{selectedNode.filePath}{selectedNode.line ? `:${selectedNode.line}` : ''}</div></>)}
            {selectedNode.source && (<><div className="text-dim">found by</div><div><Badge>{selectedNode.source}</Badge></div></>)}
          </div>
          {shown && (
            <div className="mt-3 flex flex-col gap-1">
              <div className="text-[12px] uppercase text-dim">connections</div>
              {shown.edges.filter((e) => e.from === selected || e.to === selected).map((e, i) => {
                const other = shown.nodes.find((n) => n.id === (e.from === selected ? e.to : e.from))
                return (
                  <div key={i} className="text-[12px] text-dim flex gap-2 items-center">
                    <Badge tone="accent">{e.kind}</Badge>
                    {e.provenance && <Badge tone={e.provenance === 'EXTRACTED' || e.provenance === 'NEXUS_VERIFIED' ? 'ok' : e.provenance === 'NEXUS_NATIVE' ? 'dim' : 'warn'}>{e.provenance}</Badge>}
                    {e.filePath && <span className="font-mono text-[12px]">{e.filePath}{e.line ? `:${e.line}` : ''}</span>}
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
