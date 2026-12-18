import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { radioKeys } from '../ui/Choice'
import { NotificationLevels, tk, type NotificationLevel } from '@slandr/shared'
import { Modal, primaryButton } from '../ui/Modal'
import { Select } from '../ui/Select'
import { Switch } from '../ui/Switch'
import { mutedNow, useNotifyStore, useServerNotify } from '../../stores/notifyStore'
import { useServerStore } from '../../stores/serverStore'
import { MUTE_FOR, mutedLabel, mutedUntilShort, muteUntil } from '../../lib/mute'
import { markRead } from '../../lib/readState'
import { release } from '../../lib/readHold'
import { ContextMenu, type MenuAt, type MenuEntries } from '../ui/ContextMenu'
import type { Channel } from '../../lib/types'

// (marked for the catalog, translated where they're drawn: t(LEVEL_LABEL[level]))
export const LEVEL_LABEL: Record<NotificationLevel, string> = { all: tk('All messages'), mentions: tk('Only mentions'), nothing: tk('Nothing') }
export const LEVEL_SHORT: Record<NotificationLevel, string> = { all: tk('All'), mentions: tk('Mentions'), nothing: tk('Nothing') }

/**
 * A server's notifications (3.72, 0.7.5): its level, ignoring @everyone and
 * @here or role mentions, muting it for a while, and the channels you've set
 * differently.
 */
