import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { BADGE_DESCRIPTION_MAX, canManageAccount, type Badge, type BadgeHolder, type InstanceAccess } from '@slandr/shared'
import { useAuthStore } from '../../stores/authStore'
import { api, ApiError } from '../../lib/api'
import { useBadgeRev } from '../../lib/badges'
import { shortDateYear, unitWords } from '../../lib/clock'
import { Avatar } from '../ui/Avatar'
import { BackChevron } from '../ui/BackChevron'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { Modal, labelClass, primaryButton, secondaryButton, reachText } from '../ui/Modal'
import { Switch } from '../ui/Switch'
import { Textarea } from '../ui/Textarea'
import { pageHeadline, sectionHeading } from '../layout/SettingsPage'
import { BadgeCoin } from './BadgeCoin'
import { GiveToDialog } from './GiveToDialog'
import { MakeBadgeDialog } from './MakeBadgeDialog'
import { badgeBase, refused, takeBadge } from './giving'

/** A list of badges as Instance admin → Badges and Server settings → Badges load it */
export interface BadgeList { badges: Badge[]; made: number; limit: number; serverLimit?: number }

/** One list (the instance's, or a server's), loaded again whenever a badge changes anywhere */
export function useBadgeList(serverId: string | null) {
  const rev = useBadgeRev()
  const [list, setList] = useState<BadgeList | null>(null)
  const [error, setError] = useState('')
  // Each load's number: an answer overtaken by a newer load is thrown away
  const seq = useRef(0)
  const load = useCallback(() => {
    const n = ++seq.current
    api.get<BadgeList>(badgeBase(serverId)).then((l) => { if (n === seq.current) { setList(l); setError('') } })
      .catch(() => { if (n === seq.current) setError(i18n.t('Could not load the badges.')) })
  }, [serverId])
  useEffect(load, [load, rev])
  return { list, error, load, setList }
}

/** "12 people", in the app's language (a component drawing it calls useTranslation itself) */
export const people = (n: number) => i18n.t('{{count, number}} people', { count: n, defaultValue_one: '{{count, number}} person' })
const tag = 'inline-flex h-5 shrink-0 items-center whitespace-nowrap rounded-pill bg-track px-2 text-[11px] font-semibold uppercase tracking-[.04em] text-ink-soft'
/** Built in, and how it's given */
export function BadgeTags({ badge, builtIn }: { badge: Badge; builtIn?: boolean }) {
  const { t } = useTranslation()
  return (
    <>
      {builtIn && badge.builtin && <span className={tag}>{t('Built in')}</span>}
      {badge.builtin && <span className={tag}>{badge.automatic ? t('Automatic') : t('Given by hand')}</span>}
    </>
  )
}

/**
 * A badge in its list (19.42-1, 19.44-1): the coin, its name and tags, its words (or, switched off, what that means),
 * how many hold it, its switch (built-ins, where you may change them) and the way to its page. The name is the link;
 * it covers the row, under the switch.
 */
export function BadgeListRow({ badge, to, onSwitch }: { badge: Badge; to: string; onSwitch?: (on: boolean) => void }) {
  const { t } = useTranslation()
  const off = !badge.enabled
  return (
    <li className="relative flex min-h-16 items-center gap-3.5 border-b border-line py-3">
      <BadgeCoin badge={badge} size={40} dim={off} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <Link to={to} className="text-[15px] font-semibold text-ink no-underline before:absolute before:inset-0 before:content-[''] hover:underline">{badge.name}</Link>
          <span className="flex gap-1.5 max-sm:hidden"><BadgeTags badge={badge} /></span>
        </div>
        <p className="mt-0.5 text-[13px] leading-snug text-muted [overflow-wrap:anywhere] max-sm:hidden">
          {off ? `${t('Off: on nobody’s card and in no list to give.')}${badge.holders && !badge.automatic ? ` ${t('The {{count, number}} who hold it keep it for when it’s back on.', { count: badge.holders, defaultValue_one: 'The {{count, number}} person who holds it keeps it for when it’s back on.' })}` : ''}` : badge.description}
        </p>
        {/* A phone (19.50-2): how many, and how it's given, in place of its words */}
        <p className="mt-0.5 text-[13px] leading-snug text-muted sm:hidden">
          {[off ? t('Off') : '', people(badge.holders), badge.builtin ? (badge.automatic ? t('automatic') : t('given by hand')) : ''].filter(Boolean).join(' · ')}
        </p>
      </div>
      <span className="shrink-0 whitespace-nowrap text-sm text-muted max-sm:hidden">{people(badge.holders)}</span>
      {onSwitch && <span className="relative z-[1] flex"><Switch label={badge.enabled ? t('{{badge}}: on', { badge: badge.name }) : t('{{badge}}: off', { badge: badge.name })} on={badge.enabled} onChange={onSwitch} /></span>}
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-muted" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
    </li>
  )
}

