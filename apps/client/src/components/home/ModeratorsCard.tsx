import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { useModQueueStore } from '../../stores/homeStore'
import { useServerStore } from '../../stores/serverStore'
import { ServerTile } from '../layout/ServerSwitcher'
import { Card, row } from './Card'

/** Everything waiting for you, in all your servers. A raid alert is one thing waiting (0.9.18, part seven). */
export const useWaitingCount = () => useModQueueStore((s) => (s.servers ?? []).reduce((n, x) => n + x.held + (x.members ?? 0) + (x.bansToReview ?? 0) + x.reports + (x.raid ? 1 : 0), 0))

/** "4 waiting for moderators", for the headline when nothing else is new; a raid alert leads it. */
export function useModeratorNews(): string | null {
  const { t } = useTranslation()
  const n = useWaitingCount()
  const raided = useModQueueStore((s) => s.servers?.find((x) => x.raid)?.serverId)
  const name = useServerStore((s) => (raided ? s.servers.find((x) => x.id === raided)?.name : undefined))
  if (raided && name) {
    return n > 1 ? t('A raid alert in {{server}} and {{count}} more things are waiting for moderators', { server: name, count: n - 1, defaultValue_one: 'A raid alert in {{server}} and {{count}} more thing is waiting for moderators' })
      : t('A raid alert in {{server}} is waiting for moderators', { server: name })
  }
  return n ? t('{{count}} waiting for moderators', { count: n }) : null
}

/** The servers with something waiting for you, as rows: those you're in (an admin's look into one has no row). */
function useModRows() {
  const servers = useModQueueStore((s) => s.servers)
  const all = useServerStore((s) => s.servers)
  return useMemo(() => (servers ?? []).flatMap((q) => { const server = all.find((s) => s.id === q.serverId && !s.adminView); return server ? [{ ...q, server }] : [] }), [servers, all])
}

/** Whether Waiting for moderators has something to show (its `useShowing`): a row. Home asks for the queue (it needs to know whether you moderate anywhere). */
export const useModShowing = () => useModRows().length > 0

/**
 * Waiting for moderators (0.9.14, board 16.5): held messages and open reports in one card (decision 3), a row per
 * server, counted as that server's Reports page counts them for you (held only where you hold Manage messages);
 * each row opens the Reports page. Nothing names a channel. Only for someone who can moderate somewhere, and only
 * while something waits.
 */
export function ModeratorsCard() {
  const { t } = useTranslation()
  // Asked for by Home (pages/Home.tsx), which needs to know whether you moderate anywhere before drawing this
  const total = useWaitingCount()
  const rows = useModRows()
  if (!rows.length) return null
  return (
    <Card id="mod" title={t('Waiting for moderators')} count={String(total)}>
      {/* A raid alert (0.9.18, part seven) leads its server's row in red, as one thing waiting, and the row opens the server with the alert */}
      {/* Bans up for review (0.9.21): a row with nothing else waiting opens the Bans page */}
      <ul>{[...rows].sort((a, b) => Number(!!b.raid) - Number(!!a.raid)).map(({ server, held, members = 0, bansToReview: bans = 0, reports, raid }) => (
        <li key={server.id}>
          <Link to={raid ? `/channels/${server.id}` : bans && !held && !members && !reports ? `/servers/${server.id}/settings/bans` : `/servers/${server.id}/settings/reports`} className={`${row} relative`}>
            <ServerTile server={server} current={false} size={40} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-semibold">{server.name}</span>
              <span className="block truncate text-[13px] text-muted">{[raid ? t('A raid alert') : '', raid?.muted ? t('{{count}} muted in voice', { count: raid.muted }) : '',
                held ? (raid ? t('{{count}} held', { count: held }) : t('{{count}} held messages', { count: held, defaultValue_one: '{{count}} held message' })) : '',
                members ? t('{{count}} members to look at', { count: members, defaultValue_one: '{{count}} member to look at' }) : '',
                bans ? t('{{count}} bans to review', { count: bans, defaultValue_one: '{{count}} ban to review' }) : '',
                reports ? t('{{count}} reports', { count: reports, defaultValue_one: '{{count}} report' }) : ''].filter(Boolean).join(' · ')}</span>
            </span>
            <span aria-hidden="true" className={`flex h-6 min-w-6 shrink-0 items-center justify-center rounded-pill px-[7px] text-xs font-bold ${raid ? 'bg-danger text-on-danger' : 'bg-accent text-on-accent'}`}>{held + members + bans + reports + (raid ? 1 : 0)}</span>
            <span className="sr-only">{raid ? t('{{count}} waiting, a raid alert among them', { count: held + members + bans + reports + 1 }) : t('{{count}} waiting', { count: held + members + bans + reports })}</span>
          </Link>
        </li>
      ))}</ul>
    </Card>
  )
}
