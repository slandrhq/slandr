import { useCallback, useEffect, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { ChoiceDot, choiceGroup, choiceOption, radioKeys } from '../components/ui/Choice'
import { BoneCards, Bones } from '../components/ui/Bones'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { EVENT_DESCRIPTION_MAX, EVENT_NAME_MAX, EVENT_PLACE_MAX, type ServerEvent } from '@slandr/shared'
import { api, ApiError } from '../lib/api'
import { useTitle } from '../lib/title'
import { useEventStore } from '../stores/eventStore'
import { useAdminView, useServerStore } from '../stores/serverStore'
import { AppShell } from '../components/layout/AppShell'
import { ChannelSidebar } from '../components/layout/ChannelSidebar'
import { PhoneBar } from '../components/layout/PhoneBar'
import { Drawer } from '../components/ui/Sheet'
import { useDrawerSwipe } from '../components/ui/useDrawerSwipe'
import { Avatar } from '../components/ui/Avatar'
import { EmptyState } from '../components/ui/EmptyState'
import { Modal, dangerButton, inputClass, labelClass, primaryButton, secondaryButton } from '../components/ui/Modal'
import { Select } from '../components/ui/Select'
import { Textarea } from '../components/ui/Textarea'
import { LiveTag, StageIcon } from '../components/voice/StageView'
import { SpeakerIcon } from '../components/voice/icons'
import { CallBanner } from '../components/voice/CallBanner'
import { useServerData } from './Channel'
import NotFoundPage from './NotFound'
import { clockTime, shape, weekdayLong } from '../lib/clock'

/**
 * /servers/:serverId/events (0.9.11): what's coming up in a server. Events
 * are one-off, in a stage, a voice channel or a place; Interested tells
 * you when one starts; Duplicate makes the next one.
 */
const ICON = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
export const CalendarIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" {...ICON} aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg>
)
const PlaceIcon = () => <svg width="16" height="16" viewBox="0 0 24 24" {...ICON} aria-hidden="true"><path d="M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.5" /></svg>

const day = weekdayLong
const time = clockTime
const fullDate = shape({ weekday: 'long', month: 'long', day: 'numeric' })
const monthShort = shape({ month: 'short' })
const when = (e: ServerEvent) => (e.live ? i18n.t('Started {{time}}', { time: time(e.startsAt) }) : `${day(e.startsAt)} · ${time(e.startsAt)}`)

function DateBlock({ iso }: { iso: string }) {
  // The month in the app's language: drawn again when it changes
  useTranslation()
  const d = new Date(iso)
  return (
    <div aria-hidden="true" className="w-14 shrink-0 rounded-12 bg-accent-soft py-2 text-center text-xs font-bold uppercase tracking-[.06em] text-accent-ink">
      {monthShort(d)}
      <b className="block font-display text-[26px] font-semibold leading-tight tracking-normal">{d.getDate()}</b>
    </div>
  )
}
const Where = ({ e }: { e: ServerEvent }) => (
  <span className="flex min-w-0 items-center gap-2 text-sm text-ink-soft">
    <span className="flex shrink-0 text-muted">{e.kind === 'stage' ? <StageIcon /> : e.kind === 'voice' ? <SpeakerIcon /> : <PlaceIcon />}</span>
    <span className="truncate">{e.channel?.name ?? e.place}</span>
  </span>
)

