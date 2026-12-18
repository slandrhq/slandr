import { useEffect, useRef, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import type { Badge, HeldBadge } from '@slandr/shared'
import { api } from '../../lib/api'
import { useBadgeRev } from '../../lib/badges'
import { shortDateYear } from '../../lib/clock'
import { useInstanceStore } from '../../stores/instanceStore'
import { CheckboxInput } from '../ui/Checkbox'
import { Modal, primaryButton } from '../ui/Modal'
import { Sheet } from '../ui/Sheet'
import { BadgeCoin } from './BadgeCoin'
import { badgeBase, giveBadge, refused, takeBadge } from './giving'

interface Holding { givenAt: string | null; hidden: boolean }

/**
 * Give a badge… (0.9.19, part nine, boards 19.41-8, 19.43-2/3, 19.44-5, 19.48-4, 19.50-6): a list's hand-given badges
 * with a tick on those the person holds. A tick gives, an untick takes away, at once: nothing to confirm, Undo in the
 * toast, each in the Audit log. The automatic ones (the instance's Staff and Years here) are listed under them,
 * dimmed. Switched-off badges aren't offered. `as`: a popover beside a Users row, a sheet on a phone, or a dialog
 * over a profile card.
 */
export function GiveBadgeMenu({ serverId, place, person, as, onClose }: {
  serverId: string | null
  /** The instance's name, or the server's */
  place: string
  person: { id: string; name: string }
  as: 'popover' | 'sheet' | 'dialog'
  onClose: () => void
}) {
  const { t } = useTranslation()
  const rev = useBadgeRev()
  const instanceName = useInstanceStore((s) => s.info?.name ?? window.location.hostname)
  const [list, setList] = useState<Badge[] | null>(null)
  // What they hold of this list, by id: when it was given (when known) and whether they keep it off their card
  const [held, setHeld] = useState<Map<string, Holding> | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  // A popover takes the keyboard as it opens (a sheet and a dialog place it themselves)
  const pop = useRef<HTMLDivElement>(null)
  useEffect(() => { pop.current?.focus({ preventScroll: true }) }, [])

  useEffect(() => {
    // A reload that a newer one overtook is thrown away
    let gone = false
    const base = badgeBase(serverId)
    const listed = api.get<{ badges: Badge[] }>(base).then((r) => r.badges)
    // A server's: its managers' view of the member, the hidden ones marked. The instance's: the card's list (dates)
    // and the admin row (every one held, the hidden ones marked)
    const card = api.get<{ badges: HeldBadge[] }>(serverId ? `${base}/members/${person.id}/all` : `/api/users/${person.id}/badges`).then((r) => r.badges).catch(() => [] as HeldBadge[])
    const row = serverId ? Promise.resolve(null) : api.get<{ user: { badges?: { id: string; hidden: boolean }[] } }>(`/api/instance/users/${person.id}`).then((r) => r.user.badges ?? []).catch(() => null)
    Promise.all([listed, card, row]).then(([badges, shown, all]) => {
      if (gone) return
      const mine = new Map<string, Holding>()
      for (const b of shown) if (b.serverId === serverId) mine.set(b.id, { givenAt: b.givenAt, hidden: !!b.hidden })
      for (const b of all ?? []) mine.set(b.id, { givenAt: mine.get(b.id)?.givenAt ?? null, hidden: b.hidden })
      setList(badges.filter((b) => b.enabled))
      setHeld(mine)
    }).catch(() => { if (!gone) setError(i18n.t('Could not load the badges.')) })
    return () => { gone = true }
  }, [serverId, person.id, rev])

  // The tick shows at once, and goes back if the server says no
  const mark = (id: string, on: boolean) => setHeld((h) => {
    const next = new Map(h)
    if (on) next.set(id, { givenAt: null, hidden: false }); else next.delete(id)
    return next
  })
  const toggle = async (badge: Badge, on: boolean) => {
    if (busy) return
    setBusy(badge.id)
    mark(badge.id, on)
    try {
      if (on) await giveBadge(serverId, badge, [person])
      else await takeBadge(serverId, badge, [person])
    } catch (err) {
      mark(badge.id, !on)
      refused(err)
    } finally {
      setBusy(null)
    }
  }

  const byHand = list?.filter((b) => !b.automatic) ?? []
  const automatic = list?.filter((b) => b.automatic) ?? []
  const title = t('{{place}}’s badges for {{name}}', { place, name: person.name })
  const body = (
    <>
      {error && <p role="alert" className="px-2 py-3 text-sm text-danger">{error}</p>}
      {!list && !error && <p role="status" className="px-2 py-3 text-sm text-muted">{t('Loading badges…')}</p>}
      {list && byHand.length === 0 && <p className="px-2 py-3 text-sm text-muted">{serverId ? t('{{place}} hasn’t made any badges yet.', { place }) : t('No badges are given by hand here just now.')}</p>}
      <ul aria-label={title}>
        {byHand.map((b) => {
          const has = held?.has(b.id) ?? false
          const holding = held?.get(b.id)
          const since = holding?.givenAt
          const id = `give-badge-${b.id}`
          return (
            <li key={b.id} className="flex min-h-12 items-center gap-3 rounded-10 px-2 py-1.5 hover:bg-hover">
              <CheckboxInput id={id} checked={has} disabled={!held} aria-busy={busy === b.id || undefined} onChange={(e) => void toggle(b, e.target.checked)} />
              <BadgeCoin badge={b} size={24} />
              <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
                <span className="block truncate text-[15px] font-semibold leading-tight">{b.name}</span>
                <span className="block truncate text-[13px] leading-snug text-muted">{has ? [t('Has it'), ...(holding?.hidden ? [t('kept off their card')] : []), ...(since ? [t('since {{date}}', { date: shortDateYear(since) })] : [])].join(' · ') : b.description}</span>
              </label>
            </li>
          )
        })}
      </ul>
      {automatic.length > 0 && (
        <ul aria-label={t('Automatic')} className="mt-1 border-t border-line pt-1">
          {automatic.map((b) => (
            // Dimmed by its coin and its name's softer ink, never by fading: the muted line under it would fall below 4.5 : 1
            <li key={b.id} className="flex min-h-12 items-center gap-3 px-2 py-1.5">
              <span className="w-5 shrink-0" />
              <BadgeCoin badge={b} size={24} dim />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold leading-tight text-ink-soft">{b.name}</span>
                <span className="block truncate text-[13px] leading-snug text-muted">{b.builtin === 'staff' ? t('Automatic: while they hold a role that opens the Control panel') : t('Automatic: from the account’s age')}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-1 border-t border-line px-2 pb-1 pt-2.5 text-[13px] leading-snug text-muted">
        {serverId ? t('{{place}}’s own badges. {{instance}}’s are given by its admins.', { place, instance: instanceName }) : t('Tick to give, untick to take away. Each is written in the Audit log.')}
      </p>
    </>
  )

  if (as === 'sheet') {
    return (
      <Sheet label={t('{{name}}’s badges', { name: person.name })} onClose={onClose}>
        <div className="px-3 pb-2">
          <div className="font-display text-[22px] font-semibold">{t('{{name}}’s badges', { name: person.name })}</div>
          <div className="text-[13px] text-muted">{t('{{place}}’s, given by hand', { place })}</div>
        </div>
        <div className="px-1">{body}</div>
        <div className="px-3 pt-3"><button type="button" onClick={onClose} className={`${primaryButton} w-full`}>{t('Done')}</button></div>
      </Sheet>
    )
  }
  if (as === 'dialog') return <Modal title={title} onClose={onClose} width={440}>{body}</Modal>
  return (
    <>
      <div className="fixed inset-0 z-30" onMouseDown={onClose} aria-hidden="true" />
      <div ref={pop} tabIndex={-1} role="dialog" aria-label={title} onKeyDown={(e) => {
        if (e.key === 'Escape') { e.stopPropagation(); onClose() }
        // Tab stays inside, round from the last to the first
        if (e.key === 'Tab') {
          const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled])')]
          if (!stops.length) return
          const at = stops.indexOf(document.activeElement as HTMLElement)
          if (e.shiftKey && at <= 0) { e.preventDefault(); stops[stops.length - 1].focus() }
          else if (!e.shiftKey && at === stops.length - 1) { e.preventDefault(); stops[0].focus() }
        }
      }}
        className="absolute right-0 top-11 z-40 max-h-[min(520px,70vh)] w-[340px] overflow-y-auto rounded-14 border border-edge bg-surface p-2 shadow-lift-1 outline-none animate-from-top">
        <div className="px-2 pb-1.5 pt-1 text-[13px] font-semibold text-ink-soft">{title}</div>
        {body}
      </div>
    </>
  )
}
