import { useEffect, useState } from 'react'
import { Panel, Button, Input, Field } from '../components/ui'
import { AgentPrompts } from '../components/AgentPrompts'

export function SettingsView() {
  const [settings, setSettings] = useState<Record<string, string>>({})
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')

  const reload = () => void window.nexus.settings.all().then(setSettings)
  useEffect(reload, [])

  return (
    <div className="flex flex-col gap-4 max-w-3xl">
      <Panel title="Application">
        <div className="flex flex-col gap-2 text-[13px] text-dim">
          <div>Local database: SQLite in your OS user-data folder (survives updates)</div>
          <div>Shortcuts: <kbd>Ctrl+K</kbd> command palette · <kbd>Ctrl+B</kbd> toggle sidebar</div>
        </div>
      </Panel>
      <AgentPrompts />
      <Panel title="Settings store">
        <div className="flex gap-2 items-end mb-3">
          <Field label="Key"><Input value={key} onChange={(e) => setKey(e.target.value)} placeholder="agent.research" /></Field>
          <Field label="Value"><Input value={value} onChange={(e) => setValue(e.target.value)} placeholder="claude-code" /></Field>
          <Button variant="primary" onClick={async () => {
            if (!key.trim()) return
            await window.nexus.settings.set(key.trim(), value)
            setKey('')
            setValue('')
            reload()
          }}>Save</Button>
        </div>
        <ul className="flex flex-col gap-1">
          {Object.entries(settings).map(([k, v]) => (
            <li key={k} className="flex items-center gap-3 bg-panel2 rounded-lg px-3 py-1.5 text-[12px]">
              <span className="font-mono text-dim">{k}</span>
              <span className="flex-1" />
              <span className="font-mono truncate max-w-[60%]">{v.length > 60 ? v.slice(0, 60) + '…' : v}</span>
            </li>
          ))}
          {Object.keys(settings).length === 0 && <li className="text-[12px] text-dim">no custom settings</li>}
        </ul>
        <p className="mt-3 text-[11px] text-dim">
          Role routing keys: <code>agent.research</code>, <code>agent.implementation</code>, <code>agent.qa</code> → agent kind
          (<code>claude-code</code> or <code>codex</code>). Video binary overrides: <code>video.ffmpeg</code>.
        </p>
      </Panel>
    </div>
  )
}
