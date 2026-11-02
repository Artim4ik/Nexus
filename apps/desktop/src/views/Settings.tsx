import { useEffect, useState } from 'react'
import { Panel, Button, Input, Field } from '../components/ui'
import { AgentPrompts } from '../components/AgentPrompts'
import { useI18n } from '../i18n/index'
import { Sparkles, RefreshCw, Globe, CheckCircle2 } from 'lucide-react'
import { OnboardingModal } from '../components/OnboardingModal'
import type { RemoteControlStatus } from '../../shared/ipc'

export function SettingsView() {
  const { t, language, setLanguage } = useI18n()
  const [settings, setSettings] = useState<Record<string, string>>({})
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  const [onboardingOpen, setOnboardingOpen] = useState(false)
  const [updateStatus, setUpdateStatus] = useState<string | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [remote, setRemote] = useState<RemoteControlStatus | null>(null)
  const [remoteBusy, setRemoteBusy] = useState(false)
  const [remoteError, setRemoteError] = useState('')
  const [showRemoteKey, setShowRemoteKey] = useState(false)

  const changeRemote = async (operation: 'enable' | 'disable' | 'rotate') => {
    setRemoteBusy(true)
    setRemoteError('')
    try {
      setRemote(await window.nexus.remote[operation]())
      setShowRemoteKey(false)
    } catch (error) {
      setRemoteError(error instanceof Error ? error.message : String(error))
    } finally {
      setRemoteBusy(false)
    }
  }
  useEffect(() => {
    void window.nexus.remote.status().then(setRemote)
      .catch(error => setRemoteError(String(error)))
  }, [])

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

      <Panel title="Remote Orchestrator — Windows / Android">
        <div className="space-y-4 text-[13px] text-dim">
          <p>Управляй очередью NEXUS с другого ПК или Android. Сервер слушает только 127.0.0.1;
            для доступа снаружи используй приватный Tailscale Serve (HTTPS), а не открытый порт роутера.</p>
          <div className="flex flex-wrap items-center gap-3">
            <span className={`rounded-full px-3 py-1 text-xs ${remote?.enabled ?
              'bg-green-500/15 text-green-500' : 'bg-panel2 text-dim'}`}>
              {remote?.enabled ? 'Remote: enabled' : 'Remote: disabled'}
            </span>
            <Button variant="primary" disabled={remoteBusy}
              onClick={() => void changeRemote(remote?.enabled ? 'disable' : 'enable')}>
              {remote?.enabled ? 'Disable remote access' : 'Enable remote access'}
            </Button>
            {remote?.enabled && <Button variant="default" disabled={remoteBusy}
              onClick={() => void changeRemote('rotate')}>Rotate access key</Button>}
          </div>
          {remote?.enabled && <>
            <div>
              <p className="mb-1 text-xs font-semibold text-text">Локальная панель</p>
              <code className="block break-all rounded-lg bg-panel2 p-3">{remote.url}</code>
            </div>
            <div>
              <p className="mb-1 text-xs font-semibold text-text">Access key — только для своих устройств</p>
              <div className="flex gap-2">
                <input className="min-w-0 flex-1 rounded-lg bg-panel2 p-2 font-mono text-xs"
                  readOnly type={showRemoteKey ? 'text' : 'password'} value={remote.token ?? ''} />
                <Button variant="default" onClick={() => setShowRemoteKey(v => !v)}>
                  {showRemoteKey ? 'Hide' : 'Show'}
                </Button>
                <Button variant="default" onClick={() => {
                  if (remote.token) void navigator.clipboard.writeText(remote.token)
                }}>Copy</Button>
              </div>
            </div>
            <div>
              <p className="mb-1 text-xs font-semibold text-text">На главном ПК (Tailscale должен быть подключён)</p>
              <code className="block break-all rounded-lg bg-panel2 p-3">{remote.tunnelCommand}</code>
              <p className="mt-2 text-xs">
                Выполни команду один раз в PowerShell. На другом ПК открой Tailscale HTTPS-адрес этого устройства.
                В APK укажи тот же адрес и введи ключ из панели. Не используй Funnel или публичный порт.
              </p>
            </div>
          </>}
          {remoteError && <p role="alert" className="text-red-500">{remoteError}</p>}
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
