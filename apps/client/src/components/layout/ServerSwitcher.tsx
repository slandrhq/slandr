import { ServerNotificationsDialog } from '../notifications/NotifyControls'
import { mutedNow, useNotifyStore, useServerNotify } from '../../stores/notifyStore'
import { mutedLabel } from '../../lib/mute'
import { markServerRead } from '../../lib/readState'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { api, ApiError, inBackground } from '../../lib/api'
import { useFollowedThreadsStore } from '../../stores/followedThreadsStore'
import { useCanOwnAnother, useServerStore } from '../../stores/serverStore'
import { canOpenServerSettings } from '../../lib/serverSettings'
import { Modal, dangerButton, secondaryButton } from '../ui/Modal'
import { CreateServerDialog } from '../dialogs/CreateServerDialog'
import { InviteDialog } from '../dialogs/InviteDialog'
import { JoinInviteDialog } from '../dialogs/JoinInviteDialog'
import { AskToHostDialog, hostingRow, useMyHosting } from '../hosting/Hosting'
import { HouseIcon } from '../hosting/HouseIcon'
import { useMenu } from './useMenu'
import { useMustVerify } from '../../lib/verification'
import { useAnyDmUnread } from '../../stores/dmStore'
import { useDesktop } from '../../lib/media'
import { useHeadHasMedia } from '../../lib/headMedia'
import { iconOf, type IconSource } from '../../lib/serverIcon'
import { rulesUpdated, showsWelcome, useOnboardingStore } from '../../stores/onboardingStore'
import { Sheet } from '../ui/Sheet'
import { MenuGlyph, useContextMenu } from '../ui/ContextMenu'
import { DASHBOARD } from '@slandr/shared'
import { ServerMenu } from './ServerMenu'
import { ownThemeName, ownThemeSwitch, setOwnTheme, useServerThemes } from '../../lib/serverThemes'
import { useAppearance } from '../../lib/appearance'
import { showOwnThemeToast } from './OwnThemeToast'
import { SwitchTrack } from '../ui/Switch'
import { useAuthStore } from '../../stores/authStore'
import type { ServerSummary } from '../../lib/types'
import { AnimImg } from '../ui/AnimImg'
import { FitText, barName, switchName } from '../ui/FitText'
import { MediaIcon } from '../forum/parts'
import { DemoTag, isDemoServer } from '../ui/DemoTag'

type Dialog = 'invite' | 'create' | 'join' | 'leave' | 'notifications' | 'read-failed' | 'ask' | null

const itemClass = 'flex w-full items-center gap-3 rounded-10 px-2.5 text-left row-bar hover:bg-hover'

/**
 * A server's icon: its image, or its letters on its color (or the accent for the current one). `size` unless what
 * holds it sets --tile-size (the switcher's current server once it compacts for a long name, 0.9.16): its letters follow.
 */
export function ServerTile({ server, current, size = 40 }: { server: IconSource; current: boolean; size?: number }) {
  const icon = iconOf(server)
  const px = `var(--tile-size, ${size}px)`
  if ('image' in icon) return <AnimImg src={icon.image} alt="" className="shrink-0 rounded-[var(--corner-avatar,32%)] object-cover" style={{ width: px, height: px }} />
  return (
    <span className={`flex shrink-0 items-center justify-center rounded-[var(--corner-avatar,32%)] font-display font-semibold leading-none ${icon.color ? 'text-white' : current ? 'bg-accent text-on-accent' : 'bg-track text-ink-soft'}`}
      style={{ width: px, height: px, fontSize: `calc(${px} * ${icon.long ? 0.42 : 0.55})`, background: icon.color ?? undefined }}>
      {/* Letters sit high in a line-height-1 box: lowered to look centered, by Newsreader's 0.13em or by what a theme's own display font measures (lib/appearance's setTileNudge). */}
      <span className="block translate-y-[var(--tile-nudge,0.13em)]">{icon.label}</span>
    </span>
  )
}

