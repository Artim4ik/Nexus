import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Select, Input, Field, Empty, Spinner } from '../components/ui'
import type { AgentDiscoverInfo, SubagentRole, TaskRecord } from '@nexus/shared'

const ROLE_OPTIONS: Array<{ role: SubagentRole; label: string }> = [
  { role: 'research', label: 'Research & Architecture (read-only)' },
  { role: 'implementation', label: 'Implementation (writes in worktree)' },
  { role: 'qa', label: 'QA & Validation (read-only)' },
]

export function CommandCenterView() {
  const [agents, setAgents] = useState<AgentDiscoverInfo[]>([])
  const [tasks, setTasks] = useState<TaskRecord[]>([])
  const [projects, setProjects] = useState<Array<{ id: string; name: string; rootPath: string }>>([])
  const [title, setTitle] = useState('')
  const [prompt, setPrompt] = useState('')
  const [role, setRole] = useState<SubagentRole>('research')
  const [projectId, setProjectId] = useState('')
  const [approval, setApproval] = useState(true)
  const [busy, setBusy] = useState(false)
  const [openTask, setOpenTask] = useState<string | null>(null)
  const [logs, setLogs] = useState<Array<{ type: string; text?: string; ts: number }>>([])

  const reload = () => {
    void window.nexus.agents.discover().then(setAgents)
    void window.nexus.tasks.list().then(setTasks)
    void window.nexus.projects.list().then((p) => setProjects(p as never))
  }
  useEffect(() => {
    reload()
    const off = window.nexusEvents.onTaskChanged(() => reload())
    return off
  }, [])

  useEffect(() => {
    if (!openTask) return
    void window.nexus.tasks.agentLogs(openTask).then((ls) =>
      setLogs(ls.map((e) => ({ type: e.type, text: 'text' in e ? e.text : 'tool' in e ? e.tool : '', ts: e.ts }))),
    )
  }, [openTask, tasks])

  const create = async () => {
    if (!title.trim() || !projectId) return
    setBusy(true)
    try {
      const project = projects.find((p) => p.id === projectId)
      await window.nexus.tasks.create({
        title,
        role,
        prompt,
        cwd: project?.rootPath,
        needsApproval: approval,
        description: '',
        dependsOn: [],
      })
      setTitle('')
      setPrompt('')
      reload()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid grid-cols-[380px_1fr] gap-4 max-w-6xl">
      <div className="flex flex-col gap-4">
        <Panel title="Dispatch task">
          <div className="flex flex-col gap-3">
            <Field label="Title">
              <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Diagnose tutorial drop-off" />
            </Field>
            <Field label="Subagent role">
              <Select value={role} onChange={(e) => setRole(e.target.value as SubagentRole)}>
                {ROLE_OPTIONS.map((r) => <option key={r.role} value={r.role}>{r.label}</option>)}
              </Select>
            </Field>
            <Field label="Project (working directory)">
              <Select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">— select project —</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
            </Field>
            <Field label="Instructions">
              <textarea rows={5} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="What should the subagent do?" />
            </Field>
            <label className="flex items-center gap-2 text-[13px] text-dim">
              <input type="checkbox" checked={approval} onChange={(e) => setApproval(e.target.checked)} className="!p-0 size-3.5" />
              Require my approval before the agent starts
            </label>
            <Button variant="primary" disabled={!title.trim() || !projectId || busy} onClick={() => void create()}>
              {busy ? <Spinner /> : 'Dispatch subagent'}
            </Button>
          </div>
        </Panel>

        <Panel title="Connected agents">
          <ul className="flex flex-col gap-2">
            {agents.map((a) => (
              <li key={a.kind} className="flex items-center justify-between bg-panel2 rounded-lg px-3 py-2 text-[13px]">
                <div className="min-w-0">
                  <div className="truncate">{a.label}</div>
                  <div className="text-[11px] text-dim truncate">{a.version ?? a.notes[0] ?? ''}</div>
                </div>
                <Badge tone={a.installed ? 'ok' : 'bad'}>{a.installed ? 'ready' : 'missing'}</Badge>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <Panel title="Task graph">
        {tasks.length === 0 ? (
          <Empty icon="⌘" title="No tasks yet" hint="Dispatch the first subagent task on the left" />
        ) : (
          <ul className="flex flex-col gap-2">
            {tasks.map((t) => (
              <li key={t.id} className="bg-panel2 rounded-lg overflow-hidden">
                <div className="flex items-center gap-3 px-3 py-2">
                  <button className="flex-1 text-left min-w-0" onClick={() => setOpenTask(openTask === t.id ? null : t.id)}>
                    <div className="text-[13px] truncate">{t.title}</div>
                    <div className="text-[11px] text-dim">
                      {t.role} · depends on {t.dependsOn.length} · {t.agentKind ?? 'unassigned'}
                    </div>
                  </button>
                  <StatusBadge status={t.status} />
                  {t.status === 'awaiting_approval' && (
                    <>
                      <Button variant="ok" onClick={() => void window.nexus.tasks.approve(t.id).then(reload)}>Approve</Button>
                      <Button variant="danger" onClick={() => void window.nexus.tasks.reject(t.id).then(reload)}>Reject</Button>
                    </>
                  )}
                  {t.status === 'running' && (
                    <Button variant="danger" onClick={() => void window.nexus.tasks.cancel(t.id).then(reload)}>Cancel</Button>
                  )}
                  {['failed', 'cancelled', 'rejected'].includes(t.status) && (
                    <Button onClick={() => void window.nexus.tasks.retry(t.id).then(reload)}>Retry</Button>
                  )}
                </div>
                {openTask === t.id && (
                  <div className="border-t border-edge px-3 py-2 max-h-64 overflow-y-auto font-mono text-[11px] leading-relaxed">
                    {logs.length === 0 && <div className="text-dim">no agent output yet</div>}
                    {logs.map((l, i) => (
                      <div key={i} className="text-dim/80 whitespace-pre-wrap break-all">{l.text}</div>
                    ))}
                    {t.resultText && <div className="mt-2 pt-2 border-t border-edge whitespace-pre-wrap">{t.resultText}</div>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  )
}

export function StatusBadge({ status }: { status: TaskRecord['status'] }) {
  const tone = { done: 'ok', failed: 'bad', running: 'accent', awaiting_approval: 'warn', cancelled: 'dim', rejected: 'bad', pending: 'dim', ready: 'accent' }[status] as 'ok' | 'bad' | 'accent' | 'warn' | 'dim'
  return <Badge tone={tone}>{status.replaceAll('_', ' ')}</Badge>
}
