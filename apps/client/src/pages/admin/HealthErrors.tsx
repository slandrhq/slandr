import { useCallback, useEffect, useRef, useState } from 'react'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { SocketEvents, type HostErrorsView, type HostHealthView, type HostServiceId, type JobView } from '@slandr/shared'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { PageHeader } from '../../components/layout/SettingsPage'
import { RestartDialog, type RestartTarget, type Restarted } from '../../components/admin/RestartDialog'
import { BackChevron } from '../../components/ui/BackChevron'
import { BoneLines, Bones } from '../../components/ui/Bones'
import { api, ApiError, inBackground } from '../../lib/api'
import { clockTime } from '../../lib/clock'
import { SERVICE_TABS, serviceBare, serviceName, serviceShort, serviceTab, stateWords } from '../../lib/hostHealth'
import { known } from '../../lib/known'
import { getSocket } from '../../lib/socket'
import { useAuthStore } from '../../stores/authStore'
import { pill, ago } from './Health'

// Instance admin → Health → Recent errors (0.9.18, board 18.3): the last day's errors and warnings, a tab for each
// service whose log can be read here. The server's own come from its list (lib/errorLog.ts) and need no helper;
// another service's are read by the host helper (POST /api/instance/host/logs), once when its tab is opened and again
// when asked, kept with the job. Everything is cleaned before it's shown or copied (secrets, tokens, the values a
// failed query was given, emails, addresses cut to their network). Copy for a bug report copies the lines with the
// version and the setup, and nothing else.

// A reading older than this is taken again when its tab is opened
const STALE_MS = 10 * 60_000