/** Header control: the current server, and a menu to switch, invite, create or join. */
export function ServerSwitcher({ serverId, drawer }: { serverId?: string; drawer?: boolean }) {
  const { t } = useTranslation()
  const desktop = useDesktop()
  // Whether the page has a header Media button, which this menu's Media then gives way to (0.9.20)
  const headHasMedia = useHeadHasMedia()
  const servers = useServerStore((s) => s.servers)
  const current = servers.find((s) => s.id === serverId)
  // Something unread in it (0.9.18, for Mark as read): its channel list knows, once loaded; the server list until then
  const unreadChannels = useServerStore((s) => { const list = serverId ? s.channels[serverId] : undefined; return list ? list.some((c) => c.unread) : !!current?.unread })
  // …or a thread you follow there has replies you haven't seen
  const unreadThreads = useFollowedThreadsStore((s) => !!serverId && !!s.unread[serverId])
  const unreadHere = unreadChannels || unreadThreads
  const [readError, setReadError] = useState('')
  // A server's menu on a right click, or a long press in a phone's sheet (0.9.18, board 18.31)
  const serverMenu = useContextMenu<ServerSummary>()
  const access = useServerStore((s) => (serverId ? s.access[serverId] : undefined))
  const removeServer = useServerStore((s) => s.removeServer)
  const canOwn = useCanOwnAnother()
  const loadOwnership = useServerStore((s) => s.loadOwnership)
  const canOpenSettings = canOpenServerSettings(access)
  const [leaveError, setLeaveError] = useState('')
  const { open, setOpen, ref } = useMenu<HTMLDivElement>()
  const [dialog, setDialog] = useState<Dialog>(null)
  // Reordering your servers (0.7.7): dragging (desktop), Alt+↑/↓, or a phone's up and down buttons.
  const orderServers = useServerStore((s) => s.orderServers)
  const [dragId, setDragId] = useState<string | null>(null)
  const [dropAt, setDropAt] = useState<number | null>(null)
  const [ordering, setOrdering] = useState(false)
  const [announce, setAnnounce] = useState('')
  const mustVerify = useMustVerify()
  const dmUnread = useAnyDmUnread()
  const navigate = useNavigate()
  const onboarding = useOnboardingStore((s) => (serverId ? s.byServer[serverId] : undefined))
  const welcome = !!current && !current.adminView && (showsWelcome(onboarding) || !!onboarding?.me.mustAccept)
  const rulesNews = rulesUpdated(onboarding)
  const notify = useServerNotify(serverId)
  const serverMuted = mutedNow(notify.mutedUntil)
  const mutedServers = useNotifyStore((s) => s.servers)

  const choose = (d: Dialog) => { setOpen(false); setDialog(d) }
  // While the order is being changed (a phone) the sheet is a dialog holding plain buttons, not a menu: a menu may hold only items
  const item = ordering ? undefined : 'menuitem'
  // Use my theme here (0.9.18, part ten)
  const themeEntry = useServerThemes((st) => (current ? st.servers[current.id] : undefined))
  const useThemes = useAuthStore((st) => st.user?.useServerThemes ?? true)
  const appearance = useAppearance()
  const ownTheme = current ? ownThemeSwitch(current.name, themeEntry, useThemes, appearance) : null
  useEffect(() => { if (!open) { setOrdering(false); setDragId(null); setDropAt(null) } }, [open])
  const yours = servers.filter((s) => !s.adminView)
  const moveServer = (id: string, to: number) => {
    const ids = yours.map((s) => s.id)
    const from = ids.indexOf(id)
    if (from < 0) return
    const target = Math.max(0, Math.min(ids.length - 1, to > from ? to - 1 : to))
    if (target === from) return
    ids.splice(from, 1)
    ids.splice(target, 0, id)
    // The row is moved in the document, which takes the keyboard off whatever in it had it: back on the same control once
    // the list is drawn again, or on the one beside it when a move's button has gone dead at the end of the list
    const at = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    orderServers(ids, true)
    setAnnounce(t('{{server}} moved to {{position}} of {{total}}.', { server: yours[from].name, position: target + 1, total: ids.length }))
    if (at) requestAnimationFrame(() => {
      if (document.activeElement !== document.body || !at.isConnected) return
      const to = (at as HTMLButtonElement).disabled ? at.parentElement?.querySelector<HTMLElement>('button:not([disabled])') : at
      to?.focus({ preventScroll: true })
    })
  }
  // …or, for a User while Ask to host is on (0.9.20), "Ask to host a server"
  const hosting = useMyHosting()
  const askable = hostingRow(hosting, '')?.action === 'ask'
  // Whether "Create a server" belongs in the menu.
  useEffect(() => { if (open) inBackground(loadOwnership()) }, [open, loadOwnership])
  // A computer's menu never runs past the window (0.9.20): as tall as the room from its top to the window's foot, less
  // a margin, and it scrolls inside itself (a phone's sheet does the same within the screen, components/ui/Sheet)
  // (its top from its place in its parent: the opening animation moves its picture, not its box, and a rect would read
  // it mid-move)
  const dropdown = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = dropdown.current
    if (!open || !el) return
    const top = () => (el.offsetParent?.getBoundingClientRect().top ?? 0) + el.offsetTop
    const fit = () => { el.style.maxHeight = `${Math.max(160, window.innerHeight - top() - 16)}px` }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [open, desktop])

  const items = (
    <>
      {/* The dashboard (Home in the code) first: it's where people look to move around (2.11); its glyph since 0.9.19. */}
      <button role={item} className={`${itemClass} h-12 max-md:h-14`} onClick={() => { setOpen(false); navigate('/home') }}>
        <span className="flex w-10 justify-center"><MenuGlyph icon="dashboard" size={20} /></span>
        <span className="flex-1 text-left text-[15px] font-semibold">{t(DASHBOARD)}</span>
        {dmUnread && <span role="img" className="h-2 w-2 rounded-full bg-accent" aria-label={t('Unread direct messages')} />}
      </button>
      {current && (
        <>
          <div className="mx-2.5 my-1.5 h-px bg-line" />
          {/* Welcome and rules (3.54), with a dot while there's news about them. */}
          {welcome && (
            <button role={item} className={`${itemClass} h-12 max-md:h-14`} onClick={() => { setOpen(false); navigate(`/servers/${current.id}/welcome`) }}>
              <span className="flex w-10 justify-center"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14l-4-3-4 3-4-3z" /><path d="M9 9l2 2 4-4" /></svg></span>
              <span className="flex-1 text-left text-[15px] font-semibold">{t('Welcome and rules')}</span>
              {rulesNews && <span role="img" className="h-2 w-2 rounded-full bg-accent" aria-label={t('Updated')} />}
            </button>
          )}
          {/* Media (0.9.18): the server's pictures, on a page of its own. In a phone's layout (below 768 px, the
              channel header's own breakpoint), where this is the only way there, and on a computer wherever the page
              has no header Media button (a voice channel, a stage, Events: lib/headMedia), never beside one */}
          {(!desktop || !headHasMedia) && (
            <button role={item} className={`${itemClass} h-12 max-md:h-14`} onClick={() => { setOpen(false); navigate(`/servers/${current.id}/media`) }}>
              <span className="flex w-10 justify-center"><MediaIcon /></span>
              <span className="text-[15px] font-semibold">{t('Media')}</span>
            </button>
          )}
          {/* Mark as read for the whole server (0.9.18), while something there is unread. */}
          {!current.adminView && unreadHere && (
            <button role={item} className={`${itemClass} h-12 max-md:h-14`} onClick={() => { setOpen(false); markServerRead(current.id).catch((err) => { setReadError(err instanceof ApiError ? err.message : ''); setDialog('read-failed') }) }}>
              <span className="flex w-10 justify-center"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12.5l4.5 4.5L18 7.5M12 16l1 1 9-9.5" /></svg></span>
              <span className="text-[15px] font-semibold">{t('Mark as read')}</span>
            </button>
          )}
          {!current.adminView && <button role={item} className={`${itemClass} h-12 max-md:h-14`} onClick={() => choose('invite')}>
            <span className="flex w-10 justify-center"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8" /></svg></span>
            <span className="text-[15px] font-semibold">{t('Invite people')}</span>
          </button>}
          {/* A server's notifications and muting (3.72, 0.7.5). */}
          {!current.adminView && (
            <button role={item} className={`${itemClass} h-12 max-md:h-14`} onClick={() => choose('notifications')}>
              <span className="flex w-10 justify-center"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z" />{serverMuted ? <path d="M4 4l16 16" /> : <path d="M10 20a2 2 0 0 0 4 0" />}</svg></span>
              <span className="min-w-0 flex-1 text-left"><span className="block text-[15px] font-semibold">{t('Notification settings')}</span>
                {serverMuted && <span className="block truncate text-[13px] text-muted">{mutedLabel(notify.mutedUntil!)}</span>}</span>
            </button>
          )}
          {/* Use my theme here (0.9.18, part ten, board 18.76): beside Notifications, only about you */}
          {!current.adminView && ownTheme && (
            <button role={item ? 'menuitemcheckbox' : undefined} aria-checked={ownTheme.on} aria-disabled={!!ownTheme.why || undefined} aria-pressed={item ? undefined : ownTheme.on}
              className={`${itemClass} min-h-12 py-1.5 max-md:min-h-14 ${ownTheme.why ? 'cursor-default' : ''}`}
              onClick={() => {
                if (ownTheme.why) return
                const on = !ownTheme.on
                setOpen(false)
                void setOwnTheme(current.id, on).then(() => { if (on) showOwnThemeToast(current.id, t('{{server}} now shows in your {{theme}}.', { server: current.name, theme: ownThemeName(appearance) })) }, () => showOwnThemeToast(current.id, t('Use my theme here didn’t save. Try again.'), false))
              }}>
              <span className="flex w-10 justify-center text-ink"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.8-1.7 1.8-1.7H17a4 4 0 0 0 4-4c0-4.4-4-8.2-9-8.2z" /><circle cx="7.5" cy="11.5" r="1" /><circle cx="10" cy="7.5" r="1" /><circle cx="14.5" cy="7.5" r="1" /></svg></span>
              <span className="min-w-0 flex-1 text-left"><span className={`block text-[15px] font-semibold ${ownTheme.why ? 'text-muted' : ''}`}>{t('Use my theme here')}</span>
                <span className="block text-[12px] leading-snug text-muted">{ownTheme.sub}</span></span>
              <span className={`flex shrink-0 ${ownTheme.why ? 'opacity-50' : ''}`}><SwitchTrack on={ownTheme.on} small /></span>
            </button>
          )}
          {/* Your profile here (0.7.7): nickname, About, banner. */}
          {!current.adminView && (
            <button role={item} className={`${itemClass} h-12 max-md:h-14`} onClick={() => { setOpen(false); navigate(`/settings/profile?server=${current.id}`) }}>
              <span className="flex w-10 justify-center"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.5" /><path d="M5 20c1.2-3.5 3.8-5 7-5s5.8 1.5 7 5" /></svg></span>
              <span className="text-[15px] font-semibold">{t('Your profile in {{server}}', { server: current.name })}</span>
            </button>
          )}
          {canOpenSettings && (
            <button role={item} className={`${itemClass} h-12 max-md:h-14`} onClick={() => { setOpen(false); navigate(`/servers/${current.id}/settings`) }}>
              <span className="flex w-10 justify-center"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg></span>
              <span className="text-[15px] font-semibold">{t('Server settings')}</span>
            </button>
          )}
          {access && !access.isOwner && !current.adminView && (
            <button role={item} className={`${itemClass} h-12 max-md:h-14 text-danger`} onClick={() => { setLeaveError(''); choose('leave') }}>
              <span className="flex w-10 justify-center"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 4H5v16h4M16 8l4 4-4 4M20 12H9" /></svg></span>
              <span className="text-[15px] font-semibold">{t('Leave {{server}}', { server: current.name })}</span>
            </button>
          )}
          <div className="mx-2.5 my-1.5 h-px bg-line" />
        </>
      )}
      {servers.length > 0 && (
        <div className="flex items-baseline justify-between px-2.5 pb-1.5 pt-2">
          <span className="text-xs font-semibold uppercase tracking-[.08em] text-muted">{ordering ? t('Change the order') : t('Your servers')}</span>
          {desktop && yours.length > 1 && <span className="text-xs text-muted">{t('Drag to reorder')}</span>}
        </div>
      )}
      <div onDragOver={(e) => { if (dragId) e.preventDefault() }} onDrop={(e) => { e.preventDefault(); if (dragId && dropAt !== null) moveServer(dragId, dropAt); setDragId(null); setDropAt(null) }}>
      {servers.map((s) => {
        const i = yours.findIndex((y) => y.id === s.id)
        const here = s.id === serverId
        const movable = i >= 0 && yours.length > 1
        return (
          <div key={s.id} className="relative"
            onDragOver={(e) => {
              if (!dragId || !movable) return
              e.preventDefault()
              const r = e.currentTarget.getBoundingClientRect()
              setDropAt(e.clientY < r.top + r.height / 2 ? i : i + 1)
            }}>
            {dragId && dropAt === i && <div aria-hidden="true" className="absolute -top-0.5 left-2.5 right-2.5 z-10 h-[3px] rounded-full bg-accent" />}
            {dragId && dropAt === i + 1 && i === yours.length - 1 && <div aria-hidden="true" className="absolute -bottom-0.5 left-2.5 right-2.5 z-10 h-[3px] rounded-full bg-accent" />}
            <button role={item} draggable={desktop && movable} aria-current={here ? 'true' : undefined} {...(ordering ? {} : serverMenu.bind(s))}
              title={desktop && movable ? t('Drag, or Alt+↑/↓, to reorder') : undefined}
              className={`${itemClass} h-14 ${here ? 'bg-hover' : ''} ${dragId === s.id ? 'opacity-40' : ''}`}
              onDragStart={(e) => { setDragId(s.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', s.name) }}
              onDragEnd={() => { setDragId(null); setDropAt(null) }}
              onKeyDown={(e) => {
                serverMenu.bind(s).onKeyDown(e)
                if (e.defaultPrevented) return
                if (!movable || !e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return
                e.preventDefault()
                moveServer(s.id, e.key === 'ArrowUp' ? i - 1 : i + 2)
              }}
              onClick={() => { if (ordering) return; setOpen(false); if (!here) navigate(`/channels/${s.id}`) }}>
              <ServerTile server={s} current={here} />
              <span className="min-w-0 flex-1 text-left">
                {/* A demo server's tag beside its name (0.9.19); the name is cut before the tag is */}
                <span className="flex min-w-0 items-center gap-1.5"><span className="truncate text-[15px] font-semibold">{s.name}</span>{isDemoServer(s) && <DemoTag />}</span>
                {s.adminView ? <span className="block text-[13px] text-danger-muted">{s.adminView === 'moderate' ? t('Moderator view') : t('Admin view')}</span>
                  : here && <span className="block text-[13px] text-muted">{t('You’re here')}</span>}
              </span>
              {!ordering && s.unread && !here && !mutedNow(mutedServers[s.id]?.mutedUntil) && <span role="img" className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-label={t('Unread')} />}
            </button>
            {ordering && movable && (
              <span className="absolute right-1 top-1/2 flex -translate-y-1/2 gap-0.5">
                <button type="button" aria-label={t('Move {{server}} up', { server: s.name })} disabled={i === 0} onClick={() => moveServer(s.id, i - 1)}
                  className="flex h-11 w-11 items-center justify-center rounded-pill text-ink hover:bg-selected disabled:text-faint">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6" /></svg>
                </button>
                <button type="button" aria-label={t('Move {{server}} down', { server: s.name })} disabled={i === yours.length - 1} onClick={() => moveServer(s.id, i + 2)}
                  className="flex h-11 w-11 items-center justify-center rounded-pill text-ink hover:bg-selected disabled:text-faint">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6" /></svg>
                </button>
              </span>
            )}
          </div>
        )
      })}
      </div>
      {/* While the order is being changed the sheet is a dialog and says the move itself: what it was opened from (the drawer) is out of a screen reader's reach meanwhile */}
      {ordering
        ? <p aria-live="polite" className={announce ? 'px-2.5 pt-1 text-[13px] text-muted' : 'sr-only'}>{announce}</p>
        : announce && desktop && <p aria-hidden="true" className="px-2.5 pt-1 text-[13px] text-muted">{announce}</p>}
      {!desktop && yours.length > 1 && (
        ordering
          ? <button type="button" onClick={() => setOrdering(false)} className="mx-2.5 mt-2 h-12 w-[calc(100%-20px)] rounded-pill bg-accent text-[15px] font-semibold text-on-accent">{t('Done')}</button>
          : <button role={item} className={`${itemClass} h-12 max-md:h-14`} onClick={() => { setAnnounce(''); setOrdering(true) }}>
              <span className="flex w-10 justify-center text-muted"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 19V5M4 9l4-4 4 4M16 5v14M12 15l4 4 4-4" /></svg></span>
              <span className="text-[15px] font-semibold">{t('Change the order')}</span>
            </button>
      )}
      <div className="mx-2.5 my-1.5 h-px bg-line" />
      {canOwn === true && !mustVerify && <button role={item} className={`${itemClass} h-12 max-md:h-14`} onClick={() => choose('create')}>
        <span className="flex w-10 justify-center text-muted"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg></span>
        <span className="text-[15px] font-semibold">{t('Create a server')}</span>
      </button>}
      {/* A User while Ask to host is on (0.9.20): where a Host has Create a server */}
      {canOwn !== true && askable && <button role={item} className={`${itemClass} h-12 max-md:h-14`} onClick={() => choose('ask')}>
        <span className="flex w-10 justify-center text-muted"><HouseIcon /></span>
        <span className="text-[15px] font-semibold">{t('Ask to host a server')}</span>
      </button>}
      <button role={item} className={`${itemClass} h-12 max-md:h-14`} onClick={() => choose('join')}>
        <span className="flex w-10 justify-center text-muted"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" /></svg></span>
        <span className="text-[15px] font-semibold">{t('Join with an invite')}</span>
      </button>
      </>
  )

  return (
    // The current server's name shrinks before it's cut (0.9.16, FitText): in the drawer 20 px, 18, then the row compacts
    // (its icon 36 px, the gap closed, the line under it 12 px), then 16; in the header 22, 20, compact, 18. min-w-0 here
    // and max-w-full on the header's button (a button sizes to its content whatever its display), so a long name narrows
    // the button to the header's room rather than running past it. The list below keeps one size.
    <div ref={ref} className="relative min-w-0">
      {/* Said by a screen reader; outside the menu, where a paragraph may not be */}
      <p aria-live="polite" className="sr-only">{ordering ? '' : announce}</p>
      {drawer ? (
        <button aria-haspopup="menu" aria-expanded={open} aria-label={!current ? t('Your servers server menu') : isDemoServer(current) ? t('{{server}}, a demo server, server menu', { server: current.name }) : t('{{server}} server menu', { server: current.name })} onClick={() => setOpen(!open)}
          className={`fit-bar flex h-[60px] w-full items-center gap-3 rounded-14 px-2 text-left fit-compact:gap-2 fit-compact:[--tile-size:36px] ${open ? 'bg-selected' : 'hover:bg-hover'}`}>
          {current && <ServerTile server={current} current size={40} />}
          <span className="min-w-0 flex-1">
            {/* The Demo tag (0.9.19) beside the name, outside the fitted text: the name shrinks into the room the tag leaves */}
            <span className="flex items-center gap-2"><FitText text={current?.name ?? t('Your servers')} own={!!current} steps={barName} className="font-display font-semibold leading-7 tracking-tight" />
              {isDemoServer(current) && <DemoTag />}
              {rulesNews && <span role="img" className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-label={t('Welcome and rules updated')} />}</span>
            <span className="fit-sub block truncate text-[13px] text-muted fit-compact:text-[12px]">{window.location.hostname}</span>
          </span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-muted" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
        </button>
      ) : (
      <button
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={`fit-bar flex h-[52px] max-w-full items-center gap-3 rounded-14 pl-1.5 pr-4 fit-compact:gap-2 fit-compact:[--tile-size:36px] ${open ? 'bg-selected' : 'hover:bg-hover'}`}
        >
          {current ? <ServerTile server={current} current /> : null}
          {/* A display face's first letter can reach before its box (a W's serif, a pixel at 22 px): room for it at the start, taken back outside,
              as the clip rule (index.css) gives the end. Whole pixels, so the box keeps the fraction of its place (a fraction moved the tile's corner's anti-aliasing) */}
          <FitText text={current?.name ?? t('Your servers')} own={!!current} steps={switchName} className="font-display font-semibold tracking-tight ps-[3px] -ms-[3px]" />
          {/* A demo server's tag (0.9.19, board 19.20-1), beside the name and outside its fitted text */}
          {isDemoServer(current) && <DemoTag />}
          {rulesNews && <span role="img" className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-label={t('Welcome and rules updated')} />}
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
            className={`text-muted transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
        </button>
      )}

      {open && (desktop ? (
        // The keyboard's item is kept in view as Up and Down (or a move with Alt) reach past the visible rows
        <div ref={dropdown} role="menu" aria-label={current?.name ?? t('Your servers')} onFocus={(e) => (e.target as HTMLElement).scrollIntoView?.({ block: 'nearest' })}
          className="absolute right-0 top-[60px] z-40 w-[296px] overflow-y-auto overscroll-contain rounded-2xl border border-edge bg-surface p-2 shadow-lift-1 animate-from-top">
          {items}
        </div>
      ) : (
        <Sheet role={ordering ? 'dialog' : 'menu'} label={ordering ? t('Change the order') : current?.name ?? t('Your servers')} onClose={() => setOpen(false)}>{items}</Sheet>
      ))}

      {dialog === 'invite' && current && <InviteDialog serverId={current.id} serverName={current.name} onClose={() => setDialog(null)} />}
      {dialog === 'create' && <CreateServerDialog onClose={() => setDialog(null)} />}
      {dialog === 'join' && <JoinInviteDialog onClose={() => setDialog(null)} />}
      {dialog === 'ask' && <AskToHostDialog onClose={() => setDialog(null)} />}
      {dialog === 'notifications' && current && <ServerNotificationsDialog serverId={current.id} onClose={() => setDialog(null)} />}
      {serverMenu.menu && <ServerMenu server={serverMenu.menu.target} at={serverMenu.menu.at} sheet={serverMenu.menu.sheet} onClose={() => { serverMenu.close(); setOpen(false) }} />}
      {dialog === 'read-failed' && current && (
        <Modal title={t('Not marked as read')} onClose={() => setDialog(null)}>
          <p role="alert" className="text-[15px] text-muted">{readError || t('{{server}} couldn’t be marked as read. Try again.', { server: current.name })}</p>
          <div className="mt-6 flex justify-end"><button className={secondaryButton} onClick={() => setDialog(null)}>{t('OK')}</button></div>
        </Modal>
      )}
      {dialog === 'leave' && current && (
        <Modal title={t('Leave {{server}}?', { server: current.name })} onClose={() => setDialog(null)}>
          <p className="text-[15px] text-muted">{t("You'll lose your roles here. To come back you'll need a new invite.")}</p>
          {leaveError && <p role="alert" className="mt-2 text-sm text-danger">{leaveError}</p>}
          <div className="mt-6 flex justify-end gap-3">
            <button className={secondaryButton} onClick={() => setDialog(null)}>{t('Cancel')}</button>
            <button
              className={dangerButton}
              onClick={() => {
                api.delete(`/api/servers/${current.id}/leave`)
                  .then(() => { setDialog(null); navigate('/', { replace: true }); removeServer(current.id) })
                  .catch(() => setLeaveError(t('Could not leave the server.')))
              }}
            >
              {t('Leave server')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
