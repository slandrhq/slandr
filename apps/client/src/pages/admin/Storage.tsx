import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { AUDIT_CLEANUP_AGES, CLEANUP_AGES, SocketEvents, tk, type BucketOwnerView, type CleanupAge, type CleanupInput, type CleanupKind, type CleanupPreview, type JobView, type StorageRowView, type StorageView } from '@slandr/shared'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { SaveBar, sectionHeading, sectionLead } from '../../components/layout/SettingsPage'
import { Bone, Bones, BoneLines } from '../../components/ui/Bones'
import { radioKeys } from '../../components/ui/Choice'
import { inputClass, labelClass, Modal, primaryButton, secondaryButton } from '../../components/ui/Modal'
import { CONFIRM_WHY, withConfirm } from '../../components/account/ConfirmFirst'
import { api, ApiError, inBackground } from '../../lib/api'
import { storageSize } from '../../lib/bytes'
import { known } from '../../lib/known'
import { andList, clockTime, monthYear, formatNumber, unitWords } from '../../lib/clock'
import { getSocket } from '../../lib/socket'
import { useAuthStore } from '../../stores/authStore'

// Instance admin → Storage (0.9.18, board 18.1): what fills this instance's disk, and cleaning up old data. Read with
// Manage storage (GET /api/instance/storage); what has no size on record is counted by measuring (a job in the storage
// lane); every cleanup previews first and runs as a job, one at a time, stoppable, written in the audit log.

// The page's small buttons (36 px from 768 px, 44 on a phone), as Card.tsx's actions
const pill = 'inline-flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-pill border border-edge px-4 text-sm font-semibold text-ink hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45 md:h-9'
const dangerPill = 'inline-flex h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-pill bg-danger px-4 text-sm font-semibold text-on-danger hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45 md:h-9'
const quietPill = 'inline-flex h-11 shrink-0 items-center justify-center whitespace-nowrap rounded-pill px-4 text-sm font-semibold text-ink hover:bg-hover md:h-9'
const segGroup = 'inline-flex rounded-12 bg-selected p-[3px]'
const segOption = (on: boolean) => `h-10 rounded-9 px-3.5 text-sm md:h-[34px] ${on ? 'bg-accent-soft font-semibold text-accent-ink shadow-[inset_0_0_0_1px_rgb(var(--accent))]' : 'font-medium hover:bg-hover'}`
const spinner = (size = 18) => <span aria-hidden="true" className="inline-block shrink-0 animate-spin rounded-full border-[2.5px] border-accent/30 border-t-accent" style={{ width: size, height: size }} />
// The disk's parts: the accent, two steps of it toward the page, then greys
const mix = (n: number) => ({ background: `color-mix(in srgb, rgb(var(--accent)) ${n}%, rgb(var(--paper)))` })

const n = (v: number) => formatNumber(v)
const REDIS = 'Redis' // i18n-english: a name
// An age: "3 months", "2 years" (lib/clock's unitWords, as the shared labels say it); one a newer server sent (a run
// started from its own page) goes by its id (0.9.20)
const ageLabel = (id: CleanupAge) => {
  const age = CLEANUP_AGES.find((a) => a.id === id)
  return !age ? id : age.months % 12 === 0 ? unitWords(age.months / 12, 'year') : unitWords(age.months, 'month')
}

// What the page counts, each a count message of its own (a noun and its number, in the reader's language)
type Noun = 'files' | 'items' | 'avatars' | 'entries' | 'packages' | 'videos'
function countOf(noun: Noun, count: number) {
  const t = i18n.getFixedT(null, 'admin')
  switch (noun) {
    case 'files': return t('{{count, number}} files', { count, defaultValue_one: '{{count, number}} file' })
    case 'items': return t('{{count, number}} items', { count, defaultValue_one: '{{count, number}} item' })
    case 'avatars': return t('{{count, number}} avatars', { count, defaultValue_one: '{{count, number}} avatar' })
    case 'entries': return t('{{count, number}} entries', { count, defaultValue_one: '{{count, number}} entry' })
    case 'packages': return t('{{count, number}} packages', { count, defaultValue_one: '{{count, number}} package' })
    case 'videos': return t('{{count, number}} videos', { count, defaultValue_one: '{{count, number}} video' })
  }
}

/** How old the oldest item is: days or weeks while it's recent, else its month. `cell` is the column's words; `line` the
 *  phone's whole phrase under the name ("oldest 3 days"), one message for each kind of value. */
function oldest(iso: string | null): { cell: string; line: string } | undefined {
  if (!iso) return undefined
  const t = i18n.getFixedT(null, 'admin')
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)
  if (days < 1) return { cell: i18n.t('Today'), line: t('oldest today') }
  if (days < 35) {
    const length = days < 14 ? unitWords(days, 'day') : unitWords(Math.floor(days / 7), 'week')
    return { cell: length, line: t('oldest {{length}}', { length }) }
  }
  const month = monthYear(iso)
  return { cell: month, line: t('oldest {{month}}', { month }) }
}

/** "2 hours ago" */
function ago(iso: string) {
  const t = i18n.getFixedT(null, 'admin')
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000)
  if (minutes < 1) return t('just now')
  if (minutes < 60) return t('{{count}} minutes ago', { count: minutes, defaultValue_one: '{{count}} minute ago' })
  const hours = Math.round(minutes / 60)
  if (hours < 24) return t('{{count}} hours ago', { count: hours, defaultValue_one: '{{count}} hour ago' })
  return t('{{count, number}} days ago', { count: Math.round(hours / 24), defaultValue_one: '{{count, number}} day ago' })
}

// Each cleanup: what it counts, and whether it frees files (the audit log's entries are rows, not files)
const NOUN: Record<CleanupKind, 'files' | 'items' | 'avatars' | 'entries'> = { attachments: 'files', 'dm-attachments': 'files', downloads: 'items', avatars: 'avatars', orphans: 'files', audit: 'entries' }
const FREES_FILES: Record<CleanupKind, boolean> = { attachments: true, 'dm-attachments': true, downloads: true, avatars: true, orphans: true, audit: false }

/** What a run is removing, as its card says it while it goes */
function runWords(what: CleanupKind, age: CleanupAge | undefined, servers: string[]) {
  const t = i18n.getFixedT(null, 'admin')
  switch (what) {
    case 'attachments': {
      const list = andList(servers)
      return age
        ? (servers.length ? t('Removing attachments older than {{age}} in {{servers}}', { age: ageLabel(age), servers: list }) : t('Removing attachments older than {{age}}', { age: ageLabel(age) }))
        : (servers.length ? t('Removing attachments in {{servers}}', { servers: list }) : t('Removing attachments'))
    }
    case 'dm-attachments': return age ? t('Removing attachments in direct messages and groups older than {{age}}', { age: ageLabel(age) }) : t('Removing attachments in direct messages and groups')
    case 'downloads': return t('Removing data downloads and archives waiting for an import')
    case 'avatars': return t('Removing the avatars of deactivated accounts')
    case 'orphans': return t('Removing files nothing refers to')
    case 'audit': return age ? t('Removing audit log entries older than {{age}}', { age: ageLabel(age) }) : t('Removing audit log entries')
  }
}

