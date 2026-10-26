import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Select } from './ui'
import type { PromptRole, PromptVersion } from '../../shared/knowledge-ipc'

const ROLES: PromptRole[] = ['orchestrator', 'research', 'implementation', 'qa']

/** Settings → Agent Prompts: inspect effective prompts, edit workspace overrides, history + restore. */
export function AgentPrompts() {
  const p = window.nexus.knowledge.prompts
  const [role, setRole] = useState<PromptRole>('orchestrator')
  const [effective, setEffective] = useState<PromptVersion | null>(null)
  const [history, setHistory] = useState<{ core: PromptVersion[]; overrides: PromptVersion[] } | null>(null)
  const [draft, setDraft] = useState('')
  const [rendered, setRendered] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  const load = async (r: PromptRole) => {
    const all = await p.list()
    const e = all.find((x) => x.role === r) ?? null
    setEffective(e)
    setDraft(e?.instructions ?? '')
    setHistory(await p.history(r))
    setRendered(null)
  }
  useEffect(() => { void load(role) }, [role])

  const save = async () => {
    if (!effective) return
    try {
      const v = await p.saveOverride({ ...effective, instructions: draft })
      setMsg(`Saved workspace override v${v.version}`)
      await load(role)
    } catch (e) { setMsg(String(e)) }
  }

  return (
    <Panel title="Agent prompts">
      <div className="flex flex-col gap-3 text-[12px]">
        <div className="flex items-center gap-2">
          <Select value={role} onChange={(e) => setRole(e.target.value as PromptRole)}>
            {ROLES.map((r) => <option key={r} value={r}>nexus-{r}</option>)}
          </Select>
          {effective && <Badge tone={effective.workspaceId ? 'accent' : 'dim'}>v{effective.version} · {effective.workspaceId ? 'workspace override' : 'core template'}</Badge>}
          <span className="text-dim">Prompts set policy only — tool and file permissions are enforced by the runtime sandbox per role.</span>
        </div>
        <textarea className="w-full h-56 font-mono text-[12px] bg-bg2 rounded p-2" value={draft} onChange={(e) => setDraft(e.target.value)} />
        {effective && (
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-dim">
            <div>Context policy: {effective.contextPolicy}</div>
            <div>Tools: <span className="font-mono">{effective.tools.join(', ')}</span></div>
            <div>Completion: {effective.completion}</div>
            <div>Verification: {effective.verification}</div>
          </div>
        )}
        <div className="flex gap-2">
          <Button variant="primary" disabled={!effective || draft === effective.instructions} onClick={() => void save()}>Save as workspace override</Button>
          <Button onClick={() => void p.render(role).then(setRendered)}>Test: show effective prompt</Button>
          {msg && <span className="text-dim self-center">{msg}</span>}
        </div>
        {rendered && <pre className="text-[12px] bg-bg2 rounded p-2 whitespace-pre-wrap max-h-64 overflow-auto">{rendered}</pre>}
        {history && (
          <div>
            <div className="uppercase text-[12px] text-dim mb-1">Version history</div>
            {[...history.overrides.map((v) => ({ v, scope: 'override' })), ...history.core.map((v) => ({ v, scope: 'core' }))].map(({ v, scope }) => (
              <div key={v.id} className="flex items-center gap-2 py-0.5">
                <Badge tone={scope === 'core' ? 'dim' : 'accent'}>{scope} v{v.version}</Badge>
                <span className="text-dim">{new Date(v.createdAt).toLocaleString()} · {v.author}</span>
                <span className="truncate flex-1 text-dim">{v.instructions.split('\n')[0]}</span>
                <Button variant="ghost" onClick={() => void p.restore(v.id).then(() => { setMsg(`Restored ${scope} v${v.version} as a new override`); return load(role) })}>Restore</Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </Panel>
  )
}
