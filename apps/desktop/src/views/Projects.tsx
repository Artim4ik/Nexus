import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Input, Empty, Spinner, Field } from '../components/ui'
import type { CodeGraph } from '@nexus/shared'
import type { ProjectRow } from '../../shared/ipc'

export function ProjectsView() {
  const [projects, setProjects] = useState<ProjectRow[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [graphInfo, setGraphInfo] = useState<Record<string, { nodes: number; edges: number }>>({})

  const reload = () => {
    void window.nexus.projects.list().then(setProjects)
  }
  useEffect(reload, [])

  const create = async () => {
    if (!name.trim()) return
    const rootPath = await window.nexus.pickDirectory()
    if (!rootPath) return
    await window.nexus.projects.create(name.trim(), rootPath)
    setName('')
    reload()
  }

  const analyze = async (id: string) => {
    setBusy(id)
    try {
      const graph = (await window.nexus.projects.analyze(id)) as CodeGraph
      setGraphInfo((g) => ({ ...g, [id]: { nodes: graph.nodes.length, edges: graph.edges.length } }))
    } catch (e) {
      alert(String(e))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="flex flex-col gap-4 max-w-4xl">
      <Panel title="Add project">
        <div className="flex gap-2 items-end">
          <Field label="Project name">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="My Roblox Game" />
          </Field>
          <Button variant="primary" onClick={() => void create()} disabled={!name.trim()}>Choose folder…</Button>
        </div>
      </Panel>

      <Panel title={`Projects (${projects.length})`}>
        {projects.length === 0 ? (
          <Empty icon="❖" title="No projects" hint="Add a folder containing your Roblox Luau sources (Rojo-style trees work best)" />
        ) : (
          <ul className="flex flex-col gap-2">
            {projects.map((p) => (
              <li key={p.id} className="flex items-center gap-3 bg-panel2 rounded-lg px-3 py-2.5">
                <div className="flex-1 min-w-0">
                  <div className="text-[13px] font-medium">{p.name}</div>
                  <div className="text-[11px] text-dim truncate font-mono">{p.rootPath}</div>
                </div>
                {graphInfo[p.id] && (
                  <Badge tone="accent">{graphInfo[p.id]!.nodes} nodes · {graphInfo[p.id]!.edges} edges</Badge>
                )}
                <Button onClick={() => void analyze(p.id)} disabled={busy === p.id}>
                  {busy === p.id ? <Spinner /> : 'Index'}
                </Button>
                <Button variant="ghost" onClick={() => void window.nexus.openPath(p.rootPath)}>Open</Button>
                <Button variant="ghost" onClick={() => void window.nexus.projects.remove(p.id).then(reload)}>✕</Button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  )
}
