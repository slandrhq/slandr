import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { Link, Navigate } from 'react-router-dom'
import { BACKUP_KEEP_MAX, BACKUP_KEEP_MIN, OFFSITE_KEEP_DAYS_MAX, OFFSITE_KEEP_DAYS_MIN, SocketEvents, tk, type BackupItemView, type BackupJobView, type BackupsView, type JobView, type OffsiteHostKey, type OffsiteView } from '@slandr/shared'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { SaveBar, sectionHeading, sectionLead } from '../../components/layout/SettingsPage'
import { ConfirmItsYouDialog } from '../../components/account/Passkeys'
import { Bone, BoneLines, Bones } from '../../components/ui/Bones'
import { Modal, Scrim, dangerButton, inputClass, labelClass, primaryButton } from '../../components/ui/Modal'
import { radioKeys } from '../../components/ui/Choice'
import { Select } from '../../components/ui/Select'
import { Switch } from '../../components/ui/Switch'
import { api, ApiError, inBackground } from '../../lib/api'
import { storageSize } from '../../lib/bytes'
import { clockTime, dayOf, shortDate, useTimeZone, useToday, formatNumber, formatLocale, formattedWords, unitWords } from '../../lib/clock'
import { getSocket } from '../../lib/socket'
import { useAuthStore } from '../../stores/authStore'
import { useHealthStore } from '../../stores/homeStore'
import { useHoldQuit } from '../../lib/leaveGuard'

// Instance admin → Backups (0.9.18, board 18.2): whether this instance can be recovered, for the Creator alone. The
// backup service (a container of its own, apps/backup) makes the backups, keeps the nightly schedule and the number
// kept; this page reads what it reports (GET /api/instance/backups), asks for a backup now, and saves the schedule.
// Restoring is done on the machine: the page shows the command. Copies off the machine (restic, to a bucket or a server
// over SSH) are set up here and made by the service: saving tests first, and a new copy's key is shown once.

const pill = 'inline-flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-pill border border-edge px-4 text-sm font-semibold text-ink no-underline hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45 md:h-9'
const primaryPill = 'inline-flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-pill bg-accent px-4 text-sm font-semibold text-on-accent hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 md:h-9'
const term = 'overflow-x-auto rounded-12 border border-line bg-panel px-3.5 py-3 font-mono text-[13px] leading-relaxed text-ink'
const rowClass = 'flex min-h-16 items-center gap-4 border-t border-line py-2'
const spinner = (size = 18) => <span aria-hidden="true" className="inline-block shrink-0 animate-spin rounded-full border-[2.5px] border-accent/30 border-t-accent" style={{ width: size, height: size }} />
const tile = (d: string, tone: 'ok' | 'warn' | 'danger' | 'plain', size: 'big' | 'small' = 'small') => (
  <span aria-hidden="true" className={`flex shrink-0 items-center justify-center ${size === 'big' ? 'h-9 w-9 rounded-12 md:h-11 md:w-11 md:rounded-14' : 'h-10 w-10 rounded-12'} ${tone === 'ok' ? 'bg-ok/15 text-ok' : tone === 'warn' ? 'bg-warn/15 text-warn' : tone === 'danger' ? 'bg-danger-soft text-danger-ink' : 'bg-accent-soft text-accent-ink'}`}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
  </span>
)
const CHECK = 'M5 12.5l4.5 4.5L19 7.5'
const ALERT = 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 8v5M12 16.5h.01'
const WARN = 'M12 3l9.5 17h-19zM12 10v4M12 17.5h.01'
const DISK = 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6'
const CLOUD = 'M7 18a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 8.5a4 4 0 0 1-1 9.5z'
const GUIDE = 'https://docs.slandr.dev/admins/backups'

/** Copy to the clipboard; refused (no permission, or not a secure address, where there's no clipboard at all) as a rejection. */
const toClipboard = (text: string) => navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'))
// (translated where drawn)
const OFFSITE_JOB_WORDS: Record<string, string> = { 'scan-host-key': tk('Reading the server’s key'), 'stop-offsite': tk('Turning copies off the machine off'), 'new-offsite-key': tk('Making a new key for the copies') }

/** How long a backup took: "40 seconds", "3 minutes" (lib/clock's unitWords) */
const took = (seconds: number) => (seconds < 60 ? unitWords(Math.max(1, seconds), 'second') : unitWords(Math.round(seconds / 60), 'minute'))

/** Which day a backup's time is, as the page says it: last night (6 PM to 5 AM), today, yesterday, or its date */
function dayWord(iso: string, today: number): 'last-night' | 'today' | 'yesterday' | null {
  const day = dayOf(iso)
  // (the hour as digits, to compare: English's, whatever the language)
  const hour = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23' }).format(new Date(iso)))
  if ((day === today - 1 && hour >= 18) || (day === today && hour < 5)) return 'last-night'
  if (day === today) return 'today'
  if (day === today - 1) return 'yesterday'
  return null
}
// A backup's time, three ways, each a whole message (never one cut or lower-cased from another)
/** "Last night, 9:15 PM", "Today, 4:02 PM", "Oct 16, 9:15 PM": a backup's time in the viewer's zone, as a heading. */
function when(iso: string, today: number) {
  const t = i18n.getFixedT(null, 'admin')
  const time = clockTime(iso)
  switch (dayWord(iso, today)) {
    case 'last-night': return t('Last night, {{time}}', { time })
    case 'today': return t('Today, {{time}}', { time })
    case 'yesterday': return t('Yesterday, {{time}}', { time })
    default: return t('{{date}}, {{time}}', { date: shortDate(iso), time })
  }
}
/** The same, as part of a sentence: "last night at 9:15 PM" */
function whenIn(iso: string, today: number) {
  const t = i18n.getFixedT(null, 'admin')
  const time = clockTime(iso)
  switch (dayWord(iso, today)) {
    case 'last-night': return t('last night at {{time}}', { time })
    case 'today': return t('today at {{time}}', { time })
    case 'yesterday': return t('yesterday at {{time}}', { time })
    default: return t('{{date}} at {{time}}', { date: shortDate(iso), time })
  }
}
/** …and as a sentence begins: "Last night at 9:15 PM" */
function whenFirst(iso: string, today: number) {
  const t = i18n.getFixedT(null, 'admin')
  const time = clockTime(iso)
  switch (dayWord(iso, today)) {
    case 'last-night': return t('Last night at {{time}}', { time })
    case 'today': return t('Today at {{time}}', { time })
    case 'yesterday': return t('Yesterday at {{time}}', { time })
    default: return t('{{date}} at {{time}}', { date: shortDate(iso), time })
  }
}

