import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Empty, Input, Spinner, Field, Select } from '../components/ui'
import type { AgentDiscoverInfo, SnapshotRecord, StudioConnection } from '@nexus/shared'
import { SkillsManager } from '../components/SkillsManager'

export function IntegrationsView() {
  const [agents, setAgents] = useState<AgentDiscoverInfo[]>([])
  const [studio, setStudio] = useState<StudioConnection | null>(null)
  const [snapshots, setSnapshots] = useState<SnapshotRecord[]>([])
  const [url, setUrl] = useState('http://127.0.0.1:43111/mcp')
  const [busy, setBusy] = useState(false)

  const reload = () => {
    void window.nexus.agents.discover().then(setAgents)
    void window.nexus.studio.getStatus().then(setStudio)
    void window.nexus.studio.listSnapshots().then((s) => setSnapshots(s as never))
  }
  useEffect(reload, [])

  const connect = async () => {
    setBusy(true)
    try {
      setStudio(await window.nexus.studio.connect(url))
    } finally {
      setBusy(false)
    }
    reload()
  }

  return (
    <div className="flex flex-col gap-4 max-w-4xl">
      <Panel title="AI agents (native CLI integrations)">
        <ul className="flex flex-col gap-2">
          {agents.map((a) => (
            <li key={a.kind} className="bg-panel2 rounded-lg px-3 py-2.5 flex flex-col gap-1">
              <div className="flex items-center gap-3">
                <span className="text-[13px] font-medium">{a.label}</span>
                <Badge tone={a.installed ? 'ok' : 'bad'}>{a.installed ? (a.authenticated === undefined ? 'installed' : a.authenticated ? 'authenticated' : 'not signed in') : 'not found'}</Badge>
                {a.version && <span className="text-[11px] text-dim font-mono">{a.version}</span>}
                <div className="flex-1" />
                <Button variant="ghost" onClick={reload}>Re-probe</Button>
              </div>
              <div className="flex flex-wrap gap-1">
                {a.capabilities.map((c) => <Badge key={c} tone="accent">{c}</Badge>)}
              </div>
              {a.authHint && <div className="text-[11px] text-dim">{a.authHint}</div>}
              {a.notes.map((n, i) => <div key={i} className="text-[11px] text-dim/70">{n}</div>)}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[11px] text-dim">
          NEXUS drives agents through their official headless CLIs — no API keys, no model-provider accounts.
          Credentials stay inside each agent's own login on this machine.
        </p>
      </Panel>

      <Panel title="Roblox Studio MCP">
        <div className="flex flex-col gap-3">
          <div className="flex gap-2 items-center">
            <Input value={url} onChange={(e) => setUrl(e.target.value)} className="flex-1 font-mono !text-[12px]" />
            <Button variant="primary" onClick={() => void connect()} disabled={busy}>{busy ? <Spinner /> : 'Connect'}</Button>
            {studio?.state === 'connected' && <Button onClick={() => void window.nexus.studio.disconnect().then(setStudio)}>Disconnect</Button>}
          </div>
          {studio && (
            <div className="flex flex-col gap-1.5 text-[12px] text-dim">
              <div>State: <Badge tone={studio.state === 'connected' ? 'ok' : studio.state === 'error' ? 'bad' : 'dim'}>{studio.state}</Badge></div>
              {studio.lastError && <div className="text-bad/80 text-[11px]">{studio.lastError.slice(0, 220)}</div>}
              {studio.tools.length > 0 && (
                <div className="flex flex-wrap gap-1 mt-1">
                  {studio.tools.map((t) => <Badge key={t}>{t}</Badge>)}
                </div>
              )}
            </div>
          )}
          <p className="text-[11px] text-dim">
            Enable in Studio: File → Preferences → Studio → Extensions → MCP Server, then Connect.
            All edits go through the safety pipeline: snapshot → classification → human approval → apply → rollback available.
          </p>
        </div>
      </Panel>

      <SkillsManager />

      <Panel title={`Edit snapshots (${snapshots.length})`} actions={<Button variant="ghost" onClick={reload}>Refresh</Button>}>
        {snapshots.length === 0 ? <Empty icon="⧉" title="No snapshots yet" hint="Snapshots are captured automatically before any consequential Studio edit" /> : (
          <ul className="flex flex-col gap-1.5">
            {snapshots.map((s) => (
              <li key={s.id} className="flex items-center gap-3 bg-panel2 rounded-lg px-3 py-2 text-[12px]">
                <span className="font-mono text-dim truncate flex-1">{s.id.slice(0, 8)} · {s.createdAt.slice(0, 19).replaceAll('T', ' ')}</span>
                <Badge>{s.entries.length} entries</Badge>
                <Button variant="danger" onClick={async () => {
                  try {
                    const r = await window.nexus.studio.rollback(s.id)
                    alert(`Restored ${r.restored} script(s) from snapshot`)
                  } catch (e) { alert(String(e)) }
                }}>Rollback</Button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  )
}
