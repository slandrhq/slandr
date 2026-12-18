import { createPortal } from 'react-dom'
import { Trans, useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import type { DmCallRing } from '@slandr/shared'
import { useAuthStore } from '../../stores/authStore'
import { useDmCallStore, type CallNotice } from '../../stores/dmCallStore'
import { useServerStore } from '../../stores/serverStore'
import { useVoiceStore } from '../../stores/voiceStore'
import { useVoiceSettings } from '../../lib/voiceSettings'
import { soundSetOf } from '../../lib/soundSets'
import { useDesktop } from '../../lib/media'
import { useFullStage } from '../../lib/fullscreen'
import { conversationTitle, dmPersonName } from '../../lib/callPlace'
import { andList } from '../../lib/clock'
import { Avatar } from '../ui/Avatar'
import { CameraIcon, LeaveIcon, PhoneIcon, WarningIcon } from './icons'

const firstName = (name: string) => name.trim().split(/\s+/)[0]

/**
 * Calls ringing you (0.9.18, part two, boards 18.20 and 18.24): on a computer a card at the top right over any page,
 * which takes neither the page nor the keyboard (Decline, With camera, Answer); on a phone the whole screen. Answered
 * on another of your devices, a short note says where, then goes. The ring's sound and the desktop app's window are
 * stores/dmCallStore.ts's.
 */
export function CallRings() {
  const signedIn = useAuthStore((s) => !!s.user)
  const rings = useDmCallStore((s) => s.rings)
  const notice = useDmCallStore((s) => s.notice)
  const desktop = useDesktop()
  // A call's picture in full screen is all the browser draws: the card is drawn inside it then
  const stage = useFullStage()
  const ring = rings[rings.length - 1]
  if (!signedIn || (!ring && !notice)) return null
  const shown = ring ? (desktop ? <RingCard ring={ring} /> : <PhoneRing ring={ring} />) : notice && <AnsweredNote notice={notice} phone={!desktop} />
  return stage ? createPortal(shown, stage) : shown
}

/** What the ring says: its kicker, the name, the line under it, and what answering leaves (a call you're in now). */
function useRing(ring: DmCallRing) {
  const { t } = useTranslation()
  const inIt = useVoiceStore((s) => s.participants[ring.channelId]) ?? []
  const connection = useVoiceStore((s) => s.connection)
  // The call you're in now: its channel's name (undefined while it isn't known: "your call", in whole messages of its own)
  const elsewhere = useServerStore((s) => (connection?.serverId ? {
    channel: s.channels[connection.serverId]?.find((c) => c.id === connection.channelId)?.name,
    server: s.servers.find((x) => x.id === connection.serverId)?.name ?? '',
  } : null))
  const others = useVoiceStore((s) => (connection ? Math.max(0, (s.participants[connection.channelId]?.length ?? 1) - 1) : 0))
  const me = useAuthStore((s) => s.user?.id)
  const soundSet = soundSetOf(useVoiceSettings((s) => s.soundSet)).name
  // Names listed as the language lists them (lib/clock's andList: "Ana, Ben and Cy", as before)
  const title = ring.group ? ring.group.name || andList(ring.group.people.slice(0, 3)) : ring.from.name
  const here = inIt.filter((p) => p.userId !== ring.from.id && p.userId !== me).map((p) => firstName(dmPersonName(ring.channelId, p.userId) ?? t('Someone')))
  const kicker = ring.group ? t('Incoming group call') : ring.video ? t('Incoming video call') : t('Incoming call')
  const caller = firstName(ring.from.name)
  // (a count of who's in it: "is" for one, "are" for more)
  const sub = ring.group ? (here.length ? t('{{name}} is calling · {{people}} are in it', { name: caller, people: andList(here), count: here.length, defaultValue_one: '{{name}} is calling · {{people}} is in it' }) : t('{{name}} is calling', { name: caller }))
    : ring.video ? t('{{name}}’s camera is on', { name: caller }) : t('Calling you in your DM')
  // Already in a call: answering leaves it, and the card says so first
  const leaving = connection && connection.channelId !== ring.channelId
    ? elsewhere ? { what: elsewhere.channel, dm: undefined, where: elsewhere.server, others } : { what: undefined, dm: conversationTitle(connection.channelId), where: '', others: 0 }
    : null
  const foot = ring.silent ? t('Ringing quietly: you muted this conversation')
    : leaving ? (leaving.dm ? t('You stay in your call with {{name}} if you decline', { name: leaving.dm })
      : leaving.what ? t('You stay in {{place}} if you decline', { place: leaving.what }) : t('You stay in your call if you decline'))
    : ring.group ? t('Up to 10 people; anyone in the group can join while it runs')
    : t('Ringing on every device you’re signed in on · {{sounds}}', { sounds: soundSet })
  return { title, kicker, sub, leaving, foot }
}

/** Answer (with the camera or not) or decline; answering goes to the call's page. */
function useAnswer(ring: DmCallRing) {
  const navigate = useNavigate()
  const { answer, decline } = useDmCallStore.getState()
  return {
    answer: (video: boolean) => { navigate(`/dms/${ring.channelId}/call`); void answer(ring.channelId, { video }) },
    decline: () => void decline(ring.channelId),
  }
}

/**
 * "Answering leaves <b>General</b> in Workshop.": what answering leaves, and the server it's in when it's in one; a
 * channel whose name isn't known is "your call", and a conversation's call "your call with Mara": whole messages each
 */
function Leaving({ what, dm, where }: { what: string | undefined; dm: string | undefined; where: string }) {
  const { t } = useTranslation()
  if (dm) return <Trans t={t}>Answering leaves <b className="font-semibold">your call with {{ name: dm }}</b>.</Trans>
  if (!what) {
    return where
      ? <Trans t={t}>Answering leaves <b className="font-semibold">your call</b> in {{ where }}.</Trans>
      : <Trans t={t}>Answering leaves <b className="font-semibold">your call</b>.</Trans>
  }
  return where
    ? <Trans t={t}>Answering leaves <b className="font-semibold">{{ what }}</b> in {{ where }}.</Trans>
    : <Trans t={t}>Answering leaves <b className="font-semibold">{{ what }}</b>.</Trans>
}

function RingCard({ ring }: { ring: DmCallRing }) {
  const { t } = useTranslation()
  const words = useRing(ring)
  const { answer, decline } = useAnswer(ring)
  const yes = ring.group ? t('Join') : t('Answer')
  return (
    <section aria-label={`${words.kicker}: ${words.title}`} data-ring={ring.channelId}
      className="fixed right-6 top-20 z-[65] w-[380px] max-w-[calc(100vw-32px)] rounded-22 border border-line bg-surface px-[22px] pb-5 pt-[22px] text-ink shadow-[0_24px_60px_rgba(0,0,0,.28),0_2px_6px_rgba(0,0,0,.12)] animate-pop">
      <div className="flex items-start gap-3.5">
        <span className="ring-pulse flex h-[72px] w-[72px] shrink-0 rounded-avatar">
          <Avatar id={ring.group ? ring.channelId : ring.from.id} name={words.title} image={ring.group ? null : ring.from.image} size={72} />
        </span>
        <div className="min-w-0 flex-1 pt-1">
          <div className="text-xs font-bold uppercase tracking-[.08em] text-ok">{words.kicker}</div>
          <div className="mt-0.5 truncate font-display text-[26px] font-semibold leading-tight tracking-tight">{words.title}</div>
          <div className="mt-0.5 truncate text-[13px] text-muted">{words.sub}</div>
        </div>
      </div>
      {words.leaving && (
        <p role="note" className="mt-3.5 flex gap-2 rounded-xl bg-warn/10 px-3 py-2.5 text-[13px] leading-snug">
          <span className="mt-px flex shrink-0 text-warn"><WarningIcon size={16} /></span>
          <span><Leaving what={words.leaving.what} dm={words.leaving.dm} where={words.leaving.where} />{words.leaving.others > 0 && ` ${t('The {{count}} people there see you go.', { count: words.leaving.others, defaultValue_one: 'The {{count}} person there sees you go.' })}`}</span>
        </p>
      )}
      <div className="mt-[18px] flex justify-between gap-2.5">
        <RingButton label={t('Decline')} kind="no" onClick={decline} icon={<LeaveIcon size={22} />} />
        {ring.video
          ? <RingButton label={t('Without camera')} onClick={() => answer(false)} icon={<PhoneIcon size={22} />} />
          : <RingButton label={t('With camera')} onClick={() => answer(true)} icon={<CameraIcon size={22} />} />}
        {ring.video
          ? <RingButton label={t('With camera')} kind="yes" onClick={() => answer(true)} icon={<CameraIcon size={22} />} />
          : <RingButton label={yes} kind="yes" onClick={() => answer(false)} icon={<PhoneIcon size={22} />} />}
      </div>
      <p className="mt-3 text-center text-xs text-muted">{words.foot}</p>
    </section>
  )
}

function RingButton({ label, kind, onClick, icon, large = false }: { label: string; kind?: 'yes' | 'no'; onClick: () => void; icon: React.ReactNode; large?: boolean }) {
  const look = kind === 'no' ? 'border-transparent bg-leave text-on-leave' : kind === 'yes' ? 'border-transparent bg-ok text-paper' : 'border-edge bg-surface text-ink hover:bg-hover'
  return (
    <button type="button" onClick={onClick} className="group/ring flex flex-1 flex-col items-center gap-1.5 text-[13px] font-semibold focus-visible:outline-none">
      <span className={`flex ${large ? 'h-[68px] w-[68px]' : 'h-14 w-14'} items-center justify-center rounded-pill border group-focus-visible/ring:outline group-focus-visible/ring:outline-2 group-focus-visible/ring:outline-offset-2 group-focus-visible/ring:outline-accent ${look}`}>{icon}</span>
      {label}
    </button>
  )
}

/** A phone (board 18.24): the whole screen, the caller large, the three answers at the foot. */
function PhoneRing({ ring }: { ring: DmCallRing }) {
  const { t } = useTranslation()
  const words = useRing(ring)
  const { answer, decline } = useAnswer(ring)
  const yes = ring.group ? t('Join') : t('Answer')
  return (
    <section aria-label={`${words.kicker}: ${words.title}`} data-ring={ring.channelId}
      className="fixed inset-0 z-[70] flex flex-col items-center bg-paper bg-[linear-gradient(rgb(var(--ok)/.14),transparent_60%)] px-5 pb-[max(48px,env(safe-area-inset-bottom))] pt-[max(64px,env(safe-area-inset-top))] text-ink animate-fade">
      <span className="ring-pulse mt-4 flex h-32 w-32 rounded-avatar">
        <Avatar id={ring.group ? ring.channelId : ring.from.id} name={words.title} image={ring.group ? null : ring.from.image} size={128} />
      </span>
      <div className="mt-7 text-xs font-bold uppercase tracking-[.08em] text-ok">{words.kicker}</div>
      <div className="mt-1 max-w-full truncate font-display text-[34px] font-semibold leading-tight tracking-tight">{words.title}</div>
      <div className="mt-1.5 max-w-full truncate text-[15px] text-muted">{words.sub} · {window.location.host}</div>
      {words.leaving && (
        <p role="note" className="mt-5 flex max-w-full gap-2 rounded-xl bg-warn/10 px-3.5 py-2.5 text-[13px] leading-snug">
          <span className="mt-px flex shrink-0 text-warn"><WarningIcon size={16} /></span>
          <span><Leaving what={words.leaving.what} dm={words.leaving.dm} where={words.leaving.where} /></span>
        </p>
      )}
      <div className="flex-1" />
      <div className="flex w-full max-w-[360px] justify-between">
        <RingButton large label={t('Decline')} kind="no" onClick={decline} icon={<LeaveIcon size={24} />} />
        {ring.video
          ? <RingButton large label={t('Without camera')} onClick={() => answer(false)} icon={<PhoneIcon size={24} />} />
          : <RingButton large label={t('With camera')} onClick={() => answer(true)} icon={<CameraIcon size={24} />} />}
        {ring.video
          ? <RingButton large label={t('With camera')} kind="yes" onClick={() => answer(true)} icon={<CameraIcon size={24} />} />
          : <RingButton large label={yes} kind="yes" onClick={() => answer(false)} icon={<PhoneIcon size={24} />} />}
      </div>
    </section>
  )
}

/** Answered on another of your devices: where, for a moment, where it was ringing (board 18.20's fourth state, 18.24's). */
function AnsweredNote({ notice, phone }: { notice: CallNotice; phone: boolean }) {
  // The store's words (dmCallStore, already translated): drawn again in a language chosen meanwhile
  useTranslation()
  return (
    <div role="status" aria-live="off" onClick={() => useDmCallStore.getState().dismissNotice()}
      className={`fixed z-[65] flex items-start gap-3 rounded-2xl border border-line bg-surface px-5 py-4 shadow-lift-1 animate-pop ${phone ? 'inset-x-3 top-[72px]' : 'right-6 top-20 w-[380px]'}`}>
      <span className="mt-0.5 flex shrink-0 text-ok"><PhoneIcon size={18} /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">{notice.title}</span>
        <span className="mt-0.5 block text-[13px] leading-snug text-muted">{notice.body}</span>
      </span>
    </div>
  )
}
