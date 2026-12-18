import { useEffect, useId, useRef, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { CARD_BADGE_PLACES, type HeldBadge } from '@slandr/shared'
import { shortDateYear } from '../../lib/clock'
import { useInstanceStore } from '../../stores/instanceStore'
import { BadgeCoin } from './BadgeCoin'

/** A badge's name as a card says it: Years here with its number ("Years here · 2") */
export const badgeTitle = (b: Pick<HeldBadge, 'name' | 'builtin' | 'years'>) => (b.builtin === 'years' && b.years ? `${b.name} · ${b.years}` : b.name)

/**
 * Where a badge is from, the line under its words (0.9.19, 19.41): "slandr.app’s badge · given Dec 18, 2026 by Eric",
 * "Automatic · while they hold the Moderator role", "Quillmoor Esports Club’s badge · given …". `you`: your own list
 * ("Automatic · you hold the Moderator role").
 */
export function badgeOrigin(b: HeldBadge, { instanceName, serverName, you }: { instanceName: string; serverName?: string; you?: boolean }) {
  const t = i18n.t.bind(i18n)
  if (b.builtin === 'staff') {
    if (b.role === 'Creator') return you ? t('Automatic · you’re the Creator') : t('Automatic · while they’re the Creator')
    return you ? t('Automatic · you hold the {{role}} role', { role: b.role }) : t('Automatic · while they hold the {{role}} role', { role: b.role })
  }
  if (b.builtin === 'years') return t('Automatic · counted from the day the account was made')
  // Whose badge it is; a server's whose name isn't known here, "This server’s badge"
  const place = b.serverId ? serverName : instanceName
  const from = place === undefined ? t('This server’s badge') : t('{{place}}’s badge', { place })
  if (!b.givenAt) return from
  const date = shortDateYear(b.givenAt)
  return b.givenBy ? t('{{badge}} · given {{date}} by {{name}}', { badge: from, date, name: b.givenBy.name }) : t('{{badge}} · given {{date}}', { badge: from, date })
}

/**
 * A card's badges (0.9.19, part nine, boards 19.41, 19.47, 19.49): one row under the role line, eight places; past
 * eight, seven and "+N", which opens the whole list in the card, grouped by where each is from, with Show fewer. The
 * instance's first (built in, then its own), a thin line, then the server's. Pointing at a badge or focusing it shows
 * its name, words and where it's from; a tap does on a phone (a tap elsewhere, or on it again, closes it). Nothing at
 * all for none. `still`: a picture of the card (the preview on Profile), nothing to press.
 */
export function BadgeRow({ badges, serverName, still }: { badges: HeldBadge[]; serverName?: string; still?: boolean }) {
  const { t } = useTranslation()
  const instanceName = useInstanceStore((s) => s.info?.name ?? window.location.hostname)
  const [open, setOpen] = useState<{ id: string; pinned: boolean } | null>(null)
  const [whole, setWhole] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  const tipId = useId()
  // Leaving a coin closes its words a moment later, so the pointer can move onto them and they stay (WCAG 1.4.13)
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const stay = () => clearTimeout(leaving.current)
  const leave = () => { stay(); leaving.current = setTimeout(() => setOpen((o) => (o?.pinned ? o : null)), 200) }
  useEffect(() => () => clearTimeout(leaving.current), [])
  // A tap or a click anywhere else puts a pinned one away
  useEffect(() => {
    if (!open?.pinned) return
    const away = (e: PointerEvent) => { if (!row.current?.contains(e.target as Node)) setOpen(null) }
    document.addEventListener('pointerdown', away, true)
    return () => document.removeEventListener('pointerdown', away, true)
  }, [open?.pinned])
  if (!badges.length) return null

  const more = badges.length > CARD_BADGE_PLACES
  const shown = more ? badges.slice(0, CARD_BADGE_PLACES - 1) : badges
  const firstServer = shown.findIndex((b) => b.serverId)
  const tip = open && shown.find((b) => b.id === open.id)
  const tipAt = tip ? shown.indexOf(tip) : 0
  // 28 px coins 6 px apart, a line of 1 px with 6 px either side before the server's
  const left = (i: number) => i * 34 + (firstServer > 0 && i >= firstServer ? 13 : 0)

  return (
    <div ref={row} className="relative mt-2">
      <div className="flex items-center gap-1.5">
        {/* The list holds the badges alone: "+N" is a button beside it, not one of them */}
        <div className="flex items-center gap-1.5" role={still ? undefined : 'list'} aria-label={still ? undefined : t('Badges')}>
          {shown.map((b, i) => (
            <div key={b.id} role={still ? undefined : 'listitem'} className="flex items-center gap-1.5">
              {i === firstServer && i > 0 && <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-line" />}
              {still ? <BadgeCoin badge={b} size={28} /> : (
                <button type="button" aria-label={t('{{badge}}: {{description}}', { badge: badgeTitle(b), description: b.description })} aria-describedby={open?.id === b.id ? tipId : undefined}
                  onMouseEnter={() => { stay(); setOpen((o) => (o?.pinned ? o : { id: b.id, pinned: false })) }}
                  onMouseLeave={leave}
                  onFocus={() => setOpen((o) => (o?.id === b.id ? o : { id: b.id, pinned: false }))}
                  onBlur={() => setOpen((o) => (o?.pinned ? o : null))}
                  onClick={() => setOpen((o) => (o?.id === b.id && o.pinned ? null : { id: b.id, pinned: true }))}
                  onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(null) } }}
                  // 44 px of height to a finger; across, as far as the gaps either side
                  className={`relative flex h-7 w-7 items-center justify-center rounded-full before:absolute before:-inset-x-[3px] before:-inset-y-2 before:content-[''] focus-visible:outline-offset-1 ${open?.id === b.id ? 'shadow-[0_0_0_2px_rgb(var(--surface)),0_0_0_4px_rgb(var(--accent))]' : ''}`}>
                  <BadgeCoin badge={b} size={28} />
                </button>
              )}
            </div>
          ))}
        </div>
        {more && (still ? (
          <span className="flex h-7 min-w-7 items-center justify-center rounded-full bg-track px-1.5 text-xs font-bold text-ink-soft">+{badges.length - shown.length}</span>
        ) : (
          <button type="button" aria-expanded={whole} aria-label={whole ? t('Show fewer badges') : t('{{count}} more badges: show them all', { count: badges.length - shown.length })} onClick={() => { setOpen(null); setWhole(!whole) }}
            className={`relative flex h-7 min-w-7 items-center justify-center rounded-full px-1.5 text-xs font-bold text-ink-soft before:absolute before:-inset-x-[3px] before:-inset-y-2 before:content-[''] ${whole ? 'bg-selected' : 'bg-track hover:bg-hover'}`}>
            +{badges.length - shown.length}
          </button>
        ))}
      </div>
      {tip && !whole && (
        <div id={tipId} role="tooltip" onMouseEnter={stay} onMouseLeave={leave} className="absolute top-full z-10 mt-2 w-[264px] max-w-[calc(100vw-48px)] rounded-14 border border-edge bg-surface p-3.5 text-left shadow-lift-1"
          style={{ left: Math.max(0, Math.min(left(tipAt) - 4, 296 - 264 - 4)) }}>
          <div className="flex items-start gap-3">
            <BadgeCoin badge={tip} size={40} />
            <div className="min-w-0">
              <div className="text-[15px] font-semibold leading-snug">{badgeTitle(tip)}</div>
              {tip.description && <p className="mt-0.5 break-words text-[13px] leading-snug text-ink-soft">{tip.description}</p>}
            </div>
          </div>
          <p className="mt-2.5 border-t border-line pt-2 text-xs leading-snug text-muted">{badgeOrigin(tip, { instanceName, serverName })}</p>
        </div>
      )}
      {whole && <WholeList badges={badges} instanceName={instanceName} serverName={serverName} onFewer={() => setWhole(false)} />}
    </div>
  )
}

