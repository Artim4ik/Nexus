/** Flat workspace controls, adapted from noir-design's product UI. */
import type { ReactNode } from 'react'
import { clsx } from 'clsx'
import { Inbox, LoaderCircle } from 'lucide-react'

export function Panel({ title, actions, children, className, hover: _hover }: {
  title?: string; actions?: ReactNode; children: ReactNode; className?: string; hover?: boolean
}) {
  return (
    <section className={clsx('panel', className)}>
      {(title || actions) && (
        <header className="panel-heading">
          {title && <h2>{title}</h2>}
          {actions && <div className="panel-actions">{actions}</div>}
        </header>
      )}
      <div className="panel-body">{children}</div>
    </section>
  )
}

export function Button({ children, onClick, variant = 'default', disabled, className, type = 'button', title }: {
  children: ReactNode; onClick?: () => void; variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'ok'
  disabled?: boolean; className?: string; type?: 'button' | 'submit'; title?: string
}) {
  return <button type={type} disabled={disabled} title={title} onClick={onClick}
    className={clsx('button', `button-${variant}`, className)}>{children}</button>
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={clsx('input', props.className)} />
}
export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={clsx('input', props.className)} />
}
export function StatusDot({ color }: { color: string; pulse?: boolean }) {
  return <span aria-hidden="true" className="status-dot" style={{ background: color }} />
}
export function Empty({ title, hint }: { icon: string; title: string; hint?: string }) {
  return (
    <div className="empty-state">
      <Inbox size={28} strokeWidth={1.4} aria-hidden="true" />
      <p>{title}</p>
      {hint && <span>{hint}</span>}
    </div>
  )
}
export function Badge({ children, tone = 'dim' }: {
  children: ReactNode; tone?: 'dim' | 'ok' | 'warn' | 'bad' | 'accent'
}) {
  return <span className={clsx('badge', `badge-${tone}`)}>{children}</span>
}
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>
}
export function Spinner() {
  return <LoaderCircle className="spinner" role="status" aria-label="Loading" />
}
export function StatCard({ label, value, tone = 'accent', hint, className }: {
  icon: string; label: string; value: ReactNode; tone?: 'accent' | 'ok' | 'warn' | 'bad'; hint?: string; className?: string
}) {
  return (
    <div className={clsx('stat-card', className)}>
      <div className="stat-label">{label}</div>
      <div className={`stat-value stat-${tone}`}>{value}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </div>
  )
}
