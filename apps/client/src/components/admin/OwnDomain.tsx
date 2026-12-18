import { useCallback, useEffect, useState } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { DOMAIN_AFTER, domainGoBack, domainProblem, HostDomainSteps, SocketEvents, type HostDomainCheck, type HostDomainResult, type HostDomainView, type JobView } from '@slandr/shared'
import { api, ApiError, inBackground } from '../../lib/api'
import { clockTime, labelList } from '../../lib/clock'
import { getSocket } from '../../lib/socket'
import { Modal, inputClass, labelClass, primaryButton, secondaryButton } from '../ui/Modal'
import { ALERT, BACK, CHECK, pill, primaryPill, spinner, Steps, svg, Terminal, type StepState } from './hostBits'

/**
 * Use your own domain (0.9.18, Slandr here at the top of Health, in board C's look), the Creator's: shown while the
 * instance is on the one-click image's temporary address (https://203-0-113-7.sslip.io). The DNS records to make, a
 * check of them from the server, then the move: the host helper's set-domain, which restarts Slandr on the new address
 * and goes back to the temporary one by itself if it doesn't answer over HTTPS. Sessions belong to the address they were
 * made on, so once it's there this page sends you to the new address, where everyone signs in again.
 */

const GLOBE = 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9M12 3C9.5 5.5 8.2 8.5 8.2 12s1.3 6.5 3.8 9'
const isOpen = (j: JobView | null | undefined) => !!j && (j.status === 'queued' || j.status === 'running')
// How long this page watches a move (the server's LONGEST_MS for set-domain): past it, it stops asking and says where to look
const WATCH_MS = 45 * 60_000

/** What doesn't come along to the new address, as a list (the shared package's lines, looked up in the catalog as they are). */
function AfterList({ className = '' }: { className?: string }) {
  const { t } = useTranslation('admin')
  return (
    <ul className={`list-disc space-y-0.5 pl-5 text-[13px] leading-snug ${className}`}>
      {DOMAIN_AFTER.map((l) => <li key={l}>{t(l)}</li>)}
    </ul>
  )
}

const tryLink = (name: string) => <a className="break-all font-semibold text-accent underline-offset-2 hover:underline" href={`https://${name}`} target="_blank" rel="noreferrer">{i18n.t('Try {{address}}', { address: `https://${name}` })}</a>

function stepWords(step: (typeof HostDomainSteps)[number], to: string) {
  const t = i18n.getFixedT(null, 'admin')
  switch (step) {
    case 'dns': return t('Checking {{domain}} points here', { domain: to })
    case 'settings': return t('Writing the new address')
    case 'restart': return t('Restarting Slandr on it')
    case 'https': return t('Getting a certificate for {{domain}}', { domain: to })
  }
}

