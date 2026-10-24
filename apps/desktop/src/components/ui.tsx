/** Shared UI primitives — NEXUS design system (layered dark + gradient accents). */
import type { ReactNode } from 'react'
import { clsx } from 'clsx'

export function Panel({
  title, actions, children, className, hover,
}: { title?: string; actions?: ReactNode; children: ReactNode; className?: string; hover?: boolean }) {
  return (
    <section className={clsx('bg-panel border border-edge rounded-2xl overflow-hidden', hover && 'card-lift', className)}>
      {(title || actions) && (
        <header className="flex items-center justify-between px-4 py-3 border-b border-edge/70">
          <h2 className="text-[12px] font-semibold tracking-[0.08em] uppercase text-dim">{title}</h2>
          <div className="flex gap-2">{actions}</div>
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  )
}

export function Button({
  children, onClick, variant = 'default', disabled, className, type = 'button', title,
}: {
  children: ReactNode
  onClick?: () => void
  variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'ok'
  disabled?: boolean
  className?: string
  type?: 'button' | 'submit'
  title?: string
}) {
  const styles = {
    default: 'bg-panel2 border border-edge text-text hover:border-edge2 hover:bg-panel3',
    primary: 'btn-primary text-white border border-transparent font-semibold',
    ghost: 'btn-ghost bg-transparent text-dim border border-transparent',
    danger: 'bg-bad/12 text-bad border border-bad/35 hover:bg-bad/22',
    ok: 'bg-ok/12 text-ok border border-ok/35 hover:bg-ok/22',
  }[variant]
  return (
    <button
      type={type}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={clsx('px-3.5 py-1.5 rounded-xl text-[13px] transition disabled:opacity-40 disabled:cursor-not-allowed active:translate-y-px', styles, className)}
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

export function StatusDot({ color, pulse }: { color: string; pulse?: boolean }) {
  return (
    <span className="relative inline-flex size-2">
      <span className="absolute inset-0 rounded-full" style={{ background: color, boxShadow: `0 0 8px ${color}` }} />
      {pulse && <span className="absolute inset-0 rounded-full pulse-soft" style={{ background: color }} />}
    </span>
  )
}

export function Empty({ icon, title, hint }: { icon: string; title: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-14 text-center gap-2.5 rise">
      <div className="grid size-14 place-items-center rounded-2xl bg-panel2 border border-edge text-2xl opacity-70">{icon}</div>
      <div className="text-dim text-[13px]">{title}</div>
      {hint && <div className="text-[12px] text-dim/60 max-w-sm leading-relaxed">{hint}</div>}
    </div>
  )
}

export function Badge({ children, tone = 'dim' }: { children: ReactNode; tone?: 'dim' | 'ok' | 'warn' | 'bad' | 'accent' }) {
  const tones = {
    dim: 'bg-panel2 text-dim border-edge',
    ok: 'bg-ok/10 text-ok border-ok/25',
    warn: 'bg-warn/10 text-warn border-warn/25',
    bad: 'bg-bad/10 text-bad border-bad/25',
    accent: 'bg-accent/10 text-[#aab4ff] border-accent/25',
  }[tone]
  return <span className={clsx('px-2 py-0.5 rounded-md text-[11px] font-medium border whitespace-nowrap', tones)}>{children}</span>
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-[11px] font-medium uppercase tracking-wider text-dim/80">{label}</span>
      {children}
    </label>
  )
}

export function Spinner() {
  return <span className="inline-block size-3.5 border-2 border-dim/25 border-t-accent rounded-full animate-spin" />
}

/** KPI stat card with gradient icon tile. */
export function StatCard({
  icon, label, value, tone = 'accent', hint, className,
}: { icon: string; label: string; value: ReactNode; tone?: 'accent' | 'ok' | 'warn' | 'bad'; hint?: string; className?: string }) {
  const glow = {
    accent: 'from-[#6f7dff]/25 to-[#9d6bff]/10 text-[#aab4ff] border-[#6f7dff]/25',
    ok: 'from-ok/20 to-ok/5 text-ok border-ok/25',
    warn: 'from-warn/20 to-warn/5 text-warn border-warn/25',
    bad: 'from-bad/20 to-bad/5 text-bad border-bad/25',
  }[tone]
  return (
    <div className={clsx('bg-panel border border-edge rounded-2xl p-4 card-lift rise', className)}>
      <div className="flex items-center gap-3">
        <div className={clsx('grid size-10 shrink-0 place-items-center rounded-xl border bg-gradient-to-br text-[17px]', glow)}>{icon}</div>
        <div className="min-w-0">
          <div className="text-[11px] uppercase tracking-wider text-dim/80 truncate">{label}</div>
          <div className="text-[20px] font-semibold leading-tight">{value}</div>
        </div>
      </div>
      {hint && <div className="mt-2 text-[11px] text-dim/60">{hint}</div>}
    </div>
  )
}
