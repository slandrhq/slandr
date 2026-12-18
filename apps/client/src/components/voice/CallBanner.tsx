import { useEffect, useId } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { backToJoin } from '../../lib/backToJoin'
import { Link, useMatch } from 'react-router-dom'
import { useBannerRoom } from '../../lib/bannerRoom'
import { useKeptInside } from '../../lib/keepInside'
import { useDesktop } from '../../lib/media'
import type { Channel } from '../../lib/types'
import { useAuthStore } from '../../stores/authStore'
import { MIC_QUIET_SHORT, MIC_QUIET_WORDS, useVoiceStore, type VoiceConnection } from '../../stores/voiceStore'
import { useMenu } from '../layout/useMenu'
import { FitText, placeLine } from '../ui/FitText'
import { HeadphonesOffIcon, LeaveIcon, MicIcon, MicOffIcon, SignalIcon } from './icons'
import { Reason } from './Reason'
import { useCallPlace } from '../../lib/callPlace'

/**
 * A moderator's mute or deafen on you in your call (3.12): your buttons
 * lock, since only a moderator undoes them.
 */
export function useSelfLock() {
  const me = useAuthStore((s) => s.user?.id)
  const mine = useVoiceStore((s) => (s.connection ? s.participants[s.connection.channelId]?.find((p) => p.userId === me) : undefined))
  return { mute: !!(mine?.serverMuted || mine?.serverDeafened), deafen: !!mine?.serverDeafened }
}

// micLost: the microphone stopped (Try again goes with it); quiet: it hears nothing at all; count: how many are in the call
type ConnectionLabel = { label: string; tone: string; hint: string; micLost?: boolean; quiet?: boolean; count?: number }

/** What the connection is doing, for the bar: label and color. */
export function useConnectionLabel(): ConnectionLabel | null {
  const connection = useVoiceStore((s) => s.connection)
  const count = useVoiceStore((s) => (s.connection ? s.participants[s.connection.channelId]?.length ?? 0 : 0))
  const { t } = useTranslation()
  if (!connection) return null
  if (connection.status === 'reconnecting') return { label: t('Reconnecting…'), tone: 'text-muted', hint: t("Lost the connection for a moment. You'll be back automatically.") }
  if (connection.status !== 'connected') return { label: t('Connecting…'), tone: 'text-muted', hint: '' }
  if (connection.micLost) {
    const hint = connection.micLost === 'silent' ? t('Nobody can hear you. It isn’t giving any sound: it may be muted on the headset or in your system.')
      : t('Nobody can hear you. Another app may be using your microphone, or it was unplugged.')
    return { label: t('Microphone stopped'), tone: 'text-danger', hint, micLost: true }
  }
  // A microphone that hears nothing at all (0.9.15): said quietly, under a status that is still true
  const quiet = connection.micQuiet ? { hint: t(MIC_QUIET_WORDS), quiet: true } : null
  if (connection.weak) return { label: t('Weak connection'), tone: 'text-warn', hint: t('Voice may cut out. Others still hear you when it gets through.'), ...quiet }
  return { label: t('Voice connected'), tone: 'text-ok', hint: '', count, ...quiet }
}

/** Who muted or deafened you, by name, or "a moderator" when it isn't known: a whole message each (an article isn't a name). */
export const mutedByWords = (by: string | null | undefined) => (by ? i18n.t('Muted by {{who}}', { who: by }) : i18n.t('Muted by a moderator'))
export const deafenedByWords = (by: string | null | undefined) => (by ? i18n.t('Deafened by {{who}}', { who: by }) : i18n.t('Deafened by a moderator'))

/**
 * Why your microphone can't be used now, in the call's own words (null: it can). The voice bar and a phone's banner dash Mute with it.
 * In the reader's language; `by` is the moderator's name, if known.
 */
