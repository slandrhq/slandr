import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router-dom'
import { NotificationLevels, Permissions, hasPermission } from '@slandr/shared'
import { api, inBackground } from '../../lib/api'
import { MUTE_FOR, muteUntil, mutedLabel } from '../../lib/mute'
import { markServerRead } from '../../lib/readState'
import { canOpenServerSettings } from '../../lib/serverSettings'
import type { ServerSummary } from '../../lib/types'
import { useAuthStore } from '../../stores/authStore'
import { useFollowedThreadsStore } from '../../stores/followedThreadsStore'
import { mutedNow, useServerNotify, useNotifyStore } from '../../stores/notifyStore'
import { useServerStore } from '../../stores/serverStore'
import { InviteDialog } from '../dialogs/InviteDialog'
import { LEVEL_LABEL, LEVEL_SHORT, ServerNotificationsDialog } from '../notifications/NotifyControls'
import { ContextMenu, MenuError, SheetHead, errorWords, type MenuAt } from '../ui/ContextMenu'
import { Modal, dangerButton, secondaryButton } from '../ui/Modal'
import { ServerTile } from './ServerSwitcher'
import { ownThemeName, ownThemeSwitch, setOwnTheme, useServerThemes } from '../../lib/serverThemes'
import { useAppearance } from '../../lib/appearance'
import { showOwnThemeToast } from './OwnThemeToast'
import { byTitle, ownerTitle } from '../../lib/ownerTitle'

type Phase = 'menu' | 'invite' | 'notifications' | 'leave' | 'busy'

/**
 * A server's menu (0.9.18, board 18.31), on a server in Home's rail, the header's switcher and a phone's drawer: Mark
 * as read (while something there is unread), Notifications (the level, muting for a while, More settings), Invite
 * people, Server settings for whoever may, Copy server link, Leave (greyed for its Principal, who hands it over first).
 */