/** The preview's button: "Remove 12 files, 340 MB" */
function removeWords(noun: (typeof NOUN)[CleanupKind], count: number, size: string) {
  const t = i18n.getFixedT(null, 'admin')
  switch (noun) {
    case 'files': return t('Remove {{count, number}} files, {{size}}', { count, size, defaultValue_one: 'Remove {{count, number}} file, {{size}}' })
    case 'items': return t('Remove {{count, number}} items, {{size}}', { count, size, defaultValue_one: 'Remove {{count, number}} item, {{size}}' })
    case 'avatars': return t('Remove {{count, number}} avatars, {{size}}', { count, size, defaultValue_one: 'Remove {{count, number}} avatar, {{size}}' })
    case 'entries': return t('Remove {{count, number}} entries, {{size}}', { count, size, defaultValue_one: 'Remove {{count, number}} entry, {{size}}' })
  }
}

/** A run's progress: "40 of 120 files" */
function doneWords(noun: (typeof NOUN)[CleanupKind], done: number, count: number) {
  const t = i18n.getFixedT(null, 'admin')
  switch (noun) {
    case 'files': return t('{{done, number}} of {{count, number}} files', { done, count, defaultValue_one: '{{done, number}} of {{count, number}} file' })
    case 'items': return t('{{done, number}} of {{count, number}} items', { done, count, defaultValue_one: '{{done, number}} of {{count, number}} item' })
    case 'avatars': return t('{{done, number}} of {{count, number}} avatars', { done, count, defaultValue_one: '{{done, number}} of {{count, number}} avatar' })
    case 'entries': return t('{{done, number}} of {{count, number}} entries', { done, count, defaultValue_one: '{{done, number}} of {{count, number}} entry' })
  }
}

/** What a run did, in its report's headline */
function reportWords(what: CleanupKind, status: JobView['status'], count: number, bytes: number) {
  const t = i18n.getFixedT(null, 'admin')
  const size = storageSize(bytes)
  if (status === 'failed') {
    if (!count) return t('Nothing was removed')
    switch (NOUN[what]) {
      case 'files': return t('It stopped with an error after {{count, number}} files', { count, defaultValue_one: 'It stopped with an error after {{count, number}} file' })
      case 'items': return t('It stopped with an error after {{count, number}} items', { count, defaultValue_one: 'It stopped with an error after {{count, number}} item' })
      case 'avatars': return t('It stopped with an error after {{count, number}} avatars', { count, defaultValue_one: 'It stopped with an error after {{count, number}} avatar' })
      case 'entries': return t('It stopped with an error after {{count, number}} entries', { count, defaultValue_one: 'It stopped with an error after {{count, number}} entry' })
    }
  }
  const stopped = status === 'stopped'
  switch (NOUN[what]) {
    case 'files': return stopped
      ? t('Stopped after removing {{count, number}} files, {{size}}', { count, size, defaultValue_one: 'Stopped after removing {{count, number}} file, {{size}}' })
      : t('Removed {{count, number}} files, {{size}}', { count, size, defaultValue_one: 'Removed {{count, number}} file, {{size}}' })
    case 'items': return stopped
      ? t('Stopped after removing {{count, number}} items, {{size}}', { count, size, defaultValue_one: 'Stopped after removing {{count, number}} item, {{size}}' })
      : t('Removed {{count, number}} items, {{size}}', { count, size, defaultValue_one: 'Removed {{count, number}} item, {{size}}' })
    case 'avatars': return stopped
      ? t('Stopped after removing {{count, number}} avatars, {{size}}', { count, size, defaultValue_one: 'Stopped after removing {{count, number}} avatar, {{size}}' })
      : t('Removed {{count, number}} avatars, {{size}}', { count, size, defaultValue_one: 'Removed {{count, number}} avatar, {{size}}' })
    case 'entries': return stopped
      ? t('Stopped after removing {{count, number}} entries', { count, defaultValue_one: 'Stopped after removing {{count, number}} entry' })
      : t('Removed {{count, number}} entries', { count, defaultValue_one: 'Removed {{count, number}} entry' })
  }
}

/** Which cleanup a job is, and how old (its progress's step: `attachments:2y`; its result, once it ended). */
function cleanupOf(job: JobView | null): { what: CleanupKind; age?: CleanupAge } | null {
  if (job?.kind !== 'cleanup') return null
  const [what, age] = String(job.result?.what ?? job.progress?.step ?? '').split(':')
  return what ? { what: what as CleanupKind, age: (job.result?.olderThan ?? age ?? undefined) as CleanupAge | undefined } : null
}

/**
 * Where held items are, in words: "Workshop’s #contracts (This channel is on legal hold)", a list of them. The reason is
 * the server's sentence, its full stop dropped inside the brackets.
 */
const heldWords = (p: CleanupPreview['heldIn']) => andList(p.map((h) => {
  const reason = h.reason.replace(/\.$/, '')
  return h.channel
    ? (h.server ? i18n.t('{{server}}’s {{channel}} ({{reason}})', { server: h.server, channel: `#${h.channel}`, reason }) : i18n.t('{{channel}} ({{reason}})', { channel: `#${h.channel}`, reason }))
    : i18n.t('a direct message ({{reason}})', { reason })
}))

export default function AdminStorage() {
  const { t } = useTranslation('admin')
  const [view, setView] = useState<StorageView | null>(null)
  const [error, setError] = useState('')
  const [job, setJob] = useState<JobView | null>(null)
  // The last run's report, shown in its row until Done
  const [report, setReport] = useState<JobView | null>(null)
  const load = useCallback(async () => {
    try {
      const v = await api.get<StorageView>('/api/instance/storage')
      setView(v)
      setJob(v.job)
      setError('')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : i18n.t('Storage couldn’t be read. Try again.'))
    }
  }, [])
  useEffect(() => { void load() }, [load])

  // A job of the storage lane as it goes (job:updated to Manage storage's room), and asked for every few seconds
  // besides while one runs, so a missed announcement can't leave the page waiting
  const ended = useCallback((j: JobView) => {
    setJob(null)
    if (j.kind === 'cleanup') setReport(j)
    void load()
  }, [load])
  // The job as last heard, for the socket's and the poll's answers to compare with (outside a state update)
  const current = useRef<JobView | null>(null)
  useEffect(() => { current.current = job }, [job])
  const take = useCallback((j: JobView) => {
    if (j.lane !== 'storage') return
    if (j.status === 'queued' || j.status === 'running') { current.current = j; setJob(j); return }
    if (current.current?.id !== j.id) return
    current.current = null
    ended(j)
  }, [ended])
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

  const measuring = job?.kind === 'measure'
  const measure = async () => {
    setError('')
    try {
      setJob((await api.post<{ job: JobView }>('/api/instance/storage/measure')).job)
    } catch (err) {
      if (err instanceof ApiError && err.body.job) setJob(err.body.job as JobView)
      else setError(err instanceof ApiError ? err.message : t('That didn’t start. Try again.'))
    }
  }

  const lead = measuring ? t('Measuring the files that have no size on record: avatars, emoji, previews.')
    : view?.measuredAt ? t('Measured {{when}}.', { when: ago(view.measuredAt) }) : view ? t('The files with no size on record (avatars, emoji, previews) are counted when you measure.') : ''
  const action = measuring
    ? <button type="button" className={`${pill} w-full md:w-auto`} disabled style={{ opacity: 1 }}>{spinner(14)}{job.progress?.percent !== undefined ? t('Measuring… {{percent}}%', { percent: job.progress.percent }) : t('Measuring…')}</button>
    : <button type="button" className={`${pill} w-full md:w-auto`} disabled={!view || !!job} onClick={() => void measure()}>{view?.measuredAt ? t('Measure again') : t('Measure')}</button>

  return (
    <AdminLayout title={t('Storage')} subtitle={[t('What fills this instance’s disk, and cleaning up old data.'), lead].filter(Boolean).join(' ')} action={action}>
      {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
      {view ? (
        <>
          <Disk view={view} onSaved={load} />
          <Holds view={view} measuring={measuring} />
          <Cleaning view={view} job={job} report={report} measuring={measuring} onJob={setJob} onDone={() => setReport(null)} onClaimed={load} />
        </>
      ) : !error && (
        <Bones label={t('Loading storage')}><Bone className="mb-3 h-8 w-[280px] rounded-lg" /><Bone className="h-4 w-full rounded-full" /><BoneLines lines={8} className="mt-10" /></Bones>
      )}
    </AdminLayout>
  )
}

