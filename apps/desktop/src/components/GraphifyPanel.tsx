import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Spinner } from './ui'
import type { GraphifyStatus } from '../../shared/knowledge-ipc'

const TONE = { ready: 'ok', partial: 'warn', building: 'accent', error: 'bad' } as const

/** Graphify runtime + per-folder graph health (Connected Folders screen). */
export function GraphifyPanel() {
  const g = window.nexus.knowledge.graphify
  const [status, setStatus] = useState<GraphifyStatus | null>(null)
  const [log, setLog] = useState<string[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const reload = () => void g.status().then(setStatus)
  useEffect(() => {
    reload()
    const offL = g.onLog((l) => setLog((x) => [...x.slice(-30), l]))
    const offG = g.onGraph(() => reload())
    return () => { offL(); offG() }
  }, [])

  const act = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key)
    setError(null)
    try { await fn() } catch (e) { setError(String(e instanceof Error ? e.message : e)) }
    setBusy(null)
    reload()
  }

  return (
    <Panel
      title="Graphify code graph"
      actions={status && !status.installed
        ? <Button variant="primary" disabled={!!busy} onClick={() => void act('install', () => g.install())}>{busy === 'install' ? <Spinner /> : 'Install Graphify (local, no API key)'}</Button>
        : undefined}
    >
      <div className="flex flex-col gap-2 text-[12px]">
        <div className="flex items-center gap-2">
          <Badge tone={status?.installed ? 'ok' : 'warn'}>{status ? (status.installed ? `graphifyy ${status.version}` : 'not installed') : '…'}</Badge>
          {status?.installed && <Badge tone={status.mcp ? 'ok' : 'warn'}>{status.mcp ? 'MCP server available' : 'MCP extra missing'}</Badge>}
          <span className="text-dim">Runs locally in a NEXUS-managed Python environment. Graph files are stored by NEXUS, never inside your folders.</span>
        </div>
        {error && <div className="text-bad font-mono whitespace-pre-wrap">{error}</div>}
        {busy === 'install' && <pre className="text-[11px] text-dim max-h-32 overflow-auto">{log.join('\n')}</pre>}
        {status?.graphs.map(({ folderId, label, graph }) => {
          const warnings = graph ? (JSON.parse(graph.warnings) as string[]) : []
          const gaps = graph ? (JSON.parse(graph.gaps) as Array<{ path: string; name: string; line: number }>) : []
          return (
            <div key={folderId} className="bg-panel2 rounded-lg px-3 py-2 flex flex-col gap-1">
              <div className="flex items-center gap-2">
                <span className="font-medium">{label}</span>
                {graph ? <Badge tone={TONE[graph.status]}>{graph.status}</Badge> : <Badge>no graph</Badge>}
                {graph?.stale && <Badge tone="warn">stale</Badge>}
                {graph && <span className="text-dim">{graph.nodes} nodes · {graph.edges} edges · {graph.duration_ms ?? '?'} ms · {graph.built_at ? new Date(graph.built_at).toLocaleString() : 'never built'}</span>}
                <span className="flex-1" />
                <Button disabled={!status.installed || !!busy} onClick={() => void act(folderId, () => g.rebuild(folderId))}>{busy === folderId ? <Spinner /> : 'Rebuild graph'}</Button>
              </div>
              {graph?.error && <div className="text-bad font-mono text-[11px] whitespace-pre-wrap max-h-24 overflow-auto">{graph.error}</div>}
              {warnings.length > 0 && <div className="text-warn text-[11px]">{warnings.slice(0, 4).join(' · ')}</div>}
              {gaps.length > 0 && (
                <div className="text-[11px] text-dim">
                  Not extracted by Graphify but found by NEXUS ({gaps.length}): {gaps.slice(0, 8).map((x) => `${x.name} (${x.path}:${x.line})`).join(', ')}{gaps.length > 8 ? '…' : ''}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </Panel>
  )
}