export default function ServerEvents() {
  const { t } = useTranslation()
  const { serverId = '' } = useParams()
  const { channels, missing } = useServerData(serverId)
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name) ?? ''
  useTitle(t('Events'), serverName)
  const events = useEventStore((s) => s.events[serverId])
  const canCreate = useEventStore((s) => !!s.canCreate[serverId])
  // Interested is a member's: an instance Admin looking in isn't coming, and isn't told when it starts
  const lookingIn = !!useAdminView(serverId)
  const load = useEventStore((s) => s.load)
  const [failed, setFailed] = useState(false)
  // ?event=<id> (0.9.14: a row of Home's Coming up) opens with that event open
  const [params, setParams] = useSearchParams()
  const [open, setOpen] = useState<string | null>(() => params.get('event'))
  useEffect(() => { if (params.get('event')) setParams({}, { replace: true }) }, [params, setParams])
  const [editing, setEditing] = useState<{ event: ServerEvent | null; copy?: boolean } | null>(null)
  const [channelsOpen, setChannelsOpen] = useState(false)
  const swipe = useDrawerSwipe(channelsOpen, setChannelsOpen)
  const navigate = useNavigate()
  useEffect(() => { if (serverId) load(serverId).then(() => setFailed(false)).catch(() => setFailed(true)) }, [serverId, load])
  const interest = useCallback(async (e: ServerEvent) => {
    await api.put(`/api/servers/${serverId}/events/${e.id}/interest`, { interested: !e.mine }).catch(() => {})
    await load(serverId).catch(() => {})
  }, [serverId, load])

  if (missing) return <NotFoundPage />
  const shown = events?.find((e) => e.id === open) ?? null
  return (
    <AppShell serverId={serverId} bare drawerSwipe>
      <ChannelSidebar serverId={serverId} />
      {swipe.shown && <Drawer label={t('Channels in {{server}}', { server: serverName })} onClose={() => setChannelsOpen(false)} pull={swipe.pull}><ChannelSidebar serverId={serverId} drawer /></Drawer>}
      <main className="flex min-w-0 flex-1 flex-col">
        <PhoneBar serverName={serverName} label={t('Channels in {{server}}', { server: serverName })} icon={<CalendarIcon size={13} />} sub={t('Events')} onOpenChannels={() => setChannelsOpen(true)} />
        <CallBanner />
        <div className="chat-head hidden h-[88px] shrink-0 items-center gap-4 border-b border-line px-6 md:flex md:pl-12">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2.5"><span className="flex text-muted"><CalendarIcon size={24} /></span><h1 className="truncate font-display text-[34px] font-semibold tracking-tight">{t('Events')}</h1></div>
            <p className="mt-0.5 truncate text-sm text-muted">{t('What’s coming up in {{server}}. Times are in your own time zone.', { server: serverName || t('this server') })}</p>
          </div>
          {canCreate && <button onClick={() => setEditing({ event: null })} className={`${primaryButton} h-10 gap-2 text-sm`}><svg width="16" height="16" viewBox="0 0 24 24" {...ICON} aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{t('New event')}</button>}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10 pt-5 md:px-9">
          <div className="mx-auto flex max-w-[860px] flex-col gap-3">
            {canCreate && !!events?.length && <button onClick={() => setEditing({ event: null })} className={`${primaryButton} self-start md:hidden`}>{t('New event')}</button>}
            {failed && <p role="alert" className="text-sm text-danger">{t('The events didn’t load.')}</p>}
            {!events && !failed && channels && <Bones label={t('Loading events')}><div className="flex flex-col gap-3"><BoneCards card="h-[112px] rounded-14 border border-line bg-surface px-[18px] py-4" /></div></Bones>}
            {events?.length === 0 && (
              <EmptyState size="page" className="mt-6 md:mt-10" title={t('Nothing coming up')}
                // On a computer the bar above already has New event; a phone's has no room for it
                action={canCreate && <button onClick={() => setEditing({ event: null })} className={`${primaryButton} md:hidden`}>{t('New event')}</button>}>
                {t('An event has a time, a place (a stage, a voice channel, or somewhere else), and people who asked to be told when it starts.')}
              </EmptyState>
            )}
            {events?.map((e) => (
              <article key={e.id} aria-label={e.name} className={`flex flex-wrap gap-4 rounded-14 border bg-surface px-[18px] py-4 ${e.live ? 'border-danger' : 'border-line'}`}>
                <DateBlock iso={e.startsAt} />
                <div className="min-w-0 flex-1 basis-60">
                  <div className="flex flex-wrap items-center gap-2">{e.live && <LiveTag />}<span className="text-[13px] text-muted">{when(e)}</span></div>
                  <button onClick={() => setOpen(e.id)} className="mt-0.5 block text-left text-lg font-semibold hover:underline"><span data-own="">{e.name}</span></button>
                  <div className="mt-1"><Where e={e} /></div>
                  {e.description && <p className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-muted">{e.description}</p>}
                </div>
                <div className="flex shrink-0 flex-row items-center gap-3 sm:flex-col sm:items-end sm:justify-between">
                  <span className="text-[13px] text-muted">{t('{{count}} interested', { count: e.interested })}</span>
                  {e.live && e.channel
                    ? <Link to={`/channels/${serverId}/${e.channel.id}`} className={`${primaryButton} h-10 text-sm no-underline`}>{e.kind === 'stage' ? t('Go to the stage') : t('Open the channel')}</Link>
                    : !lookingIn && <button aria-pressed={e.mine} onClick={() => void interest(e)} className={`${e.mine ? secondaryButton : primaryButton} h-10 gap-1.5 text-sm`}>{e.mine && <svg width="16" height="16" viewBox="0 0 24 24" {...ICON} aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>}{t('Interested')}</button>}
                </div>
              </article>
            ))}
            {!!events?.length && <p className="mt-1 text-[13px] text-muted">{lookingIn ? '' : `${t('Marking an event Interested tells you when it starts.')} `}{t('Past events drop off the list a day after they end.')}</p>}
          </div>
        </div>
      </main>
      {shown && <EventDialog serverId={serverId} event={shown} onClose={() => setOpen(null)} onInterest={lookingIn ? null : () => void interest(shown)}
        onEdit={() => { setOpen(null); setEditing({ event: shown }) }} onDuplicate={() => { setOpen(null); setEditing({ event: shown, copy: true }) }}
        onOpenChannel={(id) => navigate(`/channels/${serverId}/${id}`)} />}
      {editing && <EventForm serverId={serverId} event={editing.event} copy={editing.copy} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void load(serverId).catch(() => {}) }} />}
    </AppShell>
  )
}