export function micWhy(on: VoiceConnection, locked: { mute: boolean; deafen: boolean }, by: string | null | undefined, type?: Channel['type']) {
  const t = i18n.t.bind(i18n)
  return locked.mute ? (locked.deafen ? deafenedByWords(by) : mutedByWords(by))
    // The new-member wait (0.9.18, part seven). (A count: English says "minutes" for any number, a language its own forms)
    : on.wait ? (on.wait.until ? t('You can talk in {{count}} minutes', { count: Math.max(1, Math.ceil((new Date(on.wait.until).getTime() - Date.now()) / 60_000)) }) : t('You can talk once you’ve confirmed your email'))
    : on.hasMic || on.micOffered ? null
    : on.status !== 'connected' && on.status !== 'reconnecting' ? t('Connecting…')
    : on.canSpeak ? t('You’re listening without a microphone')
    : type === 'stage' ? t('Your microphone stays off in the audience')
    : t('Your roles here don’t include Speak')
}

// On the accent's tint (a phone's banner) the states' colors and the grey don't reach 4.5:1 in every theme and accent.
// There the words are ink and the place ink-soft, and the signal alone wears the state's color: a glyph needs 3:1,
// which every one reaches but Dark's danger (so danger-ink)
const ON_TINT: Record<string, string> = { 'text-ok': 'text-ok', 'text-warn': 'text-warn', 'text-danger': 'text-danger-ink', 'text-muted': 'text-ink-soft' }

/** A call's status as the voice bar and a phone's banner say it: the signal, the status in its color, and 'channel · server' under it. `onTint`: on the banner. */
export function CallStatus({ state, place, speaking, onTint = false }: { state: NonNullable<ReturnType<typeof useConnectionLabel>>; place: string; speaking: boolean; onTint?: boolean }) {
  const { t } = useTranslation()
  return (
    <>
      <span className={`flex shrink-0 ${onTint ? ON_TINT[state.tone] ?? 'text-ink-soft' : state.tone}`}><SignalIcon size={18} /></span>
      <span className="min-w-0 flex-1">
        <span role="status" className={`block text-sm font-semibold leading-[1.3] ${onTint ? 'truncate text-ink' : state.tone}`}>{state.label}{speaking && <span className="sr-only"> {t('Talking', { context: 'speaking' })}</span>}</span>
        {/* A long place shrinks, 13 px then 12, before it's cut with an ellipsis (0.9.16, FitText): the whole of it on hover */}
        <FitText text={place} steps={placeLine} className={`block leading-[1.3] ${onTint ? 'text-ink-soft' : 'text-muted'}`} />
      </span>
    </>
  )
}

/**
 * Mute on a phone's banner: the voice bar's own, by its names and its states,
 * round and 44 px. Muted, it wears the pressed tint; when it can't be used (a
 * moderator's mute, no microphone, a stage's audience) it is dashed and a
 * press says why, drawn under it since the page's header is above.
 */
function BannerMute({ on, type }: { on: VoiceConnection; type?: Channel['type'] }) {
  const { t } = useTranslation()
  const muted = useVoiceStore((s) => s.muted || s.deafened || !s.connection?.hasMic)
  const talking = useVoiceStore((s) => s.talking)
  const by = useVoiceStore((s) => s.moderatedBy)
  const locked = useSelfLock()
  const why = micWhy(on, locked, by, type)
  const { open, setOpen, ref } = useMenu<HTMLButtonElement>()
  // Kept inside the window
  const kept = useKeptInside<HTMLSpanElement>(!!why)
  const id = useId()
  useEffect(() => { if (!why) setOpen(false) }, [why, setOpen])
  const off = muted || locked.mute
  const label = locked.mute ? mutedByWords(by) : muted ? t('Unmute') : t('Mute')
  // Its edge has to show on the tint as its glyph does (3:1): the grey, and muted the soft red; the bar's own edge and line are 1.0 to 1.5 there
  return (
    <button ref={ref} type="button" onClick={() => (why ? setOpen(true) : useVoiceStore.getState().toggleMute())} aria-pressed={off} aria-disabled={!!why || undefined} aria-label={label}
      aria-describedby={why && why !== label ? id : undefined}
      className={`group/slot relative flex h-11 w-11 shrink-0 items-center justify-center rounded-pill border transition-shadow duration-150 ${talking ? 'shadow-[0_0_0_2px_rgb(var(--accent))]' : ''} ${
        why ? 'cursor-not-allowed border-dashed border-muted bg-transparent text-muted' : off ? 'border-danger-muted bg-danger-soft text-danger-ink' : 'border-muted bg-surface text-ink active:bg-hover [@media(hover:hover)]:hover:bg-hover'}`}>
      {off ? <MicOffIcon size={20} /> : <MicIcon size={20} />}
      {why && <Reason id={id} open={open} kept={kept} under><span className="block font-semibold">{why}</span></Reason>}
    </button>
  )
}