// ---------------------------------------------------------------- the disk

function Disk({ view, onSaved }: { view: StorageView; onSaved: () => Promise<void> }) {
  const { t } = useTranslation('admin')
  const d = view.disk
  const s3 = view.driver === 's3'
  const used = d ? d.total - d.free : 0
  // What Slandr can name on the disk, the rest as one part; a part that doesn't fit (Postgres on another disk) is left out
  // (each part by an id of its own: the uploads' part is the one drawn in warning colours)
  const named: { id: string; label: string; bytes: number; style: { background: string } | string }[] = []
  for (const [id, label, bytes, style] of [['uploads', t('Uploads'), view.parts.uploads, 'bg-accent'], ['database', t('Database'), view.parts.database, mix(55)], ['redis', 'Redis', view.parts.redis, mix(30)]] as const) {
    if (bytes && named.reduce((s, p) => s + p.bytes, 0) + bytes <= used) named.push({ id, label, bytes, style })
  }
  const rest = Math.max(0, used - named.reduce((s, p) => s + p.bytes, 0))
  const parts = [...named, ...(rest ? [{ id: 'rest', label: s3 ? t('The system, Docker’s images and backups') : t('The system, Docker’s images, backups and logs'), bytes: rest, style: 'bg-faint' }] : [])]
  const tone = view.full ? 'text-danger-ink' : view.low ? 'text-warn' : 'text-ink'
  return (
    <section aria-labelledby="s-disk">
      <h2 id="s-disk" className={sectionHeading}>{t('The disk')}</h2>
      <p className={`mt-1 ${sectionLead}`}>
        {s3 ? t('The machine’s own disk: the database, Redis, backups and Docker live here even with uploads in a bucket.')
          : view.uploadsOnDisk ? t('The machine’s disk. The uploads are on it too.')
            : t('The machine’s disk: the database, Redis, and data downloads while they’re made. The uploads have a disk of their own, below.')}
      </p>
      {d ? (
        <>
          <div className="mt-2.5 flex flex-wrap items-baseline gap-x-4">
            <span className={`min-w-0 flex-1 font-display text-[24px] font-semibold tracking-tight md:text-[28px] ${tone}`}>{t('{{free}} free of {{total}}', { free: storageSize(d.free), total: storageSize(d.total) })}</span>
            <span className="text-sm tabular-nums text-muted">{t('{{percent}}% used', { percent: Math.round(used / d.total * 100) })}</span>
          </div>
          <div role="img" aria-label={t('{{free}} free of {{total}}, {{percent}}% used', { free: storageSize(d.free), total: storageSize(d.total), percent: Math.round(used / d.total * 100) })} className="mt-2.5 flex h-3.5 gap-0.5 overflow-hidden rounded-full bg-track md:h-4">
            {parts.map((p) => <span key={p.id} className={`block h-full ${typeof p.style === 'string' ? (view.full && p.id === 'uploads' ? 'bg-danger' : view.low && p.id === 'uploads' ? 'bg-warn' : p.style) : ''}`} style={{ width: `${p.bytes / d.total * 100}%`, ...(typeof p.style === 'string' ? {} : p.style) }} />)}
          </div>
          <div className="mt-2.5 flex flex-wrap gap-x-[18px] gap-y-1.5 text-[13px] text-ink-soft">
            {parts.map((p) => (
              <span key={p.id} className="inline-flex items-center gap-[7px]">
                <i className={`inline-block h-2.5 w-2.5 rounded-[3px] ${typeof p.style === 'string' ? (view.low && p.id === 'uploads' ? (view.full ? 'bg-danger' : 'bg-warn') : p.style) : ''}`} style={typeof p.style === 'string' ? undefined : p.style} />
                {p.label} <b className="font-semibold tabular-nums">{storageSize(p.bytes)}</b>
              </span>
            ))}
            <span className="inline-flex items-center gap-[7px]"><i className="inline-block h-2.5 w-2.5 rounded-[3px] bg-track" />{t('Free', { context: 'space' })} <b className="font-semibold tabular-nums">{storageSize(d.free)}</b></span>
          </div>
        </>
      ) : <p className="mt-3 text-sm text-muted">{t('This disk’s size couldn’t be read here.')}</p>}
      {view.uploadsDisk && (
        <div className="mt-4 flex min-h-16 items-center gap-4 border-t border-line py-2">
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-semibold">{t('The uploads’ disk')}</span>
            <span className="block text-[13px] text-muted">{t('{{free}} free of {{total}}', { free: storageSize(view.uploadsDisk.free), total: storageSize(view.uploadsDisk.total) })}</span>
          </span>
        </div>
      )}
      {s3 && view.bucket && (
        <div className="mt-4 flex min-h-16 items-center gap-4 border-t border-line py-2">
          <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-12 bg-selected text-ink-soft">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M7 18a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 8.5a4 4 0 0 1-1 9.5z" /></svg>
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-semibold">{t('Uploads are in a bucket')}</span>
            <span className="block break-words text-[13px] leading-snug text-muted">{t('{{bucket}} at {{endpoint}}. Its size is your provider’s to show; what Slandr put there is counted below. Data downloads and imports are still put together on this disk first.', { bucket: view.bucket.name, endpoint: view.bucket.endpoint })}</span>
          </span>
        </div>
      )}
      <Thresholds view={view} onSaved={onSaved} />
    </section>
  )
}

