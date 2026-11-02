import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Select, Input, Field, Empty, Spinner } from '../components/ui'
import type { AgentDiscoverInfo, SubagentRole, TaskRecord } from '@nexus/shared'
import { HarnessObservability, type HarnessWorkerStatus } from '../components/HarnessObservability'
import { ChatGptFreeHarnessPanel } from '../components/ChatGptFreeHarness'
import { buildChatGptAdvisoryBrief } from '../lib/chatgpt-handoff'

const AGENT_ROLES: SubagentRole[] = ['orchestrator', 'research', 'implementation', 'qa']

const ROLE_OPTIONS: Array<{ role: SubagentRole; label: string }> = [
  { role: 'research', label: 'Research & Architecture (read-only)' },
  { role: 'implementation', label: 'Implementation (writes in worktree)' },
  { role: 'qa', label: 'QA & Validation (read-only)' },
]

function toHarnessStatus(status: TaskRecord['status']): HarnessWorkerStatus {
  switch (status) {
    case 'pending': return 'queued'
    case 'awaiting_approval': return 'blocked'
    case 'rejected': return 'failed'
    default: return status
  }
}

export function CommandCenterView() {
  // ChatGPT Free coordinates browser conversations via the private GitHub
  // relay. It MUST remain separate from the executable Claude/Codex CLI list.
  const [masterMode, setMasterMode] = useState<'cli' | 'chatgpt-free'>('cli')
  const [agents, setAgents] = useState<AgentDiscoverInfo[]>([])
  const [agentPreferences, setAgentPreferences] = useState<Record<SubagentRole, string>>({
    orchestrator: '', research: '', implementation: '', qa: '',
  })
  const [agentPreferenceError, setAgentPreferenceError] = useState('')
  const [savingPreference, setSavingPreference] = useState(false)
  const [tasks, setTasks] = useState<TaskRecord[]>([])
  const [projects, setProjects] = useState<Array<{ id: string; name: string; rootPath: string }>>([])
  const [title, setTitle] = useState('')
  const [prompt, setPrompt] = useState('')
  const [role, setRole] = useState<SubagentRole>('research')
  const [projectId, setProjectId] = useState('')
  const [approval, setApproval] = useState(true)
  const [busy, setBusy] = useState(false)
  const [openTask, setOpenTask] = useState<string | null>(null)
  const [logs, setLogs] = useState<Array<{ type: string; text?: string; tool?: string; input?: string; ts: number }>>([])
  const [mergeIds, setMergeIds] = useState<Set<string>>(new Set())
  const [stopped, setStopped] = useState(false)
  const [planRequest, setPlanRequest] = useState('')
  const [planning, setPlanning] = useState(false)
  const [autoStartPlan, setAutoStartPlan] = useState(true)
  const [planNote, setPlanNote] = useState<string | null>(null)
  const [continueQuery, setContinueQuery] = useState('')
  const [continueBusy, setContinueBusy] = useState(false)
  const [chatGptDraft, setChatGptDraft] = useState('')
  const [chatGptNote, setChatGptNote] = useState('')
  const [chatGptBusy, setChatGptBusy] = useState(false)

  const reload = () => {
    void window.nexus.agents.discover().then(setAgents)
    void window.nexus.tasks.list().then(setTasks)
    void window.nexus.projects.list().then((p) => setProjects(p as never))
    void window.nexus.tasks.mergeCandidates().then((c) => setMergeIds(new Set(c.map((t) => t.id))))
  }
  useEffect(() => {
    reload()
    void window.nexus.settings.get('harness.masterMode')
      .then(value => { if (value === 'chatgpt-free' || value === 'cli') setMasterMode(value) })
      .catch(() => undefined)
    void Promise.all(AGENT_ROLES.map(async role => ({
      role, value: (await window.nexus.settings.get(`agent.${role}`)) ?? '',
    }))).then(rows => {
      setAgentPreferences(Object.fromEntries(rows.map(row => [row.role, row.value])) as Record<SubagentRole, string>)
    }).catch(err => setAgentPreferenceError(String(err)))
    const off = window.nexusEvents.onTaskChanged(() => reload())
    return off
  }, [])

  const chooseMasterMode = (mode: 'cli' | 'chatgpt-free') => {
    setMasterMode(mode)
    void window.nexus.settings.set('harness.masterMode', mode).catch(err => {
      setAgentPreferenceError(err instanceof Error ? err.message : String(err))
    })
  }

  const saveAgentPreference = async (selectedRole: SubagentRole, kind: string) => {
    setAgentPreferenceError('')
    if (kind && !agents.some(a => a.kind === kind && a.installed && a.authenticated !== false)) {
      setAgentPreferenceError('Choose an installed and authenticated CLI agent.')
      return
    }
    setSavingPreference(true)
    try {
      await window.nexus.settings.set(`agent.${selectedRole}`, kind)
      setAgentPreferences(prev => ({ ...prev, [selectedRole]: kind }))
    } catch (err) {
      setAgentPreferenceError(err instanceof Error ? err.message : String(err))
    } finally {
      setSavingPreference(false)
    }
  }

  useEffect(() => {
    if (!openTask) return
    void window.nexus.tasks.agentLogs(openTask).then((ls) =>
      setLogs(
        ls.map((e) => ({
          type: e.type,
          text: 'text' in e ? e.text : undefined,
          tool: 'tool' in e ? e.tool : undefined,
          input: 'input' in e ? e.input : undefined,
          ts: e.ts,
        })),
      ),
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

  const plan = async () => {
    const project = projects.find((p) => p.id === projectId) ?? projects[0]
    if (!planRequest.trim() || !project) return
    setPlanning(true)
    setPlanNote(null)
    try {
      const res = await window.nexus.tasks.plan({ request: planRequest, projectRoot: project.rootPath, projectId: project.id })
      setPlanRequest('')
      if (autoStartPlan) {
        await window.nexus.tasks.tick()
        setPlanNote(`Dispatched ${res.tasks.length} task(s). Independent workers run as slots become available; approval-gated steps still pause.`)
      } else {
        setPlanNote(`Plan created: ${res.tasks.length} pending task(s). Review the graph, then run.`)
      }
      reload()
    } catch (e) {
      setPlanNote(`Planner failed: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setPlanning(false)
    }
  }

  const merge = async (id: string) => {
    const res = await window.nexus.tasks.merge(id)
    setPlanNote(res.merged ? `Merged: ${res.message}` : `Merge failed: ${res.message} — a conflict-resolution task was created.`)
    reload()
  }


  const openManualChatGpt = async () => {
    if (!chatGptDraft.trim()) return
    setChatGptBusy(true)
    setChatGptNote('')
    try {
      // Copy only the text the user explicitly reviewed and edited. The user
      // must paste/send themselves; no ChatGPT cookies or tokens are accessed.
      await navigator.clipboard.writeText(chatGptDraft)
      await window.nexus.chatgpt.openNew()
      setChatGptNote('Draft copied. Paste it into ChatGPT and send manually; this is not an executing NEXUS worker.')
    } catch (err) {
      setChatGptNote(`Could not open ChatGPT or copy the text: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setChatGptBusy(false)
    }
  }

  return (
    <>
    <div className="split-view">
      <div className="flex flex-col gap-4">
        <Panel title="Choose Master Orchestrator">
          <div className="flex flex-col gap-2">
            <Field label="Who coordinates this project?">
              <Select aria-label="Master Orchestrator provider" value={masterMode}
                onChange={event => chooseMasterMode(event.target.value as 'cli' | 'chatgpt-free')}>
                <option value="cli">OpenCode (GPT) / Claude Code / Codex — executable CLI orchestration</option>
                <option value="chatgpt-free">ChatGPT Free — GitHub Relay coordinator + chat workers</option>
              </Select>
            </Field>
            <p className="text-[12px] text-dim">
              {masterMode === 'chatgpt-free'
                ? 'Create or attach ChatGPT conversations and review their GitHub reports. Browser chats require a real user turn; they are not autonomous CLI processes.'
                : 'Run local authenticated CLI agents for execution and tests. Select OpenCode for GPT-backed CLI sessions; configure Blender MCP inside the selected project's OpenCode settings.'}
            </p>
          </div>
        </Panel>
        {masterMode === 'chatgpt-free' && <ChatGptFreeHarnessPanel projects={projects} />}
        {masterMode === 'cli' && <>
        <Panel title="NEXUS Harness — Master Orchestrator">
          <div className="flex flex-col gap-3">
            <Field label="Orchestrator CLI — real installed agent">
              <Select aria-label="Orchestrator CLI" value={agentPreferences.orchestrator}
                disabled={savingPreference} onChange={event => void saveAgentPreference('orchestrator', event.target.value)}>
                <option value="">Auto (installed and authenticated CLI)</option>
                {agents.map(agent => (
                  <option key={agent.kind} value={agent.kind}
                    disabled={!agent.installed || agent.authenticated === false}>
                    {agent.label}{!agent.installed ? ' — not installed' : agent.authenticated === false ? ' — not signed in' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            {agentPreferenceError && <p role="alert" className="text-[12px] text-bad">{agentPreferenceError}</p>}
            <Field label="Your goal (orchestrator builds a dependency graph and delegates independent work)">
              <textarea
                rows={3}
                value={planRequest}
                onChange={(e) => setPlanRequest(e.target.value)}
                placeholder='e.g. "Build and test a Windows app with specialized research, coding and QA agents"'
              />
            </Field>
            <label className="flex items-center gap-2 text-[13px] text-dim">
              <input
                type="checkbox"
                checked={autoStartPlan}
                onChange={(e) => setAutoStartPlan(e.target.checked)}
                className="!p-0 size-3.5"
                aria-label="Automatically start runnable agent tasks after planning"
              />
              Start independent agents automatically after planning
            </label>
            <Button variant="primary" disabled={!planRequest.trim() || !projectId || planning} onClick={() => void plan()}>
              {planning ? <Spinner /> : autoStartPlan ? 'Plan & run agents' : 'Plan'}
            </Button>
            {planNote && <div className="text-[12px] text-dim whitespace-pre-wrap">{planNote}</div>}
          </div>
        </Panel>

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

        <Panel title="ChatGPT advisory handoff (manual)">
          <div className="flex flex-col gap-3">
            <p className="text-[12px] text-dim">
              Prepare a brief from a NEXUS task, review it, then open a new ChatGPT browser tab.
              ChatGPT does not receive the brief until you paste/send it. Browser chats are
              not CLI subagents, do not have repository access, and are never counted as running workers.
            </p>
            <Field label="Review the text before sharing with ChatGPT">
              <textarea rows={5} value={chatGptDraft} onChange={event => setChatGptDraft(event.target.value)}
                placeholder="Choose Prepare ChatGPT brief on a task, or write your own instructions." />
            </Field>
            <Button disabled={!chatGptDraft.trim() || chatGptBusy} onClick={() => void openManualChatGpt()}>
              {chatGptBusy ? <Spinner /> : 'Copy brief and open ChatGPT'}
            </Button>
            {chatGptNote && <p role="status" className="text-[12px] text-dim">{chatGptNote}</p>}
          </div>
        </Panel>

        </>}

        <Panel title="Connected agents">
          <div className="flex flex-col gap-3 mb-3">
            <p className="text-[12px] text-dim">Choose installed CLI providers for distinct worker sessions. OpenCode can run GPT models through its own login and project MCP configuration; ChatGPT browser tabs do not count as running workers.</p>
            {ROLE_OPTIONS.map(item => (
              <Field key={item.role} label={item.label}>
                <Select aria-label={`${item.role} CLI`} value={agentPreferences[item.role]}
                  disabled={savingPreference}
                  onChange={event => void saveAgentPreference(item.role, event.target.value)}>
                  <option value="">Auto</option>
                  {agents.map(agent => (
                    <option key={agent.kind} value={agent.kind}
                      disabled={!agent.installed || agent.authenticated === false}>
                      {agent.label}{!agent.installed ? ' — not installed' : agent.authenticated === false ? ' — not signed in' : ''}
                    </option>
                  ))}
                </Select>
              </Field>
            ))}
          </div>
          <ul className="flex flex-col gap-2">
            {agents.map((a) => (
              <li key={a.kind} className="flex items-center justify-between bg-panel2 rounded-lg px-3 py-2 text-[13px]">
                <div className="min-w-0">
                  <div className="truncate">{a.label}</div>
                  <div className="text-[12px] text-dim truncate">{a.version ?? a.notes[0] ?? ''}</div>
                </div>
                <Badge tone={a.installed ? 'ok' : 'bad'}>{a.installed ? 'ready' : 'missing'}</Badge>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <Panel
        title="Task graph"
        actions={
          <div className="flex gap-2">
            {stopped ? (
              <Button onClick={() => void window.nexus.tasks.resume().then(() => setStopped(false))}>Resume queue</Button>
            ) : (
              <Button variant="danger" onClick={() => void window.nexus.tasks.stopAll().then(() => setStopped(true))}>
                Stop everything
              </Button>
            )}
            <Button onClick={() => void window.nexus.tasks.tick().then(reload)}>Run queue</Button>
          </div>
        }
      >
        {tasks.length === 0 ? (
          <Empty icon="⌘" title="No tasks yet" hint="Dispatch the first subagent task on the left" />
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex gap-2">
              <Input
                placeholder='Search & resume past task (e.g. "continue the tutorial drop investigation")...'
                value={continueQuery}
                onChange={(e) => setContinueQuery(e.target.value)}
                className="flex-1"
              />
              <Button
                onClick={() => {
                  if (!continueQuery.trim()) return
                  setContinueBusy(true)
                  void window.nexus.tasks
                    .continue(continueQuery.trim())
                    .then(() => {
                      setContinueQuery('')
                      setContinueBusy(false)
                      reload()
                    })
                    .catch(() => setContinueBusy(false))
                }}
                disabled={continueBusy || !continueQuery.trim()}
              >
                {continueBusy ? <Spinner /> : 'Continue Session ↳'}
              </Button>
            </div>
            <ul className="flex flex-col gap-2">
              {tasks.map((t) => (
                <li key={t.id} className="bg-panel2 rounded-lg overflow-hidden">
                  <div className="flex items-center gap-3 px-3 py-2">
                    <button className="flex-1 text-left min-w-0" onClick={() => setOpenTask(openTask === t.id ? null : t.id)}>
                      <div className="text-[13px] truncate">
                        {t.title}
                        {t.attempt > 0 && <span className="text-dim"> · attempt {t.attempt + 1}</span>}
                        {t.sessionId && <span className="text-dim" title={t.sessionId}> · session saved</span>}
                      </div>
                      <div className="text-[12px] text-dim">
                        {t.role} · depends on {t.dependsOn.length} · {t.agentKind ?? 'unassigned'}
                        {t.worktree ? ' · worktree' : ''}
                      </div>
                    </button>
                    {t.verdict && (
                      <Badge tone={t.verdict.verdict === 'PASS' ? 'ok' : 'bad'}>
                        QA {t.verdict.verdict}
                      </Badge>
                    )}
                    <StatusBadge status={t.status} />
                    <Button variant="ghost" title="Prepare a manual ChatGPT advisory conversation (not a worker)"
                      onClick={() => {
                        setChatGptDraft(buildChatGptAdvisoryBrief(t))
                        setChatGptNote('Review the generated brief in the left panel before sharing.')
                      }}>
                      ChatGPT brief
                    </Button>
                    {mergeIds.has(t.id) && (
                      <Button variant="ok" onClick={() => void merge(t.id)}>Merge</Button>
                    )}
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
                    {t.status === 'done' && (
                      <Button variant="ghost" onClick={() => void window.nexus.tasks.continue(t.id).then(reload)} title="Spawn continuation resuming agent session">
                        Continue ↳
                      </Button>
                    )}
                  </div>
                {openTask === t.id && (
                  <div className="px-3 py-2 max-h-80 overflow-y-auto font-mono text-[12px] leading-relaxed">
                    {t.acceptanceCriteria.length > 0 && (
                      <div className="mb-2 font-sans">
                        <div className="text-dim">Acceptance criteria</div>
                        <ul className="list-disc pl-5">
                          {t.acceptanceCriteria.map((c, i) => <li key={i}>{c}</li>)}
                        </ul>
                      </div>
                    )}
                    {logs.length === 0 && <div className="text-dim">no agent output yet</div>}
                    {logs.map((l, i) =>
                      l.type === 'tool' ? (
                        <div key={i} className="text-accent">→ {l.tool}{l.input ? `: ${l.input}` : ''}</div>
                      ) : (
                        <div key={i} className="text-dim whitespace-pre-wrap break-all">{l.text}</div>
                      ),
                    )}
                    {t.verdict && (
                      <div className="mt-2 pt-2 font-sans">
                        <div className={t.verdict.verdict === 'PASS' ? 'text-ok' : 'text-bad'}>Verdict: {t.verdict.verdict}</div>
                        {t.verdict.failed.length > 0 && <div className="text-dim">Failed: {t.verdict.failed.join('; ')}</div>}
                        {t.verdict.repro.length > 0 && <div className="text-dim">Repro: {t.verdict.repro.join(' | ')}</div>}
                      </div>
                    )}
                    {t.resultText && <div className="mt-2 pt-2 font-sans whitespace-pre-wrap">{t.resultText}</div>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      </Panel>
    </div>
    <details className="mt-4 rounded-xl border border-slate-700 p-3">
      <summary className="cursor-pointer font-semibold">Harness live monitor · {tasks.length} workers</summary>
      <div className="mt-4">
        <HarnessObservability
          workers={tasks.map((task) => ({
            id: task.id,
            label: task.title,
            role: task.role,
            status: toHarnessStatus(task.status),
            provider: task.agentKind,
            dependsOn: task.dependsOn,
            attempts: task.attempt,
            evidence: task.verdict ? [{
              label: 'Structured QA verdict',
              verdict: task.verdict.verdict,
            }] : [],
          }))}
          logs={openTask ? logs.map((log, index) => ({
            id: openTask + ':' + index,
            timestamp: String(log.ts),
            message: log.text ?? log.tool ?? log.type,
            workerId: openTask,
          })) : []}
          paused={stopped}
          onPause={() => { void window.nexus.tasks.stopAll().then(() => { setStopped(true); reload() }) }}
          onResume={() => { void window.nexus.tasks.resume().then(() => { setStopped(false); reload() }) }}
          onCancelWorker={(id) => { void window.nexus.tasks.cancel(id).then(reload) }}
        />
      </div>
    </details>
    </>
  )
}

export function StatusBadge({ status }: { status: TaskRecord['status'] }) {
  const tone = { done: 'ok', failed: 'bad', running: 'accent', awaiting_approval: 'warn', cancelled: 'dim', rejected: 'bad', pending: 'dim', ready: 'accent' }[status] as 'ok' | 'bad' | 'accent' | 'warn' | 'dim'
  return <Badge tone={tone}>{status.replaceAll('_', ' ')}</Badge>
}
