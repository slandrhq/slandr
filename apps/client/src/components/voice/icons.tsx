import i18n from 'i18next'
import { useTranslation } from 'react-i18next'

// Voice icons (design 3.8–3.14), all on a 24-unit grid in the current color.

const base = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' } as const

export const SpeakerIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" /></svg>
)
export const SpeakerOffIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="M16 9.5l5 5M21 9.5l-5 5" /></svg>
)
export const MicIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.2" {...base} aria-hidden="true"><rect x="9" y="2.5" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>
)
export const MicOffIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.2" {...base} aria-hidden="true"><path d="M9 5a3 3 0 0 1 6 0v5M15 12.5A3 3 0 0 1 9 11V9M5.5 11a6.5 6.5 0 0 0 10.9 4.8M18.5 11a6.4 6.4 0 0 1-.4 2.2M12 17.5V21M4 4l16 16" /></svg>
)
export const HeadphonesIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.2" {...base} aria-hidden="true"><path d="M4 15v-3a8 8 0 0 1 16 0v3" /><rect x="3" y="14" width="4" height="6" rx="1.5" /><rect x="17" y="14" width="4" height="6" rx="1.5" /></svg>
)
export const HeadphonesOffIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.2" {...base} aria-hidden="true"><path d="M4 15v-3a8 8 0 0 1 13.6-5.7M20 12v3" /><rect x="3" y="14" width="4" height="6" rx="1.5" /><path d="M17 14h2.5a1.5 1.5 0 0 1 1.5 1.5v3a1.5 1.5 0 0 1-1.5 1.5H17zM4 4l16 16" /></svg>
)
export const LeaveIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.2" {...base} aria-hidden="true"><path d="M3.5 14.5c5-5 12-5 17 0l-2 2.5-3-1.2v-2.3a9.6 9.6 0 0 0-7 0v2.3l-3 1.2z" /></svg>
)
export const SignalIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.4" {...base} aria-hidden="true"><path d="M5 18v-3M10 18v-6M15 18v-9M20 18V6" /></svg>
)
// Calls in DMs and groups (0.9.18, part two): the boards' phone, a missed call, a video call, the call's Chat and Ring
const PHONE = 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z'
export const PhoneIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><path d={PHONE} /></svg>
)
export const PhoneMissedIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><path d={`${PHONE}M15 3l6 6M21 3l-6 6`} /></svg>
)
export const RingIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><path d={`${PHONE}M15 2.5a6.5 6.5 0 0 1 6.5 6.5M15 6a3 3 0 0 1 3 3`} /></svg>
)
export const VideoCallIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><rect x="3" y="7" width="12" height="10" rx="2" /><path d="M15 10.5l6-3v9l-6-3z" /></svg>
)
export const ChatIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>
)
export const InviteIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6M19 8v6M16 11h6" /></svg>
)
export const MoveIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
)
export const WarningIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17.5v.5" /></svg>
)
export const CameraIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.2" {...base} aria-hidden="true"><rect x="2.5" y="6" width="13" height="12" rx="2.5" /><path d="M15.5 10.5l6-3.5v10l-6-3.5z" /></svg>
)
export const CameraOffIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.2" {...base} aria-hidden="true"><path d="M15.5 13.5v2A2.5 2.5 0 0 1 13 18H5a2.5 2.5 0 0 1-2.5-2.5v-7A2.5 2.5 0 0 1 5 6h1.5M10 6h3a2.5 2.5 0 0 1 2.5 2.5v2l6-3.5v10l-2-1.2M3 3l18 18" /></svg>
)
export const ScreenIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><rect x="2.5" y="4" width="19" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></svg>
)
export const ShareScreenIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.2" {...base} aria-hidden="true"><rect x="2.5" y="4" width="19" height="13" rx="2" /><path d="M8 21h8M12 17v4M12 13.5V8M9.5 10.5L12 8l2.5 2.5" /></svg>
)
export const StopShareIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.2" {...base} aria-hidden="true"><rect x="2.5" y="4" width="19" height="13" rx="2" /><path d="M8 21h8M12 17v4M9.5 8l5 5M14.5 8l-5 5" /></svg>
)
export const FullscreenIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.2" {...base} aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
)
export const ExitFullscreenIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.2" {...base} aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" /></svg>
)
// Stop watching, as a symbol (0.9.13, a call in a short window): an eye with the stroke that says off. Not the screen with a cross, which is Stop sharing
export const WatchOffIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.6" /><path d="M4 4l16 16" /></svg>
)
export const LockIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.2" {...base} aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
)
export const FlipCameraIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2.2" {...base} aria-hidden="true"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6H8l1.5-2h5L16 6h1.5A2.5 2.5 0 0 1 20 8.5v8a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 16.5z" /><path d="M9 12.5a3 3 0 0 1 5.2-2M15 12.5a3 3 0 0 1-5.2 2M14.5 9v1.8h-1.8M9.5 16v-1.8h1.8" /></svg>
)

