import type { ReactNode } from 'react'

/** Presentation-only Harness V2 monitor. The parent owns polling, streaming and mutations. */
export type HarnessWorkerStatus = 'queued' | 'ready' | 'running' | 'paused' | 'blocked' | 'done' | 'failed' | 'cancelled'
export interface HarnessWorker {
  id: string
  label: string
  role?: string
  status: HarnessWorkerStatus
  provider?: string
  dependsOn?: string[]
  resourceLocks?: string[]
  attempts?: number
  evidence?: Array<{ label: string; url?: string; verdict?: string }>
}
export interface HarnessProvider {
  id: string
  label: string
  active: number
  capacity: number
  health: 'healthy' | 'degraded' | 'unavailable' | 'unknown'
}
export interface HarnessLog {
  id: string
  timestamp: string
  message: string
  workerId?: string
  level?: 'info' | 'warning' | 'error'
}
export interface HarnessObservabilityProps {
  workers?: HarnessWorker[]
  providers?: HarnessProvider[]
  logs?: HarnessLog[]
  loading?: boolean
  error?: string | null
  paused?: boolean
  onPause?: () => void
  onResume?: () => void
  onCancelWorker?: (id: string) => void
  title?: string
}

const statuses: HarnessWorkerStatus[] = ['queued', 'ready', 'running', 'paused', 'blocked', 'done', 'failed', 'cancelled']
const statusLabel: Record<HarnessWorkerStatus, string> = {
  queued: 'Queued', ready: 'Ready', running: 'Running', paused: 'Paused',
  blocked: 'Blocked', done: 'Done', failed: 'Failed', cancelled: 'Cancelled',
}
const card = 'rounded-xl border border-slate-700 bg-slate-900/70 p-4'
const tag = 'rounded-md bg-slate-800 px-2 py-1 text-xs text-slate-200'

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className={card} aria-label={title}><h3 className="mb-3 font-semibold text-slate-100">{title}</h3>{children}</section>
}

/**
 * Isolated dashboard: no IPC, timers or hidden control effects.
 * Actions are disabled unless explicitly supplied by the host.
 */
export function HarnessObservability({
  workers = [], providers = [], logs = [], loading = false, error = null,
  paused = false, onPause, onResume, onCancelWorker, title = 'Harness observability',
}: HarnessObservabilityProps) {
  const counts = Object.fromEntries(statuses.map((status) => [status, workers.filter((worker) => worker.status === status).length])) as Record<HarnessWorkerStatus, number>
  const workerIds = new Set(workers.map((worker) => worker.id))
  const queueLength = counts.queued + counts.ready + counts.blocked
  const active = providers.reduce((total, provider) => total + Math.max(0, provider.active), 0)
  const capacity = providers.reduce((total, provider) => total + Math.max(0, provider.capacity), 0)

  return (
    <div className="space-y-4 text-slate-100" aria-label={title}>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-xl font-bold">{title}</h2><p className="text-sm text-slate-400">Live data supplied by the host; no automatic polling</p></div>
        <button type="button" disabled={loading || !(paused ? onResume : onPause)}
          className="rounded-lg border border-slate-500 px-3 py-2 disabled:opacity-40"
          onClick={paused ? onResume : onPause}>{paused ? 'Resume harness' : 'Pause harness'}</button>
      </header>
      {loading && <p role="status">Loading harness telemetry…</p>}
      {error && <p role="alert" className="rounded-lg border border-red-500 p-3 text-red-300">Telemetry error: {error}</p>}
      <Section title="Worker status summary">
        <div className="flex flex-wrap gap-2">
          <span className={tag}>Total: {workers.length}</span>
          {statuses.map((status) => <span className={tag} key={status}>{statusLabel[status]}: {counts[status]}</span>)}
        </div>
      </Section>
      <Section title="Queue and provider load">
        <p className="text-sm">Waiting or blocked: {queueLength} · Provider slots: {active}/{capacity}</p>
        {providers.length === 0 ? <p className="text-sm text-slate-400">No provider telemetry available.</p> :
          <ul className="mt-3 space-y-2">
            {providers.map((provider) => <li key={provider.id} className="flex flex-wrap justify-between gap-2">
              <span>{provider.label} <span className={tag}>{provider.health}</span></span>
              <span aria-label={provider.label + ' load'}>{provider.active}/{provider.capacity} active slots</span>
            </li>)}
          </ul>}
      </Section>
      <Section title="Worker dependency graph">
        {workers.length === 0 ? <p className="text-sm text-slate-400">No workers to display.</p> :
          <ol className="space-y-3">
            {workers.map((worker) => <li key={worker.id} className="rounded-lg border border-slate-700 p-3" aria-label={'Worker ' + worker.label}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div><strong>{worker.label}</strong> <span className={tag}>{statusLabel[worker.status]}</span>
                  {worker.role && <span className="ml-2 text-xs text-slate-400">{worker.role}</span>}</div>
                <button type="button" className="rounded border border-slate-600 px-2 py-1 text-xs disabled:opacity-40"
                  disabled={!onCancelWorker || !['queued', 'ready', 'running', 'paused', 'blocked'].includes(worker.status)}
                  onClick={() => onCancelWorker?.(worker.id)}>Cancel {worker.label}</button>
              </div>
              <p className="mt-2 text-xs text-slate-400">ID: {worker.id} · Provider: {worker.provider || 'Unassigned'} · Attempts: {worker.attempts ?? 0}</p>
              <p className="mt-1 text-xs text-slate-400">Depends on: {(worker.dependsOn || []).length === 0 ? 'None' :
                worker.dependsOn!.map((id) => workerIds.has(id) ? id : id + ' (external)').join(', ')}</p>
              <p className="mt-1 text-xs text-slate-400">Resource locks: {(worker.resourceLocks || []).join(', ') || 'None'}</p>
              {worker.evidence && worker.evidence.length > 0 && <div className="mt-2">
                <p className="text-xs font-semibold">Evidence</p>
                <ul>{worker.evidence.map((item, i) => <li key={i} className="text-sm">
                  {item.url && /^https?:\/\//i.test(item.url) ?
                    <a href={item.url} target="_blank" rel="noopener noreferrer" className="underline">{item.label}</a> :
                    <span>{item.label}</span>}
                  {item.verdict && <span className="ml-2 text-xs">({item.verdict})</span>}
                </li>)}</ul>
              </div>}
            </li>)}
          </ol>}
      </Section>
      <Section title="Live logs">
        {logs.length === 0 ? <p className="text-sm text-slate-400">No log entries yet.</p> :
          <ol aria-label="Harness logs" className="max-h-80 space-y-2 overflow-auto font-mono text-xs">
            {logs.map((log) => <li key={log.id} className="break-words">
              <time>{log.timestamp}</time> <span>[{log.level || 'info'}]</span>{' '}
              {log.workerId && <span>{log.workerId}: </span>}{log.message}
            </li>)}
          </ol>}
      </Section>
    </div>
  )
}

export default HarnessObservability
