import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight, AudioLines, BookOpen, Boxes, ChartNoAxesCombined, ChevronRight,
  Command, Folder, FolderSync, LayoutDashboard, Moon, Network, PanelLeftClose,
  PanelLeftOpen, Plug, Search, Settings2, Sun, Users, X, type LucideIcon,
} from 'lucide-react'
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

const SECTIONS: Array<{ id: ViewId; label: string; icon: LucideIcon; group: string; description: string }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, group: 'Workspace', description: '' },
  { id: 'command', label: 'AI Command Center', icon: Command, group: 'Workspace', description: 'Dispatch tasks, follow agent work, and review changes.' },
  { id: 'projects', label: 'Projects', icon: Folder, group: 'Workspace', description: 'Your source folders and code indexes.' },
  { id: 'knowledge', label: 'Connected Folders', icon: FolderSync, group: 'Workspace', description: 'Connect source material and give your agents context.' },
  { id: 'liveops', label: 'Roblox LiveOps', icon: ChartNoAxesCombined, group: 'Build & understand', description: 'Find where players leave and investigate the cause.' },
  { id: 'brain', label: 'Visual Brain', icon: Network, group: 'Build & understand', description: 'Explore the relationships across your codebase.' },
  { id: 'uigen', label: 'UI Generator', icon: Boxes, group: 'Build & understand', description: 'Turn a reference screenshot into an editable Studio interface.' },
  { id: 'video', label: 'Video Studio', icon: AudioLines, group: 'Create & collaborate', description: 'Edit footage, add captions, and export gameplay clips.' },
  { id: 'brain2', label: 'Second Brain', icon: BookOpen, group: 'Create & collaborate', description: 'Keep documents, decisions, and project knowledge together.' },
  { id: 'team', label: 'Team Workspace', icon: Users, group: 'Create & collaborate', description: 'Connect your team and keep shared work in sync.' },
  { id: 'integrations', label: 'Integrations', icon: Plug, group: 'Preferences', description: 'Manage agents, Studio connections, and installed skills.' },
  { id: 'settings', label: 'Settings', icon: Settings2, group: 'Preferences', description: 'Configure your workspace and agent defaults.' },
]