// The app's members glyph, as the channel header's Members button draws it (pages/Channel.tsx, twice, inline): the people in a call
// People talking at once (0.9.18, part seven): the line's raised hand, the new-member wait's clock, a note's i
export const HandIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V12M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V5.5a1.5 1.5 0 0 1 3 0V13M8 12.5V10a1.5 1.5 0 0 0-3 0v4.5a7 7 0 0 0 7 6.5h1a6 6 0 0 0 6-6V9.5a1.5 1.5 0 0 0-3 0" /></svg>
)
export const ClockIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 7v5l3 2" /></svg>
)
export const InfoIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 11v5M12 7.5h.01" /></svg>
)
export const PeopleIcon = ({ size = 18 }: { size?: number }) => (
  <svg width={size} height={size} strokeWidth="2" {...base} aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2.5.6 4 2.6 4 6" /></svg>
)

/**
 * A camera on, and "LIVE" while sharing a screen, after someone's name (3.9).
 * With onLive, LIVE is a button: it goes straight to watching their share.
 */
export function MediaIcons({ p, size = 13, onLive, liveLabel }: { p: { camera?: boolean; screen?: boolean }; size?: number; onLive?: () => void; liveLabel?: string }) {
  const { t } = useTranslation()
  const live = 'flex h-[18px] shrink-0 items-center rounded-pill bg-accent px-1.5 text-[10px] font-bold tracking-[.06em] text-on-accent'
  return (
    <>
      {p.screen && (onLive
        ? <button type="button" onClick={onLive} title={liveLabel} aria-label={liveLabel} className={`${live} relative hover:brightness-110 before:absolute before:-inset-2 before:content-['']`}>{t('LIVE')}</button>
        : <span title={t('Sharing their screen')} className={live}>{t('LIVE')}<span className="sr-only">, {t('sharing their screen')}</span></span>)}
      {p.camera && <span title={t('Camera on')} className="flex shrink-0 text-muted"><CameraIcon size={size + 1} /><span className="sr-only">{t('camera on')}</span></span>}
    </>
  )
}

/**
 * A call's name pill (0.9.13): the same on every tile, over a camera or under
 * an avatar, in the theme's own dark at 80% with its own text color. Its look
 * only: beside it write `flex` (or what hides it), the weight and where it
 * sits, never a class that changes one of these.
 */
export const namePill = 'h-7 items-center gap-1.5 rounded-pill border border-pill-line bg-pill/80 px-2.5 text-[13px] text-on-pill'

/**
 * Muted / deafened after someone's name: their own in grey, a moderator's
 * (for everyone, 3.11) in red. On the name pill grey and red don't read:
 * their own takes the pill's text color, a moderator's the pill's red.
 */
export function StateIcons({ p, size = 13, onPill }: { p: { muted: boolean; deafened: boolean; serverMuted?: boolean; serverDeafened?: boolean }; size?: number; onPill?: boolean }) {
  const { t } = useTranslation()
  const own = onPill ? 'flex shrink-0' : 'flex text-muted'
  const theirs = onPill ? 'flex shrink-0 text-pill-danger' : 'flex text-danger'
  if (p.serverDeafened) return <span title={t('Deafened by a moderator')} className={theirs}><HeadphonesOffIcon size={size} /><span className="sr-only">{t('deafened by a moderator')}</span></span>
  if (p.deafened) return <span title={t('Deafened')} className={own}><HeadphonesOffIcon size={size} /><span className="sr-only">{t('deafened')}</span></span>
  if (p.serverMuted) return <span title={t('Muted by a moderator')} className={theirs}><MicOffIcon size={size} /><span className="sr-only">{t('muted by a moderator')}</span></span>
  if (p.muted) return <span title={t('Muted')} className={own}><MicOffIcon size={size} /><span className="sr-only">{t('muted')}</span></span>
  return null
}

/** How someone is in a call, in words (for screen readers and labels). */
export function voiceStateWords(p: { muted: boolean; deafened: boolean; serverMuted?: boolean; serverDeafened?: boolean }, speaking: boolean) {
  const t = i18n.t.bind(i18n)
  return speaking ? t('speaking') : p.serverDeafened ? t('deafened by a moderator') : p.deafened ? t('deafened')
    : p.serverMuted ? t('muted by a moderator') : p.muted ? t('muted') : t('listening')
}