/** When admins are told, and where uploads stop: shown in words, changed in three fields, saved from the page's bar. */
function Thresholds({ view, onSaved }: { view: StorageView; onSaved: () => Promise<void> }) {
  const { t } = useTranslation('admin')
  const limits = view.thresholds
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState({ warnPercent: String(limits.warnPercent), warnGb: String(limits.warnGb), floorGb: String(limits.floorGb) })
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const reset = () => { setDraft({ warnPercent: String(limits.warnPercent), warnGb: String(limits.warnGb), floorGb: String(limits.floorGb) }); setError('') }
  const dirty = draft.warnPercent !== String(limits.warnPercent) || draft.warnGb !== String(limits.warnGb) || draft.floorGb !== String(limits.floorGb)
  const at = view.disk ? Math.max(view.disk.total * limits.warnPercent / 100, limits.warnGb * 1024 ** 3) : null
  const save = async () => {
    setBusy(true)
    setSaved(false)
    setError('')
    try {
      await api.put('/api/instance/storage/thresholds', { warnPercent: Number(draft.warnPercent), warnGb: Number(draft.warnGb), floorGb: Number(draft.floorGb) })
      await onSaved()
      setSaved(true)
      setOpen(false)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t save. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  const field = (key: keyof typeof draft, label: string, unit: string) => (
    <label className="block min-w-0 flex-1">
      <span className={labelClass}>{label}</span>
      <span className="flex items-center gap-2">
        <input type="number" inputMode="numeric" min={1} value={draft[key]} onChange={(e) => { setSaved(false); setDraft({ ...draft, [key]: e.target.value }) }} className={`${inputClass} md:h-11`} />
        <span className="text-sm text-muted">{unit}</span>
      </span>
    </label>
  )
  return (
    <div className="mt-4 border-t border-line py-2">
      <div className="flex min-h-14 items-center gap-4">
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{t('Tell admins when space is low')}</span>
          <span className="block text-[13px] leading-snug text-muted">
            {at
              ? t('Below {{percent}}% or {{gb}} GB, whichever is larger: {{size}} on this disk. Below {{floor}} GB, uploads stop with “This instance is out of room; its admins have been told.”', { percent: limits.warnPercent, gb: limits.warnGb, size: storageSize(at), floor: limits.floorGb })
              : t('Below {{percent}}% or {{gb}} GB, whichever is larger. Below {{floor}} GB, uploads stop with “This instance is out of room; its admins have been told.”', { percent: limits.warnPercent, gb: limits.warnGb, floor: limits.floorGb })}
          </span>
        </span>
        {!open && <button type="button" className={pill} onClick={() => setOpen(true)}>{t('Change')}</button>}
      </div>
      {open && (
        <div className="mb-2 mt-2">
          <div className="flex flex-col gap-3 md:flex-row">
            {field('warnPercent', t('Tell admins below'), t('% of the disk'))}
            {field('warnGb', t('or below'), t('GB'))}
            {field('floorGb', t('Stop uploads below'), t('GB'))}
          </div>
          {!dirty && <button type="button" className={`${quietPill} mt-2`} onClick={() => { reset(); setOpen(false) }}>{t('Close')}</button>}
        </div>
      )}
      <SaveBar dirty={open && dirty} busy={busy} saved={saved} error={error} onSave={() => void save()} onUndo={() => { reset(); setOpen(false) }} />
    </div>
  )
}

// ---------------------------------------------------------------- what Slandr holds

// (names translated where drawn; a row's unit is what countOf counts)
const ROWS: Record<string, { name: string; unit?: Noun; sub?: string }> = {
  pages: { name: tk('Pictures and files on pages'), unit: 'files' },
  pictures: { name: tk('Avatars, icons, banners and badges'), unit: 'files' },
  emoji: { name: tk('Custom emoji, GIFs and sounds'), unit: 'files' },
  themes: { name: tk('Themes and their fonts'), unit: 'packages' },
  previews: { name: tk('Link previews'), unit: 'files' },
  tours: { name: tk('Tour videos of public servers'), unit: 'videos' },
  downloads: { name: tk('Data downloads waiting to be collected') },
  imports: { name: tk('Archives waiting for an import') },
  orphans: { name: tk('Files nothing refers to'), unit: 'files', sub: tk('Left by a crash or a failed import') },
}

/** One row: its name (and a line under it), how many, the oldest, the size. On a phone the count and age go under the name. */
function HoldRow({ name, sub, count, old, size, share, inner, waiting, link }: {
  name: string; sub?: ReactNode; count?: string; old?: { cell: string; line: string }; size: string; share?: number; inner?: boolean; waiting?: boolean; link?: ReactNode
}) {
  const phoneSub = [count, old && (count ? old.line : old.cell)].filter(Boolean).join(' · ')
  return (
    <div role="row" className={`grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3.5 border-t border-line py-2 md:grid-cols-[minmax(0,1fr)_108px_112px_76px] ${inner ? 'min-h-11 pl-3.5 text-[13px] md:pl-5' : 'min-h-14 text-sm md:min-h-[60px]'}`}>
      <span role="rowheader" className="min-w-0">
        <span className={`block text-ink ${inner ? 'text-[14px] font-medium' : 'text-[15px] font-semibold'}`}>{name}</span>
        {(sub || link) && <span className="block text-[13px] leading-snug text-muted">{sub}{sub && link ? ' · ' : ''}{link}</span>}
        {waiting ? <span className="block md:hidden"><Bone className="mt-1 h-3 w-24 rounded-md" /></span> : phoneSub && <span className="block text-[13px] text-muted md:hidden">{phoneSub}</span>}
        {share !== undefined && <span aria-hidden="true" className="mt-1.5 block h-1 max-w-full rounded-full bg-accent" style={{ width: `${Math.max(1, share)}%` }} />}
      </span>
      {waiting ? (
        <>
          <span role="cell" className="hidden md:block"><Bone className="h-3 w-[70px] rounded-md" /></span>
          <span role="cell" className="hidden md:block"><Bone className="h-3 w-[60px] rounded-md" /></span>
          <span role="cell" className="flex justify-end"><Bone className="h-3 w-12 rounded-md" /></span>
        </>
      ) : (
        <>
          <span role="cell" className="hidden tabular-nums text-ink-soft md:block">{count}</span>
          <span role="cell" className="hidden text-ink-soft md:block">{old?.cell}</span>
          <span role="cell" className="whitespace-nowrap text-right font-semibold tabular-nums text-ink">{size}</span>
        </>
      )}
    </div>
  )
}

function Holds({ view, measuring }: { view: StorageView; measuring: boolean }) {
  const { t } = useTranslation('admin')
  const [by, setBy] = useState<'server' | 'year'>('server')
  const isCreator = useAuthStore((st) => !!st.instance?.isCreator)
  const a = view.attachments
  const s3 = view.driver === 's3'
  const share = (bytes: number) => (a.bytes ? bytes / a.bytes * 100 : 0)
  const row = (r: StorageRowView) => {
    // A row newer than this app (the desktop app's own copy can be a release behind): its key as its name (0.9.20)
    const spec = known(ROWS, r.key, { name: r.key })
    const waiting = !!r.measured && measuring
    const unknown = r.count === null
    const count = unknown ? '—' : spec.unit ? countOf(spec.unit, r.count!) : n(r.count!)
    return <HoldRow key={r.key} name={t(spec.name)} waiting={waiting} count={count} old={oldest(r.oldest)} size={r.bytes === null ? '—' : storageSize(r.bytes)}
      sub={r.key === 'orphans' && measuring ? t('Found by measuring') : unknown ? t('Counted when you measure') : spec.sub && t(spec.sub)} />
  }
  return (
    <section aria-labelledby="s-hold" className="mt-8 border-t border-line pt-6">
      <h2 id="s-hold" className={sectionHeading}>{t('What Slandr holds')}</h2>
      <p className={`mt-1 ${sectionLead}`}>{s3 ? t('Each row says how old its oldest item is. Uploads are counted in the bucket.') : t('Each row says how old its oldest item is.')}</p>
      <div role="table" aria-label={t('What Slandr holds')} className="mt-3">
        <div role="row" className="hidden min-h-8 grid-cols-[minmax(0,1fr)_108px_112px_76px] items-center gap-3.5 pb-1.5 text-xs font-bold uppercase tracking-[.06em] text-muted md:grid">
          <span role="columnheader"><span className="sr-only">{t('What')}</span></span><span role="columnheader">{t('How many')}</span><span role="columnheader">{t('Oldest')}</span><span role="columnheader" className="text-right">{t('Size')}</span>
        </div>
        <HoldRow name={t('Message attachments')} sub={s3 ? t('In the bucket') : undefined} count={countOf('files', a.count)} old={oldest(a.oldest)} size={storageSize(a.bytes)} />
        {a.count > 0 && (
          <div className="pb-2.5 pl-3.5 md:pl-5">
            <div role="radiogroup" aria-label={t('Attachments by')} onKeyDown={radioKeys} className={segGroup}>
              <button type="button" role="radio" aria-checked={by === 'server'} onClick={() => setBy('server')} className={segOption(by === 'server')}>{t('By server')}</button>
              <button type="button" role="radio" aria-checked={by === 'year'} onClick={() => setBy('year')} className={segOption(by === 'year')}>{t('By year')}</button>
            </div>
          </div>
        )}
        {by === 'server'
          ? a.byServer.map((g) => <HoldRow key={g.id ?? 'dms'} inner name={g.id ? g.name : t('Direct messages and groups')} count={n(g.count)} old={oldest(g.oldest)} size={storageSize(g.bytes)} share={share(g.bytes)} />)
          : a.byYear.map((g) => <HoldRow key={g.year} inner name={String(g.year)} count={n(g.count)} old={oldest(g.oldest)} size={storageSize(g.bytes)} share={share(g.bytes)} />)}
        {view.rows.map(row)}
        {view.database && (
          <>
            <HoldRow name={t('The database')} sub="Postgres" old={oldest(view.database.messages.oldest)} size={storageSize(view.database.bytes)} />
            <HoldRow inner name={t('Messages')} count={n(view.database.messages.count)} old={oldest(view.database.messages.oldest)} size={storageSize(view.database.messages.bytes)} />
            <HoldRow inner name={t('The audit log')} count={countOf('entries', view.database.audit.count)} old={oldest(view.database.audit.oldest)} size={storageSize(view.database.audit.bytes)} />
            <HoldRow inner name={t('Everything else')} size={storageSize(view.database.other)} />
          </>
        )}
        {view.redis && <HoldRow name={REDIS} sub={view.redis.bytes !== view.redis.memory ? t('{{size}} of it in memory', { size: storageSize(view.redis.memory) }) : t('In memory')} size={storageSize(view.redis.bytes)} />}
        <h3 className="mb-1.5 mt-[22px] text-[15px] font-semibold">{t('Kept beside Slandr: named, not guessed')}</h3>
        {view.beside.backups
          // Counted by the backup service (0.9.18), which sees deploy/backups; the Creator's page keeps them
          ? <HoldRow name={t('Backups on this machine')} sub={t('Often the biggest thing on this disk · the newest {{count}} kept', { count: view.beside.backups.keep })}
            link={isCreator ? <Link to="/admin/backups" className="font-semibold text-accent">{t('Backups')}</Link> : undefined}
            count={t('{{count, number}} kept', { count: view.beside.backups.count })} old={oldest(view.beside.backups.oldest)} size={storageSize(view.beside.backups.bytes)} />
          : <HoldRow name={t('Backups on this machine')} sub={t('Kept by deploy/backup.sh, the newest {{count}}: often the biggest thing on this disk, and outside what Slandr can see', { count: view.beside.backupsKept })} size={t('Not seen')} />}
        {view.beside.logs
          ? <HoldRow name={t('Docker’s logs')} sub={t('At most {{size}} a service, then the oldest goes', { size: storageSize(view.beside.logs.maxBytes) })} count={t('{{count}} services', { count: view.beside.logs.services, defaultValue_one: '{{count}} service' })} size={`≤ ${storageSize(view.beside.logs.maxBytes * view.beside.logs.services)}`} />
          : <HoldRow name={t('Docker’s logs')} sub={t('Rotated by deploy/compose.yml where Slandr runs in Docker')} size={t('Not seen')} />}
      </div>
    </section>
  )
}

// ---------------------------------------------------------------- cleaning up

interface Asked { input: CleanupInput; preview: CleanupPreview }

function Cleaning({ view, job, report, measuring, onJob, onDone, onClaimed }: {
  view: StorageView; job: JobView | null; report: JobView | null; measuring: boolean; onJob: (j: JobView) => void; onDone: () => void; onClaimed: () => Promise<void>
}) {
  const { t } = useTranslation('admin')
  const [age, setAge] = useState(4)
  const [where, setWhere] = useState<'all' | 'chosen'>('all')
  const [chosen, setChosen] = useState<string[]>([])
  const [dmAge, setDmAge] = useState<CleanupAge>('2y')
  const [auditAge, setAuditAge] = useState<CleanupAge>('1y')
  const [asked, setAsked] = useState<Asked | null>(null)
  const [busy, setBusy] = useState<CleanupKind | null>(null)
  const [error, setError] = useState<{ what: CleanupKind; message: string } | null>(null)
  const running = job?.kind === 'cleanup' ? job : null
  const runningWhat = cleanupOf(running)?.what ?? null
  const reported = cleanupOf(report)?.what ?? null
  // The servers a run started here was for (another admin's run is said without them)
  const [startedFor, setStartedFor] = useState<{ id: string; servers: string[] } | null>(null)
  const servers = view.attachments.byServer.filter((g) => g.id !== null)
  const names = (ids: string[] | undefined) => (ids ?? []).map((id) => servers.find((s) => s.id === id)?.name ?? t('a server'))
  // A cleanup asked in this row's terms, now
  const inputOf = (what: CleanupKind): CleanupInput => what === 'attachments' ? { what, olderThan: CLEANUP_AGES[age]!.id, ...(where === 'chosen' && chosen.length && { serverIds: chosen }) }
    : what === 'dm-attachments' ? { what, olderThan: dmAge } : what === 'audit' ? { what, olderThan: auditAge } : { what }

  const preview = async (what: CleanupKind) => {
    setBusy(what)
    setError(null)
    onDone()
    try {
      const input = inputOf(what)
      setAsked({ input, preview: await api.post<CleanupPreview>('/api/instance/storage/cleanup/preview', input) })
    } catch (err) {
      setError({ what, message: err instanceof ApiError ? err.message : t('The preview didn’t come. Try again.') })
    } finally {
      setBusy(null)
    }
  }
  const run = async () => {
    if (!asked) return
    const what = asked.input.what
    setBusy(what)
    setError(null)
    try {
      const { job: j } = await api.post<{ job: JobView }>('/api/instance/storage/cleanup', { ...asked.input, expect: { count: asked.preview.count, bytes: asked.preview.bytes } })
      setAsked(null)
      setStartedFor({ id: j.id, servers: names(asked.input.serverIds) })
      onJob(j)
    } catch (err) {
      if (err instanceof ApiError && err.body.code === 'PREVIEW_CHANGED') setAsked({ input: asked.input, preview: err.body.preview as CleanupPreview })
      if (err instanceof ApiError && err.body.code === 'LANE_BUSY' && err.body.job) { setAsked(null); onJob(err.body.job as JobView) }
      setError({ what, message: err instanceof ApiError ? err.message : t('That didn’t start. Try again.') })
    } finally {
      setBusy(null)
    }
  }
  const stop = async () => {
    if (!running) return
    try {
      onJob((await api.post<{ job: JobView }>(`/api/instance/jobs/${running.id}/stop`)).job)
    } catch { /* it ended meanwhile: its last word comes over the socket */ }
  }

  // The answer, the run and the report, under the row that asked
  const under = (what: CleanupKind) => (
    <>
      {asked?.input.what === what && <Answer asked={asked} busy={busy === what} onCancel={() => setAsked(null)} onRun={() => void run()} />}
      {runningWhat === what && running && <Running job={running} servers={startedFor?.id === running.id ? startedFor.servers : []} onStop={() => void stop()} />}
      {reported === what && report && <Report job={report} what={what} onDone={onDone} />}
      {error?.what === what && <p role="alert" className="mt-2 text-sm text-danger">{error.message}</p>}
    </>
  )
  const idle = (what: CleanupKind) => asked?.input.what !== what && runningWhat !== what && reported !== what
  const others = !!running
  const rowClass = (what: CleanupKind) => `border-t border-line py-4 ${others && runningWhat !== what ? 'opacity-55' : ''}`
  // Files go only from this instance's own storage (0.9.18): in another's, a key may be that one's (the audit log carries on)
  const owner = view.bucketOwner
  const notOurs = !owner || owner.state === 'ours' ? null : ownerWords(owner)
  const previewButton = (what: CleanupKind, disabled = false) => idle(what) && (
    <button type="button" className={`${pill} flex-1 md:flex-none`} disabled={disabled || others || busy !== null || (!!notOurs && what !== 'audit')} onClick={() => void preview(what)}>{busy === what ? spinner(14) : null}{t('Preview')}</button>
  )
  const select = (value: CleanupAge, set: (v: CleanupAge) => void, ages: readonly CleanupAge[], label: string) => (
    <select aria-label={label} value={value} disabled={others} onChange={(e) => { set(e.target.value as CleanupAge); setAsked(null) }}
      className="h-11 shrink-0 rounded-12 border border-edge bg-surface pl-3.5 pr-8 text-sm font-medium text-ink md:h-10">
      {ages.map((id) => <option key={id} value={id}>{t('Older than {{age}}', { age: ageLabel(id) })}</option>)}
    </select>
  )
  const d = view.cleanup
  return (
    <section aria-labelledby="s-clean" className="mt-8 border-t border-line pt-6">
      <h2 id="s-clean" className={sectionHeading}>{t('Cleaning up')}</h2>
      <p className={`mt-1 ${sectionLead}`}>{t('Nothing goes without a preview first. What a legal hold or a retention guard keeps is counted and left alone. One run at a time; if you stop one, what’s done stays done. Every run is written in the audit log. Nothing here removes messages.')}</p>
      <p className={`mt-1.5 ${sectionLead}`}>{t('By itself, once a day: closed reports go a year after they were closed (open ones stay), held messages’ records a year after they were settled, audit log entries after two years, invites 90 days after they expired, problem reports after 30 days, and sign-ins once they run out. A legal hold keeps reports, records and entries it holds.')}</p>
      {notOurs && owner && <NotOurs owner={owner} words={notOurs} onClaimed={onClaimed} />}

      <div className={`mt-3 ${rowClass('attachments')}`}>
        <span id="clean-age" className="block text-[15px] font-semibold"><Trans t={t}>Attachments older than <span className="text-accent-ink">{{ age: ageLabel(CLEANUP_AGES[age]!.id) }}</span></Trans></span>
        <span className="block text-[13px] leading-snug text-muted">{t('Each message stays, with “File removed to make room” where the file was, and its name and size. Direct messages and groups are their own row, below.')}</span>
        <input type="range" min={0} max={CLEANUP_AGES.length - 1} step={1} value={age} disabled={others} aria-labelledby="clean-age" aria-valuetext={t('Older than {{age}}', { age: ageLabel(CLEANUP_AGES[age]!.id) })}
          onChange={(e) => { setAge(Number(e.target.value)); setAsked((a) => (a?.input.what === 'attachments' ? null : a)) }}
          className="mt-3.5 h-7 w-full accent-[rgb(var(--accent))] md:h-auto" />
        <div aria-hidden="true" className="mt-1 flex justify-between text-xs text-muted">
          {CLEANUP_AGES.map((a, i) => <span key={a.id} className={i % 3 === 0 || i === CLEANUP_AGES.length - 1 ? '' : 'hidden md:inline'}>{ageLabel(a.id)}</span>)}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <div role="radiogroup" aria-label={t('Where')} onKeyDown={radioKeys} className={segGroup}>
            <button type="button" role="radio" aria-checked={where === 'all'} disabled={others} onClick={() => { setWhere('all'); setAsked(null) }} className={segOption(where === 'all')}>{t('In every server')}</button>
            <button type="button" role="radio" aria-checked={where === 'chosen'} disabled={others || !servers.length} onClick={() => { setWhere('chosen'); setAsked(null) }} className={segOption(where === 'chosen')}>{t('Chosen servers…')}</button>
          </div>
          <span className="hidden flex-1 md:block" />
          <span className="flex w-full md:w-auto">{previewButton('attachments', where === 'chosen' && !chosen.length)}</span>
        </div>
        {where === 'chosen' && (
          <fieldset className="mt-3 flex flex-col gap-1">
            <legend className="sr-only">{t('Servers')}</legend>
            {servers.map((s) => (
              <label key={s.id} className="flex min-h-11 items-center gap-3 text-[15px]">
                <input type="checkbox" checked={chosen.includes(s.id!)} disabled={others} onChange={(e) => { setChosen(e.target.checked ? [...chosen, s.id!] : chosen.filter((x) => x !== s.id)); setAsked(null) }} className="h-5 w-5 accent-[rgb(var(--accent))]" />
                <span className="min-w-0 flex-1 truncate">{s.name}</span>
                <span className="text-[13px] tabular-nums text-muted">{storageSize(s.bytes)}</span>
              </label>
            ))}
          </fieldset>
        )}
        {under('attachments')}
      </div>

      <CleanRow className={rowClass('dm-attachments')} name={t('Attachments in direct messages and groups')} sub={t('Never part of “every server”. Encrypted ones too: the file goes, the message stays.')}
        controls={idle('dm-attachments') && <>{select(dmAge, setDmAge, CLEANUP_AGES.map((a) => a.id), t('Older than'))}{previewButton('dm-attachments')}</>}>
        {under('dm-attachments')}
      </CleanRow>
      <CleanRow className={rowClass('downloads')} name={t('Data downloads and archives waiting for an import')}
        sub={d.downloads.count ? t('Now: {{count, number}} items, {{size}}. Whoever asked for a download can ask again; an archive waiting for an import goes with its request.', { count: d.downloads.count, size: storageSize(d.downloads.bytes), defaultValue_one: 'Now: {{count, number}} item, {{size}}. Whoever asked for a download can ask again; an archive waiting for an import goes with its request.' }) : t('Nothing is waiting to be collected now.')}
        controls={previewButton('downloads')}>
        {under('downloads')}
      </CleanRow>
      <CleanRow className={rowClass('avatars')} name={t('Avatars of deactivated accounts')}
        sub={d.avatars.accounts ? t('{{count, number}} accounts. Their names stay on what they wrote.', { count: d.avatars.accounts, defaultValue_one: '{{count, number}} account. Their names stay on what they wrote.' }) : t('No deactivated account has an avatar.')}
        controls={previewButton('avatars')}>
        {under('avatars')}
      </CleanRow>
      <CleanRow className={rowClass('orphans')} name={t('Files nothing refers to')}
        sub={measuring ? t('Found by measuring: wait for it to finish.') : [
          ...(d.orphans ? [d.orphans.count ? t('{{count, number}} files, {{size}}.', { count: d.orphans.count, size: storageSize(d.orphans.bytes), defaultValue_one: '{{count, number}} file, {{size}}.' }) : t('None when last measured.')] : []),
          t('Only under Slandr’s own folders and older than a day; half-written files older than an hour.'),
        ].join(' ')}
        controls={previewButton('orphans', measuring)}>
        {under('orphans')}
      </CleanRow>
      <CleanRow className={rowClass('audit')} name={t('Audit log entries older than a year')}
        sub={[
          !view.canCleanAudit ? t('Only the Creator can clean the audit log, so nobody can wipe their own trail.')
            : d.audit ? t('The Creator only, a year old at least ({{count, number}} entries now). The cleanup’s own entries are never removed.', { count: d.audit.count, defaultValue_one: 'The Creator only, a year old at least ({{count, number}} entry now). The cleanup’s own entries are never removed.' })
              : t('The Creator only, a year old at least. The cleanup’s own entries are never removed.'),
          t('The instance’s own entries; each server’s log is its own. Every entry goes by itself after two years.'),
        ].join(' ')}
        controls={view.canCleanAudit && idle('audit') && <>{select(auditAge, setAuditAge, AUDIT_CLEANUP_AGES, t('Older than'))}{previewButton('audit')}</>}>
        {under('audit')}
      </CleanRow>
      {others && <p className="mt-1.5 text-[13px] text-muted">{t('The others wait: one run at a time.')}</p>}
    </section>
  )
}

/** Why cleaning up files is off: the storage isn't marked as this instance's (0.9.18, server lib/bucketOwner.ts) */
function ownerWords(owner: BucketOwnerView) {
  const t = i18n.getFixedT(null, 'admin')
  // (an address or an id not known reads "unknown"; a marker not known, "something else")
  if (owner.state === 'other' && owner.reason === 'address') return t('Cleaning up files is off: this storage is marked for this instance at another address ({{marker}}; this one is {{url}}), so it may be a copy’s, from a restore or a staging copy, and its files another instance’s too.', { marker: owner.markerUrl ?? t('unknown'), url: owner.url })
  if (owner.state === 'other') {
    return owner.markerUrl
      ? t('Cleaning up files is off: this storage belongs to another instance (its .slandr-instance names {{marker}} at {{markerUrl}}; this one is {{id}}), and its files may be that one’s.', { marker: owner.marker ?? t('something else'), markerUrl: owner.markerUrl, id: owner.instanceId ?? t('unknown') })
      : t('Cleaning up files is off: this storage belongs to another instance (its .slandr-instance names {{marker}}; this one is {{id}}), and its files may be that one’s.', { marker: owner.marker ?? t('something else'), id: owner.instanceId ?? t('unknown') })
  }
  if (owner.state === 'missing') {
    const c = owner.check
    const off = t('Cleaning up files is off: this storage has files but isn’t marked as this instance’s yet (.slandr-instance).')
    if (!(c?.decision === 'ask' && c.sampled)) return off
    // (two sentences side by side: why it's off, then what the database names)
    const found = c.named < c.sampled
      ? t('Of its {{count, number}} newest files, this instance’s database names {{named, number}}. A copy of this database would name them too, so only you can say whose it is.', { count: c.sampled, named: c.named, defaultValue_one: 'Of its {{count, number}} newest file, this instance’s database names {{named, number}}. A copy of this database would name them too, so only you can say whose it is.' })
      : t('Of its {{count, number}} newest files, this instance’s database names {{named, number}}: all of them. A copy of this database would name them too, so only you can say whose it is.', { count: c.sampled, named: c.named, defaultValue_one: 'Of its {{count, number}} newest file, this instance’s database names {{named, number}}: all of them. A copy of this database would name them too, so only you can say whose it is.' })
    return `${off} ${found}`
  }
  return t('Cleaning up files is off: whose storage this is can’t be read right now.')
}

/** The note over Cleaning up when the storage isn't this instance's, and the Creator's "This storage is this instance's" */
function NotOurs({ owner, words, onClaimed }: { owner: BucketOwnerView; words: string; onClaimed: () => Promise<void> }) {
  const { t } = useTranslation('admin')
  const isCreator = useAuthStore((st) => !!st.instance?.isCreator && !st.instance?.passwordFirst)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const claimable = isCreator && owner.state !== 'unreadable'
  const claim = async () => {
    setBusy(true)
    setError('')
    try {
      await withConfirm(CONFIRM_WHY.claimStorage, () => api.post('/api/instance/storage/claim'))
      setAsking(false)
      await onClaimed()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t('That didn’t save. Try again.'))
    } finally {
      setBusy(false)
    }
  }
  // Why it's off, then what can be done about it, then where to read more: sentences side by side
  const next = claimable ? t('If it is, say so below.') : !isCreator && owner.state !== 'unreadable' ? t('The Creator can say it’s this instance’s here.') : null
  return (
    <div role="note" className="mt-3 rounded-xl border border-warn/40 bg-warn/10 px-3.5 py-2.5 text-sm leading-normal text-ink">
      <p>{next ? `${words} ${next}` : words} <Trans t={t}>See <a href="https://docs.slandr.dev/admins/storage#whose-storage-it-is" target="_blank" rel="noreferrer" className="font-semibold text-accent">Whose storage it is</a>.</Trans></p>
      {claimable && (
        <div className="mt-2.5 flex">
          <button type="button" className={`${pill} w-full md:w-auto`} onClick={() => { setError(''); setAsking(true) }}>{t('This storage is this instance’s')}</button>
        </div>
      )}
      {asking && (
        <Modal title={t('Mark this storage as this instance’s?')} onClose={() => { if (!busy) setAsking(false) }}>
          <p className="text-sm leading-normal text-muted">
            {t('Say so only if no other instance uses this bucket or folder. Once it’s this instance’s, cleaning up treats every file this instance’s database doesn’t name as left behind, and another instance’s files would be among them.')}
          </p>
          <p className="mt-2 text-sm leading-normal text-muted">{t('Its .slandr-instance is written with this instance’s id and address ({{url}}), whatever it said before. It goes in the audit log.', { url: owner.url })}</p>
          {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
          <div className="mt-5 flex justify-end gap-2">
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => setAsking(false)}>{t('Cancel')}</button>
            <button type="button" className={primaryButton} disabled={busy} onClick={() => void claim()}>{busy ? spinner(14) : null}{t('Mark it as this instance’s')}</button>
          </div>
        </Modal>
      )}
    </div>
  )
}

function CleanRow({ className, name, sub, controls, children }: { className: string; name: string; sub: string; controls: ReactNode; children: ReactNode }) {
  return (
    <div className={className}>
      <div className="flex flex-col gap-3 md:flex-row md:items-center">
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">{name}</span>
          <span className="block text-[13px] leading-snug text-muted">{sub}</span>
        </span>
        {controls && <span className="flex shrink-0 items-center gap-3">{controls}</span>}
      </div>
      {children}
    </div>
  )
}

/** What a preview found, and the button that names the number. */
function Answer({ asked, busy, onCancel, onRun }: { asked: Asked; busy: boolean; onCancel: () => void; onRun: () => void }) {
  const { t } = useTranslation('admin')
  const p = asked.preview
  const noun = NOUN[asked.input.what]
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => { ref.current?.focus({ preventScroll: true }) }, [p])
  const none = p.count === 0
  return (
    <div ref={ref} tabIndex={-1} role="status" className="mt-3.5 flex flex-col gap-3 rounded-14 border border-line bg-panel px-4 py-3.5 outline-none md:flex-row md:items-center md:gap-4">
      <span className="min-w-0 flex-1">
        <span className="block font-display text-[24px] font-semibold leading-tight tracking-tight tabular-nums md:text-[26px]">
          {none ? t('Nothing to remove') : `${countOf(noun, p.count)} · ${storageSize(p.bytes)}`}
        </span>
        <span className="mt-1 block text-[13px] leading-snug text-muted">
          {p.held
            ? (p.heldIn.length
              ? t('{{count, number}} more are held back and stay in {{where}}.', { count: p.held, where: heldWords(p.heldIn), defaultValue_one: '{{count, number}} more is held back and stays in {{where}}.' })
              : t('{{count, number}} more are held back and stay.', { count: p.held, defaultValue_one: '{{count, number}} more is held back and stays.' }))
            : none ? t('Nothing here is that old yet.') : t('Nothing is held back.')}
        </span>
      </span>
      <span className="flex flex-col-reverse gap-2.5 md:flex-row">
        <button type="button" className={quietPill} onClick={onCancel}>{t('Cancel')}</button>
        <button type="button" className={dangerPill} disabled={none || busy} onClick={onRun}>{none ? t('Nothing to remove') : removeWords(noun, p.count, storageSize(p.bytes))}</button>
      </span>
    </div>
  )
}