/** The viewer's zone in words ("Mountain"), for the time row, in the app's language (0.9.20). */
function zoneWords(zone: string) {
  try {
    const name = new Intl.DateTimeFormat(formatLocale() ?? 'en-US', { timeZone: zone, timeZoneName: 'longGeneric' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value
    return name ? formattedWords(name.replace(/ Time$/, '')) : zone
  } catch {
    return zone
  }
}

/** HH:MM in UTC → that time today in the viewer's zone ("9:15 PM"), and back. */
const utcToday = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number)
  const now = new Date()
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m))
}
const hhmmUtc = (d: Date) => `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
const utcWords = (hhmm: string) => formattedWords(new Intl.DateTimeFormat(formatLocale() ?? 'en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(utcToday(hhmm)))

/** Every quarter hour of the viewer's day, each as the UTC time it is (and the one saved, if another zone chose it). */
function timeOptions(saved: string) {
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const options: { value: string; label: string }[] = []
  for (let i = 0; i < 96; i++) {
    const d = new Date(midnight.getTime() + i * 15 * 60_000)
    const value = hhmmUtc(d)
    if (!options.some((o) => o.value === value)) options.push({ value, label: clockTime(d) })
  }
  if (!options.some((o) => o.value === saved)) options.push({ value: saved, label: clockTime(utcToday(saved)) })
  return options
}

export default function AdminBackups() {
  const { t } = useTranslation('admin')
  const isCreator = useAuthStore((s) => !!s.instance?.isCreator)
  const [view, setView] = useState<BackupsView | null>(null)
  const [error, setError] = useState('')
  const [job, setJob] = useState<BackupJobView | null>(null)
  const load = useCallback(async () => {
    try {
      const v = await api.get<BackupsView>('/api/instance/backups')
      setView(v)
      setJob(v.job)
      setError('')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : i18n.t('Backups couldn’t be read. Try again.'))
    }
  }, [])
  useEffect(() => { if (isCreator) void load() }, [load, isCreator])

  // A job of the backup lane as it goes (job:updated to the Creator's room, passed on from the backup service), and
  // asked for every few seconds besides while one runs, so a missed announcement can't leave the page waiting
  const current = useRef<BackupJobView | null>(null)
  useEffect(() => { current.current = job }, [job])
  const take = useCallback((j: JobView) => {
    if (j.lane !== 'backup') return
    if (j.status === 'queued' || j.status === 'running') {
      // The origin is the page's (the socket doesn't carry it): kept from the job as first read
      const next = { ...j, origin: current.current?.id === j.id ? current.current.origin : 'page' as const }
      current.current = next
      setJob(next)
      return
    }
    if (current.current?.id === j.id) current.current = null
    setJob(null)
    void load()
    inBackground(useHealthStore.getState().load())
  }, [load])
  useEffect(() => {
    const socket = getSocket()
    const on = ({ job: j }: { job: JobView }) => take(j)
    socket.on(SocketEvents.JOB_UPDATED, on)
    return () => { socket.off(SocketEvents.JOB_UPDATED, on) }
  }, [take])
  const jobId = job?.id
  useEffect(() => {
    if (!jobId) return
    const timer = setInterval(() => inBackground(api.get<{ job: JobView }>(`/api/instance/jobs/${jobId}`).then(({ job: j }) => take(j))), 2500)
    return () => clearInterval(timer)
  }, [jobId, take])

  const [starting, setStarting] = useState(false)
  const backUpNow = async () => {
    setError('')
    setStarting(true)
    try {
      const answer = await api.post<{ job: BackupJobView | null; view: BackupsView }>('/api/instance/backups')
      setView(answer.view)
      setJob(answer.job)
    } catch (err) {
      if (err instanceof ApiError && err.body.job) setJob({ ...(err.body.job as JobView), origin: 'page' })
      else setError(err instanceof ApiError ? err.message : t('That didn’t start. Try again.'))
    } finally {
      setStarting(false)
    }
  }

  // The Creator's page only: anyone else who finds the address goes back to Instance admin
  if (!isCreator) return <Navigate to="/admin" replace />

  const backingUp = job?.kind === 'backup-now'
  const action = (
    <button type="button" className={`${primaryPill} w-full md:w-auto`} disabled={!view || !!job || starting || !view.service.running} onClick={() => void backUpNow()}>
      {backingUp || starting ? <>{spinner(14)}{t('Backing up…')}</> : t('Back up now')}
    </button>
  )
  return (
    <AdminLayout title={t('Backups')} subtitle={t('Whether this instance can be recovered. Only the Creator sees this page: a backup holds every message, the password hashes and the instance’s secrets.')} action={action}>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {view ? (
        <>
          <Summary view={view} job={job} />
          <Where view={view} onSaved={setView} />
          <Nightly view={view} onSaved={setView} />
          <List view={view} />
        </>
      ) : !error && (
        <Bones label={t('Loading backups')}><Bone className="h-24 w-full rounded-2xl" /><BoneLines lines={8} className="mt-10" /></Bones>
      )}
    </AdminLayout>
  )
}

// ---------------------------------------------------------------- how it stands

function Summary({ view, job }: { view: BackupsView; job: BackupJobView | null }) {
  const { t } = useTranslation('admin')
  const today = useToday()
  useTimeZone()
  const newest = view.backups.find((b) => b.complete)
  const service = !view.service.running && (
    <Card tone="warn" icon={WARN} title={view.service.seenAt ? t('The backup service stopped answering') : t('The backup service isn’t running')}>
      {view.service.seenAt
        ? <Trans t={t}>It last answered {{ when: whenIn(view.service.seenAt, today) }}. Until it’s back, nothing here can make a backup, and the nightly backup doesn’t run. On the machine: <code className="font-mono text-[13px]">deploy/slandr update</code> starts it, and <code className="font-mono text-[13px]">deploy/slandr status</code> shows whether it stopped.</Trans>
        : <Trans t={t}>It came with 0.9.18 and runs beside the server. Until it’s back, nothing here can make a backup, and the nightly backup doesn’t run. On the machine: <code className="font-mono text-[13px]">deploy/slandr update</code> starts it, and <code className="font-mono text-[13px]">deploy/slandr status</code> shows whether it stopped.</Trans>}
    </Card>
  )
  let main: ReactNode
  if (job?.kind === 'backup-now') main = <Running job={job} withUploads={view.backups[0]?.uploadsBytes !== null} offsite={!!view.offsite.kind} />
  else if (job && job.kind !== 'prune') main = <Card tone="plain" icon={CLOUD} title={OFFSITE_JOB_WORDS[job.kind] ? t(OFFSITE_JOB_WORDS[job.kind]) : t('Testing the copy off the machine')} busy>{t('It takes a minute at most.')}</Card>
  else if (job) main = <Card tone="plain" icon={DISK} title={t('Removing old backups')} busy>{t('Keeping the newest {{count}} on this machine.', { count: view.schedule.keep })}</Card>
  else if (view.failed) main = <Failed view={view} failed={view.failed} />
  else if (!newest) {
    main = (
      <Card tone="warn" icon={WARN} title={t('This instance has never been backed up')}>
        {view.service.running ? t('If this machine’s disk fails, everything on it is gone. Back up now, and turn on the nightly backup below.') : t('If this machine’s disk fails, everything on it is gone.')}
      </Card>
    )
  } else {
    const done = view.lastDone?.result?.stamp === newest.stamp ? view.lastDone : null
    // Its copy off the machine, when it was this backup's (a copy made after it)
    const copy = view.offsite.kind && view.offsite.last && view.offsite.last.at >= newest.at ? view.offsite.last : null
    const where = offsiteWhere(view.offsite)
    const parts = [storageSize(newest.bytes), newest.seconds !== null ? t('finished in {{length}}', { length: took(newest.seconds) }) : null, done?.origin === 'schedule' ? t('by the nightly backup') : null,
      copy?.ok ? t('copied off the machine to {{where}} at {{time}}', { where, time: clockTime(copy.at) }) : null].filter(Boolean).join(' · ')
    // (the copy's error is the backup service's own; its first sentence, then where to read more)
    main = copy && !copy.ok
      ? (
        <Card tone="warn" icon={WARN} title={t('Backed up {{when}}, but not copied off the machine', { when: whenIn(newest.at, today) })}>
          {`${t('{{what}}.', { what: parts })} ${copy.error ? `${copy.error.split(/(?<=\.)\s/)[0]} ${t('More under Off the machine.')}` : t('The copy failed: more under Off the machine.')}`}
        </Card>
      )
      : newest.hasEnv
      ? <Card tone="ok" icon={CHECK} title={t('Backed up {{when}}', { when: whenIn(newest.at, today) })}>{parts}</Card>
      : (
        <Card tone="warn" icon={WARN} title={t('Backed up {{when}}, without deploy/.env', { when: whenIn(newest.at, today) })}>
          {t('{{what}}. The backup service found no deploy/.env to put in it, and its secrets unlock the rest: keep a copy of your settings yourself, or check deploy/compose.yml mounts deploy/ for the service.', { what: parts })}
        </Card>
      )
  }
  return <div className="flex flex-col gap-3">{service}{main}</div>
}

function Card({ tone, icon, title, busy, children, extra }: { tone: 'ok' | 'warn' | 'danger' | 'plain'; icon: string; title: string; busy?: boolean; children: ReactNode; extra?: ReactNode }) {
  return (
    <div className={`rounded-2xl border bg-surface px-4 py-3.5 md:px-5 md:py-[18px] ${tone === 'danger' ? 'border-danger-line' : 'border-line'}`}>
      <div className="flex items-start gap-3.5 md:items-center md:gap-4">
        {busy ? <span className="flex h-9 w-9 shrink-0 items-center justify-center md:h-11 md:w-11">{spinner(22)}</span> : tile(icon, tone, 'big')}
        <span className="min-w-0 flex-1">
          <span className="block font-display text-[20px] font-semibold leading-tight tracking-tight md:text-[24px]">{title}</span>
          <span className="mt-0.5 block text-[13px] leading-snug text-muted [overflow-wrap:anywhere]">{children}</span>
        </span>
      </div>
      {extra}
    </div>
  )
}

// A backup's steps, as their list names them, and inside "Backing up: the uploads, step 2 of 3" (translated where drawn)
const STEP_WORDS: Record<string, string> = { database: tk('The database'), uploads: tk('The uploads'), finishing: tk('The settings, and putting it away'), offsite: tk('A copy off the machine') }
const STEP_IN: Record<string, string> = { database: tk('the database'), uploads: tk('the uploads'), finishing: tk('the settings, and putting it away'), offsite: tk('a copy off the machine') }

/**
 * A backup as it goes: its step, how far, the steps done. With the uploads in S3 (the last backup had none) there's no
 * uploads step; with copies off the machine set up, a last step sends one (only what changed).
 */
function Running({ job, withUploads, offsite }: { job: BackupJobView; withUploads: boolean; offsite: boolean }) {
  const { t } = useTranslation('admin')
  const me = useAuthStore((s) => s.user?.id)
  const p = job.progress ?? {}
  const uploads = withUploads || p.step === 'uploads' || !!p.steps?.some((d) => d.step === 'uploads')
  const steps = [...(uploads ? ['database', 'uploads', 'finishing'] : ['database', 'finishing']), ...(offsite || p.step === 'offsite' ? ['offsite'] : [])]
  const at = p.step ? steps.indexOf(p.step) : -1
  const started = job.startedAt ?? job.createdAt
  // Who started it, and when: a whole message each
  const time = clockTime(started)
  const startedWords = job.origin === 'schedule' ? t('started by the nightly backup at {{time}}', { time }) : job.origin === 'command line' ? t('started on the machine at {{time}}', { time })
    : job.requestedBy ? (job.requestedBy.id === me ? t('started by you at {{time}}', { time }) : t('started by {{name}} at {{time}}', { name: job.requestedBy.name, time })) : t('started at {{time}}', { time })
  const percent = p.step === 'uploads' || p.step === 'offsite' ? p.percent ?? 0 : p.step === 'finishing' ? 100 : null
  // What a screen reader is told: the step, when it changes, never the bytes that change every second
  const headline = job.status === 'queued' ? t('Waiting for the backup service…') : job.stopRequested ? t('Stopping…')
    : t('Backing up: {{step}}, step {{position}} of {{total}}', { step: t(STEP_IN[p.step ?? 'database'] ?? STEP_IN.database), position: Math.max(1, at + 1), total: steps.length })
  const left = p.secondsLeft !== undefined && p.secondsLeft > 0
    ? (p.secondsLeft < 90 ? t('about {{count, number}} seconds left', { count: Math.max(1, Math.round(p.secondsLeft / 10) * 10), defaultValue_one: 'about {{count, number}} second left' }) : t('about {{count, number}} minutes left', { count: Math.round(p.secondsLeft / 60), defaultValue_one: 'about {{count, number}} minute left' }))
    : null
  return (
    <div className="rounded-14 border border-accent bg-accent-soft px-[18px] py-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {spinner()}
        <span role="status" className="min-w-0 flex-1 text-[15px] font-semibold">{headline}</span>
        <span className="basis-full pl-[30px] text-[13px] tabular-nums text-muted md:basis-auto md:pl-0">{startedWords}</span>
      </div>
      {percent !== null && (
        <div role="progressbar" aria-label={t('The backup')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="mb-2 mt-2.5 h-2.5 overflow-hidden rounded-full" style={{ background: 'color-mix(in srgb, rgb(var(--accent)) 18%, rgb(var(--surface)))' }}>
          <span className="block h-full rounded-full bg-accent" style={{ width: `${percent}%` }} />
        </div>
      )}
      {p.step === 'uploads' && p.total !== undefined && (
        <span className="block text-[13px] tabular-nums text-muted">
          <Trans t={t}><b className="font-semibold text-ink-soft">{{ done: storageSize(p.done ?? 0) }} of {{ total: storageSize(p.total) }}</b> packed</Trans>
          {left ? ` · ${left}` : ''}
        </span>
      )}
      <ol className="mt-3">
        {steps.map((s, i) => {
          const done = p.steps?.find((d) => d.step === s)
          const now = i === at && !done
          return (
            <li key={s} className={`flex min-h-9 items-center gap-3 text-sm ${done ? 'text-ink-soft' : now ? 'font-semibold text-ink' : 'text-muted'}`}>
              <span aria-hidden="true" className={`h-3 w-3 shrink-0 rounded-full border-2 ${done ? 'border-ok bg-ok' : now ? 'animate-spin border-accent border-t-transparent' : 'border-faint'}`} />
              <span className="min-w-0 flex-1">{STEP_WORDS[s] ? t(STEP_WORDS[s]) : s}<span className="sr-only">{done ? <>: {t('done', { context: 'step' })}</> : now ? <>: {t('now', { context: 'step' })}</> : ''}</span></span>
              <span className="text-[13px] font-normal tabular-nums text-muted">
                {done ? [done.bytes !== undefined && s !== 'finishing' ? (s === 'offsite' ? t('{{size}} sent', { size: storageSize(done.bytes) }) : storageSize(done.bytes)) : null, done.seconds !== undefined ? t('{{seconds}} s', { seconds: done.seconds }) : null].filter(Boolean).join(' · ')
                  : now && s === 'database' && p.bytes ? t('{{size}} so far', { size: storageSize(p.bytes) }) : now && s === 'uploads' && p.total !== undefined ? t('{{done}} of {{total}}', { done: storageSize(p.done ?? 0), total: storageSize(p.total) })
                    : s === 'offsite' ? t('only what changed') : ''}
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

/** The last backup failed: when and why in plain words, what to do, and its log under Details. */
function Failed({ view, failed }: { view: BackupsView; failed: NonNullable<BackupsView['failed']> }) {
  const { t } = useTranslation('admin')
  const today = useToday()
  const [details, setDetails] = useState(false)
  // When it started (a refused one ends as it starts; one cut off ends whenever that was), as its line begins
  const at = failed.startedAt ?? failed.createdAt
  const lead = failed.origin === 'schedule' ? t('{{when}}, the nightly backup.', { when: whenFirst(at, today) }) : t('{{what}}.', { what: whenFirst(at, today) })
  const title = failed.status === 'stopped' ? t('The last backup didn’t finish') : t('The last backup failed')
  const room = failed.reason === 'room'
  return (
    <Card tone="danger" icon={ALERT} title={title}
      extra={(
        <div className="md:pl-[60px]">
          <div className="mt-3.5 flex flex-wrap items-center gap-2.5">
            {room && <a href="#b-keep" className={pill} onClick={(e) => { e.preventDefault(); document.getElementById('b-keep')?.focus() }}>{t('Keep fewer on this machine')}</a>}
            {room && <Link to="/admin/storage" className={pill}>{t('Storage')}</Link>}
            <span className="hidden flex-1 md:block" />
            {failed.lines.length > 0 && <button type="button" className={pill} aria-expanded={details} onClick={() => setDetails(!details)}>{details ? t('Hide details') : t('Details')}</button>}
          </div>
          {details && (
            <pre className={`mt-3.5 ${term}`}>
              {failed.lines.map((l, i) => <span key={i} className={`block whitespace-pre-wrap ${/^(refused|error)/.test(l) ? 'text-danger-ink' : i === 0 ? 'text-muted' : ''}`}>{l}</span>)}
            </pre>
          )}
        </div>
      )}>
      {/* (sentences side by side; the error is the backup service's own) */}
      {[lead, failed.error ?? t('It stopped before it finished.'), ...(room && view.backups.length > 1 ? [t('Keeping fewer frees the oldest at once.')] : [])].join(' ')}
    </Card>
  )
}

// ---------------------------------------------------------------- where they're kept

const WHY_FEWER = tk('Keeping fewer removes backups from this machine, so it asks for your password again.')

function Where({ view, onSaved }: { view: BackupsView; onSaved: (v: BackupsView) => void }) {
  const { t } = useTranslation('admin')
  const [keep, setKeep] = useState(String(view.schedule.keep))
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState<{ twoFactor: boolean } | null>(null)
  const [signInAgain, setSignInAgain] = useState(false)
  useEffect(() => { setKeep(String(view.schedule.keep)) }, [view.schedule.keep])
  const n = Number(keep)
  const valid = Number.isInteger(n) && n >= BACKUP_KEEP_MIN && n <= BACKUP_KEEP_MAX
  const dirty = keep !== String(view.schedule.keep)
  const goes = valid ? Math.max(0, view.backups.length - n) : 0
  const total = view.backups.reduce((s, b) => s + b.bytes, 0)
  const save = async () => {
    setBusy(true)
    setSaved(false)
    setError('')
    try {
      onSaved(await api.put<BackupsView>('/api/instance/backups/schedule', { ...view.schedule, keep: n }))
      setSaved(true)
    } catch (err) {
      // Fewer kept, so backups go: proved first (403 CONFIRM_FIRST), then sent again
      if (err instanceof ApiError && err.status === 403 && err.body.code === 'CONFIRM_FIRST') {
        if (err.body.hasPassword === false) setSignInAgain(true)
        else setConfirming({ twoFactor: !!err.body.twoFactor })
        return
      }
      setError(err instanceof ApiError ? err.message : t('That didn’t save. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section aria-labelledby="b-where" className="mt-8 border-t border-line pt-6">
      <h2 id="b-where" className={sectionHeading}>{t('Where they’re kept')}</h2>
      <p className={`mt-1 ${sectionLead}`}>{t('A backup on the same disk is lost with the machine. A copy off it is what makes the instance recoverable.')}</p>
      <div className={`mt-3 ${rowClass}`}>
        {tile(DISK, 'plain')}
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{t('On this machine')}</span>
          <span className="block text-[13px] leading-snug text-muted">
            {[
              view.backups.length ? t('{{count, number}} backups, {{size}}, in deploy/backups.', { count: view.backups.length, size: storageSize(total), defaultValue_one: '{{count, number}} backup, {{size}}, in deploy/backups.' }) : t('None yet. They go in deploy/backups, the newest {{count}} kept.', { count: view.schedule.keep }),
              ...(view.disk ? [t('{{size}} free there.', { size: storageSize(view.disk.free) })] : []),
            ].join(' ')}
          </span>
        </span>
        <label htmlFor="b-keep" className="text-[13px] font-semibold text-ink-soft">{t('Keep')}</label>
        <input id="b-keep" type="number" inputMode="numeric" min={BACKUP_KEEP_MIN} max={BACKUP_KEEP_MAX} value={keep} onChange={(e) => { setSaved(false); setKeep(e.target.value) }}
          className="h-11 w-16 rounded-10 border border-edge bg-panel px-2.5 text-center text-[15px] font-semibold tabular-nums text-ink outline-none focus:border-accent md:h-10" />
      </div>
      <Offsite view={view} onSaved={onSaved} />
      <SaveBar dirty={dirty} busy={busy} saved={saved} error={error || (dirty && !valid ? t('Keep {{min}} to {{max}}.', { min: BACKUP_KEEP_MIN, max: BACKUP_KEEP_MAX }) : '')} disabled={!valid}
        onSave={() => void save()} onUndo={() => { setKeep(String(view.schedule.keep)); setError('') }}>
        {goes > 0 && <p className="text-sm">{t('Saving removes the {{count}} oldest backups from this machine now. It asks for your password, and you’re emailed.', { count: goes, defaultValue_one: 'Saving removes the oldest backup from this machine now. It asks for your password, and you’re emailed.' })}</p>}
      </SaveBar>
      {confirming && (
        <ConfirmItsYouDialog why={t(WHY_FEWER)} twoFactor={confirming.twoFactor} onClose={() => setConfirming(null)}
          onConfirmed={() => { setConfirming(null); void save() }} />
      )}
      {signInAgain && <SignInAgain onClose={() => setSignInAgain(false)} />}
    </section>
  )
}

// ---------------------------------------------------------------- copies off the machine

const WHY_OFFSITE = tk('Where backups are copied decides where every message and the instance’s secrets go, so changing it asks for your password again.')
const okLine = 'mt-3 flex items-start gap-2.5 rounded-12 bg-ok/15 px-3.5 py-3 text-sm leading-normal text-ink'
const noteLine = 'mt-3 flex items-start gap-2.5 rounded-12 px-3.5 py-3 text-sm leading-normal'
const lineIcon = (d: string, cls: string) => <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`mt-px shrink-0 ${cls}`}><path d={d} /></svg>
const segButton = (on: boolean) => `h-11 flex-1 rounded-9 px-3 text-sm md:h-9 md:flex-none md:px-4 ${on ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium hover:bg-hover'}`

/** Where copies go, for a sentence: "Backblaze B2", "nas.home.arpa". */
function offsiteWhere(o: OffsiteView) {
  if (!o.kind || !o.label) return null
  if (o.settings && 'host' in o.settings) return o.settings.host
  return o.label.split(' · ')[0] ?? o.label
}

/** The test's outcome, said under the row: what it did, how long it took, and whether the key can delete. */
function TestedLine({ test, keepDays, saved }: { test: { ms: number | null; noDelete: boolean }; keepDays: number; saved: boolean }) {
  const { t } = useTranslation('admin')
  // (with how long it took, when the service said, or without; a key that can't delete says what that means)
  const ms = test.ms !== null ? formatNumber(test.ms) : null
  const days = formatNumber(keepDays)
  const why = `${GUIDE}#keys-that-cant-delete`
  return (
    <p role="status" className={okLine}>
      {lineIcon(CHECK, 'text-ok')}
      <span>
        {test.noDelete
          ? (ms !== null
            ? <Trans t={t} count={keepDays} tOptions={{ defaultValue_one: '<0>Tested just now:</0> wrote a small file and read it back ({{ms}} ms), but this key can’t delete, so copies older than {{days}} day stay there until you remove them another way. <6>Why</6>' }}><b className="font-semibold">Tested just now:</b> wrote a small file and read it back ({{ ms }} ms), but this key can’t delete, so copies older than {{ days }} days stay there until you remove them another way. <a href={why} target="_blank" rel="noreferrer" className="font-semibold text-accent">Why</a></Trans>
            : <Trans t={t} count={keepDays} tOptions={{ defaultValue_one: '<0>Tested just now:</0> wrote a small file and read it back, but this key can’t delete, so copies older than {{days}} day stay there until you remove them another way. <4>Why</4>' }}><b className="font-semibold">Tested just now:</b> wrote a small file and read it back, but this key can’t delete, so copies older than {{ days }} days stay there until you remove them another way. <a href={why} target="_blank" rel="noreferrer" className="font-semibold text-accent">Why</a></Trans>)
          : (ms !== null
            ? <Trans t={t}><b className="font-semibold">Tested just now:</b> wrote a small file, read it back and removed it ({{ ms }} ms).</Trans>
            : <Trans t={t}><b className="font-semibold">Tested just now:</b> wrote a small file, read it back and removed it.</Trans>)}
        {saved ? <> {t('Saved.')}</> : ''}
      </span>
    </p>
  )
}

/** The "Off the machine" row: where copies go and the last copy, or the setup form, the key shown once, and a test. */
function Offsite({ view, onSaved }: { view: BackupsView; onSaved: (v: BackupsView) => void }) {
  const { t } = useTranslation('admin')
  const o = view.offsite
  const today = useToday()
  useTimeZone()
  const [editing, setEditing] = useState(false)
  const [tested, setTested] = useState<{ test: { ms: number | null; noDelete: boolean }; saved: boolean } | null>(null)
  const [key, setKey] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  const [renewing, setRenewing] = useState(false)
  const [oldKeyKept, setOldKeyKept] = useState(false)
  const [error, setError] = useState('')
  const test = async () => {
    setTesting(true)
    setTested(null)
    setError('')
    try {
      const answer = await api.post<{ view: BackupsView; test: { ms: number | null; noDelete: boolean } }>('/api/instance/backups/offsite/test')
      onSaved(answer.view)
      setTested({ test: answer.test, saved: false })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('The test didn’t run. Try again.'))
    } finally {
      setTesting(false)
    }
  }
  if (editing) {
    return (
      <OffsiteForm view={view} onCancel={() => setEditing(false)} onNewKey={() => { setEditing(false); setRenewing(true) }}
        onSaved={(v, newKey, result) => { onSaved(v); setEditing(false); setError(''); setTested(result ? { test: result, saved: true } : null); if (newKey) setKey(newKey) }} />
    )
  }
  const last = o.last
  const failed = !!o.kind && !!last && !last.ok
  let line: string
  if (!o.kind && !o.available) line = view.service.running ? t('Not set up. This backup service can’t make copies yet: update Slandr (deploy/slandr update) for one that can.') : t('Not set up. The backup service has to be running to set it up.')
  else if (!o.kind) line = t('Not set up. If the machine is lost, its backups go with it.')
  // (the copy's error is the backup service's own)
  else if (failed) line = [o.label, t('the last copy failed {{when}}: {{error}}', { when: whenIn(last.at, today), error: last.error ?? t('see the backup’s details') })].join(' · ')
  else line = [o.label, t('kept {{count, number}} days', { count: o.keepDays, defaultValue_one: 'kept {{count, number}} day' }), last ? t('last copied {{when}}, {{size}} sent', { when: whenIn(last.at, today), size: storageSize(last.bytes ?? 0) }) : t('the next backup is the first copy'), o.noDelete ? t('this key can’t delete, so older copies stay') : null].filter(Boolean).join(' · ')
  return (
    <>
      <div className={`${rowClass} flex-wrap md:flex-nowrap`}>
        {tile(CLOUD, !o.kind ? 'warn' : failed ? 'danger' : 'plain')}
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{t('Off the machine')}</span>
          <span className="block text-[13px] leading-snug text-muted [overflow-wrap:anywhere]">{line}</span>
        </span>
        {/* On a phone the buttons go under the words, which need the width */}
        <span className={`flex shrink-0 gap-2.5 ${failed ? 'basis-full justify-end pb-1 md:basis-auto md:pb-0' : ''}`}>
        {failed && <button type="button" className={pill} disabled={testing || !o.available || !!view.job} onClick={() => void test()}>{testing ? <>{spinner(14)}{t('Testing…')}</> : t('Test')}</button>}
        {(o.kind || o.available) && (
          <button type="button" className={o.kind ? pill : primaryPill} disabled={!o.available || !!view.job} onClick={() => { setTested(null); setEditing(true) }}>{o.kind ? t('Change') : t('Set up')}</button>
        )}
        </span>
      </div>
      {error && <p role="alert" className={`${noteLine} bg-danger-soft text-danger-ink`}>{lineIcon(ALERT, '')}<span>{error}</span></p>}
      {tested && <TestedLine test={tested.test} keepDays={o.keepDays} saved={tested.saved} />}
      {o.kind && !o.keyConfirmed && !key && (
        <div role="status" className="mt-3 rounded-12 bg-warn/15 px-3.5 py-3 text-sm leading-normal text-ink">
          <Trans t={t}><b className="font-semibold">The key for these copies may not have been kept.</b> The page never heard that you kept the key it showed (the answer was lost, or the page closed first). Without it the copies can’t be read if this machine is lost.</Trans>
          <div className="mt-2.5"><button type="button" className={pill} disabled={!o.available || !!view.job} onClick={() => setRenewing(true)}>{t('Make a new key')}</button></div>
        </div>
      )}
      {oldKeyKept && (
        <p role="status" className={`${noteLine} bg-warn/15 text-ink`}>{lineIcon(WARN, 'text-warn')}<span>{t('The new key is made, but the old one couldn’t be removed, so it still opens the copies too. Make a new key again to try once more.')}</span></p>
      )}
      {renewing && <NewKey view={view} onClose={() => setRenewing(false)} onMade={(v, k, removed) => { onSaved(v); setRenewing(false); setKey(k); setOldKeyKept(removed === false) }} />}
      {key && <KeyOnce secret={key} onDone={() => { setKey(null); inBackground(api.post<{ view: BackupsView }>('/api/instance/backups/offsite/key-kept').then((a) => onSaved(a.view))) }} />}
    </>
  )
}