/**
 * Phones (0.9.13; before it, 3.25's strip on three pages): a phone has no
 * column for the voice bar, so while you're in a call and looking at anything
 * else, a banner takes a row under the page's header: the bar's status, which
 * is the way back to the call, then Mute, then the hang-up. Every phone header
 * draws one under itself; on the call's own page (a voice channel's or a
 * stage's) it is nothing, since that page says all of it. `className`: for a
 * header that stays put while its page scrolls (sticky). It sits on the
 * accent's tint, so its words are ink (see CallStatus). This file stays light
 * (the stores, the icons and two small hooks): the settings pages' phone
 * header draws the banner, and that header is in the app's first download.
 */
export function CallBanner({ className = '' }: { className?: string }) {
  const { t } = useTranslation()
  const phone = !useDesktop()
  const connection = useVoiceStore((s) => s.connection)
  const deafened = useVoiceStore((s) => s.deafened)
  const talking = useVoiceStore((s) => s.talking)
  // A server's voice channel, or a DM or a group's call (0.9.18), whose own page is /dms/:channelId/call
  const where = useCallPlace()
  const channel = where?.channel
  const status = useConnectionLabel()
  const locked = useSelfLock()
  const page = useMatch('/channels/:serverId/:channelId')
  const dmPage = useMatch('/dms/:channelId/call')
  // Not on the call's own page (unless that page is asking your age instead of showing the call)
  const own = !!connection && (where?.dm ? dmPage?.params.channelId === connection.channelId
    : !channel?.gated && page?.params.serverId === connection.serverId && page?.params.channelId === connection.channelId)
  // It takes a row under the header and gives it back: what is being read under it stays where it is (lib/bannerRoom)
  const room = useBannerRoom<HTMLElement>(phone && !!connection && !!status && !own)
  if (!phone || !connection || !status || own || !where) return null
  const name = where.name
  const deaf = deafened || locked.deafen
  return (
    <section ref={room.ref} {...room.arrives} aria-label={t('Voice connection')} className={`flex h-[3.25rem] shrink-0 items-center gap-1 border-b border-accent/30 bg-accent-soft pl-1 pr-2 animate-banner ${className}`}>
      <Link to={where.link}
        className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-xl pl-3 pr-1.5 text-ink no-underline active:bg-hover [@media(hover:hover)]:hover:bg-hover">
        <span className="sr-only">{t('Back to the call.')} </span>
        {/* A microphone that hears nothing at all says so in the place's line (the whole of it, with Dismiss, is on the call's page) */}
        <CallStatus state={status} place={status.quiet ? t(MIC_QUIET_SHORT) : where.place} speaking={talking} onTint />
        {/* Mute says whether you're muted. That you hear nothing has no control here, so it keeps a mark: yours in grey, a moderator's in red */}
        {deaf && (
          <span title={locked.deafen ? t('Deafened by a moderator') : t('Deafened')} className={`flex shrink-0 ${locked.deafen ? 'text-danger-ink' : 'text-ink-soft'}`}>
            <HeadphonesOffIcon size={16} /><span className="sr-only">{locked.deafen ? t('deafened by a moderator') : t('deafened')}</span>
          </span>
        )}
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-muted" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
      </Link>
      <BannerMute on={connection} type={channel?.type} />
      {/* 8 px from Mute, not 4: the one control here that can't be taken back. Its rim: Dark's red alone is 2.4:1 on the tint */}
      <button type="button" onClick={() => void Promise.resolve(useVoiceStore.getState().leave()).then(backToJoin)} aria-label={t('Leave {{name}}', { name })}
        className="ml-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-pill border border-danger-muted bg-leave text-on-leave hover:bg-leave/90">
        <LeaveIcon size={20} />
      </button>
    </section>
  )
}
