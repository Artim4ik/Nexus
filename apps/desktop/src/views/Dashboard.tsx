import { useEffect, useState } from 'react'
import { ArrowRight, BookOpen, ChartNoAxesCombined, Check, ChevronRight, Clock3, Command, Film, Folder, Network, Plus, Users, Boxes } from 'lucide-react'
import { Badge, Button, Panel, Spinner } from '../components/ui'
import type { AgentDiscoverInfo, TaskRecord } from '@nexus/shared'
import type { ProjectRow } from '../../shared/ipc'
import type { ViewId } from '../App'

export function DashboardView({ onNavigate }: { onNavigate: (v: ViewId) => void }) {
  const [agents, setAgents] = useState<AgentDiscoverInfo[]>([])
  const [tasks, setTasks] = useState<TaskRecord[]>([])
  const [projects, setProjects] = useState<ProjectRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [agentsLoading, setAgentsLoading] = useState(true)

  useEffect(() => {
    let active = true
    const reload = async () => {
      try {
        const [nextTasks, nextProjects] = await Promise.all([
          window.nexus.tasks.list(), window.nexus.projects.list(),
        ])
        if (active) { setTasks(nextTasks); setProjects(nextProjects); setError(false) }
      } catch { if (active) setError(true) }
      finally { if (active) setLoading(false) }
    }
    void reload()
    void window.nexus.agents.discover().then((next) => { if (active) setAgents(next) }).catch(() => { if (active) setError(true) }).finally(() => { if (active) setAgentsLoading(false) })
    const off = window.nexusEvents.onTaskChanged(() => void reload())
    return () => { active = false; off() }
  }, [])

  const installed = agents.filter((agent) => agent.installed)
  const running = tasks.filter((task) => task.status === 'running')
  const awaiting = tasks.filter((task) => task.status === 'awaiting_approval')
  const done = tasks.filter((task) => task.status === 'done')
  const tools = [
    { id: 'liveops' as const, title: 'Roblox LiveOps', desc: 'Funnels & investigations', icon: ChartNoAxesCombined },
    { id: 'brain' as const, title: 'Visual Brain', desc: 'Explore your codebase', icon: Network },
    { id: 'uigen' as const, title: 'UI Generator', desc: 'Screenshot to Studio', icon: Boxes },
    { id: 'video' as const, title: 'Video Studio', desc: 'Edit & export gameplay', icon: Film },
    { id: 'brain2' as const, title: 'Second Brain', desc: 'Documents & decisions', icon: BookOpen },
    { id: 'team' as const, title: 'Team Workspace', desc: 'People & shared work', icon: Users },
  ]

  return (
    <div className="dashboard">
      <div className="dashboard-heading">
        <div className="page-heading"><h1>Your workspace.</h1><p>A place to build, understand, and ship your game.</p></div>
        <Button variant="primary" onClick={() => onNavigate('command')}><Plus size={17} /> New task</Button>
      </div>
      {error && <div className="dashboard-error" role="status">Workspace data could not be loaded. <button onClick={() => onNavigate('integrations')}>Check integrations <ArrowRight size={14} /></button></div>}
      <div className="dashboard-overview" aria-busy={loading}>
        <section className="work-summary" aria-labelledby="summary-title">
          <div className="summary-top"><span id="summary-title">Work in progress</span><Command size={22} strokeWidth={1.5} /></div>
          <div className="summary-number">{loading ? <Spinner /> : running.length}<span>{running.length === 1 ? 'task running' : 'tasks running'}</span></div>
          <div className="summary-bottom"><span>{agentsLoading ? 'Checking agents…' : `${installed.length} ${installed.length === 1 ? 'agent' : 'agents'} available`}</span><button onClick={() => onNavigate('command')} aria-label="Open AI Command Center"><ArrowRight size={21} /></button></div>
        </section>
        <section className="workspace-totals" aria-label="Task and project totals">
          <button onClick={() => onNavigate('command')}><span className="total-label"><Clock3 size={17} /> Awaiting approval</span><span className="total-number">{loading ? '…' : awaiting.length}<ChevronRight size={17} /></span></button>
          <button onClick={() => onNavigate('command')}><span className="total-label"><Check size={17} /> Tasks completed</span><span className="total-number">{loading ? '…' : done.length}<ChevronRight size={17} /></span></button>
          <button onClick={() => onNavigate('projects')}><span className="total-label"><Folder size={17} /> Projects</span><span className="total-number">{loading ? '…' : projects.length}<ChevronRight size={17} /></span></button>
        </section>
      </div>
      <div className="dashboard-main">
        <Panel title="Activity" className="activity-panel" actions={<Button variant="ghost" onClick={() => onNavigate('command')}>All tasks <ArrowRight size={15} /></Button>}>
          {loading ? <div className="activity-empty"><Spinner /><p>Loading your tasks…</p></div> : tasks.length === 0 ? (
            <div className="activity-empty"><span className="activity-empty-icon"><Command size={30} strokeWidth={1.3} /></span><h3>Ready when you are</h3><p>Give an agent a task. Follow its progress and review the result here.</p><Button onClick={() => onNavigate(projects.length ? 'command' : 'projects')}>{projects.length ? 'Create your first task' : 'Connect your first project'}<ArrowRight size={15} /></Button></div>
          ) : (
            <ul className="activity-list">{[...awaiting, ...running, ...tasks.filter((task) => task.status !== 'running' && task.status !== 'awaiting_approval')].slice(0, 5).map((task) => (
              <li key={task.id}><button onClick={() => onNavigate('command')}><span className="activity-task-icon"><Command size={18} /></span><span className="activity-task-text"><strong>{task.title}</strong><small>{task.agentKind ?? task.role}</small></span><Badge tone={task.status === 'done' ? 'ok' : task.status === 'failed' ? 'bad' : task.status === 'awaiting_approval' ? 'warn' : 'dim'}>{task.status.replaceAll('_', ' ')}</Badge><ChevronRight size={16} /></button></li>
            ))}</ul>
          )}
        </Panel>
        <Panel title="Your projects" className="dashboard-projects" actions={<Button variant="ghost" onClick={() => onNavigate('projects')}>Manage <ArrowRight size={15} /></Button>}>
          {projects.length ? <ul className="project-shortlist">{projects.slice(0, 3).map((project) => <li key={project.id}><button onClick={() => onNavigate('projects')}><Folder size={22} strokeWidth={1.5} /><span><strong>{project.name}</strong><small>{project.rootPath}</small></span><ChevronRight size={16} /></button></li>)}</ul> : <div className="projects-empty"><Folder size={26} strokeWidth={1.4} /><h3>Start with your source</h3><p>Connect a project folder to give your tools a shared starting point.</p><button onClick={() => onNavigate('projects')}>Add a project <Plus size={16} /></button></div>}
          <button className="knowledge-shortcut" onClick={() => onNavigate('knowledge')}><BookOpen size={17} /><span>Connect reference folders</span><ChevronRight size={16} /></button>
        </Panel>
      </div>
      <section className="tool-directory" aria-labelledby="tools-title"><div className="directory-heading"><h2 id="tools-title">Make something.</h2><p>Your tools, in one place.</p></div><div className="tool-grid">{tools.map(({id, title, desc, icon: Icon}) => <button key={id} onClick={() => onNavigate(id)}><Icon size={22} strokeWidth={1.5} /><span><strong>{title}</strong><small>{desc}</small></span><ArrowRight size={17} /></button>)}</div></section>
    </div>
  )
}