const WHY_NEW_KEY = tk('A new key for the copies decides who can read them, so it asks for your password again.')

/** Make a new key for the copies: the one kept now stops opening them. Shown once, as a setup's is. */
function NewKey({ view, onClose, onMade }: { view: BackupsView; onClose: () => void; onMade: (v: BackupsView, key: string, oldKeyRemoved: boolean | null) => void }) {
  const { t } = useTranslation('admin')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState<{ twoFactor: boolean } | null>(null)
  const [signInAgain, setSignInAgain] = useState(false)
  const make = async () => {
    setBusy(true)
    setError('')
    try {
      const answer = await api.post<{ view: BackupsView; key: string; oldKeyRemoved: boolean | null }>('/api/instance/backups/offsite/new-key')
      onMade(answer.view, answer.key, answer.oldKeyRemoved)
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && err.body.code === 'CONFIRM_FIRST') {
        if (err.body.hasPassword === false) setSignInAgain(true)
        else setConfirming({ twoFactor: !!err.body.twoFactor })
      } else setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Modal title={t('Make a new key for the copies?')} onClose={() => { if (!busy) onClose() }}>
        <p className="text-sm leading-normal text-muted">{t('The copies at {{where}} get a new key, shown to you once, and the key they have now stops opening them. It asks for your password, and every Creator is emailed.', { where: view.offsite.label })}</p>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
        <div className="mt-5 flex justify-end gap-2.5">
          <button type="button" className={pill} disabled={busy} onClick={onClose}>{t('Cancel')}</button>
          <button type="button" className={primaryPill} disabled={busy} onClick={() => void make()}>{busy ? <>{spinner(14)}{t('Making it…')}</> : t('Make a new key')}</button>
        </div>
      </Modal>
      {confirming && <ConfirmItsYouDialog why={t(WHY_NEW_KEY)} twoFactor={confirming.twoFactor} onClose={() => setConfirming(null)} onConfirmed={() => { setConfirming(null); void make() }} />}
      {signInAgain && <SignInAgain onClose={() => setSignInAgain(false)} />}
    </>
  )
}

