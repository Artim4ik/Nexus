import { useEffect, useMemo, useState } from 'react'
import { DashboardView } from './views/Dashboard'
import { CommandCenterView } from './views/CommandCenter'
import { ProjectsView } from './views/Projects'
import { LiveOpsView } from './views/LiveOps'
import { VisualBrainView } from './views/VisualBrain'
import { UiGenView } from './views/UiGen'
import { VideoView } from './views/Video'
import { SecondBrainView } from './views/SecondBrain'
import { TeamView } from './views/Team'
import { IntegrationsView } from './views/Integrations'
import { SettingsView } from './views/Settings'
import { ConnectedFoldersView } from './views/ConnectedFolders'
import { StatusDot } from './components/ui'

export type ViewId =
  | 'dashboard' | 'command' | 'projects' | 'liveops' | 'brain'
  | 'uigen' | 'video' | 'brain2' | 'team' | 'integrations' | 'settings' | 'knowledge'

const SECTIONS: Array<{ id: ViewId; label: string; icon: string; group: string }> = [
  { id: 'dashboard', label: 'Dashboard', icon: '◈', group: 'Overview' },
  { id: 'command', label: 'AI Command Center', icon: '⌘', group: 'AI' },
  { id: 'projects', label: 'Projects', icon: '❖', group: 'AI' },
  { id: 'knowledge', label: 'Connected Folders', icon: '▤', group: 'AI' },
  { id: 'liveops', label: 'Roblox LiveOps', icon: '◭', group: 'Roblox' },
  { id: 'brain', label: 'Visual Brain', icon: '✳', group: 'Roblox' },
  { id: 'uigen', label: 'UI Generator', icon: '▣', group: 'Roblox' },
  { id: 'video', label: 'Video Studio', icon: '▶', group: 'Creation' },
  { id: 'brain2', label: 'Second Brain', icon: '✦', group: 'Creation' },
  { id: 'team', label: 'Team Workspace', icon: '⊕', group: 'Collaboration' },
  { id: 'integrations', label: 'Integrations', icon: '⚙', group: 'System' },
  { id: 'settings', label: 'Settings', icon: '⋯', group: 'System' },
]

