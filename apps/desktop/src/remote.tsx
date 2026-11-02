import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity, AlertTriangle, CheckCircle2, CirclePause, CirclePlay, KeyRound,
  LoaderCircle, LockKeyhole, LogOut, RefreshCcw, ShieldCheck, Smartphone,
  Square, TimerReset, Workflow, XCircle,
} from 'lucide-react'
import './remote.css'

interface RemoteTask {
  id: string; title: string; status: string; role: string; agentKind: string | null
  needsApproval: boolean; attempt: number; resultSummary: string | null
  createdAt: string; startedAt: string | null; finishedAt: string | null
  verdict: string | null
}
interface Status {
  stopped: boolean; total: number; counts: Record<string, number>
}
interface Project { id: string; name: string }
const SESSION_KEY = 'nexus.remote.session'

async function request<T>(path: string, token: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : {'content-type': 'application/json'}),
    },
    ...(body === undefined ? {} : {body: JSON.stringify(body)}),
    cache: 'no-store',
  })
  if (!response.ok) {
    if (response.status === 401) throw new Error('Ключ недействителен или был изменён.')
    if (response.status === 403) throw new Error('Запрос заблокирован проверкой происхождения.')
    if (response.status === 413) throw new Error('Запрос слишком большой.')
    throw new Error(`Сервер вернул ошибку ${response.status}. Проверь NEXUS на компьютере.`)
  }
  return response.json() as Promise<T>
}

const ACTIVE = new Set(['running', 'ready', 'pending'])
function statusClass(status: string): string {
  if (status === 'running') return 'bg-blue-500/15 text-blue-400'
  if (status === 'done') return 'bg-green-500/15 text-green-400'
  if (status === 'failed' || status === 'rejected') return 'bg-red-500/15 text-red-400'
  if (status === 'awaiting_approval') return 'bg-amber-500/15 text-amber-400'
  return 'bg-neutral-500/15 text-neutral-400'
}