/** Switch a badge on or off from its list or its page; the list loads again from the socket's word */
export async function switchBadge(serverId: string | null, badge: Badge, on: boolean, after: (b: Badge) => void) {
  try {
    const { badge: changed } = await api.patch<{ badge: Badge }>(`${badgeBase(serverId)}/${badge.id}`, { enabled: on })
    after(changed)
  } catch (err) {
    refused(err)
  }
}

/**
 * One badge's page (0.9.19, part nine, boards 19.42-4, 19.42-6, 19.42-7, 19.44-2), the same for the instance's and a
 * server's: its coin, name and tags, its words (a built-in's: Edit the description; a made one's: Edit and Delete),
 * its switch, and who holds it, with when and by whom, a search, and Take away; Give to… for many at once. An
 * automatic one (Staff, Years here) lists who it's worked out for, and nobody gives or takes it.
 */
export function BadgePage({ serverId, place, badgeId, back, canChange, emails }: {
  serverId: string | null
  /** The instance's name, or the server's */
  place: string
  badgeId: string
  back: { to: string; label: string }
  canChange: boolean
  /** The instance's page shows holders' addresses */
  emails?: boolean
}) {
  const { t } = useTranslation()
  const rev = useBadgeRev()
  const navigate = useNavigate()
  const [data, setData] = useState<{ badge: Badge; holders: BadgeHolder[]; more: boolean } | null>(null)
  const [missing, setMissing] = useState(false)
  const [search, setSearch] = useState('')
  const [dialog, setDialog] = useState<'give' | 'edit' | 'words' | 'delete' | null>(null)
  const base = badgeBase(serverId)
  const seq = useRef(0)
  const load = useCallback(() => {
    const n = ++seq.current
    api.get<{ badge: Badge; holders: BadgeHolder[]; more: boolean }>(`${base}/${badgeId}`).then((d) => { if (n === seq.current) { setData(d); setMissing(false) } })
      .catch((err) => { if (n === seq.current && err instanceof ApiError && err.status === 404) setMissing(true) })
  }, [base, badgeId])
  useEffect(load, [load, rev])
  // The instance's badges follow the rank rule: Take away only for yourself and people whose role is below yours
  const me = useAuthStore((s) => s.instance)
  const myId = useAuthStore((s) => s.user?.id)
  const [ranks, setRanks] = useState<Map<string, InstanceAccess> | null>(null)
  useEffect(() => {
    if (serverId || !canChange) return
    let gone = false
    api.get<{ users: { id: string; isCreator: boolean; role: InstanceAccess['role'] }[] }>('/api/instance/users')
      .then((r) => { if (!gone) setRanks(new Map(r.users.map((u) => [u.id, { isCreator: u.isCreator, permissions: 0, role: u.role, rank: u.isCreator ? null : u.role?.position ?? 0 }]))) })
      .catch(() => {})
    return () => { gone = true }
  }, [serverId, canChange])
  const mayTake = (id: string) => !!serverId || id === myId || (!!me && !!ranks?.get(id) && canManageAccount(me, ranks.get(id)!))

  if (missing) {
    return (
      <div>
        <BackTo back={back} />
        <p role="status" className="mt-6 text-[15px] text-muted">{t('That badge isn’t here any more.')}</p>
      </div>
    )
  }
  if (!data) return <div role="status" aria-busy="true" className="py-10 text-sm text-muted"><BackTo back={back} /><span className="sr-only">{t('Loading the badge…')}</span></div>
  const { badge, holders, more } = data
  const q = search.trim().toLowerCase()
  const shown = holders.filter((h) => !q || h.name.toLowerCase().includes(q) || (h.email ?? '').toLowerCase().includes(q))
  const giving = canChange && !badge.automatic

  const takeAway = async (h: BadgeHolder) => {
    try {
      await takeBadge(serverId, badge, [h])
      setData((d) => d && { ...d, holders: d.holders.filter((x) => x.id !== h.id), badge: { ...d.badge, holders: d.badge.holders - 1 } })
    } catch (err) {
      refused(err)
    }
  }
  const giveButton = (
    <button type="button" onClick={() => setDialog('give')} className={`${primaryButton} gap-2`} disabled={!badge.enabled}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
      {t('Give to…')}
    </button>
  )

  return (
    <div>
      <BackTo back={back} />
      <header className="mb-6 flex flex-col gap-4 md:flex-row md:items-start">
        <BadgeCoin badge={badge} size={72} dim={!badge.enabled} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className={`${pageHeadline} [overflow-wrap:anywhere]`}>{badge.name}</h1>
            <span className="flex gap-1.5"><BadgeTags badge={badge} builtIn /></span>
          </div>
          <p className="mt-1.5 text-[15px] leading-normal text-ink-soft [overflow-wrap:anywhere]">
            {badge.description || <span className="text-muted">{t('No description.')}</span>}
            {canChange && badge.builtin && <> <button type="button" onClick={() => setDialog('words')} className={`${reachText} font-semibold text-accent-ink hover:underline`}>{t('Edit the description')}</button></>}
          </p>
          {canChange && !badge.builtin && (
            <div className="mt-2 flex gap-2">
              <button type="button" onClick={() => setDialog('edit')} className={`${secondaryButton} !h-10 px-4 text-sm`}>{t('Edit')}</button>
              <button type="button" onClick={() => setDialog('delete')} className="inline-flex h-10 items-center rounded-pill border border-danger-line px-4 text-sm font-semibold text-danger hover:bg-danger-soft">{t('Delete')}</button>
            </div>
          )}
          <div className="mt-3 flex items-center gap-3">
            {canChange
              ? <Switch label={badge.enabled ? t('{{badge}}: on', { badge: badge.name }) : t('{{badge}}: off', { badge: badge.name })} on={badge.enabled} onChange={(on) => void switchBadge(serverId, badge, on, (b) => setData((d) => d && { ...d, badge: b }))} />
              : null}
            <span className="text-sm text-muted"><strong className="font-semibold text-ink">{badge.enabled ? t('On') : t('Off')}</strong> · {badge.enabled ? t('shown on cards') : t('on nobody’s card; those who hold it keep it')}</span>
          </div>
        </div>
        {giving && holders.length > 0 && <div className="shrink-0">{giveButton}</div>}
      </header>

      {badge.automatic && (
        <p className="mb-4 rounded-14 bg-hover px-4 py-3 text-sm leading-normal text-ink-soft">
          {badge.builtin === 'staff'
            ? t('Worked out by itself: the Creator and everyone whose role opens the Control panel. It can’t be given or taken by hand; it comes and goes with the role.')
            : t('Worked out by itself from each account’s age, from its first year, with the number of years. It can’t be given or taken by hand.')}
        </p>
      )}

      {holders.length === 0 ? (
        <div className="flex flex-col items-center rounded-2xl border border-dashed border-edge px-6 py-10 text-center">
          <BadgeCoin badge={badge} size={48} dim={!badge.enabled} />
          <h2 className={`mt-3 ${sectionHeading}`}>{t('Nobody holds {{badge}} yet', { badge: badge.name })}</h2>
          {giving && <p className="mt-1 max-w-[440px] text-[15px] text-muted">{serverId ? t('Give it to as many people as you like in one go: pick them from {{place}}’s members.', { place }) : t('Give it to as many people as you like in one go: pick them from everyone on {{place}}.', { place })}</p>}
          {giving && <div className="mt-5">{giveButton}</div>}
        </div>
      ) : (
        <section aria-labelledby="holders-heading">
          <div className="mb-2 flex flex-col gap-3 md:flex-row md:items-center">
            <h2 id="holders-heading" className={`flex-1 ${sectionHeading}`}>{t('{{count, number}} people hold it', { count: badge.holders, defaultValue_one: '{{count, number}} person holds it' })}</h2>
            <label className="flex h-11 w-full items-center gap-2 rounded-pill border border-edge bg-surface px-3.5 text-muted focus-within:border-accent md:h-10 md:w-[280px]">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
              <input aria-label={t('Search who holds {{badge}}', { badge: badge.name })} placeholder={emails ? t('Search by name or email') : t('Search by name')} value={search} onChange={(e) => setSearch(e.target.value)}
                className="min-w-0 flex-1 bg-transparent text-[15px] text-ink outline-none md:text-sm" />
            </label>
          </div>
          <ul aria-label={t('Who holds {{badge}}', { badge: badge.name })} className="border-t border-line">
            {shown.map((h) => (
              <li key={h.id} className="flex min-h-16 items-center gap-3 border-b border-line py-2.5">
                <Avatar id={h.id} name={h.name} image={h.image} size={40} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[15px] font-semibold">{h.name}</div>
                  <div className="text-[13px] leading-snug text-muted [overflow-wrap:anywhere]">{holderLine(h)}</div>
                </div>
                {giving && mayTake(h.id) && (
                  <button type="button" onClick={() => void takeAway(h)} aria-label={t('Take {{badge}} away from {{name}}', { badge: badge.name, name: h.name })}
                    className="inline-flex h-11 shrink-0 items-center rounded-pill px-3 text-sm font-semibold text-danger hover:bg-danger-soft md:h-9">{t('Take away')}</button>
                )}
              </li>
            ))}
          </ul>
          {shown.length === 0 && <p role="status" className="py-6 text-sm text-muted">{t('Nobody matches.')}</p>}
          {more && <p className="mt-3 text-[13px] text-muted">{t('The first {{count, number}}, by name.', { count: 1000 })}</p>}
        </section>
      )}

      {dialog === 'give' && (
        <GiveToDialog serverId={serverId} place={place} badge={badge} holders={holders.map((h) => h.id)} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load() }} />
      )}
      {dialog === 'edit' && <MakeBadgeDialog serverId={serverId} place={place} badge={badge} onClose={() => setDialog(null)} onDone={() => { setDialog(null); load() }} />}
      {dialog === 'words' && <EditWordsDialog serverId={serverId} badge={badge} onClose={() => setDialog(null)} onDone={(b) => { setDialog(null); setData((d) => d && { ...d, badge: b }) }} />}
      {dialog === 'delete' && (
        <ConfirmDialog title={t('Delete {{badge}}?', { badge: badge.name })} danger action={t('Delete the badge')} onClose={() => setDialog(null)}
          body={badge.holders ? t('It leaves the cards of the {{count, number}} people who hold it, and can’t be brought back. It’s written in the Audit log.', { count: badge.holders, defaultValue_one: 'It leaves the card of the {{count, number}} person who holds it, and can’t be brought back. It’s written in the Audit log.' }) : t('Nobody holds it. It’s written in the Audit log.')}
          run={async () => { await api.delete(`${base}/${badge.id}`); navigate(back.to, { replace: true }) }} />
      )}
    </div>
  )
}

