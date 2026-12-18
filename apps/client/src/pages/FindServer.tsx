import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { DASHBOARD, type PublicServerCard as Server } from '@slandr/shared'
import { api } from '../lib/api'
import { useTitle } from '../lib/title'
import { useInstanceStore } from '../stores/instanceStore'
import { AppShell } from '../components/layout/AppShell'
import { PublicServerCard, useJoinPublicServer } from '../components/servers/PublicServerCard'
import { ReportDialog } from '../components/dialogs/ReportDialog'
import { PhoneHeader } from '../components/layout/PhoneSettings'
import { BackChevron } from '../components/ui/BackChevron'
import { EmptyState } from '../components/ui/EmptyState'
import { pageHeadline } from '../components/layout/SettingsPage'

/**
 * /servers/find (0.9.10): the public servers on this instance, joined
 * without an invite. Reached from Home's Add a server.
 */
export default function FindServer() {
  const { t } = useTranslation()
  useTitle(t('Find a server'))
  const instanceName = useInstanceStore((s) => s.info?.name) ?? t('this instance')
  const allowed = useInstanceStore((s) => s.info?.publicServers !== false)
  const [list, setList] = useState<Server[] | null>(null)
  // How many there are with nothing typed: the headline's number (a search's answer is not it). The server
  // sends 200 at most, so a full list is not a count: the headline keeps the page's name then.
  const [total, setTotal] = useState<number | null>(null)
  const [q, setQ] = useState('')
  const { join, busy, error, setError } = useJoinPublicServer()
  const [reporting, setReporting] = useState<Server | null>(null)

  const load = useCallback((query: string) => api.get<{ servers: Server[] }>(`/api/public-servers${query ? `?q=${encodeURIComponent(query)}` : ''}`)
    .then(({ servers }) => { setList(servers); if (!query) setTotal(servers.length < 200 ? servers.length : null) }).catch(() => setError(t('Could not load the servers.'))), [setError, t])
  useEffect(() => { const timer = setTimeout(() => void load(q.trim()), q ? 250 : 0); return () => clearTimeout(timer) }, [q, load])

  return (
    <AppShell bare>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <PhoneHeader back={{ to: '/home', label: t('Back to {{page}}', { page: t(DASHBOARD) }) }} title={t('Find a server')} />
        <div className="mx-auto max-w-[1100px] px-4 pb-16 pt-4 md:px-8 md:pt-9">
          <Link to="/home" className="hidden h-10 items-center gap-1.5 text-sm font-medium text-ink no-underline md:inline-flex"><BackChevron />{t(DASHBOARD)}</Link>
          <div className="mt-2 flex flex-wrap items-center gap-4 md:items-start">
            <div className="min-w-0 flex-1">
              <h1 className={`hidden md:block ${pageHeadline}`}>{total && !q.trim() ? t('{{count, number}} public servers', { count: total, defaultValue_one: '{{count, number}} public server' }) : t('Find a server')}</h1>
              <p className="mt-1 text-sm text-muted">{t('Public servers on {{instance}}. Join any of them, no invite needed.', { instance: instanceName })}</p>
            </div>
            <label className="flex h-11 w-full items-center gap-2 rounded-pill border border-edge bg-surface px-3.5 text-muted focus-within:border-accent sm:w-[300px] md:mt-1">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
              <input aria-label={t('Search public servers')} placeholder={t('Search')} value={q} onChange={(e) => setQ(e.target.value)} className="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none" />
            </label>
          </div>
          {error && <p role="alert" className="mt-4 text-sm text-danger">{error}</p>}
          {!allowed && <EmptyState size="page" className="mt-6" title={t('{{instance}} doesn’t have public servers', { instance: instanceName })}>{t('Ask someone for an invite instead.')}</EmptyState>}
          {allowed && list && list.length === 0 && (
            (q.trim() ? <p className="mt-8 text-center text-sm text-muted">{t('No public server matches that.')}</p> : <EmptyState size="page" className="mt-6" title={t('No public servers yet')}>{t('A server’s Principal can ask to make theirs public in Server settings.')}</EmptyState>)
          )}
          {allowed && !!list?.length && (
            <ul className="mt-6 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {list.map((s) => <PublicServerCard key={s.id} server={s} joining={busy === s.id} onJoin={() => void join(s)} onReport={() => setReporting(s)} />)}
            </ul>
          )}
        </div>
      </main>
      {reporting && <ReportDialog target={{ kind: 'server', serverId: reporting.id, name: reporting.name }} onClose={() => setReporting(null)} />}
    </AppShell>
  )
}
