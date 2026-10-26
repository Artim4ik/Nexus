import { useEffect, useState } from 'react'
import { Panel, Button, Input, Field } from '../components/ui'
import { AgentPrompts } from '../components/AgentPrompts'
import { useI18n } from '../i18n/index'
import { Sparkles, RefreshCw, Globe, CheckCircle2 } from 'lucide-react'
import { OnboardingModal } from '../components/OnboardingModal'

export function SettingsView() {
  const { t, language, setLanguage } = useI18n()
  const [settings, setSettings] = useState<Record<string, string>>({})
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const [updateStatus, setUpdateStatus] = useState<string | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)

  const reload = () => void window.nexus.settings.all().then(setSettings)
  useEffect(reload, [])

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true)
    setUpdateStatus(null)
    try {
      const res = await window.nexus.updater.check()
      if (res.state === 'available') {
        setUpdateStatus(`New version ${res.version} available!`)
      } else if (res.state === 'not-available') {
        setUpdateStatus(res.error ? `Dev mode: ${res.error}` : 'NEXUS is up to date')
      } else if (res.state === 'error') {
        setUpdateStatus(`Check error: ${res.error}`)
      }
    } catch (err: any) {
      setUpdateStatus(`Error: ${err?.message ?? String(err)}`)
    } finally {
      setCheckingUpdate(false)
    }
  }

  return (
    <div className="view-stack">
      <Panel title="Application & Onboarding">
        <div className="flex flex-col gap-3 text-[13px] text-dim">
          <div className="flex items-center justify-between">
            <span>Interactive Setup & Walkthrough</span>
            <Button variant="default" onClick={() => setOnboardingOpen(true)}>
              <Sparkles size={14} className="mr-1.5" />
              <span>Launch Onboarding Wizard</span>
            </Button>
          </div>

          <div className="flex items-center justify-between border-t border-border pt-3">
            <span className="flex items-center gap-2">
              <Globe size={15} />
              <span>Interface Language (Язык интерфейса)</span>
            </span>
            <div className="flex gap-2">
              <Button
                variant={language === 'en' ? 'primary' : 'ghost'}
                onClick={() => setLanguage('en')}
              >
                English
              </Button>
              <Button
                variant={language === 'ru' ? 'primary' : 'ghost'}
                onClick={() => setLanguage('ru')}
              >
                Русский
              </Button>
            </div>
          </div>

          <div className="flex items-center justify-between border-t border-border pt-3">
            <div>
              <span>Software Updates (GitHub Releases)</span>
              {updateStatus && (
                <div className="text-[12px] text-accent mt-0.5">{updateStatus}</div>
              )}
            </div>
            <Button variant="default" onClick={handleCheckUpdate} disabled={checkingUpdate}>
              <RefreshCw size={13} className={`mr-1.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
              <span>Check for Updates</span>
            </Button>
          </div>

          <div className="border-t border-border pt-3 text-[12px]">
            <div>Local database: SQLite in user-data folder (survives updates)</div>
            <div>Shortcuts: <kbd>Ctrl+K</kbd> command palette · <kbd>Ctrl+B</kbd> toggle sidebar</div>
          </div>
        </div>
      </Panel>

      <OnboardingModal
        isOpen={onboardingOpen}
        onClose={() => setOnboardingOpen(false)}
        onFinish={() => setOnboardingOpen(false)}
      />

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
        <p className="mt-3 text-[12px] text-dim">
          Role routing keys: <code>agent.research</code>, <code>agent.implementation</code>, <code>agent.qa</code> → agent kind
          (<code>claude-code</code> or <code>codex</code>). Video binary overrides: <code>video.ffmpeg</code>.
        </p>
      </Panel>
    </div>
  )
}
