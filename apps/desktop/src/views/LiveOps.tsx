import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Empty, Spinner, Input } from '../components/ui'
type FunnelView = {
  totalSessions: number
  steps: Array<{ index: number; event: string; label: string; reached: number; droppedHere: number; dropRate: number; conversionFromStart: number }>
}
import type { InvestigationRow } from '../../shared/ipc'
import { AnalyticsSetupPanel } from './AnalyticsSetup'

export function LiveOpsView() {
  const [funnel, setFunnel] = useState<FunnelView | null>(null)
  const [funnelLoading, setFunnelLoading] = useState(false)
  const [investigations, setInvestigations] = useState<InvestigationRow[]>([])
  const [newTitle, setNewTitle] = useState('')
  const [mapped, setMapped] = useState<Record<string, Array<{ nodeId: string; name: string; kind: string; instancePath?: string }>>>({})
  const [glossary, setGlossary] = useState<Record<string, { meaning: string; fixHint?: string }>>({})
  const [analyzing, setAnalyzing] = useState<string | null>(null)
  const [analysis, setAnalysis] = useState<Record<string, { taskId: string; result?: string; status?: string }>>({})

  const reload = () => void window.nexus.liveops.investigations.list().then(setInvestigations)
  useEffect(reload, [])
  useEffect(() => {
    void window.nexus.liveops.glossary.get().then(setGlossary)
    const off = window.nexusEvents.onTaskChanged((t) => {
      setAnalysis((prev) => {
        const entry = Object.entries(prev).find(([, v]) => v.taskId === t.id)
        if (!entry) return prev
        return { ...prev, [entry[0]]: { ...entry[1], status: t.status, result: t.resultText ?? entry[1].result } }
      })
    })
    return off
  }, [])

  const saveGlossary = async (event: string, meaning: string, fixHint: string) => {
    const next = await window.nexus.liveops.glossary.set(event, meaning.trim() ? { meaning: meaning.trim(), fixHint: fixHint.trim() || undefined } : null)
    setGlossary(next)
  }

  const aiAnalyze = async (event: string, stats: string) => {
    setAnalyzing(event)
    try {
      const task = await window.nexus.liveops.aiAnalyze(event, stats)
      setAnalysis((prev) => ({ ...prev, [event]: { taskId: task.id, status: 'running' } }))
    } catch (e) {
      alert(String(e))
    } finally {
      setAnalyzing(null)
    }
  }

  const loadFunnel = async () => {
    setFunnelLoading(true)
    try {
      setFunnel(await window.nexus.liveops.funnel('onboarding'))
    } finally {
      setFunnelLoading(false)
    }
  }

  const createInvestigation = async () => {
    if (!newTitle.trim() || !funnel) return
    const worst = [...funnel.steps].sort((a, b) => b.dropRate - a.dropRate)[0]
    await window.nexus.liveops.investigations.create(newTitle.trim(), worst?.event ?? null)
    setNewTitle('')
    reload()
  }

  /** Closed loop: research → implementation (gate) → QA tasks from an investigation. */
  const runDebugging = async (inv: InvestigationRow) => {
    const funnelData = funnel
    if (!funnelData) return
    const context = funnelData.steps.map((s) => `${s.label}: ${s.reached} reached, ${s.droppedHere} dropped (${(s.dropRate * 100).toFixed(0)}%)`).join('\n')
    const project = (await window.nexus.projects.list())[0]
    if (!project) {
      alert('Add a project first (Projects view) so agents have a working directory.')
      return
    }
    await window.nexus.liveops.investigations.update(inv.id, { status: 'diagnosing' })
    // dispatch the chain directly as orchestrated tasks
    const research = await window.nexus.tasks.create({
      title: `[Research] ${inv.title}`,
      role: 'research',
      cwd: project.rootPath,
      prompt: `Players drop off at funnel event "${inv.funnelStepEvent ?? 'unknown'}".\n\nFunnel data:\n${context}\n\nDiagnose likely causes from the codebase. Distinguish confirmed defects from hypotheses.`,
      description: '',
      dependsOn: [],
      needsApproval: false,
    })
    const impl = await window.nexus.tasks.create({
      title: `[Implement] ${inv.title}`,
      role: 'implementation',
      cwd: project.rootPath,
      prompt: `Implement a minimal safe fix for the "${inv.funnelStepEvent ?? 'unknown'}" drop-off per the research report.`,
      description: '',
      dependsOn: [research.id],
      needsApproval: true,
    })
    await window.nexus.tasks.create({
      title: `[QA] ${inv.title}`,
      role: 'qa',
      cwd: project.rootPath,
      prompt: `Validate the fix for the "${inv.funnelStepEvent ?? 'unknown'}" drop-off. PASS/FAIL with evidence.`,
      description: '',
      dependsOn: [impl.id],
      needsApproval: false,
    })
    await window.nexus.liveops.investigations.update(inv.id, { status: 'fix_ready' })
    reload()
  }

  const mapEventScripts = async (inv: InvestigationRow) => {
    if (!inv.funnelStepEvent) return
    const hits = await window.nexus.liveops.mapEvent(inv.funnelStepEvent)
    setMapped((m) => ({ ...m, [inv.id]: hits as never }))
  }

  return (
    <div className="flex flex-col gap-4 max-w-5xl">
      <div className="grid grid-cols-2 gap-4">
        <Panel
          title="Onboarding funnel"
          actions={<Button onClick={() => void loadFunnel()}>{funnelLoading ? <Spinner /> : 'Refresh'}</Button>}
        >
          {!funnel ? (
            <Empty icon="◭" title="No funnel data yet" hint="Connect the hub with telemetry (Team Workspace) and load" />
          ) : (
            <div className="flex flex-col gap-2">
              {funnel.steps.map((s) => {
                const stats = `${s.label}: ${s.reached} reached, ${s.droppedHere} dropped here (${(s.dropRate * 100).toFixed(0)}% drop rate)`
                const entry = glossary[s.event]
                const result = analysis[s.event]
                return (
                  <div key={s.index} className="flex flex-col gap-1.5 border border-edge rounded-lg p-2 bg-panel2/40">
                    <div className="flex items-center gap-2">
                      <div className="w-32 text-[12px] text-dim truncate" title={s.event}>{s.label}</div>
                      <div className="flex-1 h-5 bg-panel2 rounded overflow-hidden">
                        <div
                          className="h-full rounded bar-fill"
                          style={{
                            width: `${Math.max(s.conversionFromStart * 100, 2)}%`,
                            background: s.dropRate > 0.5 ? 'linear-gradient(90deg,#ffb454,#ff6b7a)' : 'linear-gradient(90deg,#5b8cff,#3ecf8e)',
                          }}
                        />
                      </div>
                      <div className="w-24 text-right text-[11px] text-dim">
                        {s.reached} · {(s.dropRate * 100).toFixed(0)}% drop
                      </div>
                      <Button
                        variant={s.dropRate > 0.3 ? 'primary' : 'default'}
                        disabled={analyzing === s.event || s.index === 0}
                        title={entry ? 'Glossary set — AI knows this event' : 'Add a glossary meaning below for best results'}
                        onClick={() => void aiAnalyze(s.event, stats)}
                      >
                        {analyzing === s.event ? '…' : '🤖 AI'}
                      </Button>
                    </div>
                    <GlossaryRow event={s.event} entry={entry} onSave={saveGlossary} />
                    {result && (
                      <div className="text-[11px] bg-bg rounded-lg border border-edge p-2 max-h-40 overflow-y-auto whitespace-pre-wrap">
                        <span className="text-dim">[{result.status}] </span>
                        {result.result ?? 'AI is analyzing this step with focused context (glossary + linked scripts + funnel stats)…'}
                      </div>
                    )}
                  </div>
                )
              })}
              <div className="text-[11px] text-dim mt-1">{funnel.totalSessions} sessions analyzed</div>
            </div>
          )}
        </Panel>

        <Panel title="New investigation">
          <div className="flex flex-col gap-3">
            <Input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="Tutorial step 4 abandonment" />
            <Button variant="primary" disabled={!newTitle.trim() || !funnel} onClick={() => void createInvestigation()}>
              Create from worst funnel step
            </Button>
            <p className="text-[11px] text-dim">
              The closed loop: funnel drop → Research subagent diagnoses → Implementation drafts a fix in an isolated
              worktree → QA validates → you approve before anything touches Studio.
            </p>
          </div>
        </Panel>
      </div>

      <Panel title={`Investigations (${investigations.length})`}>
        {investigations.length === 0 ? (
          <Empty icon="◌" title="No investigations" />
        ) : (
          <ul className="flex flex-col gap-2">
            {investigations.map((inv) => (
              <li key={inv.id} className="bg-panel2 rounded-lg px-3 py-2.5 flex flex-col gap-2">
                <div className="flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="text-[13px] font-medium truncate">{inv.title}</div>
                    <div className="text-[11px] text-dim">event: {inv.funnelStepEvent ?? '—'}</div>
                  </div>
                  <Badge tone={inv.status === 'closed' ? 'ok' : inv.status === 'fix_ready' ? 'warn' : 'accent'}>{inv.status}</Badge>
                  <Button variant="ghost" onClick={() => void mapEventScripts(inv)}>Map scripts</Button>
                  <Button onClick={() => void runDebugging(inv)}>Run AI debugging</Button>
                </div>
                {mapped[inv.id] && (
                  <div className="flex flex-wrap gap-2">
                    {mapped[inv.id]!.length === 0 && <span className="text-[11px] text-dim">no linked scripts found — index the project in Visual Brain first</span>}
                    {mapped[inv.id]!.map((n) => (
                      <Badge key={n.nodeId} tone="accent">{n.name} · {n.kind}</Badge>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <AnalyticsSetupPanel />
    </div>
  )
}


function GlossaryRow({ event, entry, onSave }: {
  event: string
  entry?: { meaning: string; fixHint?: string }
  onSave: (event: string, meaning: string, fixHint: string) => Promise<void>
}) {
  const [meaning, setMeaning] = useState(entry?.meaning ?? '')
  const [fixHint, setFixHint] = useState(entry?.fixHint ?? '')
  const [dirty, setDirty] = useState(false)
  useEffect(() => {
    setMeaning(entry?.meaning ?? '')
    setFixHint(entry?.fixHint ?? '')
    setDirty(false)
  }, [event, entry?.meaning, entry?.fixHint])
  return (
    <div className="flex items-center gap-1.5">
      <Input
        value={meaning}
        onChange={(e) => { setMeaning(e.target.value); setDirty(true) }}
        placeholder={`что такое «${event}» в этой игре (напр.: бассейн — мини-игра с прыжком, 3-й шаг туториала)`}
        className="flex-1 !text-[11px]"
      />
      <Input
        value={fixHint}
        onChange={(e) => { setFixHint(e.target.value); setDirty(true) }}
        placeholder="подсказка для фикса (необязательно)"
        className="w-52 !text-[11px]"
      />
      {dirty && (
        <Button variant="ok" onClick={() => void onSave(event, meaning, fixHint)}>✓</Button>
      )}
    </div>
  )
}
