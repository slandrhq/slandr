import { PoweredBy } from '../brand/Logo'
import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useDesktop } from '../../lib/media'
import { BackChevron } from '../ui/BackChevron'
import { CallBanner } from '../voice/CallBanner'
import { usePage } from '../../lib/pageMotion'

// Phone versions of settings and Instance admin (4.1, 6.1): a menu of every
// section, and each section with a header that goes back to it.

const Chevron = () => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
)

/** A phone page's header: back, the title, and what it belongs to. */
export function PhoneHeader({ back, title, sub, right }: { back: { to: string; label: string }; title: ReactNode; sub?: ReactNode; right?: ReactNode }) {
  // Only on phones: no hidden second title on a computer's page.
  if (useDesktop()) return null
  return (
    <>
      <header className="cast-down sticky top-0 z-20 flex h-16 shrink-0 items-center gap-1 bg-paper pl-1 pr-2 md:hidden">
        <Link to={back.to} aria-label={back.label} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-ink hover:bg-hover"><BackChevron size={22} /></Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-display text-[22px] font-semibold leading-tight tracking-tight">{title}</h1>
          {sub && <div className="truncate text-xs text-muted">{sub}</div>}
        </div>
        {right}
      </header>
      {/* A phone in a call (0.9.13): the banner, under the header and as fixed as it is */}
      <CallBanner className="sticky top-16 z-20" />
    </>
  )
}

export function MenuGroup({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <section className="mb-5">
      {label && <h2 className="px-1 pb-2 text-xs font-semibold uppercase tracking-[.08em] text-muted">{label}</h2>}
      <div className="focus-inside divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">{children}</div>
    </section>
  )
}

/** A row in a settings menu: opens a section, or does something (onClick). */
export function MenuRow({ to, onClick, icon, label, value, badge, badgeLabel, danger }: {
  to?: string
  onClick?: () => void
  icon: ReactNode
  label: string
  value?: ReactNode
  badge?: number
  // What a screen reader hears for the count ("2 open" unless said otherwise)
  badgeLabel?: string
  danger?: boolean
}) {
  const { t } = useTranslation()
  const body = (
    <>
      <span className={`flex w-6 justify-center ${danger ? 'text-danger-ink' : 'text-ink-soft'}`}>{icon}</span>
      <span className={`min-w-0 flex-1 truncate text-base font-semibold ${danger ? 'text-danger-ink' : ''}`}>{label}</span>
      {/* A row with its own count says it beside its value (Email, 0.9.13: "Waiting for you" and 1) */}
      {value !== undefined && (!badge || badgeLabel) && <span className="shrink-0 text-right text-sm text-muted">{value}</span>}
      {!!badge && (
        <span role="img" aria-label={badgeLabel ?? t('{{count}} open', { count: badge })} className="flex h-[22px] min-w-[22px] items-center justify-center rounded-pill bg-danger px-1.5 text-xs font-bold text-on-danger">{badge}</span>
      )}
      <span className="flex text-faint"><Chevron /></span>
    </>
  )
  const cls = 'flex min-h-[60px] w-full items-center gap-3.5 py-2 pl-4 pr-2.5 text-left text-ink no-underline row-bar hover:bg-hover'
  return to ? <Link to={to} className={cls}>{body}</Link> : <button type="button" onClick={onClick} className={cls}>{body}</button>
}

/** A whole phone menu page. */
export function PhoneMenu({ back, title, sub, children, footer }: { back: { to: string; label: string }; title: string; sub?: ReactNode; children: ReactNode; footer?: ReactNode }) {
  const page = usePage()
  return (
    <div ref={page.ref} className={`flex h-screen flex-col overflow-hidden bg-paper ${page.className}`} style={page.style}>
      <PhoneHeader back={back} title={title} sub={sub} />
      <main className="relative min-h-0 flex-1 overflow-y-auto px-4 pb-10 pt-4">
        {children}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-1">
          <PoweredBy />
          {footer && <span className="text-[13px] leading-normal text-muted">{footer}</span>}
        </div>
      </main>
    </div>
  )
}

/** A choice in an action sheet (a person's actions, 4.5, 6.2). */
export function SheetAction({ icon, label, sub, danger, onClick, disabled, role }: { icon: ReactNode; label: string; sub?: string; danger?: boolean; onClick: () => void; disabled?: boolean; role?: 'menuitem' }) {
  return (
    <button type="button" role={role} onClick={onClick} disabled={disabled}
      className={`flex min-h-14 w-full items-center gap-3.5 rounded-xl px-3 py-2 text-left active:bg-hover disabled:opacity-50 [@media(hover:hover)]:hover:bg-hover ${danger ? 'text-danger-ink' : 'text-ink'}`}>
      <span className="flex w-6 justify-center">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-base font-semibold">{label}</span>
        {sub && <span className="block text-[13px] text-muted">{sub}</span>}
      </span>
    </button>
  )
}

/** The person a sheet is about, at its top. */
export function SheetTitle({ title, sub }: { title: string; sub?: string }) {
  return (
    <div className="px-3 pb-2">
      <div className="font-display text-[22px] font-semibold">{title}</div>
      {sub && <div className="text-[13px] text-muted">{sub}</div>}
    </div>
  )
}

/** A labelled value in a list row on phones ("Role · Host"). */
export function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 text-sm leading-7">
      <span className="text-muted">{label}</span>
      <span className="min-w-0 text-right font-semibold">{children}</span>
    </div>
  )
}

export const DotsIcon = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>
)