export function ServerNotificationsDialog({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const { t } = useTranslation()
  const settings = useServerNotify(serverId)
  const setServer = useNotifyStore((s) => s.setServer)
  const setChannel = useNotifyStore((s) => s.setChannel)
  const own = useNotifyStore((s) => s.channels)
  const server = useServerStore((s) => s.servers.find((x) => x.id === serverId))
  const channels = useServerStore((s) => s.channels[serverId]) ?? []
  const [error, setError] = useState('')
  const save = (patch: Parameters<typeof setServer>[1]) => setServer(serverId, patch).catch(() => setError(t('That didn’t save. Try again.')))
  const differently = channels.filter((c) => own[c.id] && (own[c.id].level || mutedNow(own[c.id].mutedUntil)))
  const muted = mutedNow(settings.mutedUntil)
  // (a server not known yet is "this server": its own phrase, where the name goes)
  const serverName = server?.name ?? t('this server')

  const row = (title: string, sub: string, control: React.ReactNode, id: string) => (
    <div className="flex items-center gap-5 border-t border-line py-3.5">
      <div className="min-w-0 flex-1"><div id={id} className="text-[15px] font-semibold">{title}</div><div className="mt-0.5 text-[13px] leading-snug text-muted">{sub}</div></div>
      {control}
    </div>
  )
  return (
    <Modal title={t('Notifications for {{server}}', { server: serverName })} onClose={onClose} width={600}>
      <p className="-mt-3 mb-3 text-sm text-muted">{t('On every device you use.')}</p>
      {row(t('Notify me about'), t('For every channel, unless a channel says otherwise below.'), (
        <div role="radiogroup" onKeyDown={radioKeys} aria-labelledby="notify-level" className="flex shrink-0 rounded-12 bg-selected p-[3px]">
          {NotificationLevels.map((l) => (
            <button key={l} role="radio" aria-checked={settings.level === l} onClick={() => void save({ level: l })}
              className={`h-11 rounded-9 px-3 text-[13px] md:h-9 ${settings.level === l ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium hover:bg-hover'}`}>{t(LEVEL_SHORT[l])}</button>
          ))}
        </div>
      ), 'notify-level')}
      {row(t('Ignore @everyone and @here'), t('They won’t notify you or count as mentions here.'), <Switch labelledBy="ignore-everyone" on={settings.ignoreEveryone} onChange={(v) => void save({ ignoreEveryone: v })} />, 'ignore-everyone')}
      {row(t('Ignore role mentions'), t('Mentions of a role you hold won’t notify you here.'), <Switch labelledBy="ignore-roles" on={settings.ignoreRoles} onChange={(v) => void save({ ignoreRoles: v })} />, 'ignore-roles')}
      {row(t('Mute {{server}}', { server: serverName }), muted ? t('{{muted}}. Nothing from it notifies you, and its dots stay off.', { muted: mutedLabel(settings.mutedUntil!) }) : t('Nothing from it notifies you, and its dots stay off, for as long as you choose.'), (
        <Select label={t('Mute {{server}}', { server: serverName })} className="shrink-0" value={muted ? 'muted' : ''}
          onChange={(v) => {
            if (v === '') return void save({ mutedUntil: null })
            if (v !== 'muted') void save({ mutedUntil: muteUntil(v === 'forever' ? null : Number(v)) })
          }}
          options={[...(muted ? [{ value: 'muted', label: t('Muted') }] : []), { value: '', label: t('Not muted') }, ...MUTE_FOR.map((m) => ({ value: m.ms === null ? 'forever' : String(m.ms), label: t(m.label) }))]} />
      ), 'mute-server')}
      {differently.length > 0 && (
        <div className="mt-4">
          <div className="mb-1 text-[13px] font-semibold text-muted">{t('Channels set differently')}</div>
          {differently.map((c) => {
            const o = own[c.id]
            const text = mutedNow(o.mutedUntil) ? mutedLabel(o.mutedUntil!) : t(LEVEL_LABEL[o.level!])
            return (
              <div key={c.id} className="flex h-12 items-center gap-2.5 border-t border-line">
                <span className="text-muted">#</span>
                <span className={`min-w-0 flex-1 truncate text-[15px] font-medium ${mutedNow(o.mutedUntil) ? 'opacity-60' : ''}`}>{c.name}</span>
                <span className="text-sm text-muted">{text}</span>
                <button onClick={() => void setChannel(serverId, c.id, { level: null, mutedUntil: null }).catch(() => setError(t('That didn’t save.')))}
                  className="h-8 rounded-pill border border-edge px-3 text-[13px] font-semibold hover:bg-hover">{t('Reset')}</button>
              </div>
            )
          })}
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="mt-5 flex justify-end"><button className={primaryButton} onClick={onClose}>{t('Done')}</button></div>
    </Modal>
  )
}

/**
 * A channel's own notifications (3.68, 3.73; 0.7.5), from its right-click
 * menu (pressing and holding it on a phone): its level, or the server's, and
 * muting it for a while. Drawn on the app's one menu since 0.9.18 (board
 * 18.31's last state), with the same items.
 */
export function ChannelNotifyMenu({ serverId, channel, at, sheet, canManage, onSettings, onClose }: {
  serverId: string; channel: Channel; at: MenuAt | null; sheet: boolean; canManage: boolean; onSettings: () => void; onClose: () => void
}) {
  const { t } = useTranslation()
  const own = useNotifyStore((s) => s.channels[channel.id])
  const serverLevel = useServerNotify(serverId).level
  const setChannel = useNotifyStore((s) => s.setChannel)
  const label = channel.type === 'text' ? `#${channel.name}` : channel.name
  const muted = mutedNow(own?.mutedUntil)
  const choose = (patch: { level?: NotificationLevel | null; mutedUntil?: string | null }) => { void setChannel(serverId, channel.id, patch).catch(() => {}) }
  // What it was opened from, for the keyboard to go back to
  const [where] = useState<MenuAt>(() => at ?? { x: 0, y: 0, opener: null, keyboard: false })
  const opener = where.opener ?? document.querySelector<HTMLElement>(`nav a[href$="/${CSS.escape(channel.id)}"]`)
  const items: MenuEntries = [
    { kind: 'head', label },
    // (Marked unread here and still on screen: reading it is what this is for)
    channel.unread && { label: t('Mark as read'), icon: 'read', onSelect: () => { release(channel.id); markRead(serverId, channel.id) } },
    { kind: 'sep' },
    { kind: 'radio', label: t('Use the server’s setting'), sub: t(LEVEL_SHORT[serverLevel]), checked: (own?.level ?? null) === null, onSelect: () => choose({ level: null }) },
    ...NotificationLevels.map((l) => ({ kind: 'radio' as const, label: t(LEVEL_LABEL[l]), checked: own?.level === l, onSelect: () => choose({ level: l }) })),
    { kind: 'sep' },
    muted
      ? { label: t('Unmute {{channel}}', { channel: label }), icon: 'mute', hint: mutedUntilShort(own!.mutedUntil!), onSelect: () => choose({ mutedUntil: null }) }
      : { kind: 'submenu', label: t('Mute {{channel}}', { channel: label }), icon: 'mute', items: MUTE_FOR.map((m) => ({ label: t(m.label), onSelect: () => choose({ mutedUntil: muteUntil(m.ms) }) })) },
    canManage && { kind: 'sep' },
    canManage && { label: t('Channel settings'), icon: 'gear', onSelect: onSettings },
  ]
  return <ContextMenu label={t('{{channel}}: notifications', { channel: label })} at={{ ...where, opener }} sheet={sheet} items={items} onClose={onClose} />
}