/** Every badge, under where each is from, with its words: "+N" pressed (19.41-5) */
function WholeList({ badges, instanceName, serverName, onFewer }: { badges: HeldBadge[]; instanceName: string; serverName?: string; onFewer: () => void }) {
  const { t } = useTranslation()
  const groups = [
    { label: t('{{place}}’s', { place: instanceName }), list: badges.filter((b) => !b.serverId) },
    { label: serverName === undefined ? t('This server’s') : t('{{place}}’s', { place: serverName }), list: badges.filter((b) => b.serverId) },
  ].filter((g) => g.list.length)
  return (
    <div className="mt-3 rounded-14 border border-line px-3 pb-1 pt-2.5">
      {groups.map((g) => (
        <section key={g.label} aria-label={g.label} className="mb-1.5">
          <h3 className="pb-1 text-[11px] font-semibold uppercase tracking-[.08em] text-muted">{g.label}</h3>
          <ul>
            {g.list.map((b) => (
              <li key={b.id} className="flex items-center gap-2.5 py-1.5">
                <BadgeCoin badge={b} size={24} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold leading-tight">{badgeTitle(b)}</div>
                  <div className="truncate text-xs leading-snug text-muted" title={b.description}>{b.description || badgeOrigin(b, { instanceName, serverName })}</div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <button type="button" onClick={onFewer} className="flex h-11 items-center text-[13px] font-semibold text-accent-ink hover:underline md:h-9">{t('Show fewer')}</button>
    </div>
  )
}