export function ServerMenu({ server, at, sheet, onClose }: { server: ServerSummary; at: MenuAt; sheet: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const me = useAuthStore((s) => s.user?.id)
  const [phase, setPhase] = useState<Phase>('menu')
  const [error, setError] = useState<{ title: string; message: string } | null>(null)
  const [leaveError, setLeaveError] = useState('')
  const staying = useRef(false)
  const go = (p: Phase) => () => { staying.current = true; setPhase(p) }
  const access = useServerStore((s) => s.access[server.id])
  // Its own theme (0.9.18, part ten), and your account's switch
  const themeEntry = useServerThemes((s) => s.servers[server.id])
  const useThemes = useAuthStore((s) => s.user?.useServerThemes ?? true)
  const appearance = useAppearance()
  // What you may do there: asked for once, for a server you haven't opened yet
  useEffect(() => { if (!access && !server.adminView) inBackground(useServerStore.getState().loadAccess(server.id)) }, [access, server.id, server.adminView])
  const unreadChannels = useServerStore((s) => { const list = s.channels[server.id]; return list ? list.some((c) => c.unread) : !!server.unread })
  const unreadThreads = useFollowedThreadsStore((s) => !!s.unread[server.id])
  const notify = useServerNotify(server.id)
  const setServer = useNotifyStore((s) => s.setServer)
  const muted = mutedNow(notify.mutedUntil)
  const master = server.ownerId === me
  const looking = !!server.adminView
  // Invite people only with Create invites (the Principal holds everything)
  const canInvite = !!access && (access.isOwner || hasPermission(access.permissions, Permissions.CREATE_INVITE))
  // Copy server link: a public server's own page (/s/its word), else the server's address for its members
  const [publicSlug, setPublicSlug] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    api.get<{ server: { slug: string | null } }>(`/api/public-servers/${server.id}`).then((r) => { if (live) setPublicSlug(r.server.slug) }, () => {})
    return () => { live = false }
  }, [server.id])

  if (phase === 'invite') return <InviteDialog serverId={server.id} serverName={server.name} onClose={onClose} />
  if (phase === 'notifications') return <ServerNotificationsDialog serverId={server.id} onClose={onClose} />
  if (error) return <MenuError title={error.title} message={error.message} onClose={onClose} />
  if (phase === 'leave') {
    return (
      <Modal title={t('Leave {{server}}?', { server: server.name })} onClose={onClose}>
        <p className="text-[15px] text-muted">{t("You'll lose your roles here. To come back you'll need a new invite.")}</p>
        {leaveError && <p role="alert" className="mt-2 text-sm text-danger">{leaveError}</p>}
        <div className="mt-6 flex justify-end gap-3">
          <button className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button className={dangerButton}
            onClick={() => {
              api.delete(`/api/servers/${server.id}/leave`)
                .then(() => { onClose(); if (pathname.includes(server.id)) navigate('/', { replace: true }); useServerStore.getState().removeServer(server.id) })
                .catch(() => setLeaveError(t('Could not leave the server.')))
            }}>
            {t('Leave server')}
          </button>
        </div>
      </Modal>
    )
  }
  if (phase !== 'menu') return null

  // Use my theme here: what the server wears, and whether the switch can do anything now
  const theme = ownThemeSwitch(server.name, themeEntry, useThemes, appearance)
  // Kept until it's saved, so a refusal can say why (the store has put the setting back by then)
  const save = (patch: Parameters<typeof setServer>[1]) => {
    staying.current = true
    setPhase('busy')
    setServer(server.id, patch).then(onClose, (err) => setError({ title: t('Not saved'), message: errorWords(err, t('That didn’t save.')) }))
  }
  const readAll = () => {
    staying.current = true
    setPhase('busy')
    markServerRead(server.id).then(onClose, (err) => setError({ title: t('Not marked as read'), message: errorWords(err, t('{{server}} couldn’t be marked as read. Try again.', { server: server.name })) }))
  }
  const done = () => { if (!staying.current) onClose() }
  const items = [
    { kind: 'head' as const, label: server.name },
    !looking && (unreadChannels || unreadThreads) && { label: t('Mark as read'), icon: 'read' as const, onSelect: readAll },
    !looking && {
      kind: 'submenu' as const, label: t('Notifications'), icon: 'bell' as const, hint: muted ? t('Muted') : t(LEVEL_SHORT[notify.level]), items: [
        ...NotificationLevels.map((l) => ({ kind: 'radio' as const, label: t(LEVEL_LABEL[l]), checked: notify.level === l, onSelect: () => save({ level: l }) })),
        { kind: 'sep' as const },
        ...(muted
          ? [{ label: t('Unmute {{server}}', { server: server.name }), sub: mutedLabel(notify.mutedUntil!), onSelect: () => save({ mutedUntil: null }) }]
          : [{ kind: 'head' as const, label: t('Mute {{server}}', { server: server.name }) }, ...MUTE_FOR.map((m) => ({ label: t(m.label), onSelect: () => save({ mutedUntil: muteUntil(m.ms) }) }))]),
        { kind: 'sep' as const },
        { label: t('More settings…'), icon: 'gear' as const, onSelect: go('notifications') },
      ],
    },
    // Use my theme here (0.9.18, part ten, board 18.76): beside Notifications, things only about you; there while the
    // server wears a theme (or you keep your own there), dimmed with why where it can't change anything
    !looking && theme && { kind: 'toggle' as const, label: t('Use my theme here'), icon: 'palette' as const, checked: theme.on, disabled: !!theme.why, sub: theme.sub,
      onSelect: () => {
        const on = !theme.on
        void setOwnTheme(server.id, on).then(() => { if (on) showOwnThemeToast(server.id, t('{{server}} now shows in your {{theme}}.', { server: server.name, theme: ownThemeName(appearance) })) }, () => showOwnThemeToast(server.id, t('Use my theme here didn’t save. Try again.'), false))
        onClose()
      } },
    !looking && canInvite && { label: t('Invite people'), icon: 'invite' as const, onSelect: go('invite') },
    canOpenServerSettings(access) && { label: t('Server settings'), icon: 'gear' as const, onSelect: () => navigate(`/servers/${server.id}/settings`) },
    { kind: 'sep' as const },
    { label: t('Copy server link'), icon: 'link' as const, onSelect: () => void navigator.clipboard?.writeText(`${location.origin}${publicSlug ? `/s/${publicSlug}` : `/channels/${server.id}`}`).catch(() => {}) },
    { kind: 'sep' as const },
    !looking && (master
      ? { label: t('Leave {{server}}', { server: server.name }), icon: 'leave' as const, disabled: true, sub: byTitle(server.ownerTitle, () => t('You’re its Principal: transfer it first'), (title) => t('You’re its {{title}}: transfer it first', { title })), onSelect: () => {} }
      : { label: t('Leave {{server}}…', { server: server.name }), icon: 'leave' as const, danger: true, onSelect: () => { setLeaveError(''); go('leave')() } }),
  ]
  const head = <SheetHead picture={<ServerTile server={server} current={false} size={44} />} name={server.name}
    sub={server.mentions ? t('{{count}} mentions', { count: server.mentions, defaultValue_one: '{{count}} mention' }) : master ? ownerTitle(server.ownerTitle) : server.myRole ?? undefined} />
  return <ContextMenu label={server.name} at={at} sheet={sheet} head={head} items={items} onClose={done} />
}