// A repository key's shape, as typed
const KEY_EXAMPLE = 'slandr-…' // i18n-english: a key's shape, as typed

/** The host key file to compare with, on the server itself, by the key's type. */
const hostKeyFile = (type: string) => `/etc/ssh/ssh_host_${type === 'ECDSA' ? 'ecdsa' : type === 'RSA' ? 'rsa' : 'ed25519'}_key.pub`

/** Setting up where copies go (or changing it): a bucket or a server over SSH, tested when it's saved. */
function OffsiteForm({ view, onCancel, onSaved, onNewKey }: { view: BackupsView; onCancel: () => void; onSaved: (v: BackupsView, key: string | null, test: { ms: number | null; noDelete: boolean } | null) => void; onNewKey: () => void }) {
  const { t } = useTranslation('admin')
  const o = view.offsite
  const s3 = o.settings && 'endpoint' in o.settings ? o.settings : null
  const ssh = o.settings && 'host' in o.settings ? o.settings : null
  const [kind, setKind] = useState<'s3' | 'sftp'>(o.kind ?? 's3')
  const [endpoint, setEndpoint] = useState(s3?.endpoint ?? '')
  const [bucket, setBucket] = useState(s3?.bucket ?? '')
  const [prefix, setPrefix] = useState(s3?.prefix ?? 'slandr')
  const [keyId, setKeyId] = useState(s3?.keyId ?? '')
  const [secret, setSecret] = useState('')
  const [haveKey, setHaveKey] = useState(false)
  const [existingKey, setExistingKey] = useState('')
  const [host, setHost] = useState(ssh?.host ?? '')
  const [port, setPort] = useState(String(ssh?.port ?? 22))
  const [user, setUser] = useState(ssh?.user ?? '')
  const [folder, setFolder] = useState(ssh?.path ?? '')
  // The pinned key ("ED25519 SHA256:…"), as saved, or as the Creator just kept it
  const [pinned, setPinned] = useState<OffsiteHostKey | null>(() => {
    const [type, fingerprint] = (ssh?.hostKey ?? '').split(' ')
    return type && fingerprint ? { type, fingerprint } : null
  })
  const [asked, setAsked] = useState<OffsiteHostKey | null>(null)
  const [refused, setRefused] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [keepDays, setKeepDays] = useState(String(o.keepDays))
  const [onMyNetwork, setOnMyNetwork] = useState(o.onMyNetwork)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState<{ twoFactor: boolean; retry: () => void } | null>(null)
  const [signInAgain, setSignInAgain] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [copied, setCopied] = useState(false)

  const days = Number(keepDays)
  const daysOk = Number.isInteger(days) && days >= OFFSITE_KEEP_DAYS_MIN && days <= OFFSITE_KEEP_DAYS_MAX
  // The secret may be left empty on a change to the same bucket address and key: the one the service holds is kept
  const keepsSecret = !!s3 && endpoint.trim() === s3.endpoint && keyId.trim() === s3.keyId
  const ready = daysOk && (kind === 's3'
    ? !!endpoint.trim() && !!bucket.trim() && !!keyId.trim() && (!!secret || keepsSecret)
    : !!host.trim() && !!user.trim() && !!folder.trim() && !!pinned && /^\d{1,5}$/.test(port)) && (!haveKey || !!existingKey.trim())
  const unpin = () => { setPinned(null); setAsked(null); setRefused(false) }

  const askFor = async (fn: () => Promise<void>, again: () => void) => {
    try {
      await fn()
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && err.body.code === 'CONFIRM_FIRST') {
        if (err.body.hasPassword === false) setSignInAgain(true)
        else setConfirming({ twoFactor: !!err.body.twoFactor, retry: again })
        return
      }
      setError(err instanceof ApiError ? err.message : t('That didn’t work. Try again.'))
    }
  }
  // Reading the key connects out, so it asks for the password again too
  const scan = async () => {
    setScanning(true)
    setError('')
    setRefused(false)
    setPinned(null)
    await askFor(async () => {
      const { keys } = await api.post<{ keys: OffsiteHostKey[] }>('/api/instance/backups/offsite/host-key', { host: host.trim(), port: Number(port), onMyNetwork })
      setAsked(keys[0] ?? null)
      if (!keys.length) setError(t('{{host}} gave no key Slandr can use.', { host: host.trim() }))
    }, () => void scan())
    setScanning(false)
  }
  const save = async () => {
    setBusy(true)
    setError('')
    const own = haveKey && existingKey.trim() ? { existingKey: existingKey.trim() } : {}
    const body = kind === 's3'
      ? { kind, endpoint: endpoint.trim(), bucket: bucket.trim(), prefix: prefix.trim(), keyId: keyId.trim(), ...(secret && { secret }), ...own, keepDays: days, onMyNetwork }
      : { kind, host: host.trim(), port: Number(port), user: user.trim(), path: folder.trim(), hostKey: pinned?.fingerprint, ...own, keepDays: days, onMyNetwork }
    await askFor(async () => {
      const answer = await api.put<{ view: BackupsView; key: string | null; test: { ms: number | null; noDelete: boolean } }>('/api/instance/backups/offsite', body)
      onSaved(answer.view, answer.key, answer.test)
    }, () => void save())
    setBusy(false)
  }
  const stop = async () => {
    setBusy(true)
    setError('')
    await askFor(async () => {
      const answer = await api.delete<{ view: BackupsView }>('/api/instance/backups/offsite')
      setStopping(false)
      onSaved(answer.view, null, null)
    }, () => void stop())
    setBusy(false)
  }
  const copyKey = () => { if (o.sshPublicKey) toClipboard(o.sshPublicKey).then(() => setCopied(true), () => setCopied(false)) }
  // The error's first sentence in bold, as the board says it: "The bucket refused the key (AccessDenied). Check…" (its
  // words all drawn as they are, only the emphasis split; a language without ". " between sentences has none)
  const cut = error.search(/\.\s/)
  const field = (id: string, label: string, value: string, set: (v: string) => void, extra: { mono?: boolean; type?: string; placeholder?: string; inputMode?: 'numeric'; autoComplete?: string } = {}) => (
    <div>
      <label htmlFor={id} className={`mt-4 ${labelClass}`}>{label}</label>
      <input id={id} className={`${inputClass} ${extra.mono ? 'font-mono text-sm' : ''}`} type={extra.type ?? 'text'} value={value} placeholder={extra.placeholder} inputMode={extra.inputMode}
        autoComplete={extra.autoComplete ?? 'off'} spellCheck={false} disabled={busy} onChange={(e) => { setError(''); set(e.target.value) }} />
    </div>
  )
  return (
    <div className="mt-3 rounded-2xl border border-line bg-surface px-4 py-4 md:px-[22px] md:py-5">
      <span className="block text-[17px] font-semibold">{t('A copy off the machine')}</span>
      <span className="block text-[13px] leading-snug text-muted">{t('Each backup is encrypted with restic before it leaves, and only what changed is sent.')}</span>
      <div role="radiogroup" aria-label={t('Where to')} onKeyDown={radioKeys} className="mt-3.5 flex rounded-12 bg-selected p-[3px] md:inline-flex">
        <button type="button" role="radio" aria-checked={kind === 's3'} disabled={busy} className={segButton(kind === 's3')} onClick={() => { setError(''); setKind('s3') }}>{t('A bucket (S3)')}</button>
        <button type="button" role="radio" aria-checked={kind === 'sftp'} disabled={busy} className={segButton(kind === 'sftp')} onClick={() => { setError(''); setKind('sftp') }}>{t('A server over SSH')}</button>
      </div>
      {kind === 's3' ? (
        <>
          {field('o-ep', t('Address'), endpoint, setEndpoint, { placeholder: 'https://s3.us-west-004.backblazeb2.com', type: 'url' })}
          <div className="grid gap-x-4 md:grid-cols-2">
            {field('o-bk', t('Bucket'), bucket, setBucket, { placeholder: 'my-backups' })}
            {field('o-fd', t('Folder in it'), prefix, setPrefix)}
            {field('o-ak', t('Key ID'), keyId, setKeyId, { mono: true })}
            {field('o-sk', t('Secret key'), secret, setSecret, { mono: true, type: 'password', autoComplete: 'new-password', placeholder: keepsSecret ? t('Kept unless you enter a new one') : '' })}
          </div>
          <p className="mt-1.5 text-[13px] leading-snug text-muted">
            <Trans t={t}>A key that can write but not delete is safer: a stolen key then can’t remove your copies, though old ones then stay until you remove them yourself. <a href={`${GUIDE}#keys-that-cant-delete`} target="_blank" rel="noreferrer" className="font-semibold text-accent">How</a></Trans>
          </p>
        </>
      ) : (
        <>
          <div className="grid gap-x-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_96px]">
            {field('o-hs', t('Server'), host, (v) => { setHost(v); unpin() }, { placeholder: 'nas.home.arpa' })}
            {field('o-us', t('User'), user, setUser, { placeholder: 'slandr' })}
            {field('o-pt', t('Port'), port, (v) => { setPort(v.replace(/\D/g, '').slice(0, 5)); unpin() }, { inputMode: 'numeric' })}
          </div>
          {field('o-path', t('Folder on it'), folder, setFolder, { mono: true, placeholder: '/volume1/slandr-backups' })}
          <p className={`mt-4 ${labelClass}`} id="o-key">{t('Slandr’s key for that server')}</p>
          {o.sshPublicKey ? (
            <div className="relative">
              <pre aria-labelledby="o-key" className={`${term} whitespace-pre-wrap break-all pr-3 md:pr-24`}>{o.sshPublicKey}</pre>
              <button type="button" onClick={copyKey} className="mt-2 inline-flex h-11 w-full items-center justify-center rounded-pill border border-edge bg-surface px-3 text-sm font-semibold hover:bg-hover md:absolute md:right-2 md:top-2 md:mt-0 md:h-8 md:w-auto md:text-[13px]">{copied ? t('Copied') : t('Copy')}</button>
            </div>
          ) : <p className="text-[13px] text-muted">{t('The backup service hasn’t made its key: it needs ssh, which its image has from 0.9.18. Update Slandr.')}</p>}
          <p className="mt-1.5 text-[13px] leading-snug text-muted"><Trans t={t}>Add it to <code className="font-mono">~/.ssh/authorized_keys</code> for that user. The backup service made it; its private half never leaves the service.</Trans></p>
          {pinned ? (
            <div className={okLine}>
              {lineIcon(CHECK, 'text-ok')}
              <span>
                <Trans t={t}>Pinned: <code className="font-mono [overflow-wrap:anywhere]">{{ key: `${pinned.type} ${pinned.fingerprint}` }}</code>. If that server’s key ever changes, copies stop and you’re emailed. <button type="button" className="font-semibold text-accent underline-offset-2 hover:underline disabled:opacity-45" disabled={scanning || busy || !host.trim()} onClick={() => void scan()}>Check the server’s key again</button></Trans>
              </span>
            </div>
          ) : asked ? (
            <div className="mt-3 rounded-12 bg-warn/15 px-3.5 py-3 text-sm leading-normal text-ink">
              <Trans t={t}><b className="font-semibold">First time connecting.</b> The server says its key is <code className="break-all font-mono">{{ key: `${asked.type} ${asked.fingerprint}` }}</code>. Check it matches: on that server, <code className="break-all font-mono">{{ command: `ssh-keygen -lf ${hostKeyFile(asked.type)}` }}</code>.</Trans>
              <div className="mt-2.5 flex flex-wrap gap-2.5">
                <button type="button" className={primaryPill} onClick={() => { setPinned(asked); setAsked(null) }}>{t('It matches: keep it')}</button>
                <button type="button" className={pill} onClick={() => { setAsked(null); setRefused(true) }}>{t('It doesn’t')}</button>
              </div>
            </div>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <button type="button" className={pill} disabled={!host.trim() || !/^\d{1,5}$/.test(port) || scanning || busy} onClick={() => void scan()}>{scanning ? <>{spinner(14)}{t('Asking the server…')}</> : t('Check the server’s key')}</button>
              {refused && <span role="status" className="text-[13px] leading-snug text-danger-ink">{t('Then don’t keep it: check this is the right server, and that nothing is between this machine and it.')}</span>}
            </div>
          )}
        </>
      )}
      <label className="mt-4 flex min-h-11 cursor-pointer items-center gap-3 text-sm">
        <input type="checkbox" checked={haveKey} disabled={busy} onChange={(e) => { setHaveKey(e.target.checked); setError('') }} className="h-5 w-5 shrink-0 accent-[rgb(var(--accent))]" />
        {t('I already have this repository’s key (a new machine, copying where the old one did)')}
      </label>
      {haveKey && (
        <div>
          {field('o-own', t('The repository’s key'), existingKey, setExistingKey, { mono: true, type: 'password', autoComplete: 'off', placeholder: KEY_EXAMPLE })}
          <p className="mt-1.5 text-[13px] leading-snug text-muted">{t('The copies already there are opened with it, and nothing new is made. Without it, a place this instance used before opens with the key it had.')}</p>
        </div>
      )}
      <div className={`mt-4 ${rowClass}`}>
        <span className="min-w-0 flex-1">
          <label htmlFor="o-days" className="block text-[15px] font-semibold">{t('Keep copies for')}</label>
          <span className="block text-[13px] leading-snug text-muted">{t('Older ones are removed from there, after a check that the newer ones read back.')}</span>
        </span>
        <input id="o-days" type="number" inputMode="numeric" min={OFFSITE_KEEP_DAYS_MIN} max={OFFSITE_KEEP_DAYS_MAX} value={keepDays} disabled={busy} onChange={(e) => setKeepDays(e.target.value)}
          className="h-11 w-[72px] rounded-10 border border-edge bg-panel px-2.5 text-center text-[15px] font-semibold tabular-nums text-ink outline-none focus:border-accent md:h-10" />
        <span className="text-[13px] text-muted">{t('days', { context: 'unit' })}</span>
      </div>
      <div className={rowClass}>
        <span className="min-w-0 flex-1">
          <span id="o-net" className="block text-[15px] font-semibold">{t('This address is on my own network')}</span>
          <span className="block text-[13px] leading-snug text-muted">
            {onMyNetwork ? t('On: Slandr may send backups to a private address (a NAS at home, a machine on your Tailscale). Never to this machine or its other services.') : t('Off: Slandr won’t send backups to a private or local address unless you say so.')}
          </span>
        </span>
        <Switch labelledBy="o-net" on={onMyNetwork} disabled={busy} onChange={(on) => { setError(''); setOnMyNetwork(on); if (kind === 'sftp') unpin() }} />
      </div>
      {error && (
        <p role="alert" className={`${noteLine} bg-danger-soft text-danger-ink`}>
          {lineIcon(ALERT, '')}
          <span>{cut > 0 ? <><b className="font-semibold">{error.slice(0, cut + 1)}</b>{error.slice(cut + 1)}</> : error} {t('Nothing was saved, and what you typed is still here.')}</span>
        </p>
      )}
      {busy && !stopping && <p role="status" className="mt-3 flex items-center gap-2.5 text-sm text-muted">{spinner(16)}{t('Testing: it makes the repository there if it’s new, writes a small file, reads it back and removes it. It can take a minute.')}</p>}
      <div className="mt-[18px] flex flex-wrap items-center justify-end gap-2.5">
        {o.kind && (
          <span className="mr-auto flex flex-wrap gap-2.5">
            <button type="button" className={`${pill} text-danger-ink`} disabled={busy} onClick={() => setStopping(true)}>{t('Stop copying')}</button>
            <button type="button" className={pill} disabled={busy} onClick={onNewKey} title={t('Lost the key? The copies get a new one, and the old one stops opening them')}>{t('Make a new key')}</button>
          </span>
        )}
        <button type="button" className={pill} disabled={busy} onClick={onCancel}>{t('Cancel')}</button>
        <button type="button" className={primaryPill} disabled={!ready || busy} onClick={() => void save()}>{busy && !stopping ? <>{spinner(14)}{t('Testing…')}</> : t('Save and test')}</button>
      </div>
      <p className="mt-2 text-right text-[13px] leading-snug text-muted">{t('Saving asks for your password, then tests before anything is kept. You’re emailed whenever this changes.')}</p>
      {stopping && (
        <Modal title={t('Stop copying backups off the machine?')} onClose={() => { if (!busy) setStopping(false) }}>
          <p className="text-sm leading-normal text-muted">{t('New backups stay on this machine only, and are lost with it. The copies already at {{where}} are left as they are. It asks for your password, and every Creator is emailed.', { where: o.label })}</p>
          <div className="mt-5 flex justify-end gap-2.5">
            <button type="button" className={pill} disabled={busy} onClick={() => setStopping(false)}>{t('Keep copying')}</button>
            <button type="button" className={dangerButton} disabled={busy} onClick={() => void stop()}>{busy ? <>{spinner(14)}{t('Stopping…')}</> : t('Stop copying')}</button>
          </div>
        </Modal>
      )}
      {confirming && (
        <ConfirmItsYouDialog why={t(WHY_OFFSITE)} twoFactor={confirming.twoFactor} onClose={() => { setConfirming(null); setBusy(false) }}
          onConfirmed={() => { const again = confirming.retry; setConfirming(null); again() }} />
      )}
      {signInAgain && <SignInAgain onClose={() => setSignInAgain(false)} />}
    </div>
  )
}

