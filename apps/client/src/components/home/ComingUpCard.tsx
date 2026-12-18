import { useEffect, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate } from 'react-router-dom'
import type { HomeEvent } from '@slandr/shared'
import { inBackground } from '../../lib/api'
import { clockTime, unitWords, weekdayLong } from '../../lib/clock'
import { useComingUpStore } from '../../stores/homeStore'
import { useServerStore } from '../../stores/serverStore'
import { useVoiceStore } from '../../stores/voiceStore'
import { ServerTile } from '../layout/ServerSwitcher'
import { LiveTag } from '../voice/StageView'
import { Card, rowAction, splitLink, splitRow } from './Card'
import { useShowAll } from './arrival'

export const COMING_ROWS = 4
const MINUTE = 60_000

const dayOffset = (d: Date, now = new Date()) => Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000)
const minutesTo = (iso: string) => Math.max(1, Math.ceil((new Date(iso).getTime() - Date.now()) / MINUTE))
const soon = (e: HomeEvent) => !e.live && new Date(e.startsAt).getTime() - Date.now() < 60 * MINUTE

/** When it starts, as a row says it: "Starts in 40 minutes" within the hour, "Today, 8:30 PM", "Tomorrow, 10:00 AM", "Thursday, 7:00 PM". */
export function startsLine(e: HomeEvent) {
  if (soon(e)) return i18n.t('Starts in {{length}}', { length: unitWords(minutesTo(e.startsAt), 'minute') })
  const d = new Date(e.startsAt), days = dayOffset(d)
  const time = clockTime(d)
  return days === 0 ? i18n.t('Today, {{time}}', { time }) : days === 1 ? i18n.t('Tomorrow, {{time}}', { time }) : i18n.t('{{day}}, {{time}}', { day: weekdayLong(d), time })
}

/** The soonest, for the headline: "Saturday work party is tomorrow at 10:00 AM", "Bandsaw tune-up starts in 40 minutes". */
export function useComingNews(): string | null {
  const { t } = useTranslation()
  const events = useComingUpStore((s) => s.events)
  const next = events?.find((e) => !e.live)
  if (!next) return events?.some((e) => e.live) ? t('{{event}} is on now', { event: events.find((e) => e.live)!.name }) : null
  if (soon(next)) return t('{{event}} starts in {{length}}', { event: next.name, length: unitWords(minutesTo(next.startsAt), 'minute') })
  const d = new Date(next.startsAt), days = dayOffset(d)
  const time = clockTime(d)
  return days === 0 ? t('{{event}} is today at {{time}}', { event: next.name, time })
    : days === 1 ? t('{{event}} is tomorrow at {{time}}', { event: next.name, time })
      : t('{{event}} is on {{day}} at {{time}}', { event: next.name, day: weekdayLong(d), time })
}

function EventRow({ e }: { e: HomeEvent }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const server = useServerStore((s) => s.servers.find((x) => x.id === e.serverId))
  const interest = useComingUpStore((s) => s.interest)
  const listening = useVoiceStore((s) => (e.channel ? s.participants[e.channel.id]?.length ?? 0 : 0))
  const here = useVoiceStore((s) => !!e.channel && s.connection?.channelId === e.channel.id)
  // A live event held on a stage opens the stage; any other opens the server's Events with it open
  const onStage = e.live && e.kind === 'stage' && !!e.channel
  const to = onStage ? `/channels/${e.serverId}/${e.channel!.id}` : `/servers/${e.serverId}/events?event=${e.id}`
  const when = e.live ? (onStage ? t('on a stage now · {{count}} listening', { count: listening }) : t('Happening now')) : startsLine(e)
  const sub = [server?.name, when, onStage ? '' : t('{{count}} interested', { count: e.interested })].filter(Boolean).join(' · ')
  return (
    <div className={splitRow}>
      <Link to={to} className={splitLink}>
        {server ? <ServerTile server={server} current={false} size={40} /> : <span className="h-10 w-10 shrink-0 rounded-[var(--corner-avatar,32%)] bg-track" aria-hidden="true" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-semibold">{e.name}</span>
          <span className="block truncate text-[13px] text-muted">{sub}</span>
        </span>
      </Link>
      {e.live && <span className="max-[419px]:hidden"><LiveTag /></span>}
      {onStage
        ? here
          ? <Link to={to} className={rowAction('on')}>{t('You’re here')}</Link>
          : <button onClick={() => { navigate(to); void useVoiceStore.getState().join(e.serverId, e.channel!.id, { listenOnly: true }) }} aria-label={t('Listen to {{name}}', { name: e.name })} className={rowAction('primary')}>{t('Listen')}</button>
        : <button onClick={() => void interest(e, !e.mine)} aria-pressed={e.mine} aria-label={t('Interested in {{name}}', { name: e.name })} className={rowAction(e.mine ? 'on' : 'plain')}>{t('Interested')}</button>}
    </div>
  )
}

/** Whether Coming up has something to show (its `useShowing`): an event; asked for once while it's wanted, then kept live by events:changed. */
export function useComingShowing(wanted: boolean) {
  const events = useComingUpStore((s) => s.events)
  const load = useComingUpStore((s) => s.load)
  useEffect(() => { if (wanted) inBackground(load()) }, [wanted, load])
  return !!events?.length
}

/**
 * Coming up (0.9.14, board 16.4): the events in your servers in the next seven days, in channels you can see; a
 * live one first, then the soonest. Interested on each row (the one answer an event takes); a row opens that
 * server's Events with the event open. Four rows, then the rest in place; no foot link (no page has them all).
 */
export function ComingUpCard() {
  const { t } = useTranslation()
  // Asked for by its useShowing; "Starts in 40 minutes" moves on by itself
  const events = useComingUpStore((s) => s.events)
  const [all, setAll] = useShowAll('coming')
  const [, tick] = useState(0)
  useEffect(() => { const timer = setInterval(() => tick((n) => n + 1), MINUTE); return () => clearInterval(timer) }, [])
  if (!events?.length) return null
  const live = events.filter((e) => e.live).length
  const today = events.filter((e) => !e.live && dayOffset(new Date(e.startsAt)) === 0).length
  const later = events.length - live - today
  const shown = all ? events : events.slice(0, COMING_ROWS)
  return (
    <Card id="coming" title={t('Coming up')} count={[live ? t('{{count}} live', { count: live }) : '', today ? t('{{count}} today', { count: today }) : '', later ? t('{{count}} this week', { count: later }) : ''].filter(Boolean).join(' · ')}
      more={events.length > COMING_ROWS ? { onClick: () => setAll(!all), expanded: all, label: all ? t('Show fewer') : t('Show {{count}} more', { count: events.length - COMING_ROWS }) } : null}>
      <ul>{shown.map((e) => <li key={e.id}><EventRow e={e} /></li>)}</ul>
    </Card>
  )
}