export function OwnDomain() {
  const { t } = useTranslation('admin')
  const [view, setView] = useState<HostDomainView | null>(null)
  const [domain, setDomain] = useState('')
  const [check, setCheck] = useState<HostDomainCheck | null>(null)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState('')
  const [asking, setAsking] = useState(false)
  // The server away while it restarts on the new address; then the new address answering
  const [away, setAway] = useState(false)
  const [arrived, setArrived] = useState<string | null>(null)
  const [countdown, setCountdown] = useState(5)
  // Watched long enough (WATCH_MS): neither address may be answering, so this page stops asking
  const [gaveUp, setGaveUp] = useState(false)
  // A move that ended stuck or cut off, put aside to try again
  const [retry, setRetry] = useState(false)

  const load = useCallback(async () => {
    const v = await api.get<HostDomainView>('/api/instance/host/domain')
    setView(v)
    return v
  }, [])
  useEffect(() => { inBackground(load()) }, [load])

  const job = view?.job ?? null
  const moving = isOpen(job)
  const to = (job?.progress?.to ?? (job?.result as Partial<HostDomainResult> | null)?.to ?? domain) || ''

  // The job as it goes: job:updated, and asked for every few seconds; once the server stops answering, it's restarting
  useEffect(() => {
    const socket = getSocket()
    const on = ({ job: j }: { job: JobView }) => { if (j.lane === 'host' && j.kind === 'set-domain') inBackground(load()) }
    socket.on(SocketEvents.JOB_UPDATED, on)
    return () => { socket.off(SocketEvents.JOB_UPDATED, on) }
  }, [load])
  // Every few seconds while it runs: once moved, this address is answered by Caddy alone, with /moved.json saying where
  // to and a redirect there for everything else (MOVED_FROM), which is how this page learns it's done; not answering at
  // all means Slandr is restarting (or Caddy getting its certificate). The new address itself can't be asked from here:
  // the page's security policy allows only its own.
  const startedAt = job ? new Date(job.createdAt).getTime() : 0
  useEffect(() => {
    if (!moving || arrived || gaveUp) return
    const timer = setInterval(() => {
      if (Date.now() - startedAt > WATCH_MS) { setGaveUp(true); return }
      fetch('/moved.json', { cache: 'no-store' }).then(async (r) => {
        const moved = r.ok && /json/.test(r.headers.get('Content-Type') ?? '') ? (await r.json() as { movedTo?: string }).movedTo : undefined
        if (moved && /^[a-z0-9][a-z0-9.-]{2,99}$/.test(moved)) setArrived(moved)
      }, () => {})
      fetch('/api/instance/host/domain', { redirect: 'manual', credentials: 'include', cache: 'no-store' }).then(async (r) => {
        if (r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400)) { if (to) setArrived(to); return }
        if (!r.ok) { setAway(true); return }
        setView(await r.json() as HostDomainView)
        setAway(false)
      }, () => setAway(true))
    }, 3000)
    return () => clearInterval(timer)
  }, [moving, arrived, gaveUp, startedAt, to])
  // Gone: the new address answered, or the job ended done while this page could still ask (then the old address goes)
  useEffect(() => { if (job?.status === 'done' && job.kind === 'set-domain' && view?.temporary) setArrived(to) }, [job?.status, job?.kind, view?.temporary, to])
  useEffect(() => {
    if (!arrived) return
    if (countdown <= 0) { window.location.assign(`https://${arrived}/login`); return }
    const timer = setTimeout(() => setCountdown((c) => c - 1), 1000)
    return () => clearTimeout(timer)
  }, [arrived, countdown])

  if (!view) return null
  const result = job && !isOpen(job) ? (job.result as Partial<HostDomainResult> & { refused?: string } | null) : null

  // On the new address already (the move finished, here): a word that it did, for a day
  if (!view.temporary) {
    if (job?.status !== 'done' || !result?.to) return null
    return (
      <div role="status" className="mt-3 flex items-start gap-3 rounded-2xl border border-ok/40 bg-ok/10 px-4 py-3.5 md:px-5">
        {svg(CHECK, 'mt-0.5 h-[22px] w-[22px] shrink-0 text-ok')}
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{t('Moved to {{domain}}', { domain: result.to })}</span>
          <span className="mt-1 block text-[13px] leading-snug text-muted">{[
            t('From {{address}} at {{time}}.', { address: result.from ?? t('the temporary address'), time: clockTime(new Date(job.finishedAt ?? job.createdAt)) }),
            result.warning ? t('Everyone signs in again here.') : t('The old address forwards visitors here, and everyone signs in again here.'),
            t('Written in the audit log.'),
          ].join(' ')}</span>
          {result.warning && <span role="alert" className="mt-2 block rounded-12 border border-warn/60 bg-warn/10 px-3 py-2 text-[13px] leading-snug text-ink">{result.warning}</span>}
          <AfterList className="mt-1.5 text-muted" />
        </span>
      </div>
    )
  }

  // ---------------------------------------------------------------- moving, or there
  if (arrived) {
    return (
      <div role="status" className="mt-3 rounded-2xl border border-ok/40 bg-ok/10 px-4 py-3.5 md:px-5">
        <div className="flex flex-wrap items-start gap-3">
          {svg(CHECK, 'mt-0.5 h-[22px] w-[22px] shrink-0 text-ok')}
          <span className="min-w-0 flex-1">
            <span className="block text-[17px] font-semibold">{t('Slandr is at {{address}}', { address: `https://${arrived}` })}</span>
            <span className="mt-1 block text-[13px] leading-snug text-muted">{`${t('Sign in again there: sessions belong to the address they were made on, so everyone signs in once more, you included.')} ${t('Taking you there in {{count}} seconds.', { count: countdown, defaultValue_one: 'Taking you there in {{count}} second.' })}`}</span>
            {result?.warning && <span role="alert" className="mt-2 block rounded-12 border border-warn/60 bg-warn/10 px-3 py-2 text-[13px] leading-snug text-ink">{result.warning}</span>}
            <AfterList className="mt-1.5 text-muted" />
          </span>
          <a className={primaryPill} href={`https://${arrived}/login`}>{t('Go there now')}</a>
        </div>
      </div>
    )
  }
  if (moving && job) {
    const step = job.progress?.step ?? 'dns'
    const at = step === 'rollback' ? HostDomainSteps.length : HostDomainSteps.indexOf(step as (typeof HostDomainSteps)[number])
    return (
      <div role="status" className="mt-3 rounded-2xl border border-line bg-surface px-4 py-3.5 md:px-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {gaveUp ? svg(ALERT, 'h-4 w-4 shrink-0 text-warn') : spinner(16)}
          <span className="min-w-0 flex-1 text-[15px] font-semibold">{step === 'rollback' ? t('Going back to {{address}}', { address: job.progress?.from ?? t('the temporary address') }) : t('Moving to {{domain}}', { domain: to })}</span>
          <span className="text-[13px] text-muted">{t('started at {{time}}', { time: clockTime(new Date(job.createdAt)) })}</span>
        </div>
        <Steps items={[
          ...HostDomainSteps.map((s, i) => ({
            label: stepWords(s, to),
            state: (i < at || step === 'rollback' ? 'ok' : i === at ? 'now' : 'todo') as StepState,
            fig: s === 'restart' && i >= at ? t('everyone reconnects in about a minute') : s === 'https' && i >= at ? t('up to 5 minutes') : undefined,
          })),
          ...(step === 'rollback' ? [{ label: t('{{domain}} didn’t answer: back to the temporary address', { domain: to }), state: 'now' as StepState }] : []),
        ]} />
        {gaveUp
          ? <p role="alert" className="mt-2.5 rounded-12 border border-warn/60 bg-warn/10 px-3 py-2 text-[13px] leading-snug text-ink">{job.progress?.from
            ? t('This page stopped watching after 45 minutes without hearing how the move ended. Try {{to}} and {{from}}; if neither answers, on the machine: deploy/slandr helper status.', { to: `https://${to}`, from: `https://${job.progress.from}` })
            : t('This page stopped watching after 45 minutes without hearing how the move ended. Try {{to}}; if it doesn’t answer, on the machine: deploy/slandr helper status.', { to: `https://${to}` })}</p>
          : <p className="mt-2.5 text-[13px] text-muted">{[
            ...(away ? [t('Slandr is restarting, so this address may stop answering: this page watches for the new one and takes you there.')] : []),
            t('When it’s done, everyone signs in again at {{address}}. You’re emailed when it ends.', { address: `https://${to}` }),
          ].join(' ')}</p>}
        {(gaveUp || step === 'https') && to && <p className="mt-1.5 text-[13px]">{tryLink(to)}</p>}
      </div>
    )
  }

  // ---------------------------------------------------------------- stuck, or cut off: what to try, not the form
  if (result && (result.outcome === 'stuck' || result.outcome === 'unknown') && !retry) {
    const goBack = domainGoBack(result.backup)
    return (
      <div role="alert" className="mt-3 rounded-2xl border border-danger-line bg-danger-soft px-4 py-3.5 md:px-5">
        <div className="flex items-start gap-3">
          {svg(ALERT, 'mt-0.5 h-[22px] w-[22px] shrink-0 text-danger-ink')}
          <span className="min-w-0 flex-1 text-[13px] leading-snug">
            <span className="block text-[15px] font-semibold">{result.outcome === 'stuck' ? t('The move to {{domain}} is stuck', { domain: result.to }) : t('The move to {{domain}} was cut off', { domain: result.to })}</span>
            <span className="mt-0.5 block text-ink-soft">{job?.error}</span>
            <span className="mt-2 flex flex-wrap gap-x-4 gap-y-1">{result.to && tryLink(result.to)}{result.from && tryLink(result.from)}</span>
            <span className="mt-2 block text-ink-soft">{t('If neither answers, on the machine, in the Slandr folder:')}</span>
          </span>
        </div>
        <Terminal lines={goBack ? [`$ ${goBack}`] : ['$ deploy/slandr helper status']} />
        {result.lines && result.lines.length > 0 && <Terminal lines={result.lines.slice(-6)} />}
        <div className="mt-3 flex justify-end">
          <button type="button" className={pill} onClick={() => setRetry(true)}>{t('Try the move again')}</button>
        </div>
      </div>
    )
  }

  // ---------------------------------------------------------------- the form
  const typed = domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  const problem = typed ? domainProblem(typed, view.testSuffix) : null
  const checked = check && check.domain === typed ? check : null
  const name = typed || 'chat.example.com'
  const doCheck = async () => {
    setChecking(true)
    setError('')
    try {
      setCheck(await api.post<HostDomainCheck>('/api/instance/host/domain/check', { domain: typed }))
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t go through. Try again.'))
    } finally {
      setChecking(false)
    }
  }
  const started = (j: JobView) => {
    setAsking(false)
    setView((v) => (v ? { ...v, job: j } : v))
    if (j.status === 'failed') setError(j.error ?? t('The move didn’t start.'))
    inBackground(load())
  }
  const rec = (n: string) => (
    <div key={n} className="grid grid-cols-[3.5rem_1fr] gap-x-3 gap-y-0.5 border-t border-line px-3 py-2 text-[13px] md:grid-cols-[3.5rem_1fr_9rem]">
      <span className="font-mono text-muted">A</span>
      <span className="min-w-0 break-all font-mono">{n}</span>
      <span className="col-start-2 font-mono md:col-start-auto">{view.ip}</span>
    </div>
  )

  return (
    <div className="mt-3 rounded-2xl border border-line bg-surface px-4 py-3.5 md:px-5">
      {result && (result.outcome === 'rolled-back' || result.refused || (job?.status === 'failed' && result.outcome === 'unchanged')) && (
        <div role="alert" className="mb-3.5 flex items-start gap-3 rounded-12 border border-warn/60 bg-warn/10 px-3.5 py-3">
          {svg(result.outcome === 'rolled-back' ? BACK : ALERT, 'mt-0.5 h-5 w-5 shrink-0 text-warn')}
          <span className="min-w-0 flex-1 text-[13px] leading-snug">
            <span className="block text-[15px] font-semibold">{result.outcome === 'rolled-back' ? t('Back on the temporary address: {{domain}} didn’t answer', { domain: result.to }) : t('Not moved to {{domain}}', { domain: result.to })}</span>
            <span className="mt-0.5 block text-ink-soft">{job?.error}</span>
          </span>
        </div>
      )}
      <div className="flex items-start gap-3 md:gap-4">
        <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-12 bg-accent-soft text-accent-ink">{svg(GLOBE, 'h-5 w-5')}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{t('Use your own domain')}</span>
          <span className="mt-0.5 block text-[13px] leading-snug text-muted"><Trans t={t}>Slandr is on a temporary address made from this machine’s IP, <span className="break-all">{{ address: view.address?.replace(/^https:\/\//, '') ?? '' }}</span>. Point a domain at the machine, check it, then move: Slandr gets a certificate for it, and everyone signs in again there.</Trans></span>
        </span>
      </div>
      <p className="mb-1.5 mt-3.5 text-sm font-semibold">{t('At your domain’s DNS provider')}</p>
      <div className="rounded-12 border border-line">
        <div className="grid grid-cols-[3.5rem_1fr] gap-x-3 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-muted md:grid-cols-[3.5rem_1fr_9rem]">
          <span>{t('Type')}</span><span>{t('Name')}</span><span className="hidden md:block">{t('Points to')}</span>
        </div>
        {rec(name)}
        {view.turn && rec(`turn.${name}`)}
      </div>
      <p className="mt-1.5 text-[13px] leading-snug text-muted">{[
        ...(view.turn ? [t('The second record carries calls through strict networks on port 443.')] : []),
        t('With Cloudflare, DNS only (the grey cloud). Remove any AAAA record, unless it’s this machine’s IPv6 address.'),
      ].join(' ')}</p>
      <div className="mt-3.5">
        <label htmlFor="own-domain" className={labelClass}>{t('Your domain')}</label>
        <div className="flex flex-col gap-2 md:flex-row">
          <input id="own-domain" className={`${inputClass} md:flex-1`} placeholder="chat.example.com" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="url"
            value={domain} onChange={(e) => { setDomain(e.target.value); setError('') }} aria-invalid={!!problem} aria-describedby="own-domain-hint" />
          <button type="button" className={pill} disabled={!typed || !!problem || checking} onClick={() => void doCheck()}>{checking ? <>{spinner()}{t('Checking…')}</> : t('Check DNS')}</button>
        </div>
        <div id="own-domain-hint" className="mt-1.5 text-[13px]">
          {/* (the shared package's words for what's wrong with it, looked up in the catalog as they are) */}
          {problem ? <span role="alert" className="text-danger">{t(problem)}</span>
            : checked ? (
              <ul className="space-y-1">
                {checked.names.map((n) => (
                  <li key={n.name} className={`flex items-start gap-1.5 ${n.ok ? '' : 'text-danger-ink'}`}>
                    {svg(n.ok ? CHECK : ALERT, `mt-px h-4 w-4 shrink-0 ${n.ok ? 'text-ok' : ''}`)}
                    <span className="min-w-0 break-words">{n.ok ? t('{{name}} points here ({{ip}}).', { name: n.name, ip: checked.ip }) : n.found.length ? t('{{name}} points to {{addresses}}, not this machine ({{ip}}).', { name: n.name, addresses: labelList(n.found), ip: checked.ip }) : t('{{name}} doesn’t point anywhere yet. A new record can take a few minutes to show.', { name: n.name })}
                      {n.aaaa.length > 0 && <span className="block text-muted">{t('It also has an AAAA record ({{addresses}}): the move goes ahead only if that’s this machine’s IPv6 address.', { addresses: labelList(n.aaaa) })}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            ) : <span className="text-muted">{t('Check it once the record is made: the move only starts when it points here.')}</span>}
          {error && <span role="alert" className="mt-1 block text-danger">{error}</span>}
        </div>
      </div>
      <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <span className="min-w-0 flex-1 text-[13px] text-muted">
          {view.canChange ? t('About a minute away while Slandr restarts. If it doesn’t answer there within 5 minutes, it comes back here by itself.')
            : view.helper === 'installed' ? t('The helper on the machine is too old to make this change. On the machine: deploy/slandr helper install')
              : t('The helper on the machine, which makes the change, isn’t installed. On the machine: deploy/slandr helper install')}
        </span>
        <button type="button" className={`${primaryPill} w-full md:w-auto`} disabled={!view.canChange || !checked?.ok} onClick={() => setAsking(true)}>{checked?.ok ? t('Move to {{domain}}', { domain: typed }) : t('Move')}</button>
      </div>
      {result?.lines && result.lines.length > 0 && result.outcome !== 'changed' && !retry && <Terminal lines={result.lines.slice(-6)} />}
      {asking && checked?.ok && <MoveDialog domain={typed} view={view} onClose={() => setAsking(false)} onStarted={started} />}
    </div>
  )
}

/** The question before the move: what happens, then the password again (or the code) when this session hasn't just proved it's you. */
function MoveDialog({ domain, view, onClose, onStarted }: { domain: string; view: HostDomainView; onClose: () => void; onStarted: (j: JobView) => void }) {
  const { t } = useTranslation('admin')
  const needs = view.confirm
  const [ask, setAsk] = useState<null | { twoFactor: boolean } | 'no-password'>(needs ? (needs.hasPassword ? { twoFactor: needs.twoFactor } : 'no-password') : null)
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const go = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      if (ask && ask !== 'no-password') await api.post('/api/users/me/reauth', { password, ...(ask.twoFactor && { code: code.replace(/\s+/g, '') }) })
      const { job } = await api.post<{ job: JobView }>('/api/instance/host/domain', { domain })
      onStarted(job)
    } catch (err) {
      setBusy(false)
      if (err instanceof ApiError && err.status === 403 && err.body.code === 'CONFIRM_FIRST') {
        setAsk(err.body.hasPassword === false ? 'no-password' : { twoFactor: !!err.body.twoFactor })
        if (ask) setError(t('That didn’t confirm it. Try again.'))
        return
      }
      setError(err instanceof ApiError ? err.message : t('That didn’t go through. Try again.'))
    }
  }
  const li = 'border-t border-line py-2.5 text-sm'
  return (
    <Modal title={t('Move to {{domain}}?', { domain })} onClose={onClose} width={560}>
      <form onSubmit={go}>
        <ul className="-mt-1">
          <li className={li}><Trans t={t}><strong className="font-semibold">Slandr restarts on {{ address: `https://${domain}` }}</strong> with a certificate of its own: about a minute away, calls and connections drop.</Trans></li>
          <li className={li}><Trans t={t}><strong className="font-semibold">Everyone signs in again there,</strong> you included: sessions belong to the address they were made on. {{ old: view.address?.replace(/^https:\/\//, '') ?? '' }} forwards visitors and old links there.</Trans></li>
          <li className={li}><Trans t={t}><strong className="font-semibold">If {{ domain }} doesn’t answer within 5 minutes,</strong> Slandr goes back to the temporary address by itself, and nothing else changes.</Trans></li>
          <li className={li}><strong className="font-semibold">{t('Some things don’t come along:')}</strong>
            <AfterList className="mt-1 text-ink-soft" />
          </li>
          <li className={li}><Trans t={t}><strong className="font-semibold">Once it’s moved,</strong> changing the domain again is done on the machine (docs/self-hosting/changing-the-domain.md).</Trans></li>
        </ul>
        {ask === 'no-password' && <p className="mt-4 text-sm leading-normal text-muted">{t('Your account has no password, so there is nothing to ask for here. Sign out, sign in again the way you usually do, and come back within 5 minutes.')}</p>}
        {ask && ask !== 'no-password' && (
          <div className="mt-4 space-y-4">
            <div>
              <label htmlFor="move-password" className={labelClass}>{t('Your password, to confirm it’s you')}</label>
              <input id="move-password" type="password" autoComplete="current-password" autoFocus className={inputClass} value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            {ask.twoFactor && (
              <div>
                <label htmlFor="move-code" className={labelClass}>{t('The 6-digit code from your authenticator app')}</label>
                <input id="move-code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="123456" className={`${inputClass} text-center font-mono text-xl tracking-[.3em]`} value={code} onChange={(e) => setCode(e.target.value)} required />
              </div>
            )}
          </div>
        )}
        <p className="mt-4 text-[13px] leading-snug text-muted">{t('You’ll be emailed as it starts and when it ends, and both are written in the Audit log.')}</p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-5 flex flex-col-reverse gap-2 md:flex-row md:justify-end">
          <button type="button" className={secondaryButton} onClick={onClose}>{t('Cancel')}</button>
          <button type="submit" className={primaryButton} disabled={busy || ask === 'no-password'}>{busy ? t('Starting…') : t('Move to {{domain}}', { domain })}</button>
        </div>
      </form>
    </Modal>
  )
}
