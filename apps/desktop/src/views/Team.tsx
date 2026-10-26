import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Empty, Input, Field, Spinner, StatusDot } from '../components/ui'
import type { HubState } from '../../shared/ipc'

export function TeamView() {
  const [state, setState] = useState<HubState | null>(null)
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [hubUrl, setHubUrl] = useState('http://127.0.0.1:8787')
  const [busy, setBusy] = useState(false)

  const reload = () => void window.nexus.hub.getState().then(setState)
  useEffect(() => {
    reload()
    const t = setInterval(reload, 10_000)
    return () => clearInterval(t)
  }, [])

  if (!state) return <Panel title="Team workspace"><Spinner /></Panel>

  const submit = async () => {
    setBusy(true)
    try {
      await window.nexus.hub.configure({ url: hubUrl, collabUrl: hubUrl.replace(/^http/, 'ws').replace('8787', '8788') })
      await window.nexus.settings.set('hub.url', hubUrl)
      setState(mode === 'login'
        ? await window.nexus.hub.login(email, password)
        : await window.nexus.hub.register(email, password, displayName))
    } finally {
      setBusy(false)
    }
  }

  if (!state.loggedIn) {
    return (
      <div className="max-w-md mx-auto flex flex-col gap-4">
        <Panel title={`Hub — ${mode === 'login' ? 'Sign in' : 'Create account'}`}>
          {state.error && <div className="mb-3 text-[12px] text-bad bg-bad/10   rounded-lg px-3 py-2">{state.error}</div>}
          <div className="flex flex-col gap-3">
            <Field label="Hub URL (self-hosted)">
              <Input value={hubUrl} onChange={(e) => setHubUrl(e.target.value)} />
            </Field>
            <Field label="Email">
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Field label="Password (min 10 chars)">
              <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
            {mode === 'register' && (
              <Field label="Display name">
                <Input value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
              </Field>
            )}
            <Button variant="primary" onClick={() => void submit()} disabled={busy || !email || password.length < 10}>
              {busy ? <Spinner /> : mode === 'login' ? 'Sign in' : 'Create account'}
            </Button>
            <button className="text-[12px] text-dim hover:text-text" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
              {mode === 'login' ? 'No account? Register' : 'Have an account? Sign in'}
            </button>
            <p className="text-[12px] text-dim">
              Run your own hub: <code className="font-mono">apps/hub</code> + PostgreSQL (docker-compose included).
              Credentials stay on your machine — agents and sessions never share authentication.
            </p>
          </div>
        </Panel>
      </div>
    )
  }

  return (
    <div className="feature-grid">
      <Panel title={`Signed in — ${state.me?.user.displayName ?? ''}`} actions={<Button variant="ghost" onClick={() => void window.nexus.hub.logout().then(setState)}>Sign out</Button>}>
        <div className="flex flex-col gap-3">
          {state.error && (
            <div className="text-[12px] text-bad bg-bad/10   rounded-lg px-3 py-2">{state.error}</div>
          )}
          <Field label="Active workspace">
            <select
              value={state.activeWorkspaceId ?? ''}
              onChange={(e) => void window.nexus.hub.setActiveWorkspace(e.target.value).then(setState)}
            >
              {state.workspaces.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.role})</option>)}
            </select>
          </Field>
          <div className="flex gap-2">
            <Input placeholder="Invite code…" id="invite-code" className="flex-1" />
            <Button onClick={() => {
              const el = document.getElementById('invite-code') as HTMLInputElement | null
              if (el?.value.trim()) void window.nexus.hub.acceptInvitation(el.value.trim()).then((s) => { el.value = ''; setState(s) })
            }}>Join</Button>
          </div>
          <div className="flex gap-2">
            <Input placeholder="New workspace name…" id="ws-name" />
            <Button onClick={() => {
              const el = document.getElementById('ws-name') as HTMLInputElement | null
              if (el?.value.trim()) void window.nexus.hub.createWorkspace(el.value.trim()).then(setState)
            }}>Create</Button>
          </div>
          <div className="flex gap-2">
            <Button onClick={() => void window.nexus.hub.createInvitation('editor').then(setState)}>Invite editor</Button>
            <Button onClick={() => void window.nexus.hub.refresh().then(setState)}>Refresh</Button>
          </div>
          {state.invitations.length > 0 && (
            <div className="text-[12px] text-dim flex flex-col gap-1">
              <span className="uppercase text-[12px] tracking-wide">Invitation codes</span>
              {state.invitations.map((i) => (
                <div key={i.id} className="font-mono bg-panel2 rounded px-2 py-1.5 flex flex-col gap-1">
                  <div className="flex justify-between items-center">
                    <span className="font-semibold text-text">{i.code}</span>
                    <Badge tone="accent">{i.role} · {i.usesLeft} left</Badge>
                  </div>
                  <Button variant="ghost" onClick={() => {
                    const text = `Join my NEXUS workspace!\nHub URL: ${hubUrl}\nInvite Code: ${i.code}`
                    navigator.clipboard.writeText(text)
                  }}>Copy Teammate Invite 📋</Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </Panel>

      <div className="flex flex-col gap-4">
        <Panel title={`Members (${state.members.length})`}>
          <ul className="flex flex-col gap-1.5">
            {state.members.map((m) => (
              <li key={m.userId} className="flex items-center gap-2 text-[13px] bg-panel2 rounded-lg px-3 py-1.5">
                <StatusDot color={m.role === 'owner' ? 'var(--color-warn)' : 'var(--color-ok)'} />
                <span className="flex-1">{m.displayName}</span>
                <Badge tone={m.role === 'owner' ? 'warn' : 'dim'}>{m.role}</Badge>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title={`Notifications (${state.notifications.filter((n) => !n.read).length} unread)`}>
          {state.notifications.length === 0 ? <Empty icon="⊕" title="Nothing new" /> : (
            <ul className="flex flex-col gap-1.5 max-h-48 overflow-y-auto">
              {state.notifications.map((n) => (
                <li key={n.id} className={`text-[12px] rounded-lg px-3 py-1.5 ${n.read ? 'text-dim' : 'bg-panel2'}`}>
                  <div className="flex items-center gap-2">
                    <Badge tone="accent">{n.kind}</Badge>
                    <span className="flex-1 truncate">{n.title}</span>
                    {!n.read && (
                      <button className="text-[12px] text-dim hover:text-text" onClick={() => void window.nexus.hub.markNotificationRead(n.id).then(setState)}>mark read</button>
                    )}
                  </div>
                  <div className="text-dim">{n.body}</div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="Activity">
          {state.activity.length === 0 ? <Empty icon="≡" title="No activity" /> : (
            <ul className="flex flex-col gap-1 max-h-40 overflow-y-auto text-[12px] text-dim">
              {state.activity.map((a) => (
                <li key={a.id} className="flex gap-2"><Badge>{a.kind}</Badge>{a.summary}</li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      <div className="col-span-2">
        <SharedWorkspaceData />
      </div>
    </div>
  )
}

/** Shared records surface: tasks, patch reviews, version conflicts. */
function SharedWorkspaceData() {
  const [tasks, setTasks] = useState<Array<{ recordId: string; version: number; payload: Record<string, unknown>; updatedBy: string | null; updatedAt: string }>>([])
  const [reports, setReports] = useState<Array<{ recordId: string; payload: Record<string, unknown> }>>([])
  const [patches, setPatches] = useState<Array<Record<string, unknown>>>([])
  const [conflicts, setConflicts] = useState<Array<{ mutationId: string; recordType: string; recordId: string }>>([])
  const [patchDiff, setPatchDiff] = useState<{ id: string; diff: string } | null>(null)
  const [reviewComment, setReviewComment] = useState('')
  const [reviewMsg, setReviewMsg] = useState<string | null>(null)

  const reload = () => {
    void window.nexus.sync.records('agent_task').then(setTasks)
    void window.nexus.sync.records('ai_report').then(setReports)
    void window.nexus.sync.patches().then((p) => setPatches(p as never))
    void window.nexus.sync.conflicts().then((c) => setConflicts(c as never))
  }
  useEffect(reload, [])
  useEffect(() => {
    const off = window.nexusEvents.onSyncEvent(() => reload())
    return off
  }, [])

  const handleReview = async (patchId: string, verdict: 'approved' | 'rejected') => {
    await window.nexus.sync.reviewPatch(patchId, verdict, reviewComment)
    setReviewMsg(`Patch ${verdict} successfully!`)
    setTimeout(() => {
      setReviewMsg(null)
      setPatchDiff(null)
      setReviewComment('')
      reload()
    }, 1500)
  }

  return (
    <div className="flex flex-col gap-4">
      {conflicts.length > 0 && (
        <Panel title={`Version Conflicts (${conflicts.length})`}>
          <ul className="flex flex-col gap-2">
            {conflicts.map((c) => (
              <li key={c.mutationId} className="bg-bad/10 rounded-lg px-3 py-2 flex items-center gap-3 text-[13px]">
                <span className="flex-1">{c.recordType} · {c.recordId.slice(0, 8)}… — concurrent changes from both sides</span>
                <Button variant="ok" onClick={() => void window.nexus.sync.resolve(c.mutationId, 'theirs').then(reload)}>Use Theirs</Button>
                <Button variant="primary" onClick={() => void window.nexus.sync.resolve(c.mutationId, 'mine').then(reload)}>Use Mine</Button>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <div className="feature-grid">
        <Panel title={`Shared Tasks (${tasks.length})`} actions={<Button variant="ghost" onClick={reload}>↻</Button>}>
          {tasks.length === 0 ? <Empty icon="⌘" title="No shared tasks" hint="Run subagents — statuses and checkpoints propagate to teammate in real-time" /> : (
            <ul className="flex flex-col gap-1.5 max-h-56 overflow-y-auto">
              {tasks.map((t) => (
                <li key={t.recordId} className="bg-panel2 rounded-lg px-3 py-1.5 text-[12px] flex items-center gap-2">
                  <Badge tone={t.payload['status'] === 'done' ? 'ok' : t.payload['status'] === 'failed' ? 'bad' : 'accent'}>{String(t.payload['status'] ?? '?')}</Badge>
                  <span className="flex-1 truncate">{String(t.payload['title'] ?? t.recordId.slice(0, 8))}</span>
                  <span className="text-dim">v{t.version}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title={`Reviewable Patches (${patches.length})`} actions={<Button variant="ghost" onClick={reload}>↻</Button>}>
          {patchDiff ? (
            <div className="flex flex-col gap-2">
              <pre className="font-mono text-[12px] bg-bg rounded-lg p-2 max-h-48 overflow-auto whitespace-pre-wrap">{patchDiff.diff}</pre>
              {reviewMsg && <div className="text-[12px] text-ok bg-ok/10 rounded px-2 py-1">{reviewMsg}</div>}
              <div className="flex flex-col gap-1.5">
                <Input
                  placeholder="Review feedback / instructions (optional)..."
                  value={reviewComment}
                  onChange={(e) => setReviewComment(e.target.value)}
                />
                <div className="flex gap-2">
                  <Button variant="ok" onClick={() => void handleReview(patchDiff.id, 'approved')}>Approve Patch ✓</Button>
                  <Button variant="danger" onClick={() => void handleReview(patchDiff.id, 'rejected')}>Reject ✗</Button>
                  <Button variant="ghost" onClick={() => setPatchDiff(null)}>Back to list</Button>
                </div>
              </div>
            </div>
          ) : patches.length === 0 ? <Empty icon="❐" title="No patches" hint="Implementation diffs from isolated worktrees arrive here automatically" /> : (
            <ul className="flex flex-col gap-1.5 max-h-56 overflow-y-auto">
              {patches.map((p) => (
                <li key={String(p['id'])} className="bg-panel2 rounded-lg px-3 py-1.5 text-[12px] flex items-center gap-2">
                  <Badge tone="warn">base {(String(p['baseCommitSha']) || '').slice(0, 7)}</Badge>
                  <span className="flex-1 truncate">{String((p['repoIdentity'] as { name?: string } | undefined)?.name ?? 'repo')}</span>
                  <span className="text-dim">{Array.isArray(p['manifest']) ? (p['manifest'] as unknown[]).length : 0} files</span>
                  <Button variant="ghost" onClick={() => void window.nexus.sync.patch(String(p['id'])).then((d) => setPatchDiff({ id: String(p['id']), diff: String((d as { patch?: { diff?: string } })?.patch?.diff ?? '') }))}>Review Diff</Button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      {reports.length > 0 && (
        <Panel title={`Shared AI Reports (${reports.length})`}>
          <ul className="flex flex-col gap-1.5">
            {reports.slice(0, 6).map((r) => (
              <li key={r.recordId} className="bg-panel2 rounded-lg px-3 py-1.5 text-[12px]">
                <span className="font-medium">{String(r.payload['title'] ?? 'report')}</span>
                <span className="text-dim"> — {String(r.payload['summary'] ?? '').slice(0, 140)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </div>
  )
}