function RemoteApp() {
  const [token, setToken] = useState(() => sessionStorage.getItem(SESSION_KEY) ?? '')
  const [keyInput, setKeyInput] = useState('')
  const [verified, setVerified] = useState(false)
  const [status, setStatus] = useState<Status | null>(null)
  const [tasks, setTasks] = useState<RemoteTask[]>([])
  const [projects, setProjects] = useState<Project[]>([])
  const [projectId, setProjectId] = useState('')
  const [plan, setPlan] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [updated, setUpdated] = useState('')

  const refresh = useCallback(async (credential: string) => {
    if (!credential) return
    try {
      const [s, t, p] = await Promise.all([
        request<Status>('/api/status', credential),
        request<{tasks:RemoteTask[]}>('/api/tasks', credential),
        request<{projects:Project[]}>('/api/projects', credential),
      ])
      setStatus(s)
      setTasks(t.tasks)
      setProjects(p.projects)
      setProjectId(current => p.projects.some(x => x.id === current) ? current : (p.projects[0]?.id ?? ''))
      setUpdated(new Date().toLocaleTimeString('ru-RU'))
      setVerified(true)
      setError('')
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      setError(message)
      if (message.includes('недействителен')) {
        setVerified(false)
        sessionStorage.removeItem(SESSION_KEY)
      }
    }
  }, [])

  useEffect(() => {
    if (!token) return
    void refresh(token)
    const handle = window.setInterval(() => void refresh(token), 8000)
    return () => window.clearInterval(handle)
  }, [token, refresh])

  const login = async (e: FormEvent) => {
    e.preventDefault()
    const candidate = keyInput.trim()
    setBusy('login')
    try {
      await request<Status>('/api/status', candidate)
      sessionStorage.setItem(SESSION_KEY, candidate)
      setToken(candidate)
      setKeyInput('')
      setError('')
      setVerified(true)
      void refresh(candidate)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy('') }
  }

  const logout = () => {
    sessionStorage.removeItem(SESSION_KEY)
    setToken('')
    setVerified(false)
    setStatus(null)
    setTasks([])
    setError('')
  }

  const control = async (action: string, taskId?: string) => {
    if ((action === 'stopAll' || action === 'cancel' || action === 'reject') &&
        !window.confirm(action === 'stopAll' ?
          'Остановить все активные задачи и поставить очередь на паузу?' :
          'Подтвердить действие для выбранной задачи?')) return
    setBusy(action + (taskId ?? ''))
    setError('')
    try {
      await request('/api/control', token, {action, ...(taskId ? {taskId} : {})})
      await refresh(token)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy('') }
  }

  const createPlan = async (e: FormEvent) => {
    e.preventDefault()
    if (!projectId || plan.trim().length < 8) return
    setBusy('plan')
    setError('')
    try {
      await request('/api/plan', token, {projectId, request: plan.trim()})
      setPlan('')
      await refresh(token)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy('') }
  }

  if (!verified) return (
    <div className="remote-shell flex min-h-dvh items-center justify-center px-4 py-8" data-theme="dark">
      <div className="remote-card w-full max-w-md p-7 shadow-xl">
        <div className="mb-6 flex h-14 w-14 items-center justify-center rounded-2xl bg-blue-500/15 text-blue-400">
          <LockKeyhole size={27} />
        </div>
        <p className="text-xs font-semibold tracking-[0.25em] text-blue-400">NEXUS CONTROL</p>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight">Удалённый оркестратор</h1>
        <p className="mt-3 text-sm leading-6 text-dim">
          Введи ключ из NEXUS на главном компьютере. Доступ к странице должен идти через приватный Tailscale.
        </p>
        <form className="mt-7 space-y-4" onSubmit={login}>
          <label className="block text-sm font-medium" htmlFor="remote-key">Ключ доступа</label>
          <input id="remote-key" className="remote-input" type="password" autoComplete="off"
            required value={keyInput} onChange={e => setKeyInput(e.target.value)}
            placeholder="Вставь ключ из NEXUS Settings" />
          <button type="submit" className="remote-btn flex w-full items-center justify-center gap-2 bg-accent text-white"
            disabled={busy !== '' || keyInput.trim().length < 40}>
            {busy ? <LoaderCircle size={16} className="animate-spin" /> : <KeyRound size={16} />}
            Подключиться
          </button>
        </form>
        {error && <p role="alert" className="mt-4 text-sm text-red-400">{error}</p>}
        <p className="mt-7 flex items-center gap-2 text-xs text-dim"><ShieldCheck size={14} /> Логи, секреты и локальные пути не передаются.</p>
      </div>
    </div>
  )

  const running = status?.counts.running ?? 0
  const pending = (status?.counts.pending ?? 0) + (status?.counts.ready ?? 0)
  const waiting = status?.counts.awaiting_approval ?? 0
  const done = status?.counts.done ?? 0
  return (
    <div className="remote-shell" data-theme="dark">
      <main className="mx-auto max-w-5xl space-y-5 px-4 pb-14 pt-6 sm:px-8 sm:pt-9">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold tracking-[0.22em] text-blue-400">NEXUS / REMOTE</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Оркестратор</h1>
            <p className="mt-1 flex items-center gap-2 text-xs text-dim">
              <span className="h-2 w-2 rounded-full bg-green-400" /> Подключён · обновлено {updated || '—'}
            </p>
          </div>
          <div className="flex gap-2">
            <button className="remote-btn flex items-center gap-2 bg-panel2 text-text" title="Обновить"
              onClick={() => void refresh(token)}><RefreshCcw size={15} /> Обновить</button>
            <button className="remote-btn bg-panel2 text-dim" aria-label="Выйти" title="Выйти" onClick={logout}>
              <LogOut size={16} />
            </button>
          </div>
        </header>

        {error && <div role="alert" className="remote-card flex items-start gap-3 border-red-400/25 p-4 text-sm text-red-400">
          <AlertTriangle size={17} className="shrink-0" /><span>{error}</span></div>}

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            {label:'Работают', value:running, icon:Activity},
            {label:'В очереди',value:pending,icon:Workflow},
            {label:'Ждут решения',value:waiting,icon:CirclePause},
            {label:'Завершены',value:done,icon:CheckCircle2},
          ].map(({label,value,icon:Icon}) => (
            <div key={label} className="remote-card p-4 sm:p-5">
              <Icon size={18} className="text-blue-400" />
              <div className="mt-3 text-3xl font-semibold">{value}</div>
              <div className="mt-1 text-xs text-dim">{label}</div>
            </div>
          ))}
        </div>

        <section className="remote-card p-4 sm:p-6">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="text-base font-semibold">Управление очередью</h2>
            <span className={`rounded-full px-3 py-1 text-xs ${status?.stopped ?
              'bg-amber-500/15 text-amber-400' : 'bg-green-500/15 text-green-400'}`}>
              {status?.stopped ? 'Пауза' : 'Активна'}
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="remote-btn flex items-center gap-2 bg-blue-600 text-white" disabled={Boolean(busy)}
              onClick={() => void control('run')}><CirclePlay size={16} /> Запустить готовые</button>
            {status?.stopped ?
              <button className="remote-btn flex items-center gap-2 bg-green-600 text-white"
                disabled={Boolean(busy)} onClick={() => void control('resume')}>
                <CirclePlay size={16} /> Возобновить</button> :
              <button className="remote-btn flex items-center gap-2 bg-red-500/15 text-red-400"
                disabled={Boolean(busy)} onClick={() => void control('stopAll')}>
                <Square size={15} /> Остановить всё</button>}
          </div>
          <p className="mt-3 text-xs leading-5 text-dim">Остановка отменяет активные задачи. Слияние кода и произвольные команды с телефона недоступны.</p>
        </section>

        <section className="remote-card p-4 sm:p-6">
          <h2 className="mb-1 text-base font-semibold">Новый план</h2>
          <p className="mb-4 text-xs text-dim">План создаёт задачи в проекте на главном компьютере; запуск — отдельной кнопкой.</p>
          <form className="space-y-3" onSubmit={createPlan}>
            <select className="remote-input" aria-label="Локальный проект" value={projectId}
              onChange={e => setProjectId(e.target.value)}>
              {projects.length === 0 && <option value="">Нет подключённых проектов</option>}
              {projects.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}
            </select>
            <textarea className="remote-input min-h-28 resize-y" value={plan}
              onChange={e => setPlan(e.target.value)} placeholder="Опиши, что должны сделать реальные агенты…"
              maxLength={4000} aria-label="Задача" />
            <button className="remote-btn flex items-center gap-2 bg-accent text-white"
              type="submit" disabled={Boolean(busy) || !projectId || plan.trim().length < 8}>
              {busy === 'plan' ? <LoaderCircle size={16} className="animate-spin" /> : <Workflow size={16} />}
              Создать план
            </button>
          </form>
        </section>

        <section className="remote-card p-4 sm:p-6">
          <h2 className="mb-4 text-base font-semibold">Задачи <span className="text-dim">({tasks.length})</span></h2>
          <div className="space-y-3">
            {tasks.length === 0 && <div className="rounded-xl bg-panel2 p-6 text-center text-sm text-dim">
              Пока задач нет. Создай новый план.</div>}
            {tasks.map(task => (
              <article className="rounded-xl border border-panel3 bg-panel2 p-4" key={task.id}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="break-words text-sm font-semibold">{task.title}</h3>
                    <p className="mt-1 text-[11px] text-dim">{task.role} · {task.agentKind ?? 'автовыбор'} · попытка {task.attempt}</p>
                  </div>
                  <span className={`shrink-0 rounded-lg px-2 py-1 text-[10px] font-semibold ${statusClass(task.status)}`}>
                    {task.status}
                  </span>
                </div>
                {task.resultSummary && <p className="mt-3 line-clamp-3 text-xs leading-5 text-dim">{task.resultSummary}</p>}
                {task.verdict && <p className="mt-2 text-xs text-dim">QA: {task.verdict}</p>}
                <div className="mt-3 flex flex-wrap gap-2">
                  {task.status === 'awaiting_approval' &&
                    <><button className="remote-btn bg-green-600/20 text-green-400" disabled={Boolean(busy)}
                      onClick={() => void control('approve', task.id)}><CheckCircle2 className="mr-1 inline" size={14} /> Одобрить</button>
                      <button className="remote-btn bg-red-500/15 text-red-400" disabled={Boolean(busy)}
                        onClick={() => void control('reject', task.id)}><XCircle className="mr-1 inline" size={14} /> Отклонить</button></>}
                  {ACTIVE.has(task.status) &&
                    <button className="remote-btn bg-red-500/15 text-red-400" disabled={Boolean(busy)}
                      onClick={() => void control('cancel', task.id)}>Отменить</button>}
                  {task.status === 'failed' &&
                    <button className="remote-btn bg-blue-500/15 text-blue-400" disabled={Boolean(busy)}
                      onClick={() => void control('retry', task.id)}><TimerReset className="mr-1 inline" size={14} /> Повторить</button>}
                </div>
              </article>
            ))}
          </div>
        </section>
        <footer className="flex items-center gap-2 pb-5 text-xs text-dim">
          <Smartphone size={15} /> NEXUS Remote · закрытая сеть · только разрешённые действия
        </footer>
      </main>
    </div>
  )
}

document.documentElement.dataset.theme = 'dark'
createRoot(document.getElementById('remote-root')!).render(<RemoteApp />)
