import type { ReactNode } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { Bones, BoneRows } from '../ui/Bones'
import { useCardArrival, useCardSlot } from './arrival'
import { clockTime, shortDate } from '../../lib/clock'

// Home's cards (0.9.13, boards 15.3 and 15.10): one shape for every card.

/** A row in a card: at least 60 px, a hairline above, the server's tile or a person at the left. */
export const row = 'flex min-h-[60px] items-center gap-3 border-t border-line px-4 py-2 text-ink no-underline row-bar hover:bg-hover md:px-5'
/**
 * A card's one action: 44 px to the touch below 768 px, 36 above; under 420 px its words are for screen readers only.
 * `relative`, so those unseen words stay inside the button: with no positioned parent in the page's scroller they hang
 * in the document itself, far below the fold, and the whole app can then be scrolled away under a thumb.
 */
export const action = 'relative flex h-11 shrink-0 items-center gap-1.5 rounded-pill border border-edge px-3.5 text-sm font-semibold text-ink no-underline hover:bg-hover max-[419px]:w-11 max-[419px]:justify-center max-[419px]:px-0 md:h-9'
export const actionWords = 'max-[419px]:sr-only'
/**
 * A row's own button (0.9.14: Join, Listen, Interested): the action's pill, 44 px to the touch below 768 px. `on`: pressed
 * (Interested, You're here), in the accent's soft fill; `primary`: the one thing to do, filled.
 */
export const rowAction = (kind: 'plain' | 'on' | 'primary' = 'plain') => `relative flex h-11 shrink-0 items-center rounded-pill border px-3.5 text-sm font-semibold no-underline md:h-9 ${
  kind === 'on' ? 'border-accent bg-accent-soft text-accent-ink' : kind === 'primary' ? 'border-transparent bg-accent text-on-accent hover:bg-accent-dark' : 'border-edge text-ink hover:bg-hover'}`
/** A row whose parts do different things: a link to the left (its picture and words), a button at its right. */
export const splitRow = 'flex min-h-[60px] items-center gap-3 border-t border-line pr-4 md:pr-5'
export const splitLink = 'flex min-w-0 flex-1 items-center gap-3 self-stretch py-2 pl-4 text-ink no-underline row-bar hover:bg-hover md:pl-5'
export const plus = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
export const dot = <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />

/** When something happened: the time today, "Yesterday", else the date. */
export function when(iso: string | null | undefined) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86_400_000)
  if (days === 0) return clockTime(d)
  if (days === 1) return i18n.t('Yesterday')
  return shortDate(d)
}

const foot = 'flex h-11 items-center border-t border-line px-4 text-sm font-semibold text-accent-ink no-underline row-bar hover:bg-hover md:px-5'

/**
 * A card: a 60 px head (its name, a count, one action), rows of at least 60
 * px with hairlines between them, and a 44 px link to the whole list at its
 * foot. `empty` draws one line in place of rows; `loading` draws the rows'
 * bones in the same width, so only the card's height settles when they come.
 */
export function Card({ id, title, aside, count, act, children, more, empty, loading, loadingLabel, rows = 3, rowClass = 'min-h-[60px]', className = '', locked }: {
  id: string; title: string
  // A word beside the title, quieter: the count, or what is worn
  aside?: ReactNode; count?: string
  act?: ReactNode; children?: ReactNode
  // To a page of them all; or (0.9.14: Live now, Coming up, which have no page) the rest opened in place
  more?: { to: string; label: string } | { onClick: () => void; label: string; expanded: boolean } | null
  empty?: string | null
  // While loading: how many bone rows, and the real row's height as a class (min-h-[60px], h-16); its words, translated
  // (left out: "Loading <title>", for a module's card)
  loading?: boolean; loadingLabel?: string; rows?: number; rowClass?: string
  className?: string
  // (0.9.19) It can't be pushed away now, and why: a lock stands where its arrow goes (the Front page card while the rules wait for you)
  locked?: string
}) {
  const { t } = useTranslation()
  const arrival = useCardArrival(id)
  const slot = useCardSlot()
  // Pushed away (0.9.14, 16.1): out to the left as a call's tile leaves (tile-out: --exit, ease-in; a fade in Calm)
  return (
    <section aria-labelledby={`card-${id}`} data-card={id} style={arrival.style} className={`card-lift overflow-hidden rounded-14 border border-line bg-surface ${slot?.leaving ? 'tile-out pointer-events-none' : arrival.className} ${className}`}>
      <div className={`flex min-h-[60px] items-center gap-3 py-2 pl-4 md:pl-5 ${slot?.push ? 'pr-2 md:pr-3' : 'pr-4 md:pr-5'}`}>
        {/* Focus comes here when the card before it is pushed away. Under a wide display face (Arcade) the title takes a
            second line rather than being cut (0.9.18, 5d): it gave way before the count and the button did ("Direct messag…") */}
        <h2 id={`card-${id}`} tabIndex={-1} className="min-w-0 flex-1 font-display text-[21px] font-semibold tracking-tight outline-none [overflow-wrap:anywhere]">{title}</h2>
        {(count || aside) && <span className="shrink-0 truncate text-[13px] text-muted">{count ?? aside}</span>}
        {act}
        {slot?.push && locked && (
          <span role="img" aria-label={locked} title={locked} className="flex h-11 w-11 shrink-0 items-center justify-center text-faint md:h-8 md:w-8">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 11h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2zM8 11V8a4 4 0 0 1 8 0v3" /></svg>
          </span>
        )}
        {slot?.push && !locked && (
          <button onClick={slot.push} aria-label={t('Push {{card}} away', { card: title })} title={t('Push away')}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-10 text-muted hover:bg-hover hover:text-ink md:h-8 md:w-8">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
          </button>
        )}
      </div>
      {loading ? (
        <Bones label={loadingLabel ?? t('Loading {{card}}', { card: title })} className="border-t border-line">
          <BoneRows rows={rows} picture={40} row={`${rowClass} items-center gap-3 border-t border-line px-4 first:border-t-0 md:px-5`} />
        </Bones>
      ) : empty ? <p className="border-t border-line px-4 py-4 text-sm leading-relaxed text-muted md:px-5">{empty}</p> : children}
      {more && !loading && ('to' in more
        ? <Link to={more.to} className={foot}>{more.label}</Link>
        : <button onClick={more.onClick} aria-expanded={more.expanded} className={`${foot} w-full text-left`}>{more.label}</button>)}
    </section>
  )
}