/**
 * The new copy's key, shown once: the repository's password, made by the backup service and kept nowhere Slandr can
 * show it again. Closed only by Done, once the Creator says they've kept it somewhere off this machine.
 */
function KeyOnce({ secret, onDone }: { secret: string; onDone: () => void }) {
  const { t } = useTranslation('admin')
  const [kept, setKept] = useState(false)
  const [copied, setCopied] = useState<'no' | 'yes' | 'refused'>('no')
  const box = useRef<HTMLPreElement>(null)
  const done = useRef<HTMLButtonElement>(null)
  // Leaving the page with the key still on screen (a reload, the tab closed, and since 0.9.18, 5d, the desktop app's
  // Quit and an update's restart) asks first: it isn't shown again
  useHoldQuit(true)
  const copy = () => toClipboard(secret).then(() => setCopied('yes'), () => {
    if (box.current) window.getSelection()?.selectAllChildren(box.current)
    setCopied('refused')
  })
  return (
    <Scrim onClose={null} takeFocus className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 animate-scrim">
      <div role="dialog" aria-modal="true" aria-labelledby="key-once" aria-describedby="key-once-why" className="max-h-full w-full max-w-[600px] overflow-y-auto rounded-2xl bg-panel p-7 shadow-lift-2 animate-dialog">
        <h2 id="key-once" className="font-display text-2xl font-semibold">{t('Keep this key')}</h2>
        <p id="key-once-why" className="mt-2 text-sm leading-normal text-muted">{t('Every copy off the machine is encrypted with it. Without it the copies can’t be read: not by you, not by anyone, not by Slandr. This is the only time it’s shown.')}</p>
        <div className="relative mt-[18px]">
          <pre ref={box} className={`${term} whitespace-pre-wrap py-4 text-[16px] tracking-[.04em] [overflow-wrap:anywhere] md:pr-24 md:text-[18px]`}>{secret}</pre>
          <button type="button" onClick={() => void copy()}
            className="mt-2 inline-flex h-11 w-full items-center justify-center rounded-pill border border-edge bg-surface px-3 text-sm font-semibold hover:bg-hover md:absolute md:right-2 md:top-3 md:mt-0 md:h-8 md:w-auto md:text-[13px]">
            {copied === 'yes' ? t('Copied') : copied === 'refused' ? t('Select and copy') : t('Copy')}
          </button>
        </div>
        {copied === 'refused' && <p role="status" className="mt-2 text-[13px] text-muted">{t('This browser didn’t let the page copy it: it’s selected, so copy it yourself.')}</p>}
        <p className="mt-2.5 text-[13px] leading-snug text-muted">{t('Somewhere that isn’t this machine: a password manager, or on paper with the instance’s other papers.')}</p>
        <label className="mt-[18px] flex min-h-11 cursor-pointer items-center gap-3 text-[15px]">
          <input type="checkbox" checked={kept} onChange={(e) => setKept(e.target.checked)} className="h-5 w-5 shrink-0 accent-[rgb(var(--accent))]" />
          {t('I’ve kept it somewhere off this machine')}
        </label>
        <div className="mt-5 flex justify-end">
          <button ref={done} type="button" className={primaryButton} disabled={!kept} onClick={onDone}>{t('Done')}</button>
        </div>
      </div>
    </Scrim>
  )
}

