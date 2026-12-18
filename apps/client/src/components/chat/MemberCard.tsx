import { NICKNAME_MAX, liveStatus } from '@slandr/shared'
import { StatusLine, clearsIn } from '../people/CustomStatus'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useDmStore } from '../../stores/dmStore'
import { Permissions } from '@slandr/shared'
import { api, ApiError } from '../../lib/api'
import type { Member, ServerProfile } from '../../lib/types'
import { useAuthStore } from '../../stores/authStore'
import { useAdminView, useCan, useChannelCan, useServerStore } from '../../stores/serverStore'
import { BanDialog, DeleteRecentDialog } from '../dialogs/ModerationDialogs'
import { usePeopleStore } from '../../stores/peopleStore'
import { ProfileBand } from './ProfileBand'
import { useFriendStore } from '../../stores/friendStore'
import { BlockDialog } from '../dialogs/BlockDialog'
import { usePeopleActions } from '../friends/usePeopleActions'
import { AdminCardSection } from './AdminCardSection'
import { useCanOpenInstanceAdmin } from '../../lib/instanceAccess'
import { usePresence } from '../../stores/presenceStore'
import { timeAgo } from '../../lib/time'
import { Sheet } from '../ui/Sheet'
import { useDesktop } from '../../lib/media'
import { useOverlay } from '../../lib/overlays'
import { menuKeys, takeMenu } from '../layout/useMenu'
import { Modal, primaryButton, reach, secondaryButton } from '../ui/Modal'
import { ReportDialog, TimeoutDialog } from '../dialogs/ReportDialog'
import { shortDateYear } from '../../lib/clock'
import { DemoNote, DemoStatusLine, isDemoAccount } from '../people/DemoAccount'
import { useHeldBadges } from '../../lib/badges'
import { BadgeRow } from '../badges/BadgeRow'
import { ownerOf, useOwnerTitle } from '../../lib/ownerTitle'
import { GiveBadgeMenu } from '../badges/GiveBadgeMenu'

/**
 * Whether you may remove or ban this member: the rank rule (only below your
 * highest role; the Principal over everyone, nobody over the Principal). The
 * server checks it too.
 */
function useOutranks(serverId: string, member: Member) {
  const me = useAuthStore((s) => s.user?.id)
  const access = useServerStore((s) => s.access[serverId])
  if (!access || member.id === me || member.isOwner) return false
  if (access.isOwner) return true
  return (member.role?.position ?? 0) < (access.rank ?? 0)
}

/**
 * Someone in the members panel, opened: who they are and, for moderators
 * who outrank them, Remove and Ban (3.7). Anchored beside their row.
 */