export default function App() {
  const [view, setView] = useState<ViewId>('dashboard')
  const [collapsed, setCollapsed] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [paletteQuery, setPaletteQuery] = useState('')
  const [paletteIndex, setPaletteIndex] = useState(0)
  const [studioState, setStudioState] = useState('disconnected')
  const [hubState, setHubState] = useState('offline')
  const [theme, setTheme] = useState<'light' | 'dark'>(() => localStorage.getItem('nexus.theme') === 'dark' ? 'dark' : 'light')
  const dialog = useRef<HTMLDialogElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const apple = navigator.platform.toLowerCase().includes('mac')

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('nexus.theme', theme)
    void window.nexus.setTheme(theme).catch(() => {})
  }, [theme])

  useEffect(() => {
    const refresh = () => {
      void window.nexus.studio.getStatus().then((s) => setStudioState(s.state)).catch(() => setStudioState('error'))
      void window.nexus.hub.getState().then((s) => setHubState(s.loggedIn ? 'online' : 'offline')).catch(() => setHubState('offline'))
    }
    refresh()
    const timer = setInterval(refresh, 15_000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((open) => !open)
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        setCollapsed((value) => !value)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (paletteOpen) {
      setPaletteQuery('')
      setPaletteIndex(0)
      dialog.current?.showModal()
      searchInput.current?.focus()
    } else dialog.current?.close()
  }, [paletteOpen])

  const filtered = useMemo(() => SECTIONS.filter((s) => s.label.toLowerCase().includes(paletteQuery.toLowerCase())), [paletteQuery])
  useEffect(() => {
    if (paletteOpen && filtered[paletteIndex]) document.getElementById(`search-${filtered[paletteIndex].id}`)?.scrollIntoView({ block: 'nearest' })
  }, [paletteIndex, paletteOpen, filtered])

  const active = SECTIONS.find((s) => s.id === view)!
  const groups = [...new Set(SECTIONS.map((s) => s.group))]
  const navigate = (id: ViewId) => {
    setView(id)
    setPaletteOpen(false)
    content.current?.scrollTo(0, 0)
    requestAnimationFrame(() => content.current?.focus())
  }

  return (
    <div className={`app ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <div className="titlebar"><span>Nexus</span></div>
      <div className="app-layout">
        <aside className="sidebar" aria-label="Workspace sidebar">
          <div className="sidebar-brand"><span className="brand-mark" aria-hidden="true">n.</span><span className="brand-name">nexus</span></div>
          <button className="workspace-switch" onClick={() => navigate('team')} title="Team Workspace">
            <span className="workspace-avatar"><Users size={17} /></span>
            <span className="sidebar-label"><strong>Local workspace</strong><small>{hubState === 'online' ? 'Team connected' : 'Personal workspace'}</small></span>
            <ChevronRight size={14} className="sidebar-label" />
          </button>
          <nav className="sidebar-nav" aria-label="Main navigation">
            {groups.map((group) => (
              <div className="nav-group" key={group}>
                <p className="nav-group-label">{group}</p>
                {SECTIONS.filter((s) => s.group === group).map(({ id, label, icon: Icon }) => (
                  <button key={id} onClick={() => navigate(id)} className={`nav-item ${view === id ? 'active' : ''}`}
                    title={label} aria-label={label} aria-current={view === id ? 'page' : undefined}>
                    <Icon size={18} strokeWidth={1.65} aria-hidden="true" /><span className="sidebar-label">{label}</span>
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <div className="sidebar-status">
            <button onClick={() => navigate('integrations')} title={`Studio: ${studioState}`}>
              <StatusDot color={`var(--color-${studioState === 'connected' ? 'ok' : studioState === 'error' ? 'bad' : 'faint'})`} />
              <span className="sidebar-label">Studio <span>{studioState === 'connected' ? 'connected' : studioState === 'error' ? 'connection error' : 'not connected'}</span></span>
              <ArrowUpRight size={14} className="sidebar-label" />
            </button>
            <button className="collapse-control" onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
              {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}<span className="sidebar-label">Collapse sidebar <kbd>{apple ? '⌘' : 'Ctrl'} B</kbd></span>
            </button>
          </div>
        </aside>
        <main className="main-workspace">
          <header className="workspace-header">
            <div className="breadcrumb"><span>Workspace</span><ChevronRight size={13} /><span>{active.label}</span></div>
            <div className="header-actions">
              <button className="search-trigger" onClick={() => setPaletteOpen(true)} aria-label="Search views">
                <Search size={16} /><span>Search anything</span><kbd>{apple ? '⌘' : 'Ctrl'} K</kbd>
              </button>
              <button className="icon-button" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')} aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}>
                {theme === 'light' ? <Moon size={17} /> : <Sun size={17} />}
              </button>
            </div>
          </header>
          <div ref={content} tabIndex={-1} className="workspace-content" key={view}>
            <div className="view-container">
              {view !== 'dashboard' && <div className="page-heading"><h1>{active.label}</h1><p>{active.description}</p></div>}
              {view === 'dashboard' && <DashboardView onNavigate={navigate} />}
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
          </div>
        </main>
      </div>
      <dialog ref={dialog} className="command-dialog" aria-labelledby="search-title" onCancel={() => setPaletteOpen(false)} onClose={() => setPaletteOpen(false)} onClick={(e) => { if (e.target === e.currentTarget) setPaletteOpen(false) }}>
        <h2 id="search-title" className="sr-only">Go to a workspace view</h2>
        <div className="command-search"><Search size={20} />
          <input ref={searchInput} value={paletteQuery} onChange={(e) => { setPaletteQuery(e.target.value); setPaletteIndex(0) }}
            placeholder="Search views…" aria-label="Search views" role="combobox" aria-expanded={paletteOpen}
            aria-controls="search-results" aria-activedescendant={filtered[paletteIndex] ? `search-${filtered[paletteIndex].id}` : undefined}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setPaletteIndex((i) => Math.max(0, Math.min(i + 1, filtered.length - 1))) }
              if (e.key === 'ArrowUp') { e.preventDefault(); setPaletteIndex((i) => Math.max(i - 1, 0)) }
              if (e.key === 'Enter' && filtered[paletteIndex]) navigate(filtered[paletteIndex].id)
            }} />
          <button className="icon-button" onClick={() => setPaletteOpen(false)} aria-label="Close search"><X size={18} /></button>
        </div>
        <p className="command-caption">Go to</p>
        <ul id="search-results" role="listbox">
          {filtered.map(({ id, label, group, icon: Icon }, index) => (
            <li key={id} id={`search-${id}`} role="option" aria-selected={index === paletteIndex}>
              <button tabIndex={-1} className={index === paletteIndex ? 'selected' : ''} onClick={() => navigate(id)}>
                <Icon size={18} /><span>{label}</span><small>{group}</small><ChevronRight size={14} />
              </button>
            </li>
          ))}
        </ul>
        {!filtered.length && <p className="command-empty">No views found. Try “projects” or “video”.</p>}
        <div className="command-footer"><span>↑ ↓ to move</span><span>Enter to open</span><span>Esc to close</span></div>
      </dialog>
    </div>
  )
}
