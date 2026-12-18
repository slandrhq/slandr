import { useCallback, useEffect, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { BoneForm, Bones } from '../../components/ui/Bones'
import { Link, useSearchParams } from 'react-router-dom'
import { FILTERS_MAX, Permissions, hasPermission, reasonInSentence, type FilterView, type LockValues, type ReadyList, type SafetySettings } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import { timeAgo } from '../../lib/time'
import type { Channel, Role, ServerAccess } from '../../lib/types'
import { useSafetyStore } from '../../stores/safetyStore'
import { useServerStore } from '../../stores/serverStore'
import { Switch } from '../../components/ui/Switch'
import { LockIcon } from '../../components/ui/LockedNote'
import { Modal } from '../../components/ui/Modal'
import { EmptyState } from '../../components/ui/EmptyState'
import { DoesTag, card, inUnits, smallButton, smallPrimary, spanText } from './safety/parts'
import { FilterEditor, InstanceFilterView } from './safety/FilterEditor'
import { LinksPage } from './safety/LinksPage'
import { LimitsPage } from './safety/LimitsPage'
import { PageHeader } from '../../components/layout/SettingsPage'
import { clockTime, labelList } from '../../lib/clock'

const NO_CHANNELS: Channel[] = []
const until = clockTime

/**
 * Safety (4.8; 0.9.12): lockdown (for anyone who can remove people), and
 * with Manage server the filters, the link rules, the numbers the spam
 * limits and a raid are judged by, and the new-member wait. Each has a
 * page of its own under this one (?filter=, ?page=).
 */
export function ServerSafetyPage({ serverId, serverName, access }: { serverId: string; serverName: string; access: ServerAccess }) {
  const { t } = useTranslation('admin')
  /**
   * The spam limits' line (0.9.20): one sentence, whole, per case. The repeat's window reads "a minute" at 60 seconds, and
   * the timeout's length reads before the noun ("a 10-minute timeout"): its own phrase per unit, with or without a report.
   */
  const spamLine = (s: SafetySettings['spam']) => {
    const [count, unit] = inUnits(s.timeoutMinutes)
    const timeout = s.report
      ? (unit === 'day' ? t('a {{count}}-day timeout and a report', { count }) : unit === 'hour' ? t('a {{count}}-hour timeout and a report', { count }) : t('a {{count}}-minute timeout and a report', { count }))
      : (unit === 'day' ? t('a {{count}}-day timeout', { count }) : unit === 'hour' ? t('a {{count}}-hour timeout', { count }) : t('a {{count}}-minute timeout', { count }))
    const values = { burst: s.burstMax, burstSeconds: s.burstSeconds, repeat: s.repeatMax, repeatSeconds: s.repeatSeconds, mentions: s.mentions, timeout }
    return s.repeatSeconds === 60
      ? t('{{burst}} messages in {{burstSeconds}} seconds, the same message {{repeat}} times in a minute, or {{mentions}} mentions at once: {{timeout}}.', values)
      : t('{{burst}} messages in {{burstSeconds}} seconds, the same message {{repeat}} times in {{repeatSeconds}} seconds, or {{mentions}} mentions at once: {{timeout}}.', values)
  }

  /** The raids' line: what a raid is and what happens (a message per case), then the age gate's sentence if it holds. */
  const raidLine = (r: SafetySettings['raid'], server: string) => {
    const values = { joins: r.joins, seconds: r.seconds, server, length: r.liftMinutes ? spanText(r.liftMinutes) : '' }
    const minute = r.seconds === 60
    const first = !r.autoLockdown
      ? (minute ? t('{{joins}} people joining within a minute: moderators are told. Lockdown stays in your hands.', values) : t('{{joins}} people joining within {{seconds}} seconds: moderators are told. Lockdown stays in your hands.', values))
      : r.liftMinutes
        ? (minute ? t('{{joins}} people joining within a minute: moderators are told, and {{server}} locks down by itself for {{length}}.', values) : t('{{joins}} people joining within {{seconds}} seconds: moderators are told, and {{server}} locks down by itself for {{length}}.', values))
        : (minute ? t('{{joins}} people joining within a minute: moderators are told, and {{server}} locks down by itself.', values) : t('{{joins}} people joining within {{seconds}} seconds: moderators are told, and {{server}} locks down by itself.', values))
    if (r.ageGate === 'never') return first
    const age = spanText(r.ageMinutes)
    const gate = r.ageGate === 'raid' ? t('Accounts newer than {{length}} are turned away after a raid.', { length: age }) : t('Accounts newer than {{length}} are turned away.', { length: age })
    return `${first} ${gate}`
  }

  const manages = access.isOwner || hasPermission(access.permissions, Permissions.MANAGE_SERVER)
  const [settings, setSettings] = useState<SafetySettings | null>(null)
  const [roles, setRoles] = useState<Role[]>([])
  const [lists, setLists] = useState<ReadyList[]>([])
  const [error, setError] = useState('')
  const [picking, setPicking] = useState(false)
  const [params] = useSearchParams()
  const setLockdown = useSafetyStore((s) => s.setLockdown)
  const channels = useServerStore((s) => s.channels[serverId] ?? NO_CHANNELS)
  const loadChannels = useServerStore((s) => s.loadChannels)
  const instance = window.location.hostname
  const here = `/servers/${serverId}/settings/safety`
  const filterId = params.get('filter'), page = params.get('page'), from = params.get('from')

  const load = useCallback(() => {
    api.get<SafetySettings>(`/api/servers/${serverId}/safety`).then(setSettings).catch(() => setError(t('Couldn’t load the safety settings.')))
  }, [serverId, t])
  // Again each time a page under this one is left: it may have changed something.
  useEffect(load, [load, filterId, page])
  useEffect(() => {
    if (!manages) return
    api.get<{ roles: Role[] }>(`/api/servers/${serverId}/roles`).then((r) => setRoles(r.roles)).catch(() => undefined)
    api.get<{ lists: ReadyList[] }>(`/api/servers/${serverId}/filters/lists`).then((r) => setLists(r.lists)).catch(() => undefined)
    if (!channels.length) void loadChannels(serverId).catch(() => undefined)
  }, [manages, serverId]) // eslint-disable-line react-hooks/exhaustive-deps

  const save = async (changes: Record<string, unknown>) => {
    const next = await api.patch<SafetySettings>(`/api/servers/${serverId}/safety`, changes)
    setSettings(next)
    setLockdown(serverId, { at: next.lockedDownAt, by: next.lockedDownBy, until: next.lockedDownUntil, raid: next.raidAlert })
  }
  const quick = (changes: Record<string, unknown>) => { setError(''); save(changes).catch((err) => setError(err instanceof ApiError ? err.message : t('Couldn’t save.'))) }

  // The header is known before the answer is (the pages under this one have their own): drawn at once, it does not move when the cards come (0.9.13)
  if (!settings) return error ? <p className="text-sm text-muted">{error}</p> : (
    <>
      {!page && !filterId && <PageHeader title={t('Safety')} sub={t('Filters, link rules and protection from spam and raids in {{server}}.', { server: serverName })} />}
      <Bones label={t('Loading safety settings')}><BoneForm /></Bones>
    </>
  )

  // The pages under this one.
  if (manages && page === 'links') return <LinksPage serverName={serverName} instance={instance} settings={settings} roles={roles} channels={channels} back={here} save={save} />
  if (manages && page === 'limits') return <LimitsPage serverName={serverName} instance={instance} settings={settings} roles={roles} back={here} save={save} keptRaid={!!(access.locks?.safety?.value as LockValues['safety'] | undefined)?.raid} />
  if (filterId) {
    const found = settings.filters.find((f) => f.id === filterId)
    if (found?.instance) return <InstanceFilterView filter={found} instance={instance} where={serverName} back={here} />
    if (manages && (found || filterId === 'new')) {
      return <FilterEditor key={filterId + (from ?? '')} mode="server" serverId={serverId} where={serverName} filter={found ?? null} list={lists.find((l) => l.id === from) ?? null} roles={roles} channels={channels} back={here} />
    }
  }

  const locked = !!settings.lockedDownAt
  const paused = access.locks?.posting
  // Safety settings kept on by an instance Admin (0.9.21): a lock beside each held part; stricter stays open
  const keptLock = access.locks?.safety
  const kept = keptLock?.value as LockValues['safety'] | undefined
  const tag = (words: string) => <span className="inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-pill bg-sidebar px-2 text-xs font-medium text-ink-soft" title={t('Locked by an instance Admin')}><LockIcon size={11} />{words}</span>
  const own = settings.filters.filter((f) => !f.instance)
  const full = own.length >= FILTERS_MAX
  const l = settings.links, s = settings.spam, r = settings.raid
  // Whole sentences, side by side
  const oneChannel = l.noLinkChannelIds.length === 1 ? channels.find((c) => c.id === l.noLinkChannelIds[0])?.name : undefined
  const linkParts = [
    l.invites && t('Invites to other servers aren’t posted.'),
    l.scam && settings.scamList && t('Known scam sites are refused.'),
    l.sites === 'only' && t('Only {{count}} named sites can be linked to.', { count: l.siteList.length, defaultValue_one: 'Only one named site can be linked to.' }),
    l.sites === 'except' && t('{{count}} sites can’t be linked to.', { count: l.siteList.length, defaultValue_one: 'One site can’t be linked to.' }),
    l.noLinkChannelIds.length > 0 && (oneChannel !== undefined
      ? t('{{channel}} takes no links.', { channel: `#${oneChannel}` })
      : t('{{count}} channels take no links.', { count: l.noLinkChannelIds.length, defaultValue_one: 'One channel takes no links.' })),
  ].filter(Boolean)
  // What holds (0.9.21): where an instance Admin's minimum asks for more than this server's own, the line says the
  // minimum, and a second sentence what the server's own (still what Change sets) is
  const wait = settings.atLeast?.newMemberWaitMinutes ?? settings.newMemberWaitMinutes
  const waitLine = wait
    ? (settings.newMemberNeedsEmail
      ? t('People who just joined read and listen for {{length}} before posting and talking, and confirm their email first.', { length: spanText(wait) })
      : t('People who just joined read and listen for {{length}} before posting and talking.', { length: spanText(wait) }))
    : settings.newMemberNeedsEmail ? t('People who just joined confirm their email before posting and talking.') : t('People who just joined can post and talk at once.')
  const ownWait = settings.atLeast && settings.atLeast.newMemberWaitMinutes > settings.newMemberWaitMinutes
    ? (settings.newMemberWaitMinutes
      ? t('{{server}}’s own setting is {{length}}; an instance Admin asks for at least this.', { server: serverName, length: spanText(settings.newMemberWaitMinutes) })
      : t('{{server}}’s own setting is no wait; an instance Admin asks for at least this.', { server: serverName }))
    : null
  const newMembers = ownWait ? `${waitLine} ${ownWait}` : waitLine
  const raidHolds = settings.atLeast?.autoLockdown && !r.autoLockdown
  const raids = raidHolds
    ? `${raidLine({ ...r, autoLockdown: true }, serverName)} ${t('{{server}}’s own setting leaves lockdown in its moderators’ hands; an instance Admin asks for this.', { server: serverName })}`
    : raidLine(r, serverName)
  const rest: { name: string; change: string; text: string; to: string; toggle?: boolean; kept?: string | false }[] = [
    { name: t('Links'), change: t('Change links'), text: linkParts.length ? linkParts.join(' ') : t('Any link can be posted, in every channel.'), to: `${here}?page=links`, kept: !!kept?.links && t('No looser') },
    { name: t('Spam limits'), change: t('Change spam limits'), toggle: true, to: `${here}?page=limits`, text: spamLine(s) },
    { name: t('Raids'), change: t('Change raids'), to: `${here}?page=limits`, text: raids, kept: !!kept?.raid && t('Stays on') },
    { name: t('New members'), change: t('Change new members'), to: `${here}?page=limits`, text: newMembers, kept: !!kept?.newMemberWaitMinutes && t('At least {{length}}', { length: spanText(kept.newMemberWaitMinutes) }) },
  ]

  return (
    <div className="flow-2">
      <PageHeader title={t('Safety')} sub={t('Filters, link rules and protection from spam and raids in {{server}}.', { server: serverName })} />
      {error && <p role="alert" className="mb-4 text-sm text-danger">{error}</p>}
      {/* Posting paused by an instance Admin (0.9.21): said here, by the lockdown, as Server settings says each lock */}
      {keptLock && (
        <p role="note" className="mb-4 flex items-start gap-2.5 rounded-14 border border-accent/25 bg-accent-soft px-5 py-3.5 text-sm leading-normal">
          <span className="mt-0.5 shrink-0 text-accent"><LockIcon size={16} /></span>
          <span>{reasonInSentence(keptLock.reason)
            ? <Trans t={t}><strong>Kept on by an instance Admin:</strong> {{ reason: reasonInSentence(keptLock.reason) }}. Anything here can be made stricter; nothing marked with a lock can be loosened.</Trans>
            : <Trans t={t}><strong>Kept on by an instance Admin.</strong> Anything here can be made stricter; nothing marked with a lock can be loosened.</Trans>}</span>
        </p>
      )}
      {paused && (
        <p role="note" className="mb-4 flex items-start gap-2.5 rounded-14 border border-danger-line bg-danger-soft px-5 py-3.5 text-sm leading-normal text-danger-ink">
          <span className="mt-0.5 shrink-0"><LockIcon size={16} /></span>
          <span>{reasonInSentence(paused.reason)
            ? t('Posting is paused in {{server}} by an instance Admin: {{reason}}. Nobody here posts, reacts or makes anything until it’s unpaused, you included.', { server: serverName, reason: reasonInSentence(paused.reason) })
            : t('Posting is paused in {{server}} by an instance Admin. Nobody here posts, reacts or makes anything until it’s unpaused, you included.', { server: serverName })}</span>
        </p>
      )}

      <section className={`mb-4 flex items-center gap-4 rounded-14 border px-5 py-4 ${locked ? 'border-danger-line bg-danger-soft' : 'border-line bg-surface'}`}>
        <div className="min-w-0 flex-1">
          <h2 id="lockdown-heading" className="text-[19px] font-semibold">{t('Lockdown')}</h2>
          <p className="mt-0.5 text-[13px] leading-normal text-muted">
            {locked
              ? `${settings.lockedDownBy ? t('On since {{when}}, by {{name}}.', { when: timeAgo(settings.lockedDownAt!), name: settings.lockedDownBy }) : t('On since {{when}}, by itself.', { when: timeAgo(settings.lockedDownAt!) })} ${settings.lockedDownUntil ? t('Invites and new joins are paused until {{time}}.', { time: until(settings.lockedDownUntil) }) : t('Invites and new joins are paused.')}`
              : r.autoLockdown ? `${t('During a raid: pause every invite and new join at once. Moderators see a banner until it’s lifted.')} ${t('It also turns on by itself when a raid is spotted.')}` : t('During a raid: pause every invite and new join at once. Moderators see a banner until it’s lifted.')}
          </p>
        </div>
        <Switch labelledBy="lockdown-heading" on={locked} onChange={(on) => quick({ lockdown: on })} />
      </section>

      {manages ? (
        <>
          <section className={`${card} mb-4 px-5 pb-2 pt-5 md:px-6`} aria-labelledby="filters-heading">
            <div className="mb-2.5 flex flex-wrap items-center gap-3">
              <div className="min-w-full flex-1 md:min-w-0">
                <h2 id="filters-heading" className="text-[19px] font-semibold">{t('Filters')}</h2>
                <p className="text-[13px] text-muted">{settings.filters.some((f) => f.instance)
                  ? (own.length ? t('{{made}} of {{max}} · each has its own words, its own answer, its own channels · {{instance}}’s apply in every server', { made: own.length, max: FILTERS_MAX, instance }) : t('None of its own yet · {{instance}}’s apply in every server', { instance }))
                  : (own.length ? t('{{made}} of {{max}} · each has its own words, its own answer, its own channels', { made: own.length, max: FILTERS_MAX }) : t('None of its own yet'))}</p>
              </div>
              {lists.length > 0 && <button type="button" disabled={full} onClick={() => setPicking(true)} className={smallButton}>{t('From a ready-made list')}</button>}
              <Link to={`${here}?filter=new`} aria-disabled={full} className={`${smallPrimary} ${full ? 'pointer-events-none opacity-50' : ''}`}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{t('New filter')}
              </Link>
            </div>
            <ul>
              {settings.filters.map((f) => <FilterRow key={f.id} f={f} instance={instance} to={`${here}?filter=${f.id}`} channels={channels} roles={roles}
                kept={kept?.filters.includes(f.id) ? tag(f.preset ? t('Kept on') : t('Words can be added')) : null} />)}
            </ul>
            {!own.length && (
              <EmptyState compact className="mb-3 mt-2" title={t('No filters yet')}>{t('A filter is a set of words with one answer: refuse the message, hold it for a moderator, or let it through and report it.')}</EmptyState>
            )}
          </section>

          <section className={`${card} px-5 py-1 md:px-6`} aria-label={t('Links, spam, raids and new members')}>
            {rest.map((x, i) => (
              <div key={x.name} className={`flex min-h-[68px] flex-wrap items-center gap-x-4 gap-y-2 py-3 ${i ? 'border-t border-line' : ''}`}>
                <div className="min-w-[200px] flex-1">
                  <div className="flex flex-wrap items-center gap-2"><div id={`rest-${i}`} className="text-[15px] font-semibold">{x.name}</div>{x.kept && tag(x.kept)}</div>
                  <p className="text-[13px] leading-normal text-muted">{x.toggle && !settings.spamLimits ? t('Off.') : x.text}</p>
                </div>
                {x.toggle && <Switch labelledBy={`rest-${i}`} on={settings.spamLimits} onChange={(on) => quick({ spamLimits: on })} />}
                <Link to={x.to} aria-label={x.change} className={smallButton}>{t('Change')}</Link>
              </div>
            ))}
          </section>
          <p className="mt-3 text-[13px] text-muted">{t('Slow mode, and marking a channel 18 and over, are set for each channel in its settings.')}</p>
        </>
      ) : (
        <p className="text-sm text-muted">{t('Filters, link rules, the spam limits and the new-member wait need Manage server.')}</p>
      )}

      {picking && (
        <Modal title={t('Start from a ready-made list')} onClose={() => setPicking(false)} width={560}>
          <p className="text-[15px] leading-normal text-muted">{t('Each came with this release of Slandr, as a file beside the app. You get a copy as a filter of {{server}}, to change as you like.', { server: serverName })}</p>
          <ul className="mt-4">
            {lists.map((li) => (
              <li key={li.id} className="flex min-h-[64px] flex-wrap items-center gap-x-4 gap-y-2 border-t border-line py-3">
                <div className="min-w-[200px] flex-1">
                  <div className="text-[15px] font-semibold">{li.name}{li.inUse && <span className="ml-2 text-xs font-semibold text-muted">{t('In use here')}</span>}</div>
                  <p className="text-[13px] leading-normal text-muted">{t('{{count, number}} words · {{licence}}', { count: li.count, licence: li.licence, defaultValue_one: '{{count, number}} word · {{licence}}' })}</p>
                  <p className="break-words text-[13px] leading-normal text-muted">{li.source}</p>
                </div>
                <Link to={`${here}?filter=new&from=${li.id}`} onClick={() => setPicking(false)} className={smallButton}>{t('Use it')}</Link>
              </li>
            ))}
          </ul>
        </Modal>
      )}
    </div>
  )
}

function FilterRow({ f, instance, to, channels, roles, kept }: { f: FilterView; instance: string; to: string; channels: Channel[]; roles: Role[]; kept: React.ReactNode }) {
  const { t } = useTranslation('admin')
  const name = (id: string) => channels.find((c) => c.id === id)?.name
  // One channel by its name; a channel this page doesn't know (not loaded yet) is "one channel", by the count's own form
  const one = f.channelIds.length === 1 ? name(f.channelIds[0]) : undefined
  const where = f.instance ? t('Every server') : f.scope === 'all' ? t('Every channel')
    : f.scope === 'only' ? (one !== undefined ? t('{{channel}} only', { channel: `#${one}` }) : t('{{count}} channels only', { count: f.channelIds.length, defaultValue_one: 'One channel only' }))
    : one !== undefined ? t('All but {{channel}}', { channel: `#${one}` }) : t('All but {{count}} channels', { count: f.channelIds.length, defaultValue_one: 'All but one channel' })
  const skipped = f.exemptRoleIds.map((id) => roles.find((r) => r.id === id)?.name).filter(Boolean)
  const who = !skipped.length ? t('Nobody is skipped') : skipped.length === 1 ? t('{{role}} is skipped', { role: skipped[0] }) : t('{{count}} roles are skipped', { count: skipped.length })
  // The filter's own words, as written (a list of them, then how many more)
  const words = f.instance ? t('{{count, number}} words, kept by {{instance}}', { count: f.wordCount, instance, defaultValue_one: '{{count, number}} word, kept by {{instance}}' })
    : f.words.length ? (f.words.length > 4 ? t('{{words}} and {{count}} more', { words: labelList(f.words.slice(0, 4)), count: f.words.length - 4 }) : labelList(f.words)) : t('No words yet: it catches nothing')
  return (
    <li className="border-t border-line">
      <Link to={to} aria-label={f.instance ? t('{{filter}}, a filter of {{instance}}', { filter: f.name, instance }) : t('Edit {{filter}}', { filter: f.name })} className="-mx-2 flex min-h-[60px] flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl px-2 py-2.5 text-ink no-underline hover:bg-hover">
        <span className="min-w-[200px] flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate text-[15px] font-semibold">{f.name}</span>
            {f.instance && <span className="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-pill border border-edge px-2 text-xs font-medium text-ink-soft"><LockIcon size={11} />{t('{{instance}}’s', { instance })}</span>}
            {kept}
          </span>
          <span className="block truncate text-[13px] text-muted">{words}</span>
        </span>
        <span className="w-[200px] shrink-0"><DoesTag f={f} /></span>
        <span className="w-[170px] shrink-0 text-[13px] leading-snug text-ink-soft">{where}<br />{who}</span>
        <svg className="shrink-0 text-muted" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
      </Link>
    </li>
  )
}
