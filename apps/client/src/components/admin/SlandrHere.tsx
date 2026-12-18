import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { HostUpdateSteps, InstancePermissions, SocketEvents, hasInstanceAccess, isNewerVersion, type HostUpdateResult, type JobView, type VersionCheckView } from '@slandr/shared'
import { api, ApiError, inBackground } from '../../lib/api'
import { clockTime, shortDateTime, unitWords } from '../../lib/clock'
import { reloadForNewRelease } from '../../lib/pwa'
import { getSocket } from '../../lib/socket'
import { useAuthStore } from '../../stores/authStore'
import { Switch } from '../ui/Switch'
import { sectionHeading } from '../layout/SettingsPage'
import { UpdateDialog, releaseNotes } from './UpdateDialog'
import { ALERT, BACK, CHECK, DOWN, pill, primaryPill, spinner, Steps, svg, Terminal, type StepState } from './hostBits'
import { OwnDomain } from './OwnDomain'

/**
 * Slandr here (0.9.14, board 16.6): the version this instance runs and what's new in it, and the Admin's switch to
 * check for a newer one (decision 1: off by default, once a day; turning it on or off is in the audit log). For the
 * Creator and Manage access. At the top of Instance admin → Health since 0.9.18 (it was under About's text).
 *
 * Updating from here (0.9.18, board 18.4), the Creator's: where no address to ask for releases is named, the host
 * helper asks the repository this copy came from (Check for a release, apart from Health's Check now); a newer release
 * offers Update now, whose question (UpdateDialog) starts a job of the helper's. Its steps as they go; "Slandr is
 * restarting…" while the server is replaced, asking again with longer waits (the page shown meanwhile by nginx says
 * the same, docker/nginx/updating.html); then how it ended: updated, with Reload into the new release (lib/pwa.ts),
 * gone back by itself, or not finished, with the commands for going back. `first`: the page's first section.
 *
 * Use your own domain (0.9.18, OwnDomain), the Creator's: while the instance is on the one-click image's temporary
 * address, the move to a domain of theirs.
 */

// The version this page's own files are (its build's), to tell when the machine runs a newer one than it: a page the old
// release's service worker served after the update is still that release's
const pageVersion: string = __SLANDR_CLIENT_VERSION__

const isOpen = (j: JobView | null | undefined) => !!j && (j.status === 'queued' || j.status === 'running')
const when = (iso: string) => {
  const d = new Date(iso)
  const day = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86_400_000)
  return day === 0 ? i18n.t('today at {{time}}', { time: clockTime(d) }) : day === 1 ? i18n.t('yesterday at {{time}}', { time: clockTime(d) }) : shortDateTime(d)
}
/** "2 minutes 5 seconds" (lib/clock's unitWords, side by side) */
const took = (seconds: number | null | undefined) => {
  if (seconds === null || seconds === undefined) return ''
  const m = Math.floor(seconds / 60), s = seconds % 60
  return m ? (s ? `${unitWords(m, 'minute')} ${unitWords(s, 'second')}` : unitWords(m, 'minute')) : unitWords(s, 'second')
}
const copy = (text: string) => navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'))

/** The steps' words, in update.sh's order */
function stepWords(step: (typeof HostUpdateSteps)[number], to: string) {
  const t = i18n.getFixedT(null, 'admin')
  switch (step) {
    case 'backup': return t('A backup first')
    case 'fetch': return t('Fetching {{version}}', { version: to })
    case 'checkout': return t('Switching to {{version}}', { version: to })
    case 'images': return t('Getting its images')
    case 'restart': return t('Restarting Slandr')
    case 'check': return t('Checking it answers')
  }
}

/** The status nginx shows while the server is down (deploy/update.sh writes it), for the step while restarting */
type PublicStatus = { state?: string; step?: number; steps?: number; name?: string; to?: string }