function EventDialog({ serverId, event, onClose, onInterest, onEdit, onDuplicate, onOpenChannel }: {
  serverId: string; event: ServerEvent; onClose: () => void; onInterest: (() => void) | null; onEdit: () => void; onDuplicate: () => void; onOpenChannel: (id: string) => void
}) {
  const { t } = useTranslation()
  const [full, setFull] = useState<ServerEvent>(event)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const load = useEventStore((s) => s.load)
  useEffect(() => { api.get<{ event: ServerEvent }>(`/api/servers/${serverId}/events/${event.id}`).then((r) => setFull(r.event)).catch(() => {}) }, [serverId, event.id, event.interested, event.mine])
  const cancel = async () => {
    try { await api.delete(`/api/servers/${serverId}/events/${event.id}`); await load(serverId).catch(() => {}); onClose() }
    catch (err) { setError(err instanceof ApiError ? err.message : t('Could not cancel it.')) }
  }
  const e = { ...full, mine: event.mine, interested: event.interested, live: event.live }
  return (
    <Modal title={e.name} onClose={onClose} width={600}>
      <div className="-mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">{e.live && <LiveTag />}{e.endsAt
        ? t('{{date}} · {{start}} to {{end}}, your time', { date: fullDate(e.startsAt), start: time(e.startsAt), end: time(e.endsAt) })
        : t('{{date}} · {{start}}, your time', { date: fullDate(e.startsAt), start: time(e.startsAt) })}</div>
      {e.description && <p className="mt-3 whitespace-pre-line text-[15px] leading-relaxed text-ink-soft">{e.description}</p>}
      <div className="mt-4 flex min-h-[60px] items-center gap-4 border-t border-line py-2">
        <span className="min-w-0 flex-1"><Where e={e} /><span className="block text-[13px] text-muted">{e.kind === 'stage' ? t('A stage in this server') : e.kind === 'voice' ? t('A voice channel in this server') : t('Somewhere outside Slandr')}</span></span>
        {e.channel && <button onClick={() => onOpenChannel(e.channel!.id)} className={`${secondaryButton} h-10 text-sm`}>{t('Open the channel')}</button>}
      </div>
      <div className="flex min-h-[60px] items-center gap-3 border-t border-line py-2">
        <span className="flex pl-2">{(e.people ?? []).slice(0, 4).map((p) => <span key={p.id} className="-ml-2 rounded-avatar border-2 border-surface"><Avatar id={p.id} name={p.name} image={p.image} size={28} /></span>)}</span>
        <span className="min-w-0 flex-1"><span className="block text-[15px] font-semibold">{t('{{count}} interested', { count: e.interested })}</span>{e.createdBy && <span className="block text-[13px] text-muted">{t('Made by {{name}}', { name: e.createdBy.name })}</span>}</span>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      <div className="mt-5 flex flex-wrap items-center gap-2.5">
        {onInterest && <button aria-pressed={e.mine} onClick={onInterest} className={`${e.mine ? secondaryButton : primaryButton} gap-1.5`}>{e.mine && <svg width="16" height="16" viewBox="0 0 24 24" {...ICON} aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>}{t('Interested')}</button>}
        <span className="flex-1" />
        {e.canEdit && (confirming
          ? <><span className="text-[13px] text-muted">{t('Cancel it for everyone?')}</span><button onClick={() => void cancel()} className={dangerButton}>{t('Cancel event')}</button></>
          : <>
            <button onClick={onEdit} className="h-11 rounded-pill px-3 text-[15px] font-semibold text-accent-ink hover:bg-hover">{t('Edit')}</button>
            <button onClick={onDuplicate} className="h-11 rounded-pill px-3 text-[15px] font-semibold text-accent-ink hover:bg-hover">{t('Duplicate')}</button>
            <button onClick={() => setConfirming(true)} className="h-11 rounded-pill px-3 text-[15px] font-semibold text-danger hover:bg-danger-soft">{t('Cancel event…')}</button>
          </>)}
      </div>
    </Modal>
  )
}

