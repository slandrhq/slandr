import { useTranslation } from 'react-i18next'
import { tk } from '@slandr/shared'
import { useContextMenu } from '../ui/ContextMenu'
import { ServerMenu } from '../layout/ServerMenu'
import type { ServerSummary } from '../../lib/types'
import { Link } from 'react-router-dom'
import { lastChannel } from '../../lib/lastChannel'
import { useMustVerify } from '../../lib/verification'
import { mutedNow, useNotifyStore } from '../../stores/notifyStore'
import { useCanOwnAnother, useServerStore } from '../../stores/serverStore'
import { useVoiceStore } from '../../stores/voiceStore'
import { ServerTile } from '../layout/ServerSwitcher'
import { Card, action, actionWords, dot, plus, row } from './Card'
import { useHomeDialog } from './dialogs'
import { hostingRow, useMyHosting } from '../hosting/Hosting'
import { DemoTag, isDemoServer } from '../ui/DemoTag'

export const SERVERS_EMPTY = tk('You are in no server yet. Join one with an invite, or create your own.')

/**
 * Your servers: all of them, in your order, each with its tile, "1 mention ·
 * 7 members" | "New messages · …" | "Quiet · …" (never your role) and the
 * dot; a row opens the channel you last had open there on this device, else
 * the server. Add a server: the choice on a computer, the sheet on a phone;
 * Join only when you may not create. The servers you look into as an Admin
 * are not yours: not here, on a phone either (H4B; the rail has them on a
 * computer, and Instance admin → Servers everywhere).
 */
export function ServersCard() {
  const { t } = useTranslation()
  const servers = useServerStore((s) => s.servers)
  const loaded = useServerStore((s) => s.serversLoaded)
  const mutedServers = useNotifyStore((s) => s.servers)
  const inCall = useVoiceStore((s) => s.connection?.serverId)
  const canOwn = useCanOwnAnother()
  const mustVerify = useMustVerify()
  const open = useHomeDialog((s) => s.open)
  // A User (0.9.20): Add a server offers hosting too, when a way to it is on
  const hosting = useMyHosting()
  const yours = servers.filter((s) => !s.adminView)
  const last = lastChannel()
  // A server's menu on a right click, or a long press on a phone (0.9.18, board 18.31)
  const menu = useContextMenu<ServerSummary>()
  return (
    <>
    <Card id="servers" title={t('Your servers')} count={yours.length ? String(yours.length) : undefined}
      act={<button onClick={() => open(canOwn === true && !mustVerify ? 'add' : hostingRow(hosting) ? 'add' : 'join')} aria-label={t('Add a server')} className={action}>{plus}<span className={actionWords}>{t('Add a server')}</span></button>}
      loading={!loaded} loadingLabel={t('Loading your servers')} rows={3}
      empty={loaded && yours.length === 0 ? t(SERVERS_EMPTY) : null}>
      <ul>{yours.map((s) => {
        const unread = !!s.unread && !mutedNow(mutedServers[s.id]?.mutedUntil)
        const muted = mutedNow(mutedServers[s.id]?.mutedUntil)
        const news = s.mentions ? t('{{count}} mentions', { count: s.mentions, defaultValue_one: '{{count}} mention' }) : unread ? t('New messages') : t('Quiet')
        const line = [news, s.memberCount !== undefined ? t('{{count}} members', { count: s.memberCount, defaultValue_one: '{{count}} member' }) : '', inCall === s.id ? t('You’re in a call here') : ''].filter(Boolean).join(' · ')
        return (
          <li key={s.id}>
            <Link to={last?.serverId === s.id ? `/channels/${s.id}/${last.channelId}` : `/channels/${s.id}`} className={`${row} [-webkit-touch-callout:none] ${muted ? 'opacity-60' : ''}`} {...menu.bind(s)}>
              <ServerTile server={s} current={false} size={40} />
              <span className="min-w-0 flex-1">
                {/* A demo server's tag beside its name (0.9.19) */}
                <span className="flex min-w-0 items-center gap-1.5"><span className={`truncate text-[15px] ${unread || s.mentions ? 'font-bold' : 'font-semibold'}`}>{s.name}</span>{isDemoServer(s) && <DemoTag />}</span>
                <span className={`block truncate text-[13px] ${s.mentions ? 'font-semibold text-ink' : 'text-muted'}`}>{line}</span>
              </span>
              {(unread || !!s.mentions) && dot}
            </Link>
          </li>
        )
      })}</ul>
    </Card>
    {menu.menu && <ServerMenu server={menu.menu.target} at={menu.menu.at} sheet={menu.menu.sheet} onClose={menu.close} />}
    </>
  )
}
