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
import { StatusDot } from './components/ui'

export type ViewId =
  | 'dashboard' | 'command' | 'projects' | 'liveops' | 'brain'
  | 'uigen' | 'video' | 'brain2' | 'team' | 'integrations' | 'settings'

const SECTIONS: Array<{ id: ViewId; label: string; icon: string; group: string }> = [
  { id: 'dashboard', label: 'Dashboard', icon: '◈', group: 'Overview' },
  { id: 'command', label: 'AI Command Center', icon: '⌘', group: 'AI' },
  { id: 'projects', label: 'Projects', icon: '❖', group: 'AI' },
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
      <aside className={`bg-panel border-r border-edge flex flex-col transition-all ${collapsed ? 'w-14' : 'w-60'}`}>
        <div className="flex items-center gap-2 px-4 h-[38px] border-b border-edge" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
          <span className="text-accent font-bold text-sm tracking-widest">NEXUS</span>
          {!collapsed && <span className="text-[10px] text-dim/60">AI Developer OS</span>}
        </div>
        <nav className="flex-1 overflow-y-auto py-2 px-2">
          {groups.map((group) => (
            <div key={group} className="mb-2">
              {!collapsed && <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-dim/50">{group}</div>}
              {SECTIONS.filter((s) => s.group === group).map((s) => (
                <button
                  key={s.id}
                  onClick={() => setView(s.id)}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-left text-[13px] transition ${
                    view === s.id ? 'bg-accent/15 text-accent font-medium' : 'text-dim hover:text-text hover:bg-panel2'
                  }`}
                  title={s.label}
                >
                  <span className="w-4 text-center">{s.icon}</span>
                  {!collapsed && <span className="truncate">{s.label}</span>}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="px-3 py-2.5 border-t border-edge flex flex-col gap-1.5 text-[11px]">
          <div className="flex items-center gap-2 text-dim">
            <StatusDot color={studioState === 'connected' ? '#3ecf8e' : studioState === 'error' ? '#ff6b7a' : '#4a5264'} />
            Studio {studioState}
          </div>
          <div className="flex items-center gap-2 text-dim">
            <StatusDot color={hubState === 'online' ? '#3ecf8e' : '#4a5264'} />
            Hub {hubState}
          </div>
        </div>
      </aside>

      {/* main */}
      <main className="flex-1 flex flex-col min-w-0">
        <header className="h-[38px] border-b border-edge flex items-center px-4 gap-3 text-[12px] text-dim" style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}>
          <span className="text-text font-medium">{active?.label}</span>
          <div className="flex-1" />
          <button
            onClick={() => setPaletteOpen(true)}
            className="px-2 py-0.5 rounded-md border border-edge bg-panel2 text-[11px] text-dim hover:text-text"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          >
            Ctrl+K
          </button>
        </header>
        <div className="flex-1 overflow-y-auto p-5">
          {view === 'dashboard' && <DashboardView onNavigate={setView} />}
          {view === 'command' && <CommandCenterView />}
          {view === 'projects' && <ProjectsView />}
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
        <div className="fixed inset-0 bg-black/50 flex items-start justify-center pt-24 z-50" onClick={() => setPaletteOpen(false)}>
          <div className="w-[480px] bg-panel border border-edge rounded-xl shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <input
              autoFocus
              value={paletteQuery}
              onChange={(e) => setPaletteQuery(e.target.value)}
              placeholder="Go to…"
              className="w-full !bg-transparent !border-0 border-b border-edge !rounded-none px-4 py-3"
              onKeyDown={(e) => {
                if (e.key === 'Enter' && filtered[0]) {
                  setView(filtered[0].id)
                  setPaletteOpen(false)
                  setPaletteQuery('')
                }
              }}
            />
            <ul className="max-h-72 overflow-y-auto py-1">
              {filtered.map((s) => (
                <li key={s.id}>
                  <button
                    className="w-full text-left px-4 py-2 text-[13px] text-dim hover:bg-panel2 hover:text-text flex items-center gap-3"
                    onClick={() => {
                      setView(s.id)
                      setPaletteOpen(false)
                      setPaletteQuery('')
                    }}
                  >
                    <span>{s.icon}</span> {s.label}
                  </button>
                </li>
              ))}
              {filtered.length === 0 && <li className="px-4 py-3 text-dim text-[13px]">No matches</li>}
            </ul>
          </div>
        </div>
      )}
    </div>
  )
}