// ---------------------------------------------------------------- the nightly backup

const WHY_OFF = tk('Turning the nightly backup off means a backup is made only when someone asks, so it asks for your password again.')

function Nightly({ view, onSaved }: { view: BackupsView; onSaved: (v: BackupsView) => void }) {
  const { t } = useTranslation('admin')
  const zone = useTimeZone()
  const s = view.schedule
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [confirming, setConfirming] = useState<{ twoFactor: boolean; retry: () => void } | null>(null)
  const [signInAgain, setSignInAgain] = useState(false)
  const save = async (next: { nightly: boolean; timeUtc: string }) => {
    setBusy(true)
    setError('')
    try {
      onSaved(await api.put<BackupsView>('/api/instance/backups/schedule', { ...s, ...next }))
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && err.body.code === 'CONFIRM_FIRST') {
        if (err.body.hasPassword === false) setSignInAgain(true)
        else setConfirming({ twoFactor: !!err.body.twoFactor, retry: () => void save(next) })
        return
      }
      setError(err instanceof ApiError ? err.message : t('That didn’t save. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  const local = clockTime(utcToday(s.timeUtc))
  return (
    <section aria-labelledby="b-night" className="mt-8 border-t border-line pt-6">
      <h2 id="b-night" className={sectionHeading}>{t('The nightly backup')}</h2>
      {error && <p role="alert" className="mt-2 text-sm text-danger">{error}</p>}
      <div className={`mt-3 ${rowClass}`}>
        <span className="min-w-0 flex-1">
          <span id="b-nightly" className="block text-[15px] font-semibold">{t('Back up every night')}</span>
          <span className="block text-[13px] leading-snug text-muted">
            {s.nightly ? t('On. Turning it off asks for your password, and you’re emailed.') : t('Off. New instances have it on from setup; this one was set up before 0.9.18, or it was turned off.')}
          </span>
        </span>
        <Switch labelledBy="b-nightly" on={s.nightly} disabled={busy} onChange={(on) => void save({ nightly: on, timeUtc: s.timeUtc })} />
      </div>
      <div className={rowClass}>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{t('At')}</span>
          <span className="block text-[13px] leading-snug text-muted">{t('Your time ({{zone}}). {{time}} UTC on the machine.', { zone: zoneWords(zone), time: utcWords(s.timeUtc) })}</span>
        </span>
        <Select label={t('Time')} value={s.timeUtc} disabled={busy} options={timeOptions(s.timeUtc)} onChange={(v) => void save({ nightly: s.nightly, timeUtc: v })} placeholder={local} />
      </div>
      {confirming && (
        <ConfirmItsYouDialog why={t(WHY_OFF)} twoFactor={confirming.twoFactor} onClose={() => setConfirming(null)}
          onConfirmed={() => { const again = confirming.retry; setConfirming(null); again() }} />
      )}
      {signInAgain && <SignInAgain onClose={() => setSignInAgain(false)} />}
    </section>
  )
}

/** An account with no password, asked to prove it's you: there's nothing to ask for, so it signs in again. */
function SignInAgain({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('admin')
  return (
    <Modal title={t('Sign in again first')} onClose={onClose}>
      <p className="text-sm leading-normal text-muted">{t('Your account has no password, so there is nothing to ask for here. Sign out, sign in again the way you usually do, and come back to this page within 5 minutes.')}</p>
      <div className="mt-5 flex justify-end">
        <button type="button" className={primaryButton} onClick={onClose}>{t('Close')}</button>
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------- the backups, and restoring one

/** A backup's copy off the machine, as a dot and a word: sent, failed, or none (made before copies were set up). */
function CopyState({ state }: { state: BackupItemView['offsite'] }) {
  const { t } = useTranslation('admin')
  const [cls, word] = state === 'copied' ? ['text-ok', t('Copied off')] : state === 'failed' ? ['text-danger-ink', t('Copy failed')] : ['text-muted', t('Only here')]
  return <span className={`inline-flex items-center gap-[7px] whitespace-nowrap text-[13px] font-semibold ${cls}`}><span aria-hidden="true" className="h-2 w-2 rounded-full bg-current" />{word}</span>
}

function List({ view }: { view: BackupsView }) {
  const { t } = useTranslation('admin')
  const today = useToday()
  useTimeZone()
  const [restoring, setRestoring] = useState<BackupItemView | null>(null)
  const last = view.backups.length
  // "Copied off" beside each, once copies are set up (or any backup was copied)
  const copies = !!view.offsite.kind || view.backups.some((b) => b.offsite)
  const sub = (b: BackupItemView, i: number) => {
    if (!b.complete) return t('Not whole: it has no database, so it can’t be restored')
    const parts = [b.seconds !== null && i === 0 ? t('Finished in {{length}}', { length: took(b.seconds) }) : t('Finished')]
    if (b.uploadsBytes === null) parts.push(t('the uploads are in S3'))
    if (!b.hasEnv) parts.push(t('without deploy/.env'))
    if (i === last - 1 && last >= view.schedule.keep && last > 1) return t('The oldest: replaced by the next one')
    return parts.join(' · ')
  }
  return (
    <section aria-labelledby="b-list" className="mt-8 border-t border-line pt-6">
      <h2 id="b-list" className={sectionHeading}>{t('Backups')}</h2>
      <p className={`mt-1 ${sectionLead}`}>{last ? t('Each holds the database, every upload and the instance’s settings. Restoring is done on the machine: pick one for its command.') : t('None yet.')}</p>
      {last > 0 && (
        <ul className="mt-3">
          {view.backups.map((b, i) => (
            <li key={b.stamp} className="border-t border-line">
              {/* On a phone the whole row opens the command; from 768 px a button beside it */}
              <button type="button" disabled={!b.complete} onClick={() => setRestoring(b)} className="flex min-h-14 w-full items-center gap-3 py-2 text-left disabled:cursor-default md:hidden">
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-semibold">{when(b.at, today)}</span>
                  {copies ? <span className="block"><CopyState state={b.offsite} /></span> : <span className="block truncate text-[13px] text-muted">{sub(b, i)}</span>}
                </span>
                <span className="text-sm font-semibold tabular-nums">{storageSize(b.bytes)}</span>
                {b.complete && <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0 text-muted"><path d="M9 6l6 6-6 6" /></svg>}
              </button>
              <div className="hidden min-h-14 items-center gap-4 py-2 md:flex">
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-semibold">{when(b.at, today)}</span>
                  <span className="block text-[13px] text-muted">{sub(b, i)}</span>
                </span>
                <span className="w-[76px] text-right text-sm font-semibold tabular-nums">{storageSize(b.bytes)}</span>
                {copies && <span className="w-[150px] pl-3"><CopyState state={b.offsite} /></span>}
                <button type="button" className={pill} disabled={!b.complete} aria-label={t('Restore the backup of {{when}}…', { when: when(b.at, today) })} onClick={() => setRestoring(b)}>{t('Restore…')}</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {restoring && <Restore backup={restoring} label={when(restoring.at, today)} offsite={view.offsite} onClose={() => setRestoring(null)} />}
    </section>
  )
}

/** The command for the machine, never run from here: restoring stops this server and replaces everything since. */
function Restore({ backup, label, offsite, onClose }: { backup: BackupItemView; label: string; offsite: OffsiteView; onClose: () => void }) {
  const { t } = useTranslation('admin')
  const [copied, setCopied] = useState<'no' | 'yes' | 'refused'>('no')
  const lines = ['cd ~/slandr', `deploy/slandr restore deploy/backups/${backup.stamp}`]
  const box = useRef<HTMLDivElement>(null)
  // A browser that won't let the page copy (no permission, not a secure address): the commands are selected instead
  const copy = () => toClipboard(lines.join('\n')).then(() => setCopied('yes'), () => {
    const pre = [...(box.current?.querySelectorAll('pre') ?? [])].find((el) => el.getClientRects().length > 0)
    if (pre) window.getSelection()?.selectAllChildren(pre)
    setCopied('refused')
  })
  // A phone's column is narrower than the command: broken where the shell lets it be, with Copy under it
  const phoneLines = ['cd ~/slandr', 'deploy/slandr restore \\', `  deploy/backups/${backup.stamp}`]
  return (
    <Modal title={t('Restore the backup of {{when}}', { when: label })} onClose={onClose} width={600}>
      <p className="text-sm leading-normal text-muted">{t('Restoring puts everything back as it was then: whatever was written since is lost. Slandr stops while it runs, so it’s done on the machine, never from here.')}</p>
      <p className="mb-2 mt-[18px] text-sm font-semibold">{t('On the machine, in the Slandr folder')}</p>
      <div ref={box} className="relative">
        <pre className={`${term} hidden pr-24 md:block`}>{lines.map((l) => <span key={l} className="block">{l}</span>)}</pre>
        <pre className={`${term} text-[12px] md:hidden`}>{phoneLines.map((l) => <span key={l} className="block">{l}</span>)}</pre>
        <button type="button" onClick={() => void copy()}
          className="mt-3 inline-flex h-11 w-full items-center justify-center rounded-pill border border-edge bg-surface px-3 text-sm font-semibold hover:bg-hover md:absolute md:right-2 md:top-2 md:mt-0 md:h-8 md:w-auto md:text-[13px]">
          {copied === 'yes' ? t('Copied') : copied === 'refused' ? t('Select and copy') : <><span className="md:hidden">{t('Copy the commands')}</span><span className="hidden md:inline">{t('Copy')}</span></>}
        </button>
      </div>
      {copied === 'refused' && <p role="status" className="mt-2 text-[13px] text-muted">{t('This browser didn’t let the page copy them: they’re selected, so copy them yourself.')}</p>}
      <p className="mb-1 mt-[18px] text-sm font-semibold">{t('If the machine itself is gone')}</p>
      <p className="text-[13px] leading-normal text-muted">
        {offsite.kind
          ? <Trans t={t}>The copy in {{ where: offsiteWhere(offsite) }} is a restic repository. On a new machine: install Slandr, restore the copy with restic and your key, then run the command above. <a href={`${GUIDE}#restoring-from-the-copy-off-the-machine`} target="_blank" rel="noreferrer" className="font-semibold text-accent">The restore guide</a></Trans>
          : <Trans t={t}>Only a copy kept somewhere else can help then. On a new machine: install Slandr, put the backup’s folder in deploy/backups and its env file at deploy/.env, then run the command above. <a href={`${GUIDE}#restoring`} target="_blank" rel="noreferrer" className="font-semibold text-accent">The restore guide</a></Trans>}
      </p>
      <div className="mt-5 flex justify-end">
        <button type="button" className={pill} onClick={onClose}>{t('Close')}</button>
      </div>
    </Modal>
  )
}