/** "aiko@fastmail.com · given Dec 18, 2026 by Eric"; Years here's "2 years" */
function holderLine(h: BadgeHolder): ReactNode {
  const parts = [
    h.email,
    h.years !== undefined ? unitWords(h.years, 'year') : null,
    h.givenAt ? (h.givenBy ? i18n.t('given {{date}} by {{name}}', { date: shortDateYear(h.givenAt), name: h.givenBy.name }) : i18n.t('given {{date}}', { date: shortDateYear(h.givenAt) })) : null,
  ].filter(Boolean)
  return parts.join(' · ')
}

function BackTo({ back }: { back: { to: string; label: string } }) {
  return (
    <Link to={back.to} className="-mt-3 mb-3 hidden h-8 items-center gap-1 text-sm font-semibold text-accent no-underline md:inline-flex"><BackChevron />{back.label}</Link>
  )
}

/** A built-in badge's words (only they can change), or its own words again */
function EditWordsDialog({ serverId, badge, onDone, onClose }: { serverId: string | null; badge: Badge; onDone: (b: Badge) => void; onClose: () => void }) {
  const { t } = useTranslation()
  const [words, setWords] = useState(badge.description)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const id = useId()
  const save = async (description: string | null) => {
    setBusy(true)
    setError('')
    try {
      onDone((await api.patch<{ badge: Badge }>(`${badgeBase(serverId)}/${badge.id}`, { description })).badge)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t save.'))
      setBusy(false)
    }
  }
  return (
    <Modal title={t('{{badge}}’s description', { badge: badge.name })} onClose={onClose} width={520}>
      <div className="mb-1.5 flex items-baseline justify-between">
        <label htmlFor={id} className={labelClass}>{t('Description')}</label>
        <span className="text-xs text-muted">{t('{{used, number}} of {{max, number}}', { used: words.length, max: BADGE_DESCRIPTION_MAX })}</span>
      </div>
      <Textarea id={id} rows={3} value={words} maxLength={BADGE_DESCRIPTION_MAX} onChange={(e) => setWords(e.target.value.replace(/\n/g, ' '))} />
      <p className="mt-1.5 text-[13px] text-muted">{t('What people see when they point at it or tap it. Its name and picture stay.')}</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        {badge.customDescription && <button type="button" disabled={busy} onClick={() => void save(null)} className="h-11 px-1 text-sm font-semibold text-accent-ink hover:underline">{t('Use its own words again')}</button>}
        <span className="flex-1" />
        <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
        <button type="button" disabled={busy || !words.trim()} onClick={() => void save(words.trim())} className={primaryButton}>{t('Save')}</button>
      </div>
    </Modal>
  )
}