export default function App() {
  const [view, setView] = useState<ViewId>('dashboard')
  const [collapsed, setCollapsed] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [paletteQuery, setPaletteQuery] = useState('')
  const [studioState, setStudioState] = useState<string>('disconnected')
  const [hubState, setHubState] = useState<string>('offline')

  useEffect(() => {
    void window.nexus.studio.getStatus().then((s) => setStudioState(s.state))
    void window.nexus.hub.getState().then((s) => setHubState(s.loggedIn ? 'online' : 'offline'))
    const t = setInterval(() => {
      void window.nexus.studio.getStatus().then((s) => setStudioState(s.state))
      void window.nexus.hub.getState().then((s) => setHubState(s.loggedIn ? 'online' : 'offline'))
    }, 15_000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        setCollapsed((v) => !v)
      }
      if (e.key === 'Escape') setPaletteOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const filtered = useMemo(
    () => SECTIONS.filter((s) => s.label.toLowerCase().includes(paletteQuery.toLowerCase())),
    [paletteQuery],
  )

  const active = SECTIONS.find((s) => s.id === view)
  const groups = [...new Set(SECTIONS.map((s) => s.group))]

  return (
    <div className="flex h-full">
      {/* sidebar */}
      <aside className={`relative flex flex-col border-r border-edge bg-bg2 transition-all duration-200 ${collapsed ? 'w-14' : 'w-60'}`}>
        <div className="flex items-center gap-2.5 px-4 h-[44px] border-b border-edge/70 shrink-0" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
          <div className="grid size-6 place-items-center rounded-lg grad-accent text-[13px] font-black text-white shadow-[0_0_14px_rgba(111,125,255,.5)]">N</div>
          {!collapsed && (
            <span className="grad-text font-bold text-[15px] tracking-[0.18em]">NEXUS</span>
          )}
        </div>
        <nav className="flex-1 overflow-y-auto py-3 px-2.5">
          {groups.map((group) => (
            <div key={group} className="mb-3">
              {!collapsed && <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-dim/40">{group}</div>}
              {SECTIONS.filter((s) => s.group === group).map((s) => (
                <button
                  key={s.id}
                  onClick={() => setView(s.id)}
                  className={`nav-item w-full flex items-center gap-2.5 px-2.5 py-[7px] rounded-[10px] text-left text-[13px] ${
                    view === s.id ? 'active font-medium' : 'text-dim hover:text-text'
                  }`}
                  title={s.label}
                >
                  <span className="w-4 text-center text-[13px] opacity-90">{s.icon}</span>
                  {!collapsed && <span className="truncate">{s.label}</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="px-3.5 py-3 border-t border-edge/70 flex flex-col gap-2 text-[11px] shrink-0">
          <div className="flex items-center gap-2 text-dim">
            <StatusDot color={studioState === 'connected' ? '#34d399' : studioState === 'error' ? '#fb7185' : '#fbbf24'} pulse={studioState === 'connected'} />
            {!collapsed ? `Studio · ${studioState}` : ''}
          </div>
          <div className="flex items-center gap-2 text-dim">
            <StatusDot color={hubState === 'online' ? '#34d399' : '#fbbf24'} pulse={hubState === 'online'} />
            {!collapsed ? `Hub · ${hubState}` : ''}
          </div>
        </div>
      </aside>

      {/* main */}
      <main className="relative flex-1 flex flex-col min-w-0">
        {/* ambient accent glow */}
        <div className="pointer-events-none absolute -top-32 right-0 size-[420px] rounded-full opacity-[0.07] blur-3xl grad-accent" />
        <header className="h-[44px] shrink-0 border-b border-edge/70 flex items-center px-5 gap-3 text-[12px] text-dim" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
          <span className="text-[13px] text-text font-medium">{active?.label}</span>
          <span className="text-dim/40">/</span>
          <span className="text-dim/70">NEXUS</span>
          <div className="flex-1" />
          <button
            onClick={() => setPaletteOpen(true)}
            className="flex items-center gap-2 px-2.5 py-1 rounded-lg border border-edge bg-panel2/60 text-[11px] text-dim hover:text-text hover:border-edge2 transition"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          >
            Search… <kbd>Ctrl K</kbd>
          </button>
        </header>
        <div key={view} className="flex-1 overflow-y-auto p-5 rise">
          {view === 'dashboard' && <DashboardView onNavigate={setView} />}
          {view === 'command' && <CommandCenterView />}
          {view === 'projects' && <ProjectsView />}
          {view === 'knowledge' && <ConnectedFoldersView />}
          {view === 'liveops' && <LiveOpsView />}
          {view === 'brain' && <VisualBrainView />}
          {view === 'uigen' && <UiGenView />}
          {view === 'video' && <VideoView />}
          {view === 'brain2' && <SecondBrainView />}
          {view === 'team' && <TeamView />}
          {view === 'integrations' && <IntegrationsView />}
          {view === 'settings' && <SettingsView />}
        </div>
      </main>

      {/* command palette */}
      {paletteOpen && (
        <div className="fixed inset-0 bg-black/55 backdrop-blur-[2px] flex items-start justify-center pt-28 z-50" onClick={() => setPaletteOpen(false)}>
          <div className="w-[480px] bg-panel border border-edge2 rounded-2xl shadow-[0_24px_80px_-12px_rgba(0,0,0,.7)] overflow-hidden rise" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-3 px-4 border-b border-edge/70">
              <span className="text-dim/50">⌕</span>
              <input
                autoFocus
                value={paletteQuery}
                onChange={(e) => setPaletteQuery(e.target.value)}
                placeholder="Перейти к…"
                className="flex-1 !bg-transparent !border-0 !shadow-none !px-0 !py-3.5"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && filtered[0]) {
                    setView(filtered[0].id)
                    setPaletteOpen(false)
                    setPaletteQuery('')
                  }
                }}
              />
              <kbd>Esc</kbd>
            </div>
            <ul className="max-h-72 overflow-y-auto py-1.5">
              {filtered.map((s) => (
                <li key={s.id}>
                  <button
                    className="w-full text-left px-4 py-2 text-[13px] text-dim hover:bg-panel3 hover:text-text flex items-center gap-3 transition"
                    onClick={() => {
                      setView(s.id)
                      setPaletteOpen(false)
                      setPaletteQuery('')
                    }}
                  >
                    <span className="w-4 text-center">{s.icon}</span> {s.label}
                    <span className="flex-1" />
                    <span className="text-[10px] text-dim/40 uppercase tracking-wider">{s.group}</span>
                  </button>
                </li>
              ))}
              {filtered.length === 0 && <li className="px-4 py-3 text-dim text-[13px]">Нет совпадений</li>}
            </ul>
          </div>
        </div>
      )}
    </div>
  )
}
