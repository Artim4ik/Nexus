import { useEffect, useState } from 'react'
import { Panel, Badge, Button, Empty, StatCard } from '../components/ui'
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
  const done = tasks.filter((t) => t.status === 'done')

  const cards: Array<{ id: ViewId; title: string; desc: string; icon: string }> = [
    { id: 'command', title: 'AI Command Center', desc: 'Subagents, approval gates, live logs', icon: '⌘' },
    { id: 'liveops', title: 'Roblox LiveOps', desc: 'Funnels → investigations → fixes', icon: '◭' },
    { id: 'brain', title: 'Visual Brain', desc: 'Luau graph and event mapping', icon: '✳' },
    { id: 'uigen', title: 'UI Generator', desc: 'Screenshots → editable UI', icon: '▣' },
    { id: 'video', title: 'Video Studio', desc: 'Highlights, captions, export', icon: '▶' },
    { id: 'team', title: 'Team Workspace', desc: 'Hub, notifications, activity', icon: '⊕' },
  ]

  return (
    <div className="flex flex-col gap-5 max-w-5xl">
      {/* hero */}
      <div className="rise">
        <h1 className="text-[26px] font-semibold leading-tight">
          Управляй <span className="grad-text">всей разработкой</span> из одного окна
        </h1>
        <p className="text-dim text-[13px] mt-1">
          NEXUS v{version} · локально-first · нативные AI-агенты · Roblox-aware
        </p>
      </div>

      {/* KPI */}
      <div className="grid grid-cols-4 gap-3">
        <StatCard className="rise-1" icon="⌘" label="Агентов готово" value={installed.length} tone={installed.length > 0 ? 'ok' : 'warn'} hint={installed.map((a) => a.label).join(' · ') || 'Установи claude или codex'} />
        <StatCard className="rise-2" icon="⚡" label="Выполняется" value={running.length} tone="accent" hint={running.length ? 'Живые сабагент-сессии' : 'Нет активных задач'} />
        <StatCard className="rise-3" icon="⚑" label="Ждут одобрения" value={awaiting.length} tone={awaiting.length > 0 ? 'warn' : 'accent'} hint="Гейты перед изменениями" />
        <StatCard className="rise-4" icon="✓" label="Завершено задач" value={done.length} tone="ok" />
      </div>

      {/* feature tiles */}
      <div className="grid grid-cols-3 gap-3">
        {cards.map((c, i) => (
          <button
            key={c.id}
            onClick={() => onNavigate(c.id)}
            className={`text-left bg-panel border border-edge rounded-2xl p-4 card-lift rise rise-${(i % 4) + 1} group`}
          >
            <div className="grid size-9 place-items-center rounded-xl border border-accent/25 bg-gradient-to-br from-[#6f7dff]/20 to-[#9d6bff]/5 text-[15px] text-[#aab4ff] mb-2.5 group-hover:scale-105 transition-transform">
              {c.icon}
            </div>
            <div className="font-medium text-[14px]">{c.title}</div>
            <div className="text-[12px] text-dim mt-0.5">{c.desc}</div>
          </button>
        ))}
      </div>

      {/* queues */}
      <div className="grid grid-cols-2 gap-3">
        <Panel title="Гейты одобрения" actions={<Button variant="ghost" onClick={() => onNavigate('command')}>Открыть →</Button>}>
          {awaiting.length === 0
            ? <Empty icon="✓" title="Нет задач, ожидающих одобрения" />
            : (
              <ul className="flex flex-col gap-2">
                {awaiting.slice(0, 5).map((t) => (
                  <li key={t.id} className="flex items-center justify-between bg-panel2 rounded-xl px-3 py-2.5 border border-edge/60">
                    <span className="text-[13px] truncate">{t.title}</span>
                    <Badge tone="warn">awaiting</Badge>
                  </li>
                ))}
              </ul>
            )}
        </Panel>
        <Panel title="Запущенные агенты">
          {running.length === 0
            ? <Empty icon="◌" title="Нет активных сессий" hint="Отправь задачу из AI Command Center" />
            : (
              <ul className="flex flex-col gap-2">
                {running.slice(0, 5).map((t) => (
                  <li key={t.id} className="flex items-center justify-between bg-panel2 rounded-xl px-3 py-2.5 border border-edge/60">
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
