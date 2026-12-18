import { useEffect, useMemo, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { tk, type VoiceParticipant } from '@slandr/shared'
import { api, ApiError, inBackground } from '../lib/api'
import { markRead } from '../lib/readState'
import { useTitle } from '../lib/title'
import { useBoxSize } from '../lib/boxSize'
import { useDesktop } from '../lib/media'
import { SHORT_PANE } from '../lib/callLayout'
import { CallPeople, useCallPlace, useConversationPeople } from '../lib/callPlace'
import { groupTitle } from '../lib/groups'
import { labelList } from '../lib/clock'
import { CALL_PAUSED, useCallPaused } from '../lib/e2ee/callPause'
import type { Channel } from '../lib/types'
import { AppShell } from '../components/layout/AppShell'
import { DmSidebar, GroupAvatar } from '../components/chat/DmList'
import { Composer } from '../components/chat/Composer'
import { Avatar } from '../components/ui/Avatar'
import { BackChevron } from '../components/ui/BackChevron'
import { FitText, headName } from '../components/ui/FitText'
import { ContextMenu, type MenuAt } from '../components/ui/ContextMenu'
import { Call, LayoutSwitch, useCallHint } from '../components/voice/VoiceChannelView'
import { CallMenu } from '../components/voice/CallMenu'
import { useConnectionLabel } from '../components/voice/CallBanner'
import { CameraIcon, PhoneIcon } from '../components/voice/icons'
import { ExperimentalTag } from '../components/e2ee/Experimental'
import { useChannelSubscription } from '../hooks/useChannelSubscription'
import { useAuthStore } from '../stores/authStore'
import { useDmStore, type DmPerson } from '../stores/dmStore'
import { useDmCallStore } from '../stores/dmCallStore'
import { useServerStore } from '../stores/serverStore'
import { useVoiceStore, warmRoom, type EndedReason } from '../stores/voiceStore'
import { Bubbles, type GroupInfo } from './DirectMessage'
import { useDmSendGate } from '../lib/e2ee/sendGate'
import NotFoundPage from './NotFound'
import { blockedHelp } from '../lib/pwa'

const firstName = (name: string) => name.trim().split(/\s+/)[0]
const LOCK = <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>

/**
 * An encrypted call (board 18.22's third state): the chip and Experimental, in the head. Narrower than 1280 px (a
 * portrait screen, a phone held sideways) the two are one chip, so the call's name fits: the lock with "Encrypted"
 * while the line above the controls says Experimental, the lock with "Experimental" where that line isn't (the short
 * form, or not in the call).
 */
function EncryptedChip({ noLine }: { noLine: boolean }) {
  const { t } = useTranslation()
  return (
    <>
      <span className="flex h-9 shrink-0 items-center gap-1.5 rounded-pill border border-accent bg-accent-soft px-3.5 text-[13px] font-semibold text-accent-ink" title={t('Encrypted call (experimental)')}>
        {LOCK}<span className="hidden xl:inline">{t('Encrypted call')}</span><span className="xl:hidden">{noLine ? t('Experimental') : t('Encrypted')}</span>
      </span>
      <span className="hidden shrink-0 xl:flex"><ExperimentalTag /></span>
    </>
  )
}

/**
 * /dms/:channelId/call (0.9.18, part two, board 18.22): a call in a DM or a group on the page a server's call has, its
 * conversation beside it on Chat. Not in it: Join while it runs, or the way back to the conversation.
 */
export default function DmCall() {
  const { t } = useTranslation()
  const { channelId = '' } = useParams()
  const me = useAuthStore((s) => s.user)!
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [info, setInfo] = useState<{ person: DmPerson | null; group: GroupInfo | null } | null>(null)
  const [missing, setMissing] = useState(false)
  const version = useDmStore((s) => s.version)
  useEffect(() => {
    api.get<{ person: DmPerson | null; group: GroupInfo | null }>(`/api/dms/${channelId}`).then(setInfo, () => setMissing(true))
  }, [channelId, version])
  useEffect(() => { if (!useDmStore.getState().conversations) inBackground(useDmStore.getState().load()) }, [])
  useEffect(warmRoom, [])
  const people = useConversationPeople(channelId)
  const others = info?.group?.people.filter((p) => p.id !== me.id) ?? []
  const title = info ? (info.group ? groupTitle({ name: info.group.name, people: others }) : info.person?.name ?? '') : ''
  useTitle(title ? t('Call with {{name}}', { name: title }) : t('Call'), info?.group ? t('Group') : t('Direct message'))
  const connection = useVoiceStore((s) => s.connection)
  const here = connection?.channelId === channelId
  const inCall = here && (connection.status === 'connected' || connection.status === 'reconnecting')
  const participants = useVoiceStore((s) => s.participants[channelId]) ?? NOBODY
  const call = useDmCallStore((s) => s.calls[channelId])
  const encrypted = !!call?.encrypted
  const [chat, setChat] = useState(false)
  const [ringAt, setRingAt] = useState<MenuAt | null>(null)
  const [ringNote, setRingNote] = useState('')
  // Answer from a push notification's button: the ring's one-time token (?answer=…, &video=1). Only the person rung
  // can use it, once; a link without one joins nothing. Already in another call, the page says what answering
  // leaves and waits for Answer
  const [token, setToken] = useState<{ value: string; video: boolean } | null>(null)
  useEffect(() => {
    const answer = params.get('answer')
    if (!answer) return
    const video = params.get('video') === '1'
    setParams({}, { replace: true })
    const now = useVoiceStore.getState().connection
    if (now?.channelId === channelId) return
    if (now) { setToken({ value: answer, video }); return }
    void useDmCallStore.getState().answer(channelId, { video, answerToken: answer })
  }, [params, setParams, channelId])
  // The conversation open beside the call is being read
  useEffect(() => {
    if (!chat) return
    useServerStore.getState().setActiveChannel({ serverId: '', channelId })
    markRead('', channelId)
    return () => useServerStore.getState().setActiveChannel(null)
  }, [chat, channelId])
  const channel = useMemo<Channel>(() => ({ id: channelId, serverId: '', name: title || t('this call'), type: 'voice', topic: null, position: 0 }), [channelId, title, t])
  const desktop = useDesktop()
  const [paneRef, pane] = useBoxSize<HTMLElement>()
  const short = desktop && pane.h > 0 && pane.h < SHORT_PANE
  const paused = useCallPaused(channelId)
  const hint = useCallHint()
  const status = useConnectionLabel()
  if (missing) return <NotFoundPage />

  // You show at once, as on a server's call page
  const count = participants.length + (inCall && !participants.some((p) => p.userId === me.id) ? 1 : 0)
  const total = info?.group ? info.group.people.length : 2
  // (0.10.0 E3-4 fix round 2, R2-S3: an encrypted call this device has paused says why, under the tiles)
  const pausedLine = paused && inCall && encrypted && <p role="status" className="mx-auto mb-2 max-w-[560px] rounded-lg bg-warn/10 px-3 py-2 text-center text-[13px] leading-normal text-ink">{t(CALL_PAUSED)}</p>
  const pill = inCall && status && (
    <span className="flex h-[26px] shrink-0 items-center gap-1.5 rounded-pill bg-accent-soft px-2.5 text-xs font-semibold text-accent-ink" role="status">
      <span className={`h-2 w-2 rounded-full ${connection?.status === 'reconnecting' ? 'bg-muted' : connection?.micLost ? 'bg-danger' : connection?.weak ? 'bg-warn' : 'bg-ok'}`} />
      {connection?.status === 'reconnecting' ? t('Reconnecting…') : connection?.micLost ? t('Microphone stopped') : connection?.weak ? t('Weak connection') : t('Connected')}
    </span>
  )
  // A group's people who aren't in the call: listed under the tiles, and rung again from Ring
  const away = info?.group ? info.group.people.filter((p) => p.id !== me.id && !participants.some((x) => x.userId === p.id)) : []
  // Ringing again is limited (not for two minutes after a decline, three in ten minutes): the page says so
  const ring = (userId: string) => { setRingNote(''); useDmCallStore.getState().ringAgain(channelId, userId).catch((err) => setRingNote(err instanceof ApiError ? err.message : t('Couldn’t ring them.'))) }
  const notIn = away.length > 0 && (
    <div className="mb-2 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1.5 px-4 text-[13px] text-muted">
      <span aria-hidden="true" className="flex pl-1.5">
        {away.slice(0, 3).map((p) => <span key={p.id} className="-ml-1.5 flex rounded-avatar ring-2 ring-paper"><Avatar id={p.id} name={p.name} image={p.image} size={24} /></span>)}
      </span>
      {/* Each one with how their ring went, listed as the language lists them (lib/clock's labelList: commas in English, as before) */}
      <span>{t('Not in the call: {{people}}', { people: labelList(away.map((p) => (call?.declined.includes(p.id) ? t('{{name}} (declined)', { name: firstName(p.name) }) : call?.ringing.includes(p.id) ? t('{{name}} (ringing)', { name: firstName(p.name) }) : firstName(p.name)))) })}</span>
      {away.filter((p) => !call?.ringing.includes(p.id)).slice(0, 2).map((p) => (
        <button key={p.id} onClick={() => ring(p.id)} className="h-7 rounded-pill border border-edge px-2.5 text-xs font-semibold text-ink hover:bg-hover">{t('Ring {{name}}', { name: firstName(p.name) })}</button>
      ))}
      {ringNote && <p role="status" className="w-full text-center text-[13px] text-ink-soft">{ringNote}</p>}
    </div>
  )

  return (
    <AppShell bare>
      <DmSidebar me={me.id} />
      <CallPeople.Provider value={people}>
        <main ref={paneRef} className="flex min-w-0 flex-1 flex-col" data-ground="home">
          {/* A phone: back to the conversation, its name, connected (board 18.24's fifth state) */}
          <div className="chat-head fit-bar cast-down-phone flex h-16 shrink-0 items-center gap-1 px-1 md:hidden">
            <Link to={`/dms/${channelId}`} aria-label={t('Back to the conversation')} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-ink hover:bg-hover"><BackChevron size={22} /></Link>
            <FitText as="h1" text={title || '…'} own={!!title} steps={headName} className="min-w-0 flex-1 font-display font-semibold tracking-tight" />
            {pill}
            {encrypted && <span className="flex shrink-0 text-accent-ink" title={t('Encrypted call (experimental)')} aria-label={t('Encrypted call, experimental')} role="img">{LOCK}</span>}
            {/* In the call the line above the controls says Experimental; out of it, this does */}
            {encrypted && !inCall && <ExperimentalTag className="mr-2" />}
            {inCall && <CallMenu />}
          </div>
          <div className={`chat-head hidden shrink-0 items-center border-b border-line md:flex ${short ? 'h-14 gap-2.5 px-4' : 'h-[88px] gap-4 px-6'}`}>
            {info?.group ? <GroupAvatar group={{ ...info.group, people: others, count: info.group.people.length }} size={40} />
              : info?.person && <Avatar id={info.person.id} name={info.person.name} image={info.person.image} size={40} />}
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <FitText as="h1" text={info?.group ? title : title ? t('Call with {{name}}', { name: title }) : '…'} own={!!info?.group && !!title} steps={headName} className="font-display font-semibold tracking-tight" />
              {pill}
              {/* Short and narrow, an encrypted call's head gives the count's room to its chip (the tiles show who's here) */}
              {inCall && <span className={`shrink-0 text-sm text-muted ${encrypted && short ? 'hidden xl:inline' : ''}`}>{info?.group ? t('{{present}} of {{total}} here', { present: count, total }) : t('{{count}} here', { count })}</span>}
              {encrypted && <EncryptedChip noLine={short || !inCall} />}
            </div>
            {inCall && <LayoutSwitch />}
            {inCall && <CallMenu className={short ? '' : '-mr-2'} />}
          </div>
          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-1 flex-col">
              {inCall && connection
                ? (
                  <>
                    <Call serverId="" serverName="" channel={channel} people={participants} short={short} hint={hint}
                      dm={{
                        channelId, group: !!info?.group, chatOpen: chat, onChat: () => setChat(!chat), notIn,
                        // Above the controls: what an encrypted call is, in a line (board 18.22's third state)
                        // (fix round 2, R2-S3: while this device has paused it, why, in its place)
                        note: pausedLine || encrypted && (
                          <p role="note" className="mb-2 flex items-center justify-center gap-1.5 px-4 text-center text-[13px] text-ink-soft">
                            <span className="flex shrink-0">{LOCK}</span>
                            <span>{t('Audio, video and screens are encrypted on your devices with the conversation’s keys; {{host}} passes them on without the keys. Experimental: not reviewed yet.', { host: window.location.hostname })}</span>
                          </p>
                        ),
                        onRing: away.length ? (rect) => setRingAt({ x: rect.left + rect.width / 2, y: rect.top, opener: document.activeElement as HTMLElement | null, keyboard: false }) : undefined,
                        onLeft: () => navigate(`/dms/${channelId}`),
                      }} />
                  </>
                )
                : <NotInCall channelId={channelId} title={title} group={!!info?.group} token={token} />}
            </div>
            {chat && inCall && (
              // The conversation beside the call (board 18.22's fifth state): read and write without leaving it
              <aside aria-label={t('Messages with {{name}}', { name: title })} className="texture-column fixed inset-0 z-40 flex flex-col bg-aside md:static md:z-auto md:w-[360px] md:shrink-0 md:border-l md:border-line" data-bubbles="">
                <div className="flex h-14 shrink-0 items-center border-b border-line pl-4 pr-1.5">
                  <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{title}</h2>
                  <button onClick={() => setChat(false)} aria-label={t('Close the chat')} className="flex h-11 w-11 items-center justify-center rounded-pill text-muted hover:bg-hover hover:text-ink">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                  </button>
                </div>
                <ChatBeside channelId={channelId} me={me.id} title={title} info={info} />
              </aside>
            )}
          </div>
        </main>
        {ringAt && (
          <ContextMenu label={t('Ring someone')} at={ringAt} sheet={!desktop} onClose={() => setRingAt(null)}
            items={away.map((p) => ({ label: call?.ringing.includes(p.id) ? t('{{name}} (ringing)', { name: p.name }) : t('Ring {{name}}', { name: p.name }), icon: 'call' as const, disabled: call?.ringing.includes(p.id), onSelect: () => ring(p.id) }))} />
        )}
      </CallPeople.Provider>
    </AppShell>
  )
}

const NOBODY: VoiceParticipant[] = []

/** The conversation beside its call: its messages and its box (the conversation's own, made narrow). */
function ChatBeside({ channelId, me, title, info }: { channelId: string; me: string; title: string; info: { person: DmPerson | null; group: GroupInfo | null } | null }) {
  const status = useChannelSubscription('', channelId)
  // (0.10.0 E3-4 fix round 5, Codex's round 6: the same box as the conversation's page, through the send gate: it waits for
  // this tab's check, holds what can't be sealed, sends only sealed where it's encrypted. It passed none of it before, so
  // what was typed here, and its uploads, went in the clear into an encrypted conversation)
  const { locked, textOnly } = useDmSendGate(channelId)
  return (
    // A column of its own: none of the conversation page's room kept at the right for its list's width (--chat-margin)
    <div className="chat-frame flex min-h-0 flex-1 flex-col" data-ground="chat" style={{ ['--chat-margin' as string]: '0px' }}>
      <Bubbles channelId={channelId} me={me} person={info?.group ? null : info?.person ?? null} group={info?.group ?? null} ready={status === 'ready'} />
      <div className="chat-clear shrink-0">
        {title && <Composer serverId="" channelId={channelId} channelName={title} disabled={status !== 'ready'} dmName={title} locked={locked} textOnly={textOnly} draftIn="memory"
          dmPeople={info?.group ? Object.fromEntries(info.group.people.map((p) => [p.id, p.name])) : undefined} />}
      </div>
    </div>
  )
}

/** Why your call ended without you leaving it, as a server's call says it (marked for the catalog, translated where drawn) */
const DM_CALL_ENDED: Record<EndedReason, string> = {
  elsewhere: tk('You joined voice somewhere else, so you left here.'),
  disconnected: tk('You were taken out of the call.'),
  removed: tk('You’re no longer in this conversation, so you left the call.'),
  deleted: tk('This call ended.'),
  lost: tk('Lost the connection to the call.'),
  'video-limit': tk('Your app sent video past this call’s limits twice, so you were taken out of the call. You can join it again in a minute.'),
  'sent-limit': tk('Your app sent more than this call allows twice, so you were taken out of the call. You can join it again in a minute.'),
  'sent-hour': tk('Your app sent more than this call allows again, so you were taken out of the call. You can join it again in an hour.'),
}

/** Not in the call: Join while it runs (with the camera or not), or back to the conversation. */
// A blocked microphone (0.10.2): the steps for where you are (lib/blockedMedia), or a browser's own words
function blockedMicrophone() {
  const help = blockedHelp('microphone')
  return help ? i18n.t('Your microphone is blocked. {{steps}}', { steps: help }) : i18n.t('Your microphone is blocked. Allow it from the icon to the left of the address, then try again.')
}

function NotInCall({ channelId, title, group, token }: { channelId: string; title: string; group: boolean; token: { value: string; video: boolean } | null }) {
  const { t } = useTranslation()
  const call = useDmCallStore((s) => s.calls[channelId])
  const connection = useVoiceStore((s) => s.connection)
  const joining = connection?.channelId === channelId
  const problem = useVoiceStore((s) => (s.problem?.channelId === channelId ? s.problem.problem : null))
  const ended = useVoiceStore((s) => (s.ended?.channelId === channelId ? s.ended.reason : null))
  const [error, setError] = useState('')
  const join = (video: boolean, listenOnly = false) => { setError(''); useDmCallStore.getState().answer(channelId, { video, listenOnly, answerToken: token?.value }).catch((err) => setError(err instanceof ApiError ? err.message : t('Couldn’t join the call.'))) }
  // Already in another call (a server's voice channel): answering leaves it, said first
  const leaving = useCallPlace()

  const words = problem?.kind === 'refused' ? problem.message : problem?.kind === 'blocked' ? blockedMicrophone()
    : problem?.kind === 'failed' ? t('Something between you and {{host}} is blocking calls.', { host: window.location.hostname }) : error
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 pb-16 text-center">
      <h2 className="font-display text-[26px] font-semibold tracking-tight">{joining ? t('Joining…') : call ? (group ? t('{{name}} has a call going', { name: title }) : t('{{name}} is in a call', { name: firstName(title) })) : t('No call here right now')}</h2>
      {words && <p role="alert" className="max-w-[460px] text-sm text-danger">{words}</p>}
      {!words && ended && !joining && <p role="status" className="max-w-[460px] text-sm text-muted">{t(DM_CALL_ENDED[ended])}</p>}
      {call && connection && !joining && leaving && (
        <p role="note" className="max-w-[460px] rounded-xl bg-warn/10 px-3.5 py-2.5 text-[13px]">{leaving.serverName
          ? <Trans t={t}>Joining leaves <b className="font-semibold">{{ name: leaving.name }}</b> in {{ server: leaving.serverName }}.</Trans>
          : <Trans t={t}>Joining leaves <b className="font-semibold">{{ name: leaving.name }}</b>.</Trans>}</p>
      )}
      {!joining && (
        <div className="flex flex-wrap justify-center gap-2.5">
          {call && (
            <>
              <button onClick={() => join(true)} className="flex h-11 items-center gap-2 rounded-pill border border-edge bg-surface px-[18px] text-sm font-semibold hover:bg-hover"><CameraIcon />{t('Join with camera')}</button>
              <button onClick={() => join(false)} className="flex h-11 items-center gap-2 rounded-pill bg-ok px-[18px] text-sm font-semibold text-paper"><PhoneIcon />{t('Join')}</button>
              {problem?.kind === 'blocked' && <button onClick={() => join(false, true)} className="flex h-11 items-center rounded-pill border border-edge px-[18px] text-sm font-semibold hover:bg-hover">{t('Join to listen')}</button>}
            </>
          )}
          <Link to={`/dms/${channelId}`} className="flex h-11 items-center rounded-pill border border-edge px-[18px] text-sm font-semibold text-ink no-underline hover:bg-hover">{t('Back to the conversation')}</Link>
        </div>
      )}
    </div>
  )
}