// <input type="datetime-local"> speaks local time without a zone: to and from an ISO instant.
const toLocal = (iso: string) => { const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) }
const fromLocal = (local: string) => new Date(local).toISOString()
const WEEK = 7 * 24 * 3600_000

/** Make an event, change one, or (Duplicate) make the next one from it, a week on. */
function EventForm({ serverId, event, copy, onClose, onDone }: { serverId: string; event: ServerEvent | null; copy?: boolean; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation()
  const channels = useServerStore((s) => s.channels[serverId]) ?? []
  const stages = channels.filter((c) => c.type === 'stage'), voices = channels.filter((c) => c.type === 'voice')
  const shift = (iso: string) => (copy ? new Date(Math.max(new Date(iso).getTime() + WEEK, Date.now() + 3600_000)).toISOString() : iso)
  const soon = () => { const d = new Date(Date.now() + 24 * 3600_000); d.setMinutes(0, 0, 0); return d.toISOString() }
  const [name, setName] = useState(event?.name ?? '')
  const [description, setDescription] = useState(event?.description ?? '')
  const [startsAt, setStartsAt] = useState(toLocal(event ? shift(event.startsAt) : soon()))
  const [endsAt, setEndsAt] = useState(event?.endsAt ? toLocal(shift(event.endsAt)) : '')
  const [kind, setKind] = useState<ServerEvent['kind']>(event?.kind ?? (stages.length ? 'stage' : voices.length ? 'voice' : 'place'))
  const [channelId, setChannelId] = useState(event?.channel?.id ?? '')
  const [place, setPlace] = useState(event?.place ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const list = kind === 'stage' ? stages : voices
  const picked = list.some((c) => c.id === channelId) ? channelId : list[0]?.id ?? ''
  const changing = !!event && !copy

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim() || !startsAt) return
    setBusy(true)
    setError('')
    const body = {
      name: name.trim(), description: description.trim(), startsAt: fromLocal(startsAt), endsAt: endsAt ? fromLocal(endsAt) : null, kind,
      channelId: kind === 'place' ? null : picked || null, place: kind === 'place' ? place.trim() : null,
    }
    try {
      if (changing) await api.patch(`/api/servers/${serverId}/events/${event!.id}`, body)
      else await api.post(`/api/servers/${serverId}/events`, body)
      onDone()
    } catch (err) { setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.')); setBusy(false) }
  }
  // Where: side by side from 768 px (36 px tall, as it was); on a phone the three wrapped onto two rows, so there they
  // are a stack of radio cards (ui/Choice). One that can't be chosen (no stage, no voice channel) takes no pointer.
  const seg = (on: boolean) => `${choiceOption(on)} disabled:pointer-events-none disabled:opacity-50 md:!h-9 md:px-4`
  return (
    <Modal title={changing ? t('Edit the event') : copy ? t('Duplicate the event') : t('New event')} onClose={onClose} width={620}>
      <form onSubmit={submit}>
        {copy && <p className="-mt-2 mb-4 text-[15px] leading-relaxed text-ink-soft">{t('A copy of “{{name}}”, moved a week on. Change what’s different. Events don’t repeat by themselves: Duplicate is how the next one gets made.', { name: event!.name })}</p>}
        <label htmlFor="event-name" className={labelClass}>{t('Name')}</label>
        <input id="event-name" autoFocus className={inputClass} maxLength={EVENT_NAME_MAX} value={name} onChange={(e) => setName(e.target.value)} required />
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div><label htmlFor="event-start" className={labelClass}>{t('Starts')}</label><input id="event-start" type="datetime-local" className={inputClass} value={startsAt} onChange={(e) => setStartsAt(e.target.value)} required /></div>
          <div><label htmlFor="event-end" className={labelClass}><Trans t={t}>Ends <span className="font-normal">(optional)</span></Trans></label><input id="event-end" type="datetime-local" className={inputClass} value={endsAt} min={startsAt} onChange={(e) => setEndsAt(e.target.value)} /></div>
        </div>
        <p className="mt-1.5 text-[13px] text-muted">{t('Your time. Everyone sees it in their own.')}</p>
        <div id="event-where" className={`${labelClass} mt-4`}>{t('Where')}</div>
        <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="event-where" className={`${choiceGroup} md:inline-flex md:max-w-full md:flex-wrap`}>
          <button type="button" role="radio" aria-checked={kind === 'stage'} disabled={!stages.length} onClick={() => setKind('stage')} className={seg(kind === 'stage')}><ChoiceDot on={kind === 'stage'} />{t('A stage')}</button>
          <button type="button" role="radio" aria-checked={kind === 'voice'} disabled={!voices.length} onClick={() => setKind('voice')} className={seg(kind === 'voice')}><ChoiceDot on={kind === 'voice'} />{t('A voice channel')}</button>
          <button type="button" role="radio" aria-checked={kind === 'place'} onClick={() => setKind('place')} className={seg(kind === 'place')}><ChoiceDot on={kind === 'place'} />{t('Somewhere else')}</button>
        </div>
        {kind === 'place' ? (
          <>
            <input aria-label={t('Where')} className={`${inputClass} mt-2.5`} maxLength={EVENT_PLACE_MAX} value={place} onChange={(e) => setPlace(e.target.value)} placeholder={t('An address, a link, or a few words')} required />
            <p className="mt-1.5 text-[13px] text-muted">{t('Anyone in the server can read it.')}</p>
          </>
        ) : (
          <Select variant="field" className="mt-2.5" label={kind === 'stage' ? t('Stage') : t('Voice channel')} value={picked} onChange={(c) => setChannelId(c)}
            options={list.map((c) => ({ value: c.id, label: c.name }))} />
        )}
        <label htmlFor="event-about" className={`${labelClass} mt-4`}><Trans t={t}>About it <span className="font-normal">(optional)</span></Trans></label>
        <Textarea id="event-about" rows={2} maxLength={EVENT_DESCRIPTION_MAX} value={description} onChange={(e) => setDescription(e.target.value)} />
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
          <span className="basis-full text-[13px] text-muted">{t('Shown in Events to everyone who can see where it is.')}</span>
          <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
          <button type="submit" disabled={busy || !name.trim()} className={primaryButton}>{changing ? t('Save') : copy ? t('Create the copy') : t('Create the event')}</button>
        </div>
      </form>
    </Modal>
  )
}
