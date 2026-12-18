import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { liveStatus, type BannerDesign, type CustomStatus } from '@slandr/shared'
import { api } from '../../lib/api'
import { useDesktop } from '../../lib/media'
import { useOverlay } from '../../lib/overlays'
import { useAuthStore } from '../../stores/authStore'
import { useDmStore } from '../../stores/dmStore'
import { usePresence } from '../../stores/presenceStore'
import { ProfileBand } from '../chat/ProfileBand'
import { usePeopleActions } from '../friends/usePeopleActions'
import { Sheet } from '../ui/Sheet'
import { StatusLine } from './CustomStatus'
import { ReportDialog } from '../dialogs/ReportDialog'
import { DemoNote, DemoStatusLine, isDemoAccount } from './DemoAccount'
import { useHeldBadges } from '../../lib/badges'
import { BadgeRow } from '../badges/BadgeRow'

interface Profile { id: string; name: string; image: string | null; banner: string | null; bannerColor: string | null; bannerDesign?: BannerDesign | null; bio: string | null; bot: boolean; demo?: boolean; customStatus: CustomStatus | null; accent?: string | null }

/**
 * Someone's profile where no server is in question (0.9.18: Profile in a person's menu from a conversation or a friend's
 * row): their band, whether they're around, their status and About, and Message and the friend button, as a server's
 * member card has them. Beside where it was opened on a computer, a sheet on a phone.
 */
export function UserCard({ userId, name, image, at, onClose, serverId = null, serverName, canReport = true }: {
  userId: string; name: string; image: string | null; at: { x: number; y: number }; onClose: () => void
  // Opened from a server (its member wasn't at hand): Report goes to that server's moderators (0.9.18). Not offered to an
  // Admin looking in on a server
  serverId?: string | null; serverName?: string; canReport?: boolean
}) {
  const { t } = useTranslation()
  const desktop = useDesktop()
  const navigate = useNavigate()
  const isMe = useAuthStore((s) => s.user?.id) === userId
  const [profile, setProfile] = useState<Profile | null>(null)
  useEffect(() => { api.get<{ user: Profile }>(`/api/users/${userId}`).then((r) => setProfile(r.user)).catch(() => {}) }, [userId])
  const presence = usePresence(userId)
  // A demo account (0.9.19): no online status, no Message or Add friend; Report stays
  const demo = isDemoAccount(profile ?? { image })
  const { friendButton } = usePeopleActions(userId, isMe, demo)
  // Their badges (0.9.19): the instance's, wherever this card opens. Asked once the profile says who they are.
  const badges = useHeldBadges(userId, null, !profile || profile.bot || demo)
  // Reporting them (0.9.18): from a server, to its moderators; with no server in question, to the instance's Admins
  const [reporting, setReporting] = useState(false)
  const message = async () => {
    const channelId = await useDmStore.getState().open(userId)
    onClose()
    navigate(`/dms/${channelId}`)
  }
  const body = (
    <>
      <div className={desktop ? '-mx-4' : '-mx-6'}>
        <ProfileBand id={userId} name={profile?.name ?? name} image={profile?.image ?? image} accent={profile?.accent ?? null} banner={profile?.banner} bannerColor={profile?.bannerColor} bannerDesign={profile?.bannerDesign}
          bot={profile?.bot} sub={window.location.hostname} onClose={onClose} badges={profile && badges && <BadgeRow badges={badges} />} />
      </div>
      {demo ? <DemoStatusLine /> : (
        <p className="mt-3 flex items-center gap-2 text-sm">
          <span className={`h-2.5 w-2.5 rounded-full ${presence.status === 'online' ? 'bg-[#3f9d6b]' : presence.status === 'away' ? 'bg-[#9a9384]' : 'shadow-[inset_0_0_0_2px_#9a9384]'}`} />
          <span className="font-semibold">{presence.status === 'online' ? t('Online') : presence.status === 'away' ? t('Away') : t('Offline')}</span>
        </p>
      )}
      {presence.status !== 'offline' && liveStatus(profile?.customStatus) && (
        <div className="mt-2.5 rounded-xl bg-selected px-3 py-2.5 text-sm"><StatusLine status={profile!.customStatus} className="whitespace-normal" /></div>
      )}
      {profile?.bio?.trim() && (
        <>
          <div className="mt-3.5 text-[12px] font-semibold uppercase tracking-[.08em] text-muted">{t('About')}</div>
          <p className="mt-1 whitespace-pre-line break-words text-sm leading-relaxed">{profile.bio.trim()}</p>
        </>
      )}
      {demo && !isMe && <DemoNote elsewhere={!serverId} serverId={serverId} />}
      {!isMe && !demo && (
        <div className="mt-4 flex gap-2">
          <button onClick={() => void message()} className="flex h-11 flex-1 items-center justify-center gap-2 rounded-pill border border-edge text-sm font-semibold hover:bg-hover md:h-10">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>
            {t('Message')}
          </button>
          {!profile?.bot && friendButton}
        </div>
      )}
      {!isMe && canReport && (
        <button type="button" onClick={() => setReporting(true)} className="mt-3 inline-flex h-11 items-center gap-2 text-sm font-semibold text-ink-soft hover:text-ink md:h-9">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 21V4h11l-1.5 4L16 12H5" /></svg>
          {t('Report {{name}}…', { name: profile?.name ?? name })}
        </button>
      )}
    </>
  )
  if (reporting) return <ReportDialog serverName={serverName} onClose={onClose} target={{ kind: 'user', userId, name: profile?.name ?? name, serverId }} />
  if (!desktop) return <Sheet flush label={t('Profile: {{name}}', { name })} onClose={onClose}><div className="overflow-hidden px-6 pb-2">{body}</div></Sheet>
  return <Floating label={t('Profile: {{name}}', { name })} at={at} onClose={onClose}>{body}</Floating>
}

/** The card on a computer: beside the point it was opened at, kept on screen; an overlay as a dialog is. */
function Floating({ label, at, onClose, children }: { label: string; at: { x: number; y: number }; onClose: () => void; children: React.ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  const card = useRef<HTMLDivElement>(null)
  useOverlay(root, onClose, true)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = card.current
    if (!el) return
    const place = () => {
      const w = el.offsetWidth, h = el.offsetHeight
      const left = at.x + 12 + w > window.innerWidth - 12 ? at.x - w - 12 : at.x + 12
      setPos({ left: Math.max(12, left), top: Math.max(12, Math.min(at.y - 24, window.innerHeight - h - 12)) })
    }
    place()
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    watch?.observe(el)
    return () => watch?.disconnect()
  }, [at.x, at.y])
  return (
    <div ref={root} data-leave>
      <div className="fixed inset-0 z-40" onMouseDown={onClose} aria-hidden="true" />
      <div ref={card} role="dialog" aria-label={label} style={pos ?? { left: -9999, top: 0 }}
        className="fixed z-50 max-h-[calc(100vh-24px)] w-[328px] overflow-y-auto rounded-2xl border border-edge bg-surface px-4 pb-4 shadow-lift-1 animate-fade">
        {children}
      </div>
    </div>
  )
}