/** A run as it goes: what it's removing, how far, Stop. */
function Running({ job, servers, onStop }: { job: JobView; servers: string[]; onStop: () => void }) {
  const { t } = useTranslation('admin')
  const { what, age } = cleanupOf(job)!
  const done = job.progress?.done ?? 0
  const total = Math.max(job.progress?.total ?? 0, done)
  const started = job.startedAt ? new Date(job.startedAt) : null
  const rate = started && done ? done / Math.max(1, Date.now() - started.getTime()) : 0
  const left = rate && total > done ? Math.ceil((total - done) / rate / 60_000) : null
  return (
    <div role="status" className="mt-3.5 rounded-14 border border-accent bg-accent-soft px-[18px] py-4">
      <div className="flex items-center gap-3">
        {spinner()}
        <span className="min-w-0 flex-1 text-[15px] font-semibold">{job.stopRequested ? t('Stopping…') : runWords(what, age, servers)}</span>
        <button type="button" className={pill} disabled={job.stopRequested} onClick={onStop}>{t('Stop')}</button>
      </div>
      <div className="mb-2 mt-2.5 h-2.5 overflow-hidden rounded-full" style={{ background: 'color-mix(in srgb, rgb(var(--accent)) 18%, rgb(var(--surface)))' }}>
        <span className="block h-full rounded-full bg-accent" style={{ width: `${total ? Math.round(done / total * 100) : 0}%` }} />
      </div>
      <span className="block text-[13px] tabular-nums text-muted">
        <b className="font-semibold text-ink-soft">{doneWords(NOUN[what], done, total)}</b>
        {[
          ...(FREES_FILES[what] ? [t('{{size}} freed so far', { size: storageSize(job.progress?.bytes ?? 0) })] : []),
          ...(job.requestedBy && started ? [t('started by {{name}} at {{time}}', { name: job.requestedBy.name, time: clockTime(started) })] : []),
          ...(left ? [t('about {{count, number}} minutes left', { count: left, defaultValue_one: 'about {{count, number}} minute left' })] : []),
        ].map((part) => ` · ${part}`).join('')}
      </span>
    </div>
  )
}