export function MemberCard({ serverId, serverName, member, anchor, sheet, onClose }: {
  serverId: string
  serverName: string
  member: Member
  anchor: DOMRect
  // The list it was opened from is a sheet (under 1024 px): the card is one too
  sheet?: boolean
  onClose: () => void
}) {
  const { t } = useTranslation()
  const card = useRef<HTMLDivElement>(null)
  const desktop = useDesktop()
  // "Principal of …" in the server's own word for its owner (0.9.20)
  const titled = useOwnerTitle(serverId)
  // The card's form follows the list's: a sheet where the list is one (and on any phone), a card beside the row otherwise
  const asSheet = sheet || !desktop
  const [top, setTop] = useState(anchor.top)
  const [right, setRight] = useState(window.innerWidth - anchor.left + 12)
  const [dialog, setDialog] = useState<'remove' | 'ban' | 'block' | 'report' | 'timeout' | 'nickname' | 'recent' | 'badges' | null>(null)
  // What the card was opened from (a member's row), read while drawing. A dialog opened from the card takes the card's
  // place and closes everything when it closes: the card's stops are gone by then and, after a walk through them, so
  // is the overlays' memory of the row (it keeps eight). The keyboard, left on the page, goes back to the row from here.
  const [opener] = useState(() => (document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null))
  useEffect(() => () => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (document.activeElement === document.body && opener?.isConnected && !opener.closest('[inert]')) opener.focus({ preventScroll: true })
    }))
  }, [opener])
  const outranks = useOutranks(serverId, member)
  // A report from a server is between its members: an instance Admin looking in reports from Instance admin instead
  const lookingIn = !!useAdminView(serverId)
  const isMe = useAuthStore((s) => s.user?.id) === member.id
  const navigate = useNavigate()
  const presence = usePresence(member.id, member)
  // A direct message with them (2.3).
  const message = async () => {
    const channelId = await useDmStore.getState().open(member.id)
    onClose()
    navigate(`/dms/${channelId}`)
  }
  // A demo account (0.9.19): no online status, no Message or Add friend; Report stays
  const demo = isDemoAccount(member)
  const { about: accountAbout, relation, more, setMore, friendButton, unfriend, unblock } = usePeopleActions(member.id, isMe, demo)
  // Their badges here (0.9.19): the instance's, then this server's. Bots and demo accounts hold none.
  const badges = useHeldBadges(member.id, serverId, !!member.bot || demo)
  // Their About here (0.7.7): the server's own, else the account's.
  const about = member.bio !== undefined ? member.bio : accountAbout
  const admin = useCanOpenInstanceAdmin()
  const canKick = useCan(serverId, Permissions.KICK_MEMBERS) && outranks
  // Its own permission since 0.9.11 (it was Kick members')
  const canTimeOut = useCan(serverId, Permissions.TIMEOUT_MEMBERS) && outranks
  const canBan = useCan(serverId, Permissions.BAN_MEMBERS) && outranks
  // Deleting their recent messages (0.9.12): for whoever deletes other people's messages somewhere here, when the person's highest role is below theirs, or they hold none above @everyone.
  // (A yes or no from the store, never a list made anew each time: that would draw the card again without end.)
  const moderatesSome = useServerStore((st) => !!st.channels[serverId]?.some((c) => c.moderator))
  const canClean = (useCan(serverId, Permissions.MANAGE_MESSAGES) || moderatesSome) && !isMe && !member.isOwner && (outranks || !member.role)
  const { channelId: openChannelId } = useParams()
  const openChannel = useServerStore((st) => st.channels[serverId]?.find((c) => c.id === openChannelId))
  const managesHere = useChannelCan(serverId, openChannelId ?? '', Permissions.MANAGE_MESSAGES)
  const hereChannel = openChannel && openChannel.type !== 'category' && (managesHere || openChannel.moderator) ? { id: openChannel.id, name: openChannel.name } : null
  // Their nickname or whole server profile (0.7.7): Manage nicknames, below you.
  const canNick = useCan(serverId, Permissions.MANAGE_NICKNAMES) && outranks && !isMe && !member.isOwner
  // The server's own badges (0.9.19, 19.44-5): whoever gives roles, to any member (themselves too), but bots and demo accounts
  const canBadge = useCan(serverId, Permissions.MANAGE_ROLES) && !member.bot && !demo && !lookingIn

  // Keep it on screen when the row is near the bottom, and again whenever it grows: an Admin's Instance section lands
  // after the card is up. Never taller than the window less its margins; past that it scrolls inside.
  useLayoutEffect(() => {
    const el = card.current
    if (!el) return
    const place = () => {
      el.style.maxHeight = `${window.innerHeight - 24}px`
      el.style.overflowY = 'auto'
      // Above the message box where it fits there (the box is what the card used to lie over for a row low in the list)
      // (a forum post's reply box is not in .chat-clear: the box itself there)
      const box = el.closest('.chat-frame')?.querySelector('.chat-clear, main .composer-room')?.getBoundingClientRect()
      const floor = box && box.top - 8 - el.offsetHeight >= 12 ? box.top - 8 : window.innerHeight - 12
      setTop(Math.max(12, Math.min(anchor.top, floor - el.offsetHeight)))
      // Beside the row, in the chat's column: 8 px clear of the panel the row is in, never across its edge
      const panel = el.closest('aside')?.getBoundingClientRect()
      // Never off the window's left (a panel drawn wide in a window barely wide enough for both)
      setRight(Math.min(window.innerWidth - el.offsetWidth - 12, window.innerWidth - (panel ? panel.left - 8 : anchor.left - 12)))
    }
    place()
    window.addEventListener('resize', place)
    // Its size, not its place. Moved in the frame it grew in (flushSync), or it is drawn once running off the bottom.
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => flushSync(place))
    watch?.observe(el)
    return () => { window.removeEventListener('resize', place); watch?.disconnect() }
  }, [anchor.top, anchor.left, asSheet])

  if (dialog === 'remove') return <RemoveDialog serverId={serverId} serverName={serverName} member={member} onClose={onClose} />
  if (dialog === 'ban') return <BanDialog serverId={serverId} serverName={serverName} member={member} onClose={onClose} />
  if (dialog === 'recent') return <DeleteRecentDialog serverId={serverId} member={member} channel={hereChannel} onClose={onClose} />
  if (dialog === 'block') return <BlockDialog userId={member.id} name={member.name} serverName={serverName} onClose={onClose} />
  if (dialog === 'report') return <ReportDialog serverName={serverName} onClose={onClose} target={{ kind: 'user', userId: member.id, name: member.name, serverId }} />
  if (dialog === 'nickname') return <NicknameDialog serverId={serverId} serverName={serverName} member={member} onClose={onClose} />
  if (dialog === 'badges') return <GiveBadgeMenu serverId={serverId} place={serverName} person={{ id: member.id, name: member.name }} as={asSheet ? 'sheet' : 'dialog'} onClose={onClose} />
  if (dialog === 'timeout') return <TimeoutDialog serverId={serverId} serverName={serverName} userId={member.id} name={member.name} onClose={onClose} />

  const body = (
    <>
        {/* The band runs to the edges of what holds it: the sheet's 24 px of padding, the card's 16 */}
        <div className={asSheet ? '-mx-6' : '-mx-4'}>
          <ProfileBand id={member.id} name={member.name} image={member.image} accent={member.accent} banner={member.banner} bannerColor={member.bannerColor} bannerDesign={member.bannerDesign} bot={member.bot}
            sub={demo ? t('Demo account in {{server}}', { server: serverName }) : member.isOwner ? ownerOf(titled, serverName) : member.role ? t('{{role}} in {{server}}', { role: member.role.name, server: serverName }) : t('Member in {{server}}', { server: serverName })} onClose={onClose}
            badges={badges && <BadgeRow badges={badges} serverName={serverName} />} />
        </div>
        {member.nickname && member.accountName && <p className="mt-2 text-sm text-muted">{t('{{name}}, on {{host}}', { name: member.accountName, host: window.location.hostname })}</p>}
        {isMe && (
          <Link to={`/settings/profile?server=${serverId}`} onClick={onClose} className="mt-2 inline-block text-sm font-semibold text-accent no-underline hover:underline">{t('Edit your profile in {{server}}', { server: serverName })}</Link>
        )}
        {demo ? <DemoStatusLine /> : (
          <p className="mt-3 flex items-center gap-2 text-sm">
            <span className={`h-2.5 w-2.5 rounded-full ${presence.status === 'online' ? 'bg-[#3f9d6b]' : presence.status === 'away' ? 'bg-[#9a9384]' : 'shadow-[inset_0_0_0_2px_#9a9384]'}`} />
            {/* presenceLine's two parts, each its own phrase (never a translated line cut at its ·) */}
            <span className="font-semibold">{presence.status === 'online' ? t('Online') : presence.status === 'away' ? t('Away') : t('Offline')}</span>
            {presence.status === 'away' && presence.lastActiveAt && <span className="text-muted">{t('active {{ago}}', { ago: timeAgo(presence.lastActiveAt) })}</span>}
          </p>
        )}
        {presence.status !== 'offline' && liveStatus(member.customStatus) && (
          <div className="mt-2.5 rounded-xl bg-selected px-3 py-2.5 text-sm">
            <StatusLine status={member.customStatus} className="whitespace-normal" />
            {member.customStatus?.expiresAt && <span className="mt-0.5 block text-xs text-muted">{clearsIn(member.customStatus)}</span>}
          </div>
        )}
        <p className="mt-2 text-[13px] text-muted">
          {t('Joined {{date}}', { date: shortDateYear(member.joinedAt) })}
        </p>
        {about && (
          <>
            <div className="mt-3.5 text-[12px] font-semibold uppercase tracking-[.08em] text-muted">{t('About')}</div>
            <p className="mt-1 whitespace-pre-line break-words text-sm leading-relaxed">{about}</p>
          </>
        )}
        {demo && !isMe && <DemoNote serverId={serverId} />}
        {!isMe && (
          <div className="mt-4 flex gap-2">
            {demo ? (
              // In place of Message and Add friend, Report itself (not for an Admin looking in)
              !lookingIn && (
                <button onClick={() => setDialog('report')} className="flex h-11 flex-1 items-center justify-center gap-2 rounded-pill border border-edge text-sm font-semibold hover:bg-hover md:h-10">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 21V4h11l-1.5 4L16 12H5" /></svg>
                  {t('Report…')}
                </button>
              )
            ) : (
              <button onClick={() => void message()} className="flex h-11 flex-1 items-center justify-center gap-2 rounded-pill border border-edge text-sm font-semibold hover:bg-hover md:h-10">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z" /></svg>
                {t('Message')}
              </button>
            )}
            {/* A bot (0.8.0) has no friends: message it instead. */}
            {!member.bot && friendButton}
            <button onClick={() => setMore(!more)} aria-label={t('More for {{name}}', { name: member.name })} aria-expanded={more}
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-pill border border-edge hover:bg-hover md:h-10 md:w-10 ${more ? 'bg-selected' : ''}`}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
            </button>
          </div>
        )}
        {relation?.state === 'received' && (
          <p className="mt-2 text-[13px] text-muted">{t('{{name}} wants to be friends.', { name: member.name })}{' '}
            {/* Accept is 8 px above it: on a phone its 44 px start there and run down, short of the menu under it (0.9.13) */}
            <button onClick={() => void useFriendStore.getState().dropRequest(member.id).then(relation.reload)} className={`${reach} font-semibold underline before:inset-x-0 before:-top-2 before:h-11`}>{t('Decline')}</button>
          </p>
        )}
        {more && (
          <div ref={takeMenu} onKeyDown={(e) => menuKeys(e, () => setMore(false))} role="menu" aria-label={t('More for {{name}}', { name: member.name })} className="mt-2.5 rounded-xl border border-line bg-panel p-1.5">
            {relation?.state === 'friends' && (
              <button role="menuitem" onClick={() => void unfriend()} className="flex h-11 w-full items-center rounded-lg px-2.5 text-left text-sm font-medium row-bar hover:bg-hover">{t('Remove friend')}</button>
            )}
            {!lookingIn && !demo && <button role="menuitem" onClick={() => setDialog('report')} className="flex h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm font-medium row-bar hover:bg-hover">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 21V4h11l-1.5 4L16 12H5" /></svg>
              {t('Report {{name}}…', { name: member.name })}
            </button>}
            {relation?.blocked ? (
              <button role="menuitem" onClick={() => void unblock()} className="flex h-11 w-full items-center rounded-lg px-2.5 text-left text-sm font-medium row-bar hover:bg-hover">{t('Unblock {{name}}', { name: member.name })}</button>
            ) : !lookingIn && (
              // Not for an Admin looking in (0.9.18): a block needs a link, and looking in isn't one
              <button role="menuitem" onClick={() => setDialog('block')} className="flex h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm font-semibold text-danger hover:bg-danger-soft">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M6.5 6.5l11 11" /></svg>
                {t('Block {{name}}…', { name: member.name })}
              </button>
            )}
          </div>
        )}
        {(canTimeOut || canKick || canBan || canNick || canClean || canBadge) && (
          <div className="mt-4 space-y-1 border-t border-line pt-3">
            {canNick && (
              <button onClick={() => setDialog('nickname')} className="flex h-11 w-full items-center gap-3 rounded-10 px-2.5 text-left text-[15px] font-medium active:bg-hover max-md:h-14 [@media(hover:hover)]:hover:bg-hover">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="M14 6l4 4" /></svg>
                {t('Change nickname…')}
              </button>
            )}
            {canTimeOut && (
              <button onClick={() => setDialog('timeout')} className="flex h-11 w-full items-center gap-3 rounded-10 px-2.5 text-left text-[15px] font-medium active:bg-hover max-md:h-14 [@media(hover:hover)]:hover:bg-hover">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
                {t('Time out…')}
              </button>
            )}
            {canClean && (
              <button onClick={() => setDialog('recent')} className="flex h-11 w-full items-center gap-3 rounded-10 px-2.5 text-left text-[15px] font-medium active:bg-hover max-md:h-14 [@media(hover:hover)]:hover:bg-hover">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></svg>
                {t('Delete recent messages…')}
              </button>
            )}
            {canBadge && (
              <button onClick={() => setDialog('badges')} aria-haspopup="dialog" className="flex h-11 w-full items-center gap-3 rounded-10 px-2.5 text-left text-[15px] font-medium active:bg-hover max-md:h-14 [@media(hover:hover)]:hover:bg-hover">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 1 1 0 12a6 6 0 1 1 0-12M8.6 13.9L7 21l5-2.6 5 2.6-1.6-7.1" /></svg>
                <span className="flex-1">{t('Give a badge…')}</span>
              </button>
            )}
            {canKick && (
              <button onClick={() => setDialog('remove')} className="flex h-11 w-full items-center gap-3 rounded-10 px-2.5 text-left text-[15px] font-medium active:bg-hover max-md:h-14 [@media(hover:hover)]:hover:bg-hover">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.5 3-6 6.5-6s6.5 2.5 6.5 6M16 11h6" /></svg>
                {t('Remove from server…')}
              </button>
            )}
            {canBan && (
              <button onClick={() => setDialog('ban')} className="flex h-11 w-full items-center gap-3 rounded-10 px-2.5 text-left text-[15px] font-medium text-danger active:bg-danger-soft max-md:h-14 [@media(hover:hover)]:hover:bg-danger-soft">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M6.5 6.5l11 11" /></svg>
                {t('Ban…')}
              </button>
            )}
          </div>
        )}
        {admin && !isMe && <AdminCardSection userId={member.id} name={member.name} />}
    </>
  )
  // A phone, and any window where the list is a sheet (768 to 1023 px): the card rises from the bottom, as a sheet of
  // its own. The list steps out while it is up and is back when it closes (lib/overlays). Beside a row of a sheet as
  // wide as the window there is no room for a card: it stood over the list's rows, and once the card became an
  // overlay (K07) the list stepping out carried it off the window with it.
  if (asSheet) return <Sheet flush label={t('Profile: {{name}}', { name: member.name })} onClose={onClose}><div className="overflow-hidden px-6 pb-2">{body}</div></Sheet>
  return (
    <CardOverlay onClose={onClose}>
      <div className="fixed inset-0 z-40" onMouseDown={onClose} aria-hidden="true" />
      <div ref={card} role="dialog" aria-label={t('Profile: {{name}}', { name: member.name })}
        style={{ top, right }}
        className="fixed z-50 w-[328px] overflow-hidden rounded-2xl border border-edge bg-surface px-4 pb-4 shadow-lift-1 animate-from-right">
        {body}
      </div>
    </CardOverlay>
  )
}

/** The card on a computer is an overlay as a dialog is (K07): the keyboard goes to its first control (Close profile), Tab stays inside, Escape closes it and the keyboard goes back to the row. */
function CardOverlay({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null)
  useOverlay(root, onClose, true)
  // data-leave: the wrapper is what leaves the page, and the card inside it plays its way out (lib/leave)
  return <div ref={root} data-leave>{children}</div>
}

export function RemoveDialog({ serverId, serverName, member, onClose }: { serverId: string; serverName: string; member: Member; onClose: () => void }) {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const remove = async () => {
    setBusy(true)
    setError('')
    try {
      await api.delete(`/api/servers/${serverId}/members/${member.id}`)
      onClose()
    } catch (err) {
      setBusy(false)
      setError(err instanceof ApiError ? err.message : t('Could not remove them.'))
    }
  }
  return (
    <Modal title={t('Remove {{name}}?', { name: member.name })} onClose={onClose}>
      <p className="text-[15px] text-muted">{t('They leave {{server}} now. They can rejoin with a new invite.', { server: serverName })}</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex justify-end gap-3">
        <button className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
        <button className={primaryButton} disabled={busy} onClick={() => void remove()}>{busy ? t('Removing…') : t('Remove')}</button>
      </div>
    </Modal>
  )
}

// A ban with a length, and deleting someone's recent messages (0.9.12), live with the other dialogs for acting on one person.
export { BanDialog }

/** Someone's nickname in this server, or their whole server profile cleared (0.7.7): Manage nicknames. */
export function NicknameDialog({ serverId, serverName, member, onClose }: { serverId: string; serverName: string; member: Member; onClose: () => void }) {
  const { t } = useTranslation()
  const [nickname, setNickname] = useState(member.nickname ?? '')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const accountName = member.accountName ?? member.name
  const send = async (body: { nickname?: string | null; clearProfile?: boolean }) => {
    setBusy(true); setError('')
    try {
      const { profile } = await api.put<{ profile: ServerProfile }>(`/api/servers/${serverId}/profiles/${member.id}`, body)
      usePeopleStore.getState().updateHere(serverId, profile)
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t save.'))
    } finally { setBusy(false) }
  }
  return (
    <Modal title={t('{{name}}’s nickname in {{server}}', { name: accountName, server: serverName })} onClose={onClose} width={520}>
      <div className="mb-1.5 flex items-baseline justify-between">
        <label htmlFor="their-nickname" className="text-sm font-semibold">{t('Nickname')}</label>
        <span className="text-xs text-muted">{t('{{number}} of {{total}}', { number: nickname.length, total: NICKNAME_MAX })}</span>
      </div>
      <input id="their-nickname" value={nickname} maxLength={NICKNAME_MAX} placeholder={accountName} onChange={(e) => setNickname(e.target.value)}
        className="box-border h-12 w-full rounded-10 border border-edge bg-surface px-4 text-[15px] outline-none focus:border-accent" />
      <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{t('Everyone in {{server}} sees this instead of {{name}}. They can change it back if their roles let them.', { server: serverName, name: accountName })}</p>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button type="button" disabled={busy} onClick={() => void send({ clearProfile: true })} className="h-11 px-1 text-sm font-semibold text-danger">{t('Clear their whole server profile')}</button>
        <span className="flex-1" />
        <button type="button" onClick={onClose} className={secondaryButton}>{t('Cancel')}</button>
        <button type="button" disabled={busy} onClick={() => void send({ nickname: nickname.trim() || null })} className="inline-flex h-11 items-center rounded-pill bg-accent px-6 text-[15px] font-semibold text-on-accent disabled:opacity-50">{nickname.trim() ? t('Save') : t('Reset to {{name}}', { name: accountName })}</button>
      </div>
    </Modal>
  )
}
