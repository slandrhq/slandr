import { useEffect, type ReactNode } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { InstancePermissions, hasInstanceAccess, type HealthRow } from '@slandr/shared'
import { inBackground } from '../../lib/api'
import { useAuthStore } from '../../stores/authStore'
import { useHealthStore } from '../../stores/homeStore'
import { useServerStore } from '../../stores/serverStore'
import { Card, row, when } from './Card'
import { storageSize } from '../../lib/bytes'
import { clockTime } from '../../lib/clock'
import { problemWords } from '../../lib/hostHealth'
import { waitedFor } from '../../lib/videoQueue'

// Asked again this often while Home is open, besides socket:ready, server:safety and instance:health
const EVERY = 5 * 60_000

const icon = (d: string, tone: 'danger' | 'warn' | 'accent') => (
  <span aria-hidden="true" className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-12 ${tone === 'danger' ? 'bg-danger-soft text-danger-ink' : tone === 'warn' ? 'bg-warn/15 text-warn' : 'bg-accent-soft text-accent-ink'}`}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
  </span>
)
const SHIELD = 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6l8-3z'
const MAIL = 'M4 6h16v12H4zM4 7l8 6 8-6'
const MAIL_NEW = 'M4 6h12v12H4zM4 7l6 5 6-5M19 3v6M16 6h6'
const DOWN = 'M12 3v12M7 10l5 5 5-5M5 20h14'
// A call's wave, with a flag on it
const CALL = 'M3 12h3l2-5 4 10 2-5h2M18 4v7M18 4h3l-1 1.5L21 7h-3'
// A film frame with its play mark: videos waiting their turn
const FILM = 'M3 5h18v14H3zM10 9.5v5l4.5-2.5z'
const PROBLEM = 'M12 3.5L2.5 20h19zM12 10v4.5M12 17.5v.01'
// A disk (a database's drum)
const DISK = 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6'
// A box with its lid: backups
const BOX = 'M3 4h18v5H3zM5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9M10 13h4'
// A cloud struck through: backups that never leave the machine; a cloud: their copy off it
const NO_CLOUD = 'M7 18a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 8.5a4 4 0 0 1-1 9.5zM4 4l16 16'
const CLOUD = 'M7 18a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 8.5a4 4 0 0 1-1 9.5z'
// A pulse: Health
const PULSE = 'M3 12h4l2.5-6 5 12 2.5-6h4'
// A row of a kind this card doesn't know yet (a newer server's): a dot in a circle, leading to Instance admin
const OTHER = 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 12h.01'

/** "Last night at 9:15 PM", "Today at 4:02 PM", or the day: when a backup failed. */
function atTime(iso: string) {
  const d = new Date(iso)
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86_400_000)
  const time = clockTime(d)
  if (days === 0) return d.getHours() < 5 ? i18n.t('Last night at {{time}}', { time }) : i18n.t('Today at {{time}}', { time })
  if (days === 1) return d.getHours() >= 18 ? i18n.t('Last night at {{time}}', { time }) : i18n.t('Yesterday at {{time}}', { time })
  return when(iso)
}

/** One row: what needs an admin, and the page that answers it. */
function useRowView(r: HealthRow): { to: string; picture: ReactNode; name: string; sub: string } {
  const { t } = useTranslation()
  const access = useAuthStore((s) => s.instance)
  const mine = useServerStore((s) => r.kind === 'safety' && s.servers.some((x) => x.id === r.serverId && !x.adminView))
  switch (r.kind) {
    case 'safety': {
      // Its Safety page where you're in it; else Instance admin → Servers (to look in as a moderator), else Safety
      const to = mine ? `/servers/${r.serverId}/settings/safety` : hasInstanceAccess(access, InstancePermissions.VIEW_SERVERS) ? '/admin/servers' : '/admin/safety'
      const raid = r.raidAt ? t('A raid alert at {{time}} · {{count}} joins', { time: when(r.raidAt), count: r.raidCount, defaultValue_one: 'A raid alert at {{time}} · {{count}} join' }) : null
      return { to, picture: icon(SHIELD, 'danger'), name: r.lockedDownAt ? t('{{server}} is locked down', { server: r.serverName }) : t('A raid alert in {{server}}', { server: r.serverName }), sub: raid ?? t('Locked down since {{time}}', { time: when(r.lockedDownAt) }) }
    }
    case 'safety-elsewhere': {
      // Servers you aren't in, whose names aren't yours to see without View servers: how many, and where to answer
      const n = r.servers
      const name = r.lockedDown === n ? t('{{count}} servers are locked down', { count: n, defaultValue_one: 'A server is locked down' })
        : !r.lockedDown ? t('Raid alerts in {{count}} servers', { count: n, defaultValue_one: 'A raid alert in a server' })
          : t('{{count}} servers are locked down or have a raid alert', { count: n })
      return { to: '/admin/safety', picture: icon(SHIELD, 'danger'), name, sub: t('Servers you aren’t in · Control panel → Safety', { count: n, defaultValue_one: 'A server you aren’t in · Control panel → Safety' }) }
    }
    case 'email':
      return r.state === 'off'
        ? { to: '/admin/email', picture: icon(MAIL, 'warn'), name: t('Email is off'), sub: t('Sign-up asks for an address · Turn it on') }
        : { to: '/admin/email', picture: icon(MAIL, 'warn'), name: t('Email has never been tested'), sub: t('Sign-up asks for an address · Send a test') }
    case 'mail-server':
      return { to: '/admin/email', picture: icon(MAIL_NEW, 'warn'), name: t('A mail server change is waiting'), sub: r.proposedBy ? t('{{name}} asked to send from {{host}} · Yours to accept', { name: r.proposedBy, host: r.host }) : t('Someone asked to send from {{host}} · Yours to accept', { host: r.host }) }
    case 'version':
      // Slandr here moved to Health (0.9.18)
      // Update now (0.9.18): to the Creator where the helper can install it
      return { to: '/admin/health', picture: icon(DOWN, 'accent'), name: t('Slandr {{version}} is out', { version: r.latest }), sub: r.update ? t('This instance runs {{version}} · Update now', { version: r.running }) : t('This instance runs {{version}} · What’s new', { version: r.running }) }
    case 'erasure':
      // An account's posts being deleted with it (0.9.21): how far, never whose; more waiting their turn
      // Opens Health's Running now (board 21.3-7) for whoever opens Health, else Users
      return { to: hasInstanceAccess(access, InstancePermissions.MANAGE_ACCESS) ? '/admin/health#h-running' : '/admin/users', picture: icon(PROBLEM, 'accent'), name: t('An account’s posts are being deleted'),
        sub: [r.total ? t('{{done}} of {{total}} so far', { done: r.done, total: r.total }) : t('Starting'), r.waiting ? t('{{count}} more waiting', { count: r.waiting }) : ''].filter(Boolean).join(' · ') }
    case 'call-reports':
      return { to: '/admin/call-reports', picture: icon(CALL, 'warn'), name: t('{{count}} call problems were reported', { count: r.unread, defaultValue_one: 'A call problem was reported' }), sub: t('New in Control panel → Call reports') }
    case 'video-queue': {
      // Videos waiting their turn (0.9.19, part twelve): once the oldest has waited ten minutes
      const wait = waitedFor(r.oldestAt)
      return { to: '/admin/health', picture: icon(FILM, 'warn'), name: t('{{count}} videos are waiting their turn', { count: r.waiting, defaultValue_one: 'A video is waiting its turn' }), sub: t('The oldest for {{length}} · Health', { length: wait }) }
    }
    case 'problem-reports':
      // Report a problem (0.9.19, part eleven), beside the call reports
      return { to: '/admin/problem-reports', picture: icon(PROBLEM, 'warn'), name: t('{{count}} problems were reported', { count: r.unread, defaultValue_one: 'A problem was reported' }), sub: t('New in Control panel → Problem reports') }
    case 'disk': {
      // The disk running low (0.9.18): how full, how much is left; red once uploads have stopped
      const used = Math.round((1 - r.free / Math.max(1, r.total)) * 100)
      return r.level === 'full'
        ? { to: '/admin/storage', picture: icon(DISK, 'danger'), name: t('Uploads have stopped: the disk is full'), sub: t('{{size}} left · Storage', { size: storageSize(r.free) }) }
        : { to: '/admin/storage', picture: icon(DISK, 'warn'), name: t('The disk is {{percent}}% full', { percent: used }), sub: t('{{size}} left · Storage', { size: storageSize(r.free) }) }
    }
    case 'bucket':
      // The storage isn't this instance's (0.9.18): nothing is cleaned up until it's put right
      return { to: '/admin/storage', picture: icon(DISK, 'warn'), name: r.state === 'other' ? r.reason === 'address' ? t('This storage is marked for another address') : t('This storage belongs to another instance') : r.state === 'missing' ? t('This storage isn’t marked as this instance’s') : t('Whose storage this is can’t be read'),
        sub: t('Cleaning up files is off · Storage') }
    case 'backup': {
      // Backups (0.9.18), the Creator's: the last one failed (when, and "not enough room" when that was why), the backup
      // service stopped answering, or none in 3 days
      const at = r.at ? when(r.at) : null
      // When it failed (a time, "Last night at 9:15 PM"), and why where it's known: each pair a line of its own
      const failedAt = r.at ? atTime(r.at) : null
      if (r.state === 'failed') {
        const sub = r.reason === 'room' ? (failedAt ? t('{{when}}: not enough room · Backups', { when: failedAt }) : t('not enough room · Backups'))
          : r.reason === 'stopped' ? (failedAt ? t('{{when}}: it was cut off · Backups', { when: failedAt }) : t('it was cut off · Backups'))
            : r.reason === 'env' ? (failedAt ? t('{{when}}: deploy/.env couldn’t be read · Backups', { when: failedAt }) : t('deploy/.env couldn’t be read · Backups'))
              : failedAt ? t('{{when}} · Backups', { when: failedAt }) : t('See why · Backups')
        return { to: '/admin/backups', picture: icon(BOX, 'danger'), name: t('The last backup failed'), sub }
      }
      if (r.state === 'service') return { to: '/admin/backups', picture: icon(BOX, 'danger'), name: t('The backup service stopped'), sub: at ? t('It last answered {{when}} · Backups', { when: at }) : t('Nothing backs up until it’s back · Backups') }
      // Copies off the machine: never set up, or the last one failed (the server's key changed, the bucket refused)
      if (r.state === 'local-only') return { to: '/admin/backups', picture: icon(NO_CLOUD, 'warn'), name: t('Backups never leave this machine'), sub: t('Set up a copy off it · Backups') }
      if (r.state === 'copy-failed') {
        const sub = r.reason === 'host-key' ? (failedAt ? t('{{when}}: the server’s key changed · Backups', { when: failedAt }) : t('the server’s key changed · Backups'))
          : failedAt ? t('{{when}} · Backups', { when: failedAt }) : t('See why · Backups')
        return { to: '/admin/backups', picture: icon(CLOUD, 'danger'), name: t('The last copy off the machine failed'), sub }
      }
      return { to: '/admin/backups', picture: icon(BOX, 'warn'), name: r.at ? t('No backup in 3 days') : t('This instance has never been backed up'), sub: at ? t('The last one finished {{when}} · Backups', { when: at }) : t('Back up now, and turn on the nightly backup · Backups') }
    }
    case 'host': {
      // Health (0.9.18), the Creator's: the worst of what it found, and how many more
      const first = r.problems[0]
      const w = first ? problemWords(first) : { title: t('Something needs a look'), tone: 'warn' as const }
      const more = r.problems.length - 1
      const when = first?.kind === 'service' && first.at ? atTime(first.at) : null
      const sub = when ? (more ? t('{{when}} · {{count}} more · Health', { when, count: more }) : t('{{when}} · Health', { when }))
        : more ? t('{{count}} more · Health', { count: more }) : t('See what to do · Health')
      return { to: '/admin/health', picture: icon(PULSE, w.tone === 'danger' ? 'danger' : 'warn'), name: w.title, sub }
    }
    default:
      // A kind from a newer server than this app (a cached app, the desktop app's own copy): shown plainly, never a crash
      return { to: '/admin', picture: icon(OTHER, 'accent'), name: t('Something needs a look'), sub: t('Control panel') }
  }
}

function HealthLine({ r }: { r: HealthRow }) {
  const v = useRowView(r)
  return (
    <Link to={v.to} className={row}>
      {v.picture}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-semibold">{v.name}</span>
        <span className="block truncate text-[13px] text-muted">{v.sub}</span>
      </span>
    </Link>
  )
}

/**
 * Whether Instance health has something to show (its `useShowing`): a row to look at. While it's wanted, asked for
 * now and every five minutes (and again on socket:ready, server:safety and instance:health: hooks/useSocket.ts).
 */
export function useHealthShowing(wanted: boolean) {
  const rows = useHealthStore((s) => s.rows)
  const load = useHealthStore((s) => s.load)
  useEffect(() => {
    if (!wanted) return
    inBackground(load())
    const timer = setInterval(() => inBackground(load()), EVERY)
    return () => clearInterval(timer)
  }, [wanted, load])
  return !!rows?.length
}

/**
 * Instance health (0.9.14, board 16.6): what needs an instance admin now, each row only for whoever can answer it
 * (GET /api/instance/health decides): a lockdown or raid alert anywhere (by name where you're in the server or hold
 * View servers, else counted), email off or never tested while sign-up asks for an address, a mail server change
 * waiting for the Creator, a newer Slandr while the check is on, call problems reported that no Admin has opened (0.9.16),
 * the disk running low or full to whoever holds Manage storage (0.9.18), a backup that failed, none in 3 days, a copy off
 * the machine that failed, or backups that never leave the machine, to the Creator (0.9.18), and what Instance admin →
 * Health found wrong (a service down, the certificate running out), to the Creator (0.9.18).
 * Each row leads to the page that answers it. Only for instance admins, only while something needs them.
 */
export function HealthCard() {
  const { t } = useTranslation()
  // Asked for by its useShowing, which Home calls whether or not the card is drawn
  const rows = useHealthStore((s) => s.rows)
  if (!rows?.length) return null
  return (
    <Card id="health" title={t('Instance health')} count={t('{{count}} to look at', { count: rows.length })} more={{ to: '/admin', label: t('Control panel') }}>
      <ul>{rows.map((r) => <li key={r.kind === 'safety' ? `safety-${r.serverId}` : r.kind === 'backup' ? `backup-${r.state}` : r.kind}><HealthLine r={r} /></li>)}</ul>
    </Card>
  )
}
