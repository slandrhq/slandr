import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, NavLink, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Permissions, hasPermission, tk, type Permission, type PresenceStatus } from '@slandr/shared'
import { useInstancePermission, useOffersInstanceAdmin } from '../../lib/instanceAccess'
import { DASHBOARD, InstancePermissions } from '@slandr/shared'
import { useAuthStore } from '../../stores/authStore'
import { useInstanceStore } from '../../stores/instanceStore'
import { useCan, useIsMyServer, useServerStore } from '../../stores/serverStore'
import { AdultMark } from '../channel/AgeGate'
import { CreateChannelDialog } from '../dialogs/CreateChannelDialog'
import { Avatar } from '../ui/Avatar'
import { FitText, rowName } from '../ui/FitText'
import { menuKeys, useMenu } from './useMenu'
import { api, ApiError, inBackground } from '../../lib/api'
import { Modal, inputClass, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { Switch } from '../ui/Switch'
import { ResizeHandle, useListColumn } from './Resizable'
import { ServerSwitcher } from './ServerSwitcher'
import { AnimImg } from '../ui/AnimImg'
import { MadeBanner } from '../ui/MadeBanner'
import { myAvatar } from '../../lib/avatar'
import { isInstalledApp, promptInstall } from '../../lib/pwa'
import type { Channel } from '../../lib/types'
import { VoiceBar, VoiceChannelPeople, VoiceCount, VoiceListPersonCard, useVoiceState } from '../voice/VoiceSidebar'
import { SpeakerIcon } from '../voice/icons'
import { useVoiceStore } from '../../stores/voiceStore'
import { useStatusDialog } from '../../stores/statusDialog'
import { MenuGlyph, startOf, type MenuAt } from '../ui/ContextMenu'
import { useEmojiStore } from '../../stores/emojiStore'
import { StatusLine, clearsIn, useMyStatus } from '../people/CustomStatus'
import { Sheet } from '../ui/Sheet'
import { useProblemReport } from '../ProblemReportDialog'
import { askSignOut } from '../SignOutDialog'
import { useAnyDmUnread } from '../../stores/dmStore'
import { useBreathe } from '../../lib/moments'
import { BookIcon } from './GettingStarted'
import { ForumMark } from '../forum/parts'
import { LiveTag, StageIcon } from '../voice/StageView'
import { useEventStore } from '../../stores/eventStore'
import { ChannelNotifyMenu } from '../notifications/NotifyControls'
import { mutedNow, useNotifyStore } from '../../stores/notifyStore'

function ResetBadge({ count }: { count: number }) {
  const { t } = useTranslation()
  return (
    <span role="img" aria-label={t('{{count}} password reset requests', { count, defaultValue_one: '{{count}} password reset request' })}
      className="flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[12px] font-semibold text-on-danger">{count}</span>
  )
}

// A list at module level: tk() marks each phrase for the catalog, and the menu translates it where it draws it (t(s.label))
const STATUSES: { id: PresenceStatus; label: string; detail: string }[] = [
  { id: 'online', label: tk('Online'), detail: tk('Turns to Away after 10 minutes idle') },
  { id: 'away', label: tk('Away'), detail: tk('Others see when you were last active') },
  { id: 'invisible', label: tk('Invisible'), detail: tk('Everyone sees you offline') },
]

/** Your own status as a dot: online, Away, or Invisible (a dashed ring). */
export function StatusDot({ status }: { status: PresenceStatus }) {
  if (status === 'invisible') return <span className="h-3 w-3 rounded-full border-2 border-dashed border-muted" />
  return <span className={`h-3 w-3 rounded-full ${status === 'away' ? 'bg-[#9a9384]' : 'bg-[#3f9d6b]'}`} />
}

/** Your custom status (0.7.7) at the top of your account menu: set it, or see and clear it. */
function StatusRow({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation()
  const status = useMyStatus()
  const openStatus = useStatusDialog((s) => s.setOpen)
  const updateUser = useAuthStore((s) => s.updateUser)
  const open = () => { onDone(); openStatus(true) }
  if (!status) return (
    <button role="menuitem" onClick={open} className="mb-1 flex min-h-14 w-full items-center gap-3 rounded-10 px-2.5 py-1.5 text-left row-bar hover:bg-hover">
      <span className="flex w-5 justify-center"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M8 14s1.5 2 4 2 4-2 4-2M9 9h.01M15 9h.01" /></svg></span>
      <span className="min-w-0 flex-1"><span className="block text-[15px] font-medium">{t('Set a status')}</span><span className="block text-[12px] text-muted">{t('What you’re up to, for a while')}</span></span>
    </button>
  )
  return (
    <div className="relative mb-1">
      <button role="menuitem" onClick={open} className="flex min-h-14 w-full items-center gap-3 rounded-12 bg-selected py-1.5 pl-2.5 pr-12 text-left row-bar hover:bg-hover">
        <span className="flex w-5 justify-center text-lg">{status.emoji ?? '💬'}</span>
        <span className="min-w-0 flex-1"><span className="block truncate text-[15px] font-semibold">{status.text || t('Your status')}</span><span className="block text-[12px] text-muted">{clearsIn(status)}</span></span>
      </button>
      <button type="button" aria-label={t('Clear your status')} onClick={() => { updateUser({ statusEmoji: null, statusText: null, statusExpiresAt: null }); void api.delete('/api/users/me/custom-status').catch(() => {}) }}
        className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-pill text-muted hover:bg-track hover:text-ink">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
    </div>
  )
}

/** What you can do with your account: the desktop column's menu, or a phone's sheet. */
export function AccountItems({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)!
  const updateUser = useAuthStore((s) => s.updateUser)
  const resetRequests = useInstanceStore((s) => s.resetRequests)
  const opensAdmin = useOffersInstanceAdmin()
  const answersResets = useInstancePermission(InstancePermissions.RESET_PASSWORDS)
  const navigate = useNavigate()
  // Installing (0.7.1): not from inside the installed app.
  const installed = isInstalledApp()
  // Your status (5.11): Online (Away by itself after 10 minutes idle), Away, or Invisible.
  const status = user.presenceStatus ?? 'online'
  const setStatus = (next: PresenceStatus) => {
    if (next === status) return
    updateUser({ presenceStatus: next })
    api.put('/api/users/me/status', { status: next }).catch(() => updateUser({ presenceStatus: status }))
  }
  return (
    <>
      <div className="flex items-center gap-3 p-2.5">
        <Avatar id={user.id} name={user.name} image={myAvatar(user)} size={44} />
        <span className="min-w-0">
          <span className="block truncate text-base font-semibold">{user.name}</span>
          <span className="block break-words text-[13px] text-muted">{user.email}</span>
        </span>
      </div>
      <StatusRow onDone={onDone} />
      <div className="mx-2.5 my-1.5 h-px bg-line" />
      <div id="status-label" className="px-2.5 pb-1 pt-2 text-[12px] font-semibold uppercase tracking-[.08em] text-muted">{t('Status')}</div>
      <div role="group" aria-labelledby="status-label">
        {STATUSES.map((s) => (
          <button key={s.id} role="menuitemradio" aria-checked={status === s.id} onClick={() => setStatus(s.id)}
            className={`flex min-h-14 w-full items-center gap-3 rounded-10 px-2.5 py-1.5 text-left row-bar hover:bg-hover ${status === s.id ? 'bg-selected' : ''}`}>
            <span className="flex w-5 justify-center"><StatusDot status={s.id} /></span>
            <span className="min-w-0 flex-1">
              <span className={`block text-[15px] ${status === s.id ? 'font-semibold' : 'font-medium'}`}>{t(s.label)}</span>
              <span className="block text-[12px] text-muted">{t(s.detail)}</span>
            </span>
            {status === s.id && <svg className="text-accent" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
          </button>
        ))}
      </div>
      <div className="mx-2.5 my-1.5 h-px bg-line" />
      <Link role="menuitem" to="/settings" onClick={onDone} className="flex h-12 w-full items-center gap-3 rounded-10 px-2.5 max-md:h-14 text-ink no-underline row-bar hover:bg-hover">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5" /><path d="M5 20c1.2-3.5 3.8-5 7-5s5.8 1.5 7 5" /></svg>
        <span className="text-[15px] font-medium">{t('Account settings')}</span>
      </Link>
      {!installed && (
        <button role="menuitem" onClick={() => { onDone(); void promptInstall().then((shown) => { if (!shown) navigate('/settings/install') }) }}
          className="flex h-12 w-full items-center gap-3 rounded-10 px-2.5 max-md:h-14 text-left row-bar hover:bg-hover">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M12 7v7M9 11l3 3 3-3M10.5 18.5h3" /></svg>
          <span className="text-[15px] font-medium">{t('Install the app')}</span>
        </button>
      )}
      {opensAdmin && (
        <Link role="menuitem" to={answersResets && resetRequests > 0 ? '/admin/reset-requests' : '/admin'} onClick={onDone} className="flex h-12 w-full items-center gap-3 rounded-10 px-2.5 max-md:h-14 text-ink no-underline row-bar hover:bg-hover">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z" /></svg>
          <span className="flex-1 text-[15px] font-medium">{t('Control panel')}</span>
          {resetRequests > 0 && <ResetBadge count={resetRequests} />}
        </Link>
      )}
      {/* Report a problem (0.9.19, part eleven): to the instance's Admins, with what will be sent shown first */}
      <button role="menuitem" onClick={() => { onDone(); useProblemReport.getState().show() }} className="flex h-12 w-full items-center gap-3 rounded-10 px-2.5 max-md:h-14 text-left row-bar hover:bg-hover">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 21V4M5 4h11l-2 4 2 4H5" /></svg>
        <span className="text-[15px] font-medium">{t('Report a problem')}</span>
      </button>
      <button role="menuitem" onClick={() => { onDone(); void askSignOut() }} className="flex h-12 w-full items-center gap-3 rounded-10 px-2.5 max-md:h-14 text-left row-bar hover:bg-hover">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 4H5v16h4M16 8l4 4-4 4M20 12H9" /></svg>
        <span className="text-[15px] font-medium">{t('Sign out')}</span>
      </button>
    </>
  )
}

/**
 * The phone drawer's first row (2.15): the way to the dashboard (Home in the code), with unread direct messages. Its
 * glyph in a soft tile since 0.9.19, not the mark: the phone's top bar wears the mark just above it.
 */
function DrawerHome() {
  const { t } = useTranslation()
  const dmUnread = useAnyDmUnread()
  return (
    <Link to="/home" className="mb-1.5 flex h-14 shrink-0 items-center gap-3 rounded-xl px-2.5 text-ink no-underline row-bar hover:bg-hover">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-10 bg-accent-soft text-accent-ink"><MenuGlyph icon="dashboard" size={20} /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-base font-semibold">{t(DASHBOARD)}</span>
        <span className="block truncate text-[13px] text-muted">{t('Messages, friends, your servers')}</span>
      </span>
      {dmUnread && <span role="img" className="h-2.5 w-2.5 rounded-full bg-accent" aria-label={t('Unread direct messages')} />}
    </Link>
  )
}

/** A dot on your avatar while password resets wait for you. */
function useResetDot() {
  const resetRequests = useInstanceStore((s) => s.resetRequests)
  const answersResets = useInstancePermission(InstancePermissions.RESET_PASSWORDS)
  return answersResets && resetRequests > 0
}

/**
 * Your account at the foot of the channel column (desktop). Your name shrinks
 * before it's cut (0.9.16, FitText): 15 px, 14, then the row compacts (your
 * picture 32 px, the gap closed, your status line 12 px: the fit-compact:
 * variant, read from the name's data-fit-compact), then 13, and only then the
 * ellipsis. The row stays 56 px tall, and the chevron where it was.
 */
export function AccountMenu() {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)
  const myStatus = useMyStatus()
  const dot = useResetDot()
  const { open, setOpen, ref } = useMenu<HTMLDivElement>()
  if (!user) return null

  return (
    <div ref={ref} className="relative">
      <button
        aria-label={t('Account: {{name}}', { name: user.name })}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={`fit-bar flex h-14 w-full items-center gap-3 rounded-10 px-2.5 text-left fit-compact:gap-2 ${open ? 'bg-selected' : 'hover:bg-hover'}`}
      >
        {/* Your picture is 36 px, and 32 once the row compacts: sized by its box, its letter with it (Avatar's fill) */}
        <span className="relative flex h-9 w-9 text-[14.4px] fit-compact:h-8 fit-compact:w-8 fit-compact:text-[12.8px]">
          <Avatar id={user.id} name={user.name} image={myAvatar(user)} fill />
          {dot && <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-sidebar bg-danger" />}
        </span>
        {/* The name keeps its line at 15 px's height as it steps, so the status line under it holds still */}
        <span className="min-w-0 flex-1"><FitText text={user.name} own steps={rowName} className="block font-semibold leading-[22.5px]" /><StatusLine status={myStatus} className="fit-sub text-[13px] text-muted fit-compact:text-[12px]" /></span>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
          className={`text-muted transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true"><path d="M6 15l6-6 6 6" /></svg>
      </button>
      {open && (
        <div role="menu" aria-label={t('Account: {{name}}', { name: user.name })} className="absolute bottom-16 left-0 z-40 w-[260px] rounded-2xl border border-edge bg-surface p-2 shadow-lift-1 animate-from-bottom">
          <AccountItems onDone={() => setOpen(false)} />
        </div>
      )}
    </div>
  )
}

/** Your avatar at the end of a phone's header: your account in a sheet. */
export function AccountButton() {
  const { t } = useTranslation()
  const user = useAuthStore((s) => s.user)
  const dot = useResetDot()
  const [open, setOpen] = useState(false)
  if (!user) return null
  return (
    <>
      <button aria-label={t('Account: {{name}}', { name: user.name })} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}
        className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-pill hover:bg-hover compact:w-10">
        {/* Your picture is 32 px, and 28 in a compact bar (0.9.16, PhoneBar.tsx): sized by its box, its letter with it */}
        <span className="flex h-8 w-8 text-[12.8px] compact:h-7 compact:w-7 compact:text-[11.2px]"><Avatar id={user.id} name={user.name} image={myAvatar(user)} fill /></span>
        {dot && <span aria-hidden="true" className="absolute right-1 top-1 h-3 w-3 rounded-full border-2 border-paper bg-danger" />}
      </button>
      {open && (
        <Sheet label={t('Account: {{name}}', { name: user.name })} role="menu" onClose={() => setOpen(false)}>
          <AccountItems onDone={() => setOpen(false)} />
        </Sheet>
      )}
    </>
  )
}

/** The channel list: a resizable column, or (drawer) the phone's slide-in panel with the server menu on top. */
export function ChannelSidebar({ serverId, drawer }: { serverId: string; drawer?: boolean }) {
  const { t } = useTranslation()
  // The header's row: the column is never narrower than it needs (0.9.18)
  const head = useRef<HTMLDivElement>(null)
  const column = useListColumn(!drawer, head)
  const channels = useServerStore((s) => s.channels[serverId])
  const serverName = useServerStore((s) => s.servers.find((x) => x.id === serverId)?.name)
  // The server's banner at the top of the list (0.9.18), when its Server settings turn that on
  const banner = useServerStore((s) => { const x = s.servers.find((y) => y.id === serverId); return x?.bannerInApp && x.bannerUrl ? x.bannerUrl : null })
  // …or the one made in the app (0.9.21), where there's no picture
  const madeBanner = useServerStore((s) => { const x = s.servers.find((y) => y.id === serverId); return x?.bannerInApp && !x.bannerUrl ? x.bannerDesign ?? null : null })
  const bannerRef = useRef<HTMLDivElement | null>(null)
  const breathe = useBreathe()
  const loadChannels = useServerStore((s) => s.loadChannels)
  const mine = useIsMyServer(serverId)
  const canManage = useCan(serverId, Permissions.MANAGE_CHANNELS)
  const reorderChannels = useServerStore((s) => s.reorderChannels)
  const setFolded = useServerStore((s) => s.setFolded)
  const setCompact = useServerStore((s) => s.setCompact)
  // Who is in each voice channel: the avatars-or-list toggle shows once someone is (0.7.7).
  const inVoice = useVoiceStore((s) => s.participants)
  const stages = useVoiceStore((s) => s.stages)
  // People in one call (0.9.18, slice 7b): the instance's number for any one call, shown beside a call that reached it
  const peopleCeiling = useServerStore((s) => s.access[serverId]?.channelPeopleCeiling)
  // The server's own emoji (0.7.7), for its messages, reactions and pickers.
  const emojiLoaded = useEmojiStore((s) => !!s.byServer[serverId])
  useEffect(() => { if (!emojiLoaded && serverId) inBackground(useEmojiStore.getState().load(serverId)) }, [emojiLoaded, serverId])
  const active = useServerStore((s) => (s.activeChannel?.serverId === serverId ? s.activeChannel.channelId : null))
  // Creating a channel (in a category) or a category (0.7.5)
  const [creating, setCreating] = useState<{ parentId: string | null } | null>(null)
  const [creatingCategory, setCreatingCategory] = useState(false)
  const [adding, setAdding] = useState(false)
  // Reordering (channel managers): drag a channel or a category, or Alt+↑/↓ on it.
  const [dragging, setDragging] = useState<{ id: string; category: boolean } | null>(null)
  const [dropAt, setDropAt] = useState<{ parent: string | null; index: number } | null>(null)
  // A channel dropped in another category: follow its permissions, or keep its own?
  const [moving, setMoving] = useState<{ ids: string[]; id: string; parent: string | null } | null>(null)
  const [announce, setAnnounce] = useState('')
  // Muting (0.7.5): a channel's own, or the whole server's. Its menu opens on
  // right-click, or pressing and holding it on a phone.
  const own = useNotifyStore((s) => s.channels)
  const serverMuted = useNotifyStore((s) => mutedNow(s.servers[serverId]?.mutedUntil))
  const [menuFor, setMenuFor] = useState<{ channel: Channel; at: MenuAt | null; sheet: boolean } | null>(null)
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Categories (0.7.5): channels outside any category first, then each
  // category with its channels, all in position order.
  const all = channels ?? []
  const categories = all.filter((c) => c.type === 'category')
  const inCategory = (parent: string | null) => all.filter((c) => c.type !== 'category' && (parent === null
    ? !c.parentId || !categories.some((k) => k.id === c.parentId) : c.parentId === parent))
  const loose = inCategory(null)
  const flatten = (groups: Map<string | null, string[]>, order: string[]) =>
    [...(groups.get(null) ?? []), ...order.flatMap((id) => [id, ...(groups.get(id) ?? [])])]
  const groupsNow = () => new Map<string | null, string[]>([[null, loose.map((c) => c.id)], ...categories.map((k) => [k.id, inCategory(k.id).map((c) => c.id)] as [string, string[]])])
  const voiceOn = useVoiceState(serverId)
  const navigate = useNavigate()
  // Why a one-click join didn't happen, under that channel for a moment
  const [voiceNote, setVoiceNote] = useState<{ channelId: string; text: string } | null>(null)
  // Someone under a voice channel, right-clicked: their card, as the call's screen shows it
  const [voiceCard, setVoiceCard] = useState<{ channel: Channel; userId: string; rect: DOMRect } | null>(null)
  const closeVoiceCard = useCallback(() => setVoiceCard(null), [])
  useEffect(() => {
    if (!voiceNote) return
    const timer = setTimeout(() => setVoiceNote(null), 5000)
    return () => clearTimeout(timer)
  }, [voiceNote])

  /**
   * Joins a voice channel from the list, unless you're in it already. A
   * channel that's full, or one your roles don't let you join, says so under
   * it for a few seconds. `watch`: whose share to start watching once in.
   */
  const joinVoice = (c: Channel, watch?: string) => {
    const voiceState = useVoiceStore.getState()
    if (voiceState.connection?.channelId === c.id) { if (watch) voiceState.watch(watch); return }
    const access = useServerStore.getState().access[serverId]
    const can = (p: Permission) => !!access && (access.isOwner || hasPermission(access.permissions, p))
    if (access && !can(Permissions.CONNECT_VOICE)) return setVoiceNote({ channelId: c.id, text: t("Your roles here don't include Join voice.") })
    const here = voiceState.participants[c.id]?.length ?? 0
    if (c.memberLimit && here >= c.memberLimit && !can(Permissions.MOVE_MEMBERS) && !c.moderator) {
      return setVoiceNote({ channelId: c.id, text: t('{{channel}} is full. Try again when someone leaves.', { channel: c.name }) })
    }
    // People in one call (0.9.18, slice 7b): the instance's number for any one call, which nobody passes
    const ceiling = c.type === 'voice' ? access?.channelPeopleCeiling : undefined
    if (ceiling && here >= ceiling) return setVoiceNote({ channelId: c.id, text: t('{{channel}} is full: one call here takes {{count}} people at most. Try again when someone leaves.', { channel: c.name, count: ceiling }) })
    setVoiceNote(null)
    void voiceState.join(serverId, c.id, { listenOnly: !!access && !can(Permissions.SPEAK), watch })
  }

  // Desktop: one click on a voice channel opens its page and joins it (through
  // 0.9.8 it joined and left you where you were). Phones open the page and
  // join from there (3.26). The link does the opening.
  const quickJoin = (e: React.MouseEvent, c: Channel) => {
    if (drawer || !voiceOn || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    joinVoice(c)
  }

  // LIVE beside someone in a voice channel: straight to their share. The
  // channel's page opens, you join if you aren't in it, and their share is
  // on the stage. Your own LIVE just opens the call.
  const watchLive = (c: Channel, userId: string) => {
    navigate(`/channels/${serverId}/${c.id}`)
    if (!voiceOn) return
    joinVoice(c, userId === useAuthStore.getState().user?.id ? undefined : userId)
  }

  /** Move a channel to `index` in a category (or none); another category asks about permissions first. */
  const moveTo = (id: string, parent: string | null, index: number) => {
    const groups = groupsNow()
    const from = [...groups.entries()].find(([, ids]) => ids.includes(id))
    if (!from) return
    const [fromParent, fromIds] = from
    const target = groups.get(parent) ?? []
    let at = Math.max(0, Math.min(target.length, index))
    if (fromParent === parent) {
      const was = fromIds.indexOf(id)
      if (at > was) at -= 1
      if (at === was) return
    }
    groups.set(fromParent, fromIds.filter((x) => x !== id))
    const into = [...(groups.get(parent) ?? [])]
    into.splice(at, 0, id)
    groups.set(parent, into)
    const ids = flatten(groups, categories.map((k) => k.id))
    const name = all.find((c) => c.id === id)?.name ?? ''
    if (fromParent !== parent) return setMoving({ ids, id, parent })
    setAnnounce(t('Moved {{name}} to position {{position}} of {{total}}.', { name, position: at + 1, total: into.length }))
    reorderChannels(serverId, ids).catch(() => setAnnounce(t("Couldn't move {{name}}. The list is back as it was.", { name })))
  }
  const finishMove = (sync: boolean) => {
    if (!moving) return
    const { ids, id, parent } = moving
    setMoving(null)
    const name = all.find((c) => c.id === id)?.name ?? ''
    // Two whole sentences, not "no category" put into one: a translation can't follow a piece
    const into = parent ? categories.find((k) => k.id === parent)?.name : null
    setAnnounce(into != null ? t('Moved {{name}} into {{category}}.', { name, category: into }) : t('Moved {{name}} into no category.', { name }))
    reorderChannels(serverId, ids, { parents: { [id]: parent }, syncPermissions: sync && !!parent }).catch(() => setAnnounce(t("Couldn't move {{name}}. The list is back as it was.", { name })))
  }
  const moveCategory = (id: string, index: number) => {
    const order = categories.map((k) => k.id)
    const from = order.indexOf(id)
    let at = Math.max(0, Math.min(order.length, index))
    if (at > from) at -= 1
    if (from < 0 || at === from) return
    order.splice(from, 1)
    order.splice(at, 0, id)
    const name = categories[from].name
    setAnnounce(t('Moved {{name}} to position {{position}} of {{total}}.', { name, position: at + 1, total: order.length }))
    reorderChannels(serverId, flatten(groupsNow(), order)).catch(() => setAnnounce(t("Couldn't move {{name}}. The list is back as it was.", { name })))
  }
  const fold = (k: Channel) => {
    setFolded(serverId, k.id, !k.folded)
    api.put(`/api/servers/${serverId}/channels/${k.id}/fold`, { folded: !k.folded }).catch(() => setFolded(serverId, k.id, !!k.folded))
  }

  const dropBar = (where: 'top' | 'bottom') => (
    <div className={`absolute ${where === 'top' ? '-top-[2px]' : '-bottom-[2px]'} left-1 right-1 h-[3px] rounded-full bg-accent`} aria-hidden="true" />
  )

  const row = (c: Channel, i: number, parent: string | null, list: Channel[]) => {
    const isVoice = c.type === 'voice'
    const isPages = c.type === 'pages'
    const isForum = c.type === 'forum'
    // A stage (0.9.11): shown as live, with its topic and who's there, while something is on
    const isStage = c.type === 'stage'
    const live = isStage ? stages[c.id] : undefined
    const here = !!dragging && !dragging.category && dropAt?.parent === parent
    const muted = serverMuted || mutedNow(own[c.id]?.mutedUntil)
    // What is remembered is whether the channel has something unread, muted or not: unmuting shows the dot without a breath.
    const dot = breathe(c.id, !!c.unread, !muted)
    return (
      <div key={c.id}
        className={`group relative mb-0.5 ${dragging?.id === c.id ? 'opacity-40' : muted ? 'opacity-55' : ''}`}
        onContextMenu={(e) => { e.preventDefault(); setMenuFor({ channel: c, at: { x: e.clientX, y: e.clientY, opener: e.currentTarget.querySelector('a'), keyboard: false }, sheet: !!drawer }) }}
        onKeyDown={(e) => {
          // Shift+F10 or the menu key on the channel (0.9.18): its menu, the first item focused
          if (!(e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) || !(e.target as Element).closest('a')) return
          e.preventDefault()
          setMenuFor({ channel: c, at: startOf(e.target as HTMLElement), sheet: !!drawer })
        }}
        onTouchStart={() => { hold.current = setTimeout(() => setMenuFor({ channel: c, at: null, sheet: true }), 550) }}
        onTouchEnd={() => { if (hold.current) clearTimeout(hold.current) }}
        onTouchMove={() => { if (hold.current) clearTimeout(hold.current) }}
        draggable={canManage}
        onDragStart={(e) => { e.stopPropagation(); setDragging({ id: c.id, category: false }); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.id) }}
        onDragOver={(e) => {
          if (!dragging || dragging.category) return
          e.preventDefault()
          e.stopPropagation()
          const box = e.currentTarget.getBoundingClientRect()
          setDropAt({ parent, index: e.clientY < box.top + box.height / 2 ? i : i + 1 })
        }}
        onDrop={(e) => { e.preventDefault(); e.stopPropagation(); if (dragging && dropAt) moveTo(dragging.id, dropAt.parent, dropAt.index); setDragging(null); setDropAt(null) }}
        onDragEnd={() => { setDragging(null); setDropAt(null) }}
      >
        {here && dropAt?.index === i && dropBar('top')}
        {here && dropAt?.index === i + 1 && i === list.length - 1 && dropBar('bottom')}
        <NavLink
          draggable={false}
          title={canManage ? t('Drag, or Alt+↑/↓, to move') : undefined}
          onKeyDown={(e) => {
            if (!canManage || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
            e.preventDefault()
            moveTo(c.id, parent, e.key === 'ArrowUp' ? i - 1 : i + 2)
          }}
          to={`/channels/${serverId}/${c.id}`}
          onClick={isVoice ? (e) => quickJoin(e, c) : undefined}
          aria-label={channelLabel(t, c, live?.topic)}
          className={({ isActive }) =>
            `flex h-11 items-center gap-2 rounded-lg px-2.5 text-[15px] no-underline ${isVoice && drawer && inVoice[c.id]?.length ? 'pr-11' : canManage ? 'pr-9' : ''} ${
              isActive ? 'bg-selected font-semibold text-ink' : c.unread || c.mentioned ? 'font-semibold text-ink row-bar hover:bg-hover' : 'font-medium text-ink row-bar hover:bg-hover'
            }`
          }
        >
          {isVoice || isPages || isForum || isStage
            ? <span className="flex shrink-0 text-ink-soft">{c.isPrivate ? <LockIcon /> : isPages ? <BookIcon size={16} /> : isForum ? <ForumMark gallery={c.forumLayout === 'gallery'} /> : isStage ? <StageIcon /> : <SpeakerIcon />}</span>
            : c.isPrivate ? <LockIcon /> : <span className="text-muted">#</span>}
          <span data-own="" className="min-w-0 flex-1 truncate">{c.name}</span>
          {c.ageRestricted && <AdultMark />}
          {muted && !c.mentioned && <span role="img" title={t('Muted')} aria-label={t('muted')} className="flex shrink-0 text-muted group-hover:hidden"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 9.5-4.9M18 11v5l1.5 2H8" /><path d="M10 20a2 2 0 0 0 4 0M4 4l16 16" /></svg></span>}
          {live ? <LiveTag /> : isVoice ? <span className="group-hover:hidden"><VoiceCount channelId={c.id} limit={c.memberLimit} ceiling={c.type === 'voice' ? peopleCeiling : undefined} /></span> : c.mentioned ? (
            <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-accent px-1 text-xs font-bold text-on-accent theme-glow group-hover:hidden" aria-hidden="true">@</span>
          ) : c.unread && !muted && <span ref={dot} className="h-2 w-2 shrink-0 unread-dot rounded-full bg-ink group-hover:hidden" aria-hidden="true" />}
        </NavLink>
        {live && (
          <p className="truncate pb-1.5 pl-[34px] pr-2 text-xs text-muted">
            {/* Two numbers in one sentence: named values, not a count (a message has one count to choose its form by) */}
            {t('{{topic}} · {{speakers}} on stage, {{listeners}} listening', { topic: live.topic, speakers: (inVoice[c.id] ?? []).filter((p) => live.speakers.includes(p.userId)).length, listeners: (inVoice[c.id] ?? []).filter((p) => !live.speakers.includes(p.userId)).length })}
          </p>
        )}
        {canManage && (
          <NavLink to={`/channels/${serverId}/${c.id}/settings`} aria-label={t('Settings for {{channel}}', { channel: `${isVoice || isPages || isForum || isStage ? '' : '#'}${c.name}` })} title={t('Channel settings')}
            className="absolute right-1 top-[22px] hidden h-8 w-8 -translate-y-1/2 items-center justify-center rounded-pill text-muted hover:bg-selected hover:text-ink focus-visible:flex group-hover:flex">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg>
          </NavLink>
        )}
        {isVoice && !!inVoice[c.id]?.length && (
          <button type="button" onClick={() => setCompact(serverId, c.id, !c.compact, true)} aria-pressed={!!c.compact}
            aria-label={c.compact ? t('Show {{channel}} as a list', { channel: c.name }) : t('Show {{channel}} as avatars', { channel: c.name })} title={c.compact ? t('Show as a list') : t('Show as avatars')}
            className={`absolute top-[22px] h-8 w-8 -translate-y-1/2 items-center justify-center rounded-pill text-muted hover:bg-selected hover:text-ink ${drawer ? 'right-1 flex' : `hidden focus-visible:flex group-hover:flex ${canManage ? 'right-10' : 'right-1'}`}`}>
            {c.compact
              ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11" /><circle cx="4.5" cy="6" r="1" /><circle cx="4.5" cy="12" r="1" /><circle cx="4.5" cy="18" r="1" /></svg>
              : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true"><rect x="4" y="4" width="6" height="6" rx="1.5" /><rect x="14" y="4" width="6" height="6" rx="1.5" /><rect x="4" y="14" width="6" height="6" rx="1.5" /><rect x="14" y="14" width="6" height="6" rx="1.5" /></svg>}
          </button>
        )}
        {isVoice && voiceNote?.channelId === c.id && <p role="status" className="px-2.5 pb-1.5 pl-[34px] text-[13px] leading-snug text-muted">{voiceNote.text}</p>}
        {isVoice && <VoiceChannelPeople serverId={serverId} channelId={c.id} compact={!!c.compact} large={drawer} onLive={(userId) => watchLive(c, userId)} onPerson={(p, rect) => setVoiceCard({ channel: c, userId: p.userId, rect })} />}
      </div>
    )
  }

  const category = (k: Channel, ci: number) => {
    const kids = inCategory(k.id)
    // An empty category only matters to those who arrange the list.
    if (!kids.length && !canManage) return null
    const shown = k.folded ? kids.filter((c) => c.id === active) : kids
    const quiet = (c: Channel) => serverMuted || mutedNow(own[c.id]?.mutedUntil)
    const anyNews = kids.some((c) => c.mentioned || (c.unread && !quiet(c)))
    const news = k.folded && anyNews
    // The dot stands for the channels folded away, and breathes when one of them gets something new. The channel you are
    // in keeps its row, and its own dot breathes for it: one arrival, one mark. Each folded-away channel is remembered
    // as a row is, so folding over an unread channel, unfolding and unmuting show their dots without a breath.
    const away = kids.filter((c) => !shown.includes(c))
    for (const c of away) breathe(c.id, !!c.unread)
    const newsDot = breathe.forAny(away.filter((c) => c.mentioned || !quiet(c)).map((c) => c.id))
    const headDrop = !!dragging && dragging.category && dropAt?.parent === '__categories' && dropAt.index === ci
    return (
      <section key={k.id} aria-label={k.name} className={`relative ${dragging?.id === k.id ? 'opacity-40' : ''}`}
        onDragOver={(e) => {
          if (!dragging) return
          e.preventDefault()
          if (dragging.category) {
            const box = e.currentTarget.getBoundingClientRect()
            setDropAt({ parent: '__categories', index: e.clientY < box.top + box.height / 2 ? ci : ci + 1 })
          } else if (!kids.length || k.folded) setDropAt({ parent: k.id, index: kids.length })
        }}
        onDrop={(e) => {
          e.preventDefault()
          if (dragging?.category && dropAt) moveCategory(dragging.id, dropAt.index)
          else if (dragging && dropAt) moveTo(dragging.id, dropAt.parent, dropAt.index)
          setDragging(null); setDropAt(null)
        }}>
        {headDrop && dropBar('top')}
        {!!dragging && dragging.category && dropAt?.parent === '__categories' && dropAt.index === ci + 1 && ci === categories.length - 1 && dropBar('bottom')}
        <div className="group/cat flex items-center pt-[14px]"
          draggable={canManage}
          onDragStart={(e) => { setDragging({ id: k.id, category: true }); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', k.id) }}
          onDragEnd={() => { setDragging(null); setDropAt(null) }}>
          <button aria-expanded={!k.folded} onClick={() => fold(k)}
            onKeyDown={(e) => {
              if (!canManage || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
              e.preventDefault()
              moveCategory(k.id, e.key === 'ArrowUp' ? ci - 1 : ci + 2)
            }}
            title={canManage ? t('Fold or unfold; drag, or Alt+↑/↓, to move') : t('Fold or unfold')}
            className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-left text-xs font-semibold uppercase tracking-[.08em] text-muted hover:text-ink">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
              className={`shrink-0 transition-transform ${k.folded ? '-rotate-90' : ''}`}><path d="M6 9l6 6 6-6" /></svg>
            <span className="min-w-0 truncate">{k.name}</span>
            {k.isPrivate && <span className="flex shrink-0"><LockIcon size={12} /></span>}
            {news && <span ref={newsDot} role="img" className="h-[7px] w-[7px] shrink-0 unread-dot rounded-full bg-ink" aria-label={t('Unread')} />}
          </button>
          {canManage && (
            <span className="hidden shrink-0 items-center group-focus-within/cat:flex group-hover/cat:flex">
              <button aria-label={t('Create a channel in {{category}}', { category: k.name })} title={t('Create a channel here')} onClick={() => setCreating({ parentId: k.id })}
                className="flex h-7 w-7 items-center justify-center rounded-pill text-muted hover:bg-selected hover:text-ink">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
              </button>
              <NavLink to={`/channels/${serverId}/${k.id}/settings`} aria-label={t('Settings for {{channel}}', { channel: k.name })} title={t('Category settings')}
                className="flex h-7 w-7 items-center justify-center rounded-pill text-muted hover:bg-selected hover:text-ink">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg>
              </NavLink>
            </span>
          )}
        </div>
        {!!dragging && !dragging.category && dropAt?.parent === k.id && (!kids.length || k.folded) && <div className="mx-1 h-[3px] rounded-full bg-accent" aria-hidden="true" />}
        {shown.map((c, i) => row(c, k.folded ? kids.indexOf(c) : i, k.id, kids))}
        {!kids.length && !k.folded && (<>
          <button type="button" onClick={() => setCreating({ parentId: k.id })} className="mb-0.5 flex h-11 w-full items-center gap-2 rounded-lg px-2.5 text-left text-[15px] font-medium text-muted row-bar hover:bg-hover hover:text-ink">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true" className="shrink-0"><path d="M12 5v14M5 12h14" /></svg>
            <span className="min-w-0 flex-1 truncate">{t('Create a channel')}</span>
          </button>
          {/* Only those who arrange the list see an empty category (0103-first-hour-2, E1 b): a new server's owner is told why */}
          <p className="px-2.5 pb-1.5 pl-[34px] text-[13px] leading-snug text-muted">{t("Members don't see an empty category.")}</p>
        </>)}
      </section>
    )
  }

  useEffect(() => {
    if (!channels && mine) inBackground(loadChannels(serverId))
  }, [serverId, channels, loadChannels, mine])

  const movingChannel = moving && all.find((c) => c.id === moving.id)
  const movingInto = moving?.parent ? categories.find((k) => k.id === moving.parent) : null

  return (
    <aside style={drawer ? undefined : column.style} aria-label={serverName ? t('{{server}}: channels', { server: serverName }) : t('Channels')}
      className={drawer ? 'texture-column flex min-h-0 flex-1 flex-col bg-sidebar px-3 pb-4 pt-3' : 'texture-column seam relative hidden shrink-0 flex-col bg-sidebar px-4 pb-5 md:flex md:w-[var(--column-w)]'}>
      {drawer && <DrawerHome />}
      {/* Its banner (0.9.18): the column's whole width at 3 : 1 (236 × 79 at the column's usual width), over the server's
          name in a phone's drawer; it scrolls away as the list does. The banner slides up inside a box that clips it, so
          it never paints over what's above it (the drawer's Home, the desktop app's title strip). */}
      {(banner || madeBanner) && (
        <div aria-hidden={madeBanner?.text ? undefined : 'true'} className={`shrink-0 overflow-hidden ${drawer ? '-mx-3 mb-1.5' : '-mx-4'}`}>
          <div ref={bannerRef} className="aspect-[3/1]">
            {banner ? <AnimImg src={banner} alt="" draggable={false} className="block h-full w-full object-cover" /> : madeBanner && <MadeBanner design={madeBanner} className="h-full w-full" />}
          </div>
        </div>
      )}
      {drawer ? <ServerSwitcher serverId={serverId} drawer /> : <ResizeHandle column={column} edge="right" label={t('Resize the channel list')} />}
      <div ref={head} className={`relative flex items-center justify-between px-2.5 ${drawer ? 'h-14' : 'h-[88px]'}`}>
        <h2 className={`font-display font-semibold tracking-tight ${drawer ? 'text-lg' : 'text-[26px]'}`}>{t('Channels')}</h2>
        {canManage && (
          <button aria-label={t('Create a channel or category')} title={t('Create')} aria-haspopup="menu" aria-expanded={adding} onClick={() => setAdding((a) => !a)}
            className="-mr-2 flex h-9 w-9 items-center justify-center rounded-pill text-muted hover:bg-hover hover:text-ink">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          </button>
        )}
        {adding && (
          // No wider than the column (it can be under 200 px), or it runs off the screen's left edge.
          <div role="menu" aria-label={t('Create')} className="absolute right-0 top-[calc(100%-12px)] z-20 w-56 max-w-[calc(100%+0.5rem)] rounded-2xl border border-line bg-surface p-1.5 shadow-lift-1"
            onKeyDown={(e) => menuKeys(e, () => setAdding(false))}>
            <button role="menuitem" autoFocus onClick={() => { setAdding(false); setCreating({ parentId: null }) }} className="flex h-11 w-full items-center rounded-lg px-3 text-left text-[15px] font-medium row-bar hover:bg-hover">{t('Create a channel')}</button>
            <button role="menuitem" onClick={() => { setAdding(false); setCreatingCategory(true) }} className="flex h-11 w-full items-center rounded-lg px-3 text-left text-[15px] font-medium row-bar hover:bg-hover">{t('Create a category')}</button>
          </div>
        )}
      </div>
      <EventsRow serverId={serverId} />
      <nav aria-label={t('Channels')} className={`focus-inside min-h-0 flex-1 overflow-y-auto ${drawer ? '' : 'fade-foot'}`}
        onScroll={(e) => { const b = bannerRef.current; if (b) b.style.marginTop = `-${Math.min(e.currentTarget.scrollTop, b.offsetHeight)}px` }}
        onDragOver={(e) => { if (dragging && !dragging.category && !loose.length) { e.preventDefault(); setDropAt({ parent: null, index: 0 }) } }}>
        {loose.map((c, i) => row(c, i, null, loose))}
        {categories.map((k, ci) => category(k, ci))}
      </nav>
      <p aria-live="polite" className="sr-only">{announce}</p>
      {creating && <CreateChannelDialog serverId={serverId} parentId={creating.parentId} onClose={() => setCreating(null)} />}
      {creatingCategory && <CreateCategoryDialog serverId={serverId} onClose={() => setCreatingCategory(false)} />}
      {voiceCard && <VoiceListPersonCard serverId={serverId} channel={voiceCard.channel} userId={voiceCard.userId} anchor={voiceCard.rect} onClose={closeVoiceCard} />}
      {menuFor && (
        <ChannelNotifyMenu serverId={serverId} channel={menuFor.channel} at={menuFor.at} sheet={menuFor.sheet} canManage={canManage}
          onSettings={() => navigate(`/channels/${serverId}/${menuFor.channel.id}/settings`)} onClose={() => setMenuFor(null)} />
      )}
      {moving && movingChannel && (
        <MoveIntoCategory channel={movingChannel} into={movingInto ?? null} onCancel={() => setMoving(null)} onMove={finishMove} />
      )}
      {!drawer && <VoiceBar />}
      {!drawer && <AccountMenu />}
    </aside>
  )
}

function LockIcon({ size = 14 }: { size?: number }) {
  const { t } = useTranslation()
  return <svg aria-label={t('Private')} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0 text-muted"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>
}

/** A channel row's name for a screen reader: its kind and its news, each a whole sentence of its own */
function channelLabel(t: TFunction, c: Channel, liveTopic: string | undefined): string {
  const name = c.name
  if (c.type === 'voice') return t('{{name}}, voice channel', { name })
  if (c.type === 'pages') return c.unread ? t('{{name}}, pages, updated', { name }) : t('{{name}}, pages', { name })
  if (c.type === 'forum') {
    if (c.forumLayout === 'gallery') return c.mentioned ? t('{{name}}, gallery, mentions you', { name }) : c.unread ? t('{{name}}, gallery, new posts', { name }) : t('{{name}}, gallery', { name })
    return c.mentioned ? t('{{name}}, forum, mentions you', { name }) : c.unread ? t('{{name}}, forum, new posts', { name }) : t('{{name}}, forum', { name })
  }
  if (c.type === 'stage') return liveTopic !== undefined ? t('{{name}}, stage, live: {{topic}}', { name, topic: liveTopic }) : t('{{name}}, stage', { name })
  return c.mentioned ? t('{{name}}, mentions you', { name }) : c.unread ? t('{{name}}, unread', { name }) : name
}

/** Dropping a channel in another category (4.16): follow its permissions, or keep its own. */
function MoveIntoCategory({ channel, into, onCancel, onMove }: { channel: Channel; into: Channel | null; onCancel: () => void; onMove: (sync: boolean) => void }) {
  const { t } = useTranslation()
  const [sync, setSync] = useState(true)
  const label = channel.type === 'text' ? `#${channel.name}` : channel.name
  if (!into) {
    return (
      <Modal title={t('Take {{channel}} out of its category?', { channel: label })} onClose={onCancel}>
        <p className="text-[15px] leading-relaxed text-ink-soft">{t('It keeps the permissions it has now, and goes above every category.')}</p>
        <div className="mt-6 flex justify-end gap-3"><button className={secondaryButton} onClick={onCancel}>{t('Cancel')}</button><button className={primaryButton} onClick={() => onMove(false)}>{t('Move')}</button></div>
      </Modal>
    )
  }
  const option = (value: boolean, title: string, sub: string) => (
    <label className={`mb-2 flex cursor-pointer gap-3 rounded-xl p-3.5 ${sync === value ? 'border-2 border-accent bg-accent-soft/60' : 'border border-edge bg-surface'}`}>
      <input type="radio" name="sync" checked={sync === value} onChange={() => setSync(value)} className="mt-1 accent-accent" />
      <span><span className="block text-[15px] font-semibold">{title}</span><span className="block text-[13px] text-muted">{sub}</span></span>
    </label>
  )
  return (
    <Modal title={t('Move {{channel}} into {{category}}?', { channel: label, category: into.name })} onClose={onCancel}>
      <p className="mb-4 text-[15px] leading-relaxed text-ink-soft">
        {into.isPrivate ? t('{{category}} is private. Synced, {{channel}} takes its permissions, so only those allowed in {{category}} will see it.', { channel: label, category: into.name }) : t('Synced, {{channel}} takes {{category}}’s permissions from now on.', { channel: label, category: into.name })}
      </p>
      {option(true, t('Sync with {{category}}', { category: into.name }), t('Its permissions follow the category.'))}
      {option(false, t('Keep its own permissions'), t('Everyone who sees {{channel}} now still will.', { channel: label }))}
      <div className="mt-5 flex justify-end gap-3"><button className={secondaryButton} onClick={onCancel}>{t('Cancel')}</button><button className={primaryButton} onClick={() => onMove(sync)}>{t('Move')}</button></div>
    </Modal>
  )
}

/** A new category (0.7.5): a name, and whether it's private. */
function CreateCategoryDialog({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  const [isPrivate, setPrivate] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const upsertChannel = useServerStore((s) => s.upsertChannel)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    try {
      const { channel } = await api.post<{ channel: Channel }>(`/api/servers/${serverId}/channels`, { name: name.trim(), type: 'category', ...(isPrivate && { isPrivate: true }) })
      upsertChannel({ ...channel, unread: false })
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('Could not create the category.'))
      setBusy(false)
    }
  }
  return (
    <Modal title={t('Create a category')} onClose={onClose}>
      <form onSubmit={submit}>
        <label htmlFor="category-name" className={labelClass}>{t('Name')}</label>
        <input id="category-name" className={inputClass} maxLength={100} placeholder={t('Gaming')} value={name} onChange={(e) => { setName(e.target.value); setError('') }} required />
        <div className="mt-5 flex items-center justify-between gap-6 border-y border-line py-4">
          <div>
            <div id="category-private" className="text-[15px] font-semibold">{t('Private category')}</div>
            <div className="mt-0.5 text-[13px] leading-snug text-muted">{isPrivate ? t('Only the roles and people you allow, plus those who manage channels, see it and its synced channels.') : t('Everyone sees it.')}</div>
          </div>
          <Switch labelledBy="category-private" on={isPrivate} onChange={setPrivate} />
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button type="submit" className={primaryButton} disabled={busy || !name.trim()}>{t('Create category')}</button>
        </div>
      </form>
    </Modal>
  )
}

/** Events (0.9.11), above the channels: how many are coming up, and Live while one is on. Not shown where there are none and you can't make any. */
function EventsRow({ serverId }: { serverId: string }) {
  const { t } = useTranslation()
  const events = useEventStore((s) => s.events[serverId])
  const canCreate = useEventStore((s) => !!s.canCreate[serverId])
  const load = useEventStore((s) => s.load)
  useEffect(() => { if (serverId) void load(serverId).catch(() => {}) }, [serverId, load])
  if (!events || (!events.length && !canCreate)) return null
  const live = events.some((e) => e.live)
  const coming = events.filter((e) => e.live || new Date(e.startsAt).getTime() > Date.now()).length
  return (
    <NavLink to={`/servers/${serverId}/events`} aria-label={live ? t('Events, one is live') : coming ? t('Events, {{count}} coming up', { count: coming }) : t('Events')}
      className={({ isActive }) => `mb-1 flex h-11 shrink-0 items-center gap-2 rounded-lg px-2.5 text-[15px] no-underline ${isActive ? 'bg-selected font-semibold text-ink' : 'font-medium text-ink row-bar hover:bg-hover'}`}>
      <span className="flex shrink-0 text-ink-soft"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" /></svg></span>
      <span className="min-w-0 flex-1 truncate">{t('Events')}</span>
      {live ? <LiveTag /> : coming > 0 && <span className="text-[13px] text-muted">{coming}</span>}
    </NavLink>
  )
}