/** What a run did: what went, what was held, how long, who; and that backups keep files until they're replaced. */
function Report({ job, what, onDone }: { job: JobView; what: CleanupKind; onDone: () => void }) {
  const { t } = useTranslation('admin')
  const r = (job.result ?? {}) as { count?: number; bytes?: number; held?: number; heldIn?: CleanupPreview['heldIn']; seconds?: number; stopped?: boolean }
  const count = r.count ?? job.progress?.done ?? 0
  const failed = job.status === 'failed'
  const minutes = r.seconds !== undefined ? Math.max(1, Math.round(r.seconds / 60)) : null
  return (
    <div role="status" className={`mt-3.5 rounded-14 border px-[18px] py-4 ${failed ? 'border-danger-line bg-danger-soft' : 'border-line bg-surface'}`}>
      <div className="flex items-start gap-3">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={`mt-0.5 shrink-0 ${failed ? 'text-danger-ink' : 'text-ok'}`}><path d={failed ? 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 8v5M12 16.5h.01' : 'M5 12.5l4.5 4.5L19 7.5'} /></svg>
        <span className="min-w-0 flex-1">
          <span className="block text-[17px] font-semibold">
            {reportWords(what, job.status, count, r.bytes ?? 0)}
          </span>
          <span className="mt-1 block text-[13px] leading-snug text-muted">
            {/* (sentences side by side; the error is the server's own) */}
            {[
              ...(failed && job.error ? [job.error] : []),
              ...(job.status === 'stopped' ? [t('What went before the stop stays gone; the rest is still here.')] : []),
              ...(r.held ? [r.heldIn?.length
                ? t('{{count, number}} were held back and stayed in {{where}}.', { count: r.held, where: heldWords(r.heldIn), defaultValue_one: '{{count, number}} was held back and stayed in {{where}}.' })
                : t('{{count, number}} were held back and stayed.', { count: r.held, defaultValue_one: '{{count, number}} was held back and stayed.' })] : []),
              ...(minutes && !failed ? [t('Took {{count, number}} minutes.', { count: minutes, defaultValue_one: 'Took {{count, number}} minute.' })] : []),
              job.requestedBy ? t('Written in the audit log as {{name}}’s.', { name: job.requestedBy.name }) : t('Written in the audit log.'),
            ].join(' ')}
          </span>
          {FREES_FILES[what] && count > 0 && <span className="mt-2 block text-[13px] leading-snug text-muted">{t('Backups made before this still hold these files until each is replaced.')}</span>}
        </span>
        <button type="button" className={pill} onClick={onDone}>{t('Done')}</button>
      </div>
    </div>
  )
}