export function SlandrHere({ first = false }: { first?: boolean }) {
  const { t } = useTranslation('admin')
  const access = useAuthStore((s) => s.instance)
  const me = useAuthStore((s) => s.user)
  const creator = !!access?.isCreator && !access.passwordFirst
  const mine = !!access && (access.isCreator || hasInstanceAccess(access, InstancePermissions.MANAGE_ACCESS))
  const [view, setView] = useState<VersionCheckView | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [asking, setAsking] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [dialog, setDialog] = useState<VersionCheckView | null>(null)
  // The server away while an update replaces it: when it's asked again, and what nginx's status file says meanwhile
  const [down, setDown] = useState<{ at: number; status: PublicStatus | null } | null>(null)
  // "Slandr is restarting…" closed by hand: the page goes on asking quietly, and says so in the update's card
  const [hideDown, setHideDown] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [copied, setCopied] = useState<string | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)

  const load = useCallback(async () => {
    const v = await api.get<VersionCheckView>('/api/instance/version')
    setView(v)
    return v
  }, [])
  useEffect(() => { if (mine) inBackground(load()) }, [mine, load])

  const job = view?.update.job ?? null
  const updating = job?.kind === 'update' && isOpen(job)
  const checking = job?.kind === 'check-release' && isOpen(job)

  // A host job of updating's as it goes: job:updated to the Creator's room, and asked for every few seconds besides
  useEffect(() => {
    if (!creator) return
    const socket = getSocket()
    const on = ({ job: j }: { job: JobView }) => { if (j.lane === 'host' && (j.kind === 'update' || j.kind === 'check-release')) inBackground(load()) }
    socket.on(SocketEvents.JOB_UPDATED, on)
    return () => { socket.off(SocketEvents.JOB_UPDATED, on) }
  }, [creator, load])
  const downRef = useRef(down)
  useEffect(() => { downRef.current = down }, [down])
  const hideDownRef = useRef(hideDown)
  useEffect(() => { hideDownRef.current = hideDown }, [hideDown])
  useEffect(() => {
    if (!(updating || checking) || down) return
    const timer = setInterval(() => {
      // (the clock too: how long the update has gone without a word, 0.10.0)
      setNow(Date.now())
      load().catch((err: unknown) => {
        // Not answering (or nginx's 503 in its place) while an update runs: the server is being replaced
        if (updating && !downRef.current && !hideDownRef.current && !(err instanceof ApiError && err.status < 500)) setDown({ at: Date.now() + 2000, status: null })
      })
    }, 3000)
    return () => clearInterval(timer)
  }, [updating, checking, down, load])

  // While it's away: asked again with longer waits (2, 3, 5, 8, 13, then every 15 seconds), the step meanwhile from
  // the status file nginx serves; back once the new server answers, which has taken up the helper's answer by then
  const tries = useRef(0)
  useEffect(() => {
    if (!down) { tries.current = 0; return }
    const tick = setInterval(() => setNow(Date.now()), 1000)
    const wait = Math.max(0, down.at - Date.now())
    const timer = setTimeout(async () => {
      const status = await fetch('/update-status.json', { cache: 'no-store' }).then((r) => (r.ok ? r.json() as Promise<PublicStatus> : null)).catch(() => null)
      const back = await fetch('/api/instance', { cache: 'no-store', credentials: 'include' }).then((r) => r.ok && /json/.test(r.headers.get('Content-Type') ?? '')).catch(() => false)
      if (back) {
        try {
          await load()
          setDown(null)
          setHideDown(false)
          return
        } catch { /* not yet */ }
      }
      tries.current++
      const next = [2, 3, 5, 8, 13][tries.current] ?? 15
      setDown({ at: Date.now() + next * 1000, status })
    }, wait)
    return () => { clearTimeout(timer); clearInterval(tick) }
  }, [down, load])

  if (!mine || !view) return null
  const { version, check, update } = view
  const newer = check.latest && isNewerVersion(check.latest, version) ? check.latest : null
  const result = job?.kind === 'update' && !isOpen(job) ? (job.result as Partial<HostUpdateResult> & { refused?: string } | null) : null
  const to = (job?.kind === 'update' ? job.progress?.to ?? result?.to : null) ?? newer ?? ''
  const from = (job?.kind === 'update' ? job.progress?.from ?? result?.from : null) ?? version
  const updated = job?.kind === 'update' && job.status === 'done'
  // This page is the release before the one running now: Reload, through the new release's service worker
  const outcome = job?.kind === 'update' && job.status !== 'done' && !isOpen(job) ? result?.outcome ?? 'unchanged' : null
  const unfinished = outcome === 'stuck' || outcome === 'unknown'
  const stale = pageVersion !== version && !updating && !unfinished

  const turn = async (on: boolean) => {
    setBusy(true)
    setError('')
    try {
      await api.patch('/api/instance', { versionCheck: on })
      await load()
      // It asks at once when turned on: the answer, a moment later
      if (on) setTimeout(() => inBackground(load()), 2500)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t save. Try again.'))
    } finally {
      setBusy(false)
    }
  }

  // Check for a release (apart from Health's Check now, which runs doctor's checks)
  const checkRelease = async () => {
    setAsking(true)
    setError('')
    setNotice('')
    try {
      const answer = await api.post<{ job?: JobView; latest?: string | null }>('/api/instance/host/check-release')
      if (answer.job?.status === 'failed') setError(answer.job.error ?? t('The helper couldn’t be asked.'))
      await load()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t go through. Try again.'))
    } finally {
      setAsking(false)
    }
  }

  // Update now: the helper asked first when it hasn't answered in ten minutes (the server wants a fresh answer), then
  // the page asked again for what the question needs (the password, the backup's time), then the question
  const startUpdate = async () => {
    setPreparing(true)
    setError('')
    setNotice('')
    try {
      const pinged = update.pingedAt ? Date.parse(update.pingedAt) : 0
      if (Date.now() - pinged > 9 * 60_000) {
        const { job: ping } = await api.post<{ job: JobView }>('/api/instance/host/ping')
        let j: JobView = ping
        for (let i = 0; i < 30 && isOpen(j); i++) {
          await new Promise((r) => setTimeout(r, 500))
          j = (await api.get<{ job: JobView }>(`/api/instance/jobs/${ping.id}`)).job
        }
        if (j.status !== 'done') throw new Error(j.error ?? t('The helper on the machine isn’t answering. On the machine: deploy/slandr helper status'))
      }
      setDialog(await load())
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : t('That didn’t start. Try again.'))
    } finally {
      setPreparing(false)
    }
  }
  // Check on the update (0.10.0): a ping to the machine outside the update's lane, after ten minutes without a word
  const quietMs = update.quietSince ? now - Date.parse(update.quietSince) : 0
  const quiet = updating && quietMs >= 10 * 60_000
  const quietFor = t('{{count}} minutes', { count: Math.floor(quietMs / 60_000), defaultValue_one: '{{count}} minute' })
  const checkUpdate = async () => {
    setCheckingUpdate(true)
    setError('')
    try {
      await api.post('/api/instance/host/update/check')
      await load()
    } catch (err) {
      setError(err instanceof ApiError || err instanceof Error ? err.message : t('That didn’t start. Try again.'))
    } finally {
      setCheckingUpdate(false)
    }
  }
  const started = (j: JobView) => {
    setDialog(null)
    setView((v) => (v ? { ...v, update: { ...v.update, job: j } } : v))
    if (j.status === 'failed') setError(j.error ?? t('The update didn’t start.'))
    inBackground(load())
  }

  const askedAt = check.checkedAt ? when(check.checkedAt) : ''
  const lineOf = () => {
    if (stale) return t('Slandr {{version}} on the machine · this page is {{page}}’s until you reload', { version, page: pageVersion })
    if (outcome === 'stuck') return t('Slandr {{version}} on the machine, not answering its checks', { version })
    if (outcome === 'unknown') return t('Slandr {{version}} answers here; how far the update got isn’t known', { version })
    return `Slandr ${version}`
  }
  const helperWords = check.source === 'git'
    ? t('Once a day, the helper on the machine asks the repository this instance was installed from for its newest release, the same way it fetches updates. Nothing about the instance is sent. While it’s off, nothing is asked, and Slandr works the same either way.')
    : check.source === 'url'
      ? t('Once a day, this instance asks GitHub’s public list of Slandr releases for the newest number. Nothing about the instance is sent beyond the request itself. While it’s off, nothing is asked, and Slandr works the same either way.')
      : update.helper === 'platform'
        ? t('Your platform updates Slandr, and this copy doesn’t name where to ask for releases, so the check isn’t available here.')
        : t('This copy of Slandr doesn’t name where to ask for releases, and the helper on the machine, which can ask its repository, isn’t installed (deploy/slandr helper install). Until then the check isn’t available here.')
  // Who started the update, and when: a whole message each
  const startedWords = (at: string) => !job?.requestedBy ? t('started at {{time}}', { time: clockTime(new Date(at)) })
    : job.requestedBy.id === me?.id ? t('started by you at {{time}}', { time: clockTime(new Date(at)) }) : t('started by {{name}} at {{time}}', { name: job.requestedBy.name, time: clockTime(new Date(at)) })

  // ---------------------------------------------------------------- the update's card, as it stands
  let card: ReactNode = null
  if (updating && job) {
    const step = job.progress?.step
    const at = step === 'rollback' ? HostUpdateSteps.length : HostUpdateSteps.indexOf(step as (typeof HostUpdateSteps)[number])
    const n = Math.max(1, at + 1)
    card = (
      <div role="status" className="mt-3 rounded-2xl border border-line bg-surface px-4 py-3.5 md:px-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {spinner(16)}
          <span className="min-w-0 flex-1 text-[15px] font-semibold">
            {step === 'rollback' ? t('Going back to {{version}}', { version: from }) : at < 0 ? t('Updating to {{version}}: starting', { version: to }) : t('Updating to {{version}}: step {{position}} of {{total}}', { version: to, position: n, total: HostUpdateSteps.length })}
          </span>
          <span className="text-[13px] text-muted">{startedWords(job.createdAt)}</span>
        </div>
        <Steps items={HostUpdateSteps.map((s, i) => ({
          label: stepWords(s, to),
          state: i < at || step === 'rollback' ? 'ok' : i === at ? 'now' : 'todo',
          fig: s === 'restart' && i >= at ? t('calls and connections drop for about a minute') : undefined,
        }))} />
        <p className="mt-2.5 text-[13px] text-muted">{[
          ...(down && hideDown ? [t('Slandr’s server isn’t answering yet; this page goes on asking.')] : []),
          t('You can leave this page: the update carries on on the machine, and you’re emailed when it’s done.'),
        ].join(' ')}</p>
        {/* Ten minutes without a word (0.10.0): the machine may have restarted partway, and the update holds the helper
            until it's asked. Checking never ends it here: the machine does, only when its run is gone */}
        {creator && quiet && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-line pt-3">
            <p className="min-w-0 flex-1 text-[13px] text-muted">{update.checkedAt
              ? t('Asked the machine {{when}}. If the update’s run was cut off, it ends here as cut off; if it’s still going, nothing changes.', { when: when(update.checkedAt) })
              : t('No word from the machine for {{length}}. If it restarted partway, checking ends the update here as cut off; if it’s still going, nothing changes.', { length: quietFor })}</p>
            <button type="button" className={pill} disabled={checkingUpdate} onClick={() => void checkUpdate()}>{checkingUpdate ? <>{spinner()}{t('Check on the update')}</> : t('Check on the update')}</button>
          </div>
        )}
      </div>
    )
  } else if (updated && result) {
    card = (
      <div role="status" className="mt-3 rounded-2xl border border-ok/40 bg-ok/10 px-4 py-3.5 md:px-5">
        <div className="flex flex-wrap items-start gap-3">
          {svg(CHECK, 'mt-0.5 h-[22px] w-[22px] shrink-0 text-ok')}
          <span className="min-w-0 flex-1">
            <span className="block text-[17px] font-semibold">{t('Updated to {{version}}', { version: result.to ?? version })}</span>
            <span className="mt-1 block text-[13px] leading-snug text-muted">{[
              ...(took(result.seconds) ? [t('In {{length}}.', { length: took(result.seconds) })] : []),
              ...(result.backup ? [t('The backup made first is kept with the others.')] : []),
              t('Written in the audit log.'),
            ].join(' ')}</span>
          </span>
          {stale && <button type="button" className={primaryPill} onClick={() => void reloadForNewRelease()}>{t('Reload')}</button>}
        </div>
      </div>
    )
  } else if (outcome === 'rolled-back' && result) {
    const failedAt = HostUpdateSteps.indexOf(result.step as (typeof HostUpdateSteps)[number])
    card = (
      <div role="status" className="mt-3 rounded-2xl border border-warn/60 bg-warn/10 px-4 py-3.5 md:px-5">
        <div className="flex items-start gap-3">
          {svg(BACK, 'mt-0.5 h-[22px] w-[22px] shrink-0 text-warn')}
          <span className="min-w-0 flex-1">
            <span className="block text-[17px] font-semibold">{t('Rolled back to {{version}}', { version: from })}</span>
            <span className="mt-1 block text-[13px] leading-snug text-ink-soft">{result.step === 'images' ? t('{{to}}’s images couldn’t be downloaded or built, so nothing was swapped and Slandr stayed on {{from}}.', { to, from }) : t('{{to}}’s server wouldn’t start. The database wasn’t changed, so Slandr went back to {{from}} by itself, and nothing was lost.', { to, from })}</span>
          </span>
        </div>
        <Steps items={[
          ...HostUpdateSteps.slice(0, failedAt < 0 ? HostUpdateSteps.length : failedAt + 1).map((s, i) => ({
            label: stepWords(s, to), state: (i === failedAt ? 'bad' : 'ok') as StepState,
            fig: i === failedAt ? (s === 'images' ? t('couldn’t be had') : s === 'check' ? t('didn’t answer') : t('wouldn’t start')) : undefined,
          })),
          { label: t('Going back to {{version}}', { version: from }), state: 'ok', fig: took(result.seconds) },
        ]} />
        {!!result.lines?.length && <Terminal lines={result.lines.slice(-8)} />}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <a href={releaseNotes(to)} target="_blank" rel="noreferrer" className={pill}>{t('Release notes')}</a>
          <span className="flex-1" />
          {creator && newer && <button type="button" className={pill} disabled={preparing} onClick={() => void startUpdate()}>{t('Try again')}</button>}
        </div>
      </div>
    )
  } else if (unfinished && result) {
    // (the backup's name when it isn't known: words in the command, for the reader to replace). The project taken down
    // between the checkout and the restore (1.0.0), as update.sh prints it: the version before then makes Postgres and
    // Redis's network as it has it, where its restore would otherwise meet the network as this version made it
    const commands = [...(result.goBack?.folder ? [`cd ${result.goBack.folder}`] : []), `git checkout ${result.goBack?.tag ?? `v${from}`}`, 'docker compose -f deploy/compose.yml down', `deploy/slandr restore deploy/backups/${result.backup ?? t('<the backup made just before the update>')}`].join('\n')
    // A bug report's technical details, for Slandr's developers, in English
    const report = [`Slandr update ${from} → ${to}: ${outcome === 'unknown' ? 'cut off partway' : 'didn’t finish'} (${result.step ?? 'unknown step'})`, ...(result.lines ?? [])].join('\n') // i18n-english: a bug report's technical details
    card = (
      <div role="alert" className="mt-3 rounded-2xl border border-danger-line bg-danger-soft px-4 py-3.5 md:px-5">
        <div className="flex items-start gap-3">
          {svg(ALERT, 'mt-0.5 h-[22px] w-[22px] shrink-0 text-danger-ink')}
          <span className="min-w-0 flex-1">
            <span className="block text-[17px] font-semibold text-danger-ink">{outcome === 'unknown' ? t('The update was cut off partway') : t('The update didn’t finish')}</span>
            <span className="mt-1 block text-[13px] leading-snug text-ink-soft">{job?.error ?? (outcome === 'unknown' ? t('Whether it changed anything isn’t known.') : t('{{version}} changed the database, then its server kept failing its checks.', { version: to }))}</span>
          </span>
        </div>
        <p className="mb-2 mt-3.5 text-sm font-semibold">{t('To go back, on the machine in the Slandr folder')}</p>
        <div className="flex flex-col gap-2 rounded-12 border border-line bg-surface p-2 md:flex-row md:items-start">
          <pre className="flex-1 overflow-x-auto whitespace-pre px-2 py-1.5 font-mono text-[13px] leading-relaxed">{commands}</pre>
          <button type="button" className={pill} onClick={() => copy(commands).then(() => setCopied('commands'), () => setCopied('no'))}>{copied === 'commands' ? t('Copied') : t('Copy')}</button>
        </div>
        {outcome === 'unknown' && <p className="mt-2.5 text-[13px] leading-snug text-ink-soft"><Trans t={t}>First look at how far it got: <code className="font-mono">deploy/slandr helper status</code> on the machine. Go back only if it didn’t finish.</Trans></p>}
        <p className="mt-2.5 text-[13px] leading-snug text-ink-soft">
          {outcome === 'unknown'
            ? <Trans t={t}>Or stay on what runs now and ask for help with what it said: <code className="font-mono">deploy/slandr helper status</code> prints the whole log.</Trans>
            : <Trans t={t}>Or stay on {{ version: to }} and ask for help with what it said: <code className="font-mono">deploy/slandr helper status</code> prints the whole log.</Trans>}{' '}
          <button type="button" className="font-semibold text-accent underline" onClick={() => copy(report).then(() => setCopied('log'), () => setCopied('no'))}>{copied === 'log' ? t('Copied') : t('Copy the log for a bug report')}</button>
        </p>
        {copied === 'no' && <p role="alert" className="mt-2 text-[13px] text-danger">{t('This browser didn’t allow copying. Select the lines and copy them.')}</p>}
      </div>
    )
  } else if (outcome && job) {
    // Nothing changed: refused, or it stopped before anything was swapped (the backup, fetching, the checkout)
    card = (
      <div role="alert" className="mt-3 rounded-2xl border border-line bg-surface px-4 py-3.5 md:px-5">
        <div className="flex items-start gap-3">
          {svg(ALERT, 'mt-0.5 h-[22px] w-[22px] shrink-0 text-warn')}
          <span className="min-w-0 flex-1">
            <span className="block text-[17px] font-semibold">{t('The update to {{version}} didn’t start', { version: to })}</span>
            <span className="mt-1 block text-[13px] leading-snug text-ink-soft">{job.error ?? t('Nothing changed.')}</span>
          </span>
        </div>
        {!!result?.lines?.length && <Terminal lines={result.lines.slice(-6)} />}
        {creator && newer && (
          <div className="mt-3 flex justify-end"><button type="button" className={pill} disabled={preparing} onClick={() => void startUpdate()}>{t('Try again')}</button></div>
        )}
      </div>
    )
  }

  // ---------------------------------------------------------------- a newer release, offered
  const offer = newer && !updating && !updated && !outcome ? (
    <div className="flex flex-wrap items-center gap-3 border-t border-line py-2.5 md:flex-nowrap md:gap-4">
      <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-12 bg-accent-soft text-accent-ink">{svg(DOWN, 'h-5 w-5')}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">{t('Slandr {{version}} is ready', { version: newer })}</span>
        <span className="block text-[13px] leading-snug text-muted">
          {[
            check.source === 'git' ? t('Found by the helper on the machine {{when}}', { when: askedAt }) : t('Found {{when}}', { when: askedAt }),
            ...(!creator ? [t('The Creator can update from here')] : !update.available ? [update.helper === 'platform' ? t('Your platform updates Slandr') : t('On the machine: deploy/slandr update (the helper, which updates from here, isn’t installed)')] : []),
          ].join(' · ')}
        </span>
        {/* The deployers' server (0.9.18): where releases are announced, once the newest release's notes name it */}
        {view.deployersInvite && (
          <span className="mt-0.5 block text-[13px] leading-snug text-muted">
            <Trans t={t}>Talk it over in <a href={view.deployersInvite} target="_blank" rel="noreferrer" className="font-semibold text-accent underline-offset-2 hover:underline">the deployers’ server</a>, where releases are announced and people who run Slandr help each other.</Trans>
          </span>
        )}
      </span>
      <span className="flex w-full gap-2 md:w-auto">
        <a href={releaseNotes(newer)} target="_blank" rel="noreferrer" className={`${pill} flex-1 md:flex-none`}>{t('Release notes')}</a>
        {creator && update.available && (
          <button type="button" className={`${primaryPill} flex-1 md:flex-none`} disabled={preparing} onClick={() => void startUpdate()}>{preparing ? <>{spinner()}{t('Asking the helper…')}</> : t('Update now')}</button>
        )}
      </span>
    </div>
  ) : null

  const downStep = down?.status?.state === 'running' && down.status.step ? down.status : null
  // The machine's own page says the update didn't finish: the server isn't coming back by itself
  const downFailed = down?.status?.state === 'failed'
  return (
    <section aria-labelledby="slandr-here" className={first ? '' : 'mt-8 border-t border-line pt-6'}>
      {stale && (
        <div role="status" className="mb-5 flex flex-wrap items-center gap-3 rounded-2xl border border-ok/40 bg-ok/10 px-4 py-3">
          {svg(CHECK, 'h-5 w-5 shrink-0 text-ok')}
          <span className="min-w-0 flex-1 text-sm"><Trans t={t}><strong className="font-semibold">Slandr {{ version }} is running.</strong> Reload to use it: this page is still {{ page: pageVersion }}’s.</Trans></span>
          <button type="button" className={primaryPill} onClick={() => void reloadForNewRelease()}>{t('Reload')}</button>
        </div>
      )}
      <h2 id="slandr-here" className={sectionHeading}>{t('Slandr here')}</h2>
      <p className="mt-1 text-sm text-muted">{creator ? t('The version this instance runs, the check for a newer one, and updating.') : t('The version this instance runs, and the check for a newer one.')}</p>
      <div className="mt-3 flex min-h-16 items-center gap-4 border-t border-line py-2">
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{t('Version')}</span>
          <span className="block text-[13px] text-muted">{lineOf()}</span>
        </span>
        <a href={`https://docs.slandr.dev/releases/${version}`} target="_blank" rel="noreferrer" className={pill}>{t('What’s new')}</a>
      </div>
      {creator && <OwnDomain />}
      {offer}
      {card}
      {notice && <p role="status" className="mt-2 text-[13px] text-muted">{notice}</p>}
      <div className="mt-3 flex flex-wrap items-start gap-x-4 gap-y-2 border-t border-line pb-2 pt-3.5 md:flex-nowrap">
        <span className="min-w-0 flex-1 basis-full md:basis-auto">
          <span id="version-check" className="block text-[15px] font-semibold">{t('Check for a newer Slandr')}</span>
          <span className="mt-1 block text-[13px] leading-snug text-muted">{helperWords}</span>
          {check.on && (
            <span className="mt-1.5 block text-[13px] text-muted">
              {checking || asking ? t('Asking the repository…') : check.checkedAt ? (newer ? t('Last answered {{when}}: {{version}} is out.', { when: askedAt, version: newer }) : t('Last answered {{when}}: this is the newest.', { when: askedAt })) : t('Not answered yet.')}
            </span>
          )}
          {error && <span role="alert" className="mt-1.5 block text-[13px] text-danger">{error}</span>}
        </span>
        {creator && check.on && check.available && (
          <button type="button" className={`${pill} md:mt-0.5`} disabled={asking || checking || updating} onClick={() => void checkRelease()}>
            {asking || checking ? <>{spinner()}{t('Asking…')}</> : t('Check for a release')}
          </button>
        )}
        <span className="ml-auto md:ml-0 md:mt-1.5"><Switch labelledBy="version-check" on={check.on} disabled={busy || (!check.available && !check.on)} onChange={(on) => void turn(on)} /></span>
      </div>
      <p className="mt-2 text-[13px] text-muted">{[t('Off until you turn it on. Turning it on or off is written in the audit log.'), ...(creator ? [t('Updating: the Creator only.')] : [])].join(' ')}</p>
      {dialog && newer && <UpdateDialog to={newer} view={dialog} onClose={() => setDialog(null)} onStarted={started} />}
      {down && !hideDown && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[18vh]">
          <div role={downFailed ? 'alert' : 'status'} aria-live="polite" className="w-full max-w-[440px] rounded-2xl bg-panel px-8 py-9 text-center shadow-lift-2">
            {downFailed ? svg(ALERT, 'mx-auto h-10 w-10 text-danger-ink') : spinner(40)}
            <h2 className="mt-[18px] font-display text-2xl font-semibold">{downFailed ? t('The update didn’t finish') : t('Slandr is restarting…')}</h2>
            {downFailed ? (
              <p className="mt-2 text-[15px] text-muted"><Trans t={t}>Slandr’s server isn’t answering, and won’t by itself. On the machine, <code className="font-mono text-[0.92em]">deploy/slandr helper status</code> prints what happened and the commands for going back.</Trans></p>
            ) : (
              <p className="mt-2 text-[15px] text-muted">
                {[
                  downStep ? t('Updating to {{version}}: step {{position}} of {{total}}.', { version: to, position: Math.min(downStep.step!, HostUpdateSteps.length), total: HostUpdateSteps.length }) : t('Updating to {{version}}.', { version: to }),
                  t('This page comes back by itself when it answers.'),
                ].join(' ')}
              </p>
            )}
            <p className="mt-3.5 text-[13px] text-muted">{Math.max(0, Math.ceil((down.at - now) / 1000)) > 0 ? t('Asking again in {{count}} seconds', { count: Math.ceil((down.at - now) / 1000), defaultValue_one: 'Asking again in {{count}} second' }) : t('Asking…')}</p>
            <button type="button" className={`${pill} mt-4`} onClick={() => setHideDown(true)}>{t('Close')}</button>
          </div>
        </div>
      )}
    </section>
  )
}
