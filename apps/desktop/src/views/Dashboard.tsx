import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Empty } from '../components/ui'
import type { AgentDiscoverInfo, TaskRecord } from '@nexus/shared'
import type { ViewId } from '../App'

export function DashboardView({ onNavigate }: { onNavigate: (v: ViewId) => void }) {
  const [agents, setAgents] = useState<AgentDiscoverInfo[]>([])
  const [tasks, setTasks] = useState<TaskRecord[]>([])
  const [version, setVersion] = useState('')

  useEffect(() => {
    void window.nexus.appVersion().then(setVersion)
    void window.nexus.agents.discover().then(setAgents)
    void window.nexus.tasks.list().then(setTasks)
  }, [])

  const installed = agents.filter((a) => a.installed)
  const running = tasks.filter((t) => t.status === 'running')
  const awaiting = tasks.filter((t) => t.status === 'awaiting_approval')
  const cards: Array<{ id: ViewId; title: string; desc: string; icon: string }> = [
    { id: 'command', title: 'AI Command Center', desc: 'Dispatch subagents, review approval gates', icon: '⌘' },
    { id: 'liveops', title: 'Roblox LiveOps', desc: 'Retention funnels → investigations → fixes', icon: '◭' },
    { id: 'brain', title: 'Visual Brain', desc: 'Luau dependency graph and event mapping', icon: '✳' },
    { id: 'uigen', title: 'UI Generator', desc: 'Screenshots → editable Roblox UI', icon: '▣' },
    { id: 'video', title: 'Video Studio', desc: 'Highlights, captions, vertical export', icon: '▶' },
    { id: 'team', title: 'Team Workspace', desc: 'Shared hub, notifications, activity', icon: '⊕' },
  ]

  return (
    <div className="flex flex-col gap-4 max-w-5xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold">Command the whole workflow</h1>
          <p className="text-dim text-[13px]">NEXUS v{version} — local-first, agent-native, Roblox-aware</p>
        </div>
        <Badge tone={installed.length > 0 ? 'ok' : 'warn'}>
          {installed.length} agent{installed.length === 1 ? '' : 's'} connected
        </Badge>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {cards.map((c) => (
          <button
            key={c.id}
            onClick={() => onNavigate(c.id)}
            className="text-left bg-panel border border-edge rounded-xl p-4 hover:border-accent transition group"
          >
            <div className="text-lg mb-1 opacity-70 group-hover:opacity-100">{c.icon}</div>
            <div className="font-medium text-[14px]">{c.title}</div>
            <div className="text-[12px] text-dim mt-0.5">{c.desc}</div>
          </button>
        ))}
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Panel title="Approval gates" actions={<Button variant="ghost" onClick={() => onNavigate('command')}>Open →</Button>}>
          {awaiting.length === 0
            ? <Empty icon="✓" title="No tasks waiting for approval" />
            : (
              <ul className="flex flex-col gap-2">
                {awaiting.slice(0, 5).map((t) => (
                  <li key={t.id} className="flex items-center justify-between bg-panel2 rounded-lg px-3 py-2">
                    <span className="text-[13px] truncate">{t.title}</span>
                    <Badge tone="warn">awaiting approval</Badge>
                  </li>
                ))}
              </ul>
            )}
        </Panel>
        <Panel title="Running agents">
          {running.length === 0
            ? <Empty icon="◌" title="No active agent sessions" hint="Dispatch tasks from the AI Command Center" />
            : (
              <ul className="flex flex-col gap-2">
                {running.slice(0, 5).map((t) => (
                  <li key={t.id} className="flex items-center justify-between bg-panel2 rounded-lg px-3 py-2">
                    <span className="text-[13px] truncate">{t.title}</span>
                    <Badge tone="accent">{t.agentKind}</Badge>
                  </li>
                ))}
              </ul>
            )}
        </Panel>
      </div>
    </div>
  )
}
