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
          {state.error && <div className="mb-3 text-[12px] text-bad bg-bad/10 border border-bad/30 rounded-lg px-3 py-2">{state.error}</div>}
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
            <p className="text-[11px] text-dim">
              Run your own hub: <code className="font-mono">apps/hub</code> + PostgreSQL (docker-compose included).
              Credentials stay on your machine — agents and sessions never share authentication.
            </p>
          </div>
        </Panel>
      </div>
    )
  }

  return (
    <div className="grid grid-cols-2 gap-4 max-w-5xl">
      <Panel title={`Signed in — ${state.me?.user.displayName ?? ''}`} actions={<Button variant="ghost" onClick={() => void window.nexus.hub.logout().then(setState)}>Sign out</Button>}>
        <div className="flex flex-col gap-3">
          <Field label="Active workspace">
            <select
              value={state.activeWorkspaceId ?? ''}
              onChange={(e) => void window.nexus.hub.setActiveWorkspace(e.target.value).then(setState)}
            >
              {state.workspaces.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.role})</option>)}
            </select>
          </Field>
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
              <span className="uppercase text-[10px] tracking-wide">Invitation codes</span>
              {state.invitations.map((i) => (
                <span key={i.id} className="font-mono bg-panel2 rounded px-2 py-1 flex justify-between">
                  {i.code}<Badge>{i.role} · {i.usesLeft} left</Badge>
                </span>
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
                <StatusDot color={m.role === 'owner' ? '#ffb454' : '#3ecf8e'} />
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
                <li key={n.id} className={`text-[12px] rounded-lg px-3 py-1.5 ${n.read ? 'text-dim/60' : 'bg-panel2'}`}>
                  <div className="flex items-center gap-2">
                    <Badge tone="accent">{n.kind}</Badge>
                    <span className="flex-1 truncate">{n.title}</span>
                    {!n.read && (
                      <button className="text-[10px] text-dim hover:text-text" onClick={() => void window.nexus.hub.markNotificationRead(n.id).then(setState)}>mark read</button>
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
    </div>
  )
}
