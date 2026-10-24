/** Shared UI primitives (dark-first design system). */
import type { ReactNode } from 'react'
import { clsx } from 'clsx'

export function Panel({ title, actions, children, className }: { title?: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx('bg-panel border border-edge rounded-xl overflow-hidden', className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between px-4 py-2.5 border-b border-edge">
          <h2 className="text-[13px] font-semibold tracking-wide text-dim uppercase">{title}</h2>
          <div className="flex gap-2">{actions}</div>
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  )
}

export function Button({
  children, onClick, variant = 'default', disabled, className, type = 'button',
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'ok'
  disabled?: boolean
  className?: string
  type?: 'button' | 'submit'
}) {
  const styles = {
    default: 'bg-panel2 border border-edge hover:border-accent text-text',
    primary: 'bg-accent text-white hover:brightness-110 border border-transparent',
    ghost: 'bg-transparent text-dim hover:text-text border border-transparent',
    danger: 'bg-bad/15 text-bad border border-bad/40 hover:bg-bad/25',
    ok: 'bg-ok/15 text-ok border border-ok/40 hover:bg-ok/25',
  }[variant]
  return (
    <button
      type={type}
      disabled={disabled}
      onClick={onClick}
      className={clsx('px-3 py-1.5 rounded-lg text-[13px] font-medium transition disabled:opacity-40 disabled:cursor-not-allowed', styles, className)}
    >
      {children}
    </button>
  )
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={clsx('text-[13px]', props.className)} />
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={clsx('text-[13px]', props.className)} />
}

export function StatusDot({ color }: { color: string }) {
  return <span className="inline-block size-2 rounded-full" style={{ background: color }} />
}

export function Empty({ icon, title, hint }: { icon: string; title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center gap-2">
      <div className="text-4xl opacity-40">{icon}</div>
      <div className="text-dim">{title}</div>
      {hint && <div className="text-xs text-dim/60 max-w-sm">{hint}</div>}
    </div>
  )
}

export function Badge({ children, tone = 'dim' }: { children: ReactNode; tone?: 'dim' | 'ok' | 'warn' | 'bad' | 'accent' }) {
  const tones = {
    dim: 'bg-panel2 text-dim border-edge',
    ok: 'bg-ok/10 text-ok border-ok/30',
    warn: 'bg-warn/10 text-warn border-warn/30',
    bad: 'bg-bad/10 text-bad border-bad/30',
    accent: 'bg-accent/10 text-accent border-accent/30',
  }[tone]
  return <span className={clsx('px-2 py-0.5 rounded-md text-[11px] font-medium border', tones)}>{children}</span>
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs text-dim">{label}</span>
      {children}
    </label>
  )
}

export function Spinner() {
  return <span className="inline-block size-3.5 border-2 border-dim/30 border-t-accent rounded-full animate-spin" />
}