export default function AdminHealthErrors() {
  const { t } = useTranslation('admin')
  const isCreator = useAuthStore((s) => !!s.instance?.isCreator && !s.instance.passwordFirst)
  const version = useAuthStore((s) => s.version)
  const [params, setParams] = useSearchParams()
  const [health, setHealth] = useState<HostHealthView | null>(null)
  const [view, setView] = useState<HostErrorsView | null>(null)
  const [error, setError] = useState('')
  const [jobId, setJobId] = useState<string | null>(null)
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null)
  const [restartFor, setRestartFor] = useState<RestartTarget | null>(null)
  const [notice, setNotice] = useState('')

  useEffect(() => { if (isCreator) inBackground(api.get<HostHealthView>('/api/instance/host/health').then(setHealth)) }, [isCreator])
  const tabs = (health?.services ?? []).filter((s) => s.logs)
  const asked = params.get('service') as HostServiceId | null
  // The address's service, once Health says its log can be read here (until then, taken at its word)
  const service: HostServiceId = asked && (!health || tabs.some((one) => one.id === asked)) ? asked : 'server'
  // The tab shown now: an answer for another (a tab left before its log came) is dropped
  const showing = useRef(service)
  showing.current = service

  const read = useCallback(async (s: HostServiceId, again = false) => {
    setError('')
    try {
      const v = await api.get<HostErrorsView>(`/api/instance/host/errors?service=${s}`)
      if (showing.current !== s) return
      setView(v)
      if (v.job) { setJobId(v.job.id); return }
      // Another service's log: read by the helper when there's no reading from the last few minutes, or when asked
      if (s !== 'server' && (again || !v.readAt || Date.now() - new Date(v.readAt).getTime() > STALE_MS)) {
        const { job } = await api.post<{ job: JobView }>('/api/instance/host/logs', { service: s, lines: 200 })
        if (job.status === 'failed') setError(job.error ?? i18n.t('The helper couldn’t read that log.'))
        else setJobId(job.id)
      }
    } catch (err) {
      if (err instanceof ApiError && err.body.job) setJobId((err.body.job as JobView).id)
      else setError(err instanceof ApiError ? err.message : i18n.t('That log couldn’t be read. Try again.'))
    }
  }, [])
  useEffect(() => { if (isCreator) { setView(null); setCopied(null); void read(service) } }, [isCreator, service, read])

  // The helper's reading as it goes
  const current = useRef<string | null>(null)
  useEffect(() => { current.current = jobId }, [jobId])
  const take = useCallback((j: JobView) => {
    if (j.id !== current.current || j.status === 'queued' || j.status === 'running') return
    current.current = null
    setJobId(null)
    if (j.status !== 'done') setError(j.error ?? i18n.t('The helper couldn’t read that log.'))
    inBackground(api.get<HostErrorsView>(`/api/instance/host/errors?service=${service}`).then((v) => { if (showing.current === v.service) setView(v) }))
  }, [service])
  useEffect(() => {
    const socket = getSocket()
    const on = ({ job }: { job: JobView }) => take(job)
    socket.on(SocketEvents.JOB_UPDATED, on)
    return () => { socket.off(SocketEvents.JOB_UPDATED, on) }
  }, [take])
  useEffect(() => {
    if (!jobId) return
    const timer = setInterval(() => inBackground(api.get<{ job: JobView }>(`/api/instance/jobs/${jobId}`).then(({ job }) => take(job))), 2000)
    return () => clearInterval(timer)
  }, [jobId, take])

  if (!isCreator) return <Navigate to="/admin/health" replace />

  const svc = health?.services.find((s) => s.id === service)
  // How it's set up, and the copy itself: a bug report's technical details, for Slandr's developers, in English
  const setupWords = () => {
    if (!health) return ''
    const https = health.certificate?.by === 'caddy' ? 'Caddy' : health.certificate?.by === 'cloudflare' ? 'a Cloudflare Tunnel' : health.certificate ? 'HTTPS outside' : 'no HTTPS here' // i18n-english: a bug report's technical details
    const voice = health.voice ? `voice ${health.voice.where}` : 'no voice' // i18n-english: a bug report's technical details
    return `${https}, ${voice}${health.helper === 'installed' ? ', the helper' : health.helper === 'platform' ? ', a platform' : ''}` // i18n-english: a bug report's technical details
  }
  const copy = () => {
    if (!view) return
    const lines = view.lines.map((l) => `${l.at ?? '-'} ${l.level.toUpperCase()} ${l.text}${l.count > 1 ? ` (×${l.count})` : ''}`)
    const text = [`Slandr ${version ?? ''} (${setupWords()})`, `${known(SERVICE_TABS, service, service)}, the last day:`, ...(lines.length ? lines : ['nothing'])].join('\n') // i18n-english: a bug report's technical details
    ;(navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'))).then(() => setCopied('yes'), () => setCopied('no'))
  }
  const restarted = (r: Restarted) => {
    setRestartFor(null)
    setNotice(r.kind === 'server' ? t('Slandr’s server is restarting. Everyone reconnects by themselves in a few seconds.') : r.job.status === 'failed' ? r.job.error ?? t('The restart didn’t start.') : t('Restarting {{service}}: Health follows it.', { service: serviceShort(service) }))
  }
  const reading = !!jobId
  const n = (id: HostServiceId) => id === 'server' ? health?.errors.server ?? null : health?.errors.services.find((x) => x.service === id)?.count ?? null

  return (
    <AdminLayout title={t('Recent errors')} subtitle="" bare>
      {/* Under Health: its link above the title, as a page under a section has it */}
      <Link to="/admin/health" className="-mt-3 mb-1 hidden h-8 items-center gap-1 text-sm font-semibold text-accent no-underline md:inline-flex"><BackChevron />{t('Health')}</Link>
      <PageHeader title={t('Recent errors')} sub={t('The last day’s errors and warnings, by service. Secrets, tokens, email addresses and message text are taken out, and addresses cut to their network, before they’re shown or copied.')}
        action={<button type="button" className={`${pill} w-full md:w-auto`} disabled={!view} onClick={copy}>{copied === 'yes' ? t('Copied') : t('Copy for a bug report')}</button>} />
      {copied === 'no' && <p role="alert" className="mb-3 text-[13px] text-danger">{t('This browser didn’t allow copying. Select the lines and copy them.')}</p>}
      {tabs.length > 1 && (
        <div role="tablist" aria-label={t('Services')} className="flex w-full gap-1 overflow-x-auto rounded-12 bg-selected p-[3px] md:w-fit">
          {tabs.map((one) => {
            const on = one.id === service
            const count = n(one.id)
            return (
              <button key={one.id} role="tab" aria-selected={on} onClick={() => setParams(one.id === 'server' ? {} : { service: one.id }, { replace: true })}
                className={`h-11 shrink-0 whitespace-nowrap rounded-9 px-3.5 text-sm font-semibold md:h-9 ${on ? 'bg-accent-soft text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'hover:bg-hover'}`}>
                {serviceTab(one.id)}{count !== null && <span className="ml-1 font-normal text-muted">{count}</span>}
              </button>
            )
          })}
        </div>
      )}
      <div className="mt-4 flex items-center gap-4">
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{serviceTab(service)}</span>
          <span className="block text-[13px] leading-snug text-muted">
            {reading ? t('The helper is reading its log…')
              : service === 'server' ? t('Kept by the server itself: restarting it doesn’t need the helper.')
                : view?.readAt ? t('Read from its log {{when}}.', { when: ago(view.readAt) }) : svc ? t('{{what}}.', { what: stateWords(svc.state)[0] }) : ''}
          </span>
        </span>
        {service !== 'server' && <button type="button" className={pill} disabled={reading} onClick={() => void read(service, true)}>{t('Read again')}</button>}
        {svc?.restart && <button type="button" className={pill} onClick={() => setRestartFor(service)} aria-label={t('Restart {{service}}', { service: serviceName(service) })}>{t('Restart {{service}}', { service: serviceBare(service) })}</button>}
      </div>
      {notice && <p role="status" className="mt-3 rounded-12 bg-selected px-4 py-3 text-sm">{notice}</p>}
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      {view ? (
        view.lines.length ? (
          <ul aria-label={t('{{service}}’s errors and warnings', { service: serviceTab(service) })} className="mt-2">
            {view.lines.map((l, i) => (
              <li key={i} className="grid grid-cols-[auto_1fr_auto] items-start gap-x-3 gap-y-1 border-t border-line py-3 md:grid-cols-[72px_64px_1fr_auto] md:gap-x-4">
                <span className="text-[13px] text-muted">{l.at ? clockTime(l.at) : ''}</span>
                <span className={`w-fit rounded-5 px-1.5 py-0.5 font-mono text-[11px] font-bold tracking-wide ${l.level === 'warn' ? 'bg-warn/15 text-warn' : 'bg-danger-soft text-danger-ink'}`}>{l.level.toUpperCase()}</span>
                <code className="col-span-3 row-start-2 whitespace-pre-wrap font-mono text-[13px] leading-relaxed [overflow-wrap:anywhere] md:col-span-1 md:row-start-auto">{l.text}</code>
                <span className="col-start-3 row-start-1 text-[13px] text-muted md:col-start-auto md:row-start-auto">{l.count > 1 ? `×${l.count}` : ''}</span>
              </li>
            ))}
          </ul>
        ) : !reading && <p className="mt-2 border-t border-line pt-4 text-sm text-muted">{t('Nothing in the last day.')}</p>
      ) : !error && <Bones label={t('Reading the log')}><BoneLines lines={6} className="mt-4" /></Bones>}
      {/* (how it's set up shown as the copy has it, in English) */}
      <p className="mt-5 text-[13px] leading-snug text-muted">{health
        ? t('“Copy for a bug report” copies these lines with the version (Slandr {{version}}), how it’s set up ({{setup}}) and nothing else.', { version, setup: setupWords() })
        : t('“Copy for a bug report” copies these lines with the version (Slandr {{version}}), how it’s set up and nothing else.', { version })}</p>
      {restartFor && <RestartDialog service={restartFor} view={health} onClose={() => setRestartFor(null)} onRestarted={restarted} />}
    </AdminLayout>
  )
}
