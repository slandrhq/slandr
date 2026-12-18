import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { InstancePermissions, REDIS_FULL_PERCENT, REDIS_WARN_PERCENT, SocketEvents, hasInstanceAccess, type HostHealthView, type HostReportView, type HostService, type HostServiceState, type JobView } from '@slandr/shared'
import { AdminLayout } from '../../components/layout/AdminLayout'
import { sectionHeading, sectionLead } from '../../components/layout/SettingsPage'
import { SlandrHere } from '../../components/admin/SlandrHere'
import { VoiceCheck } from '../../components/admin/VoiceCheck'
import { RestartDialog, type RestartTarget, type Restarted } from '../../components/admin/RestartDialog'
import { Bone, BoneLines, Bones } from '../../components/ui/Bones'
import { api, ApiError, inBackground } from '../../lib/api'
import { storageSize } from '../../lib/bytes'
import { andList, clockTime, labelList, shortDate, shortDateTime } from '../../lib/clock'
import { decimals } from '../../components/admin/hostBits'
import { problemWords, serviceName, serviceTab, stateWords } from '../../lib/hostHealth'
import { known } from '../../lib/known'
import { healthQueueLine } from '../../lib/videoQueue'
import { useDesktop } from '../../lib/media'
import { getSocket } from '../../lib/socket'
import { useAuthStore } from '../../stores/authStore'
import { useHealthStore } from '../../stores/homeStore'

// Instance admin → Health (0.9.18, board 18.3): at the top, Slandr here (the version, and the check for a newer one;
// for the Creator and Manage access, as it was on About); below it, for the Creator alone, how the instance is. Every
// service as the server reaches it from inside (no helper needed, a one-click platform too), and, with the host
// helper, as Docker has it (deploy/slandr doctor's last run: every six hours, or Check now), each with Restart; the
// site's certificate; voice, from the server and from this browser; memory and disk; and the errors of the last day,
// which Recent errors (/admin/health/errors) shows, cleaned, with Copy for a bug report.

// Save a support report's button (0.10.0, K9): the page's first action, filled with the accent
const solid = 'inline-flex h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-pill border border-accent bg-accent px-4 text-sm font-semibold text-on-accent no-underline hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-75 md:h-9'
export const pill = 'inline-flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-pill border border-edge px-4 text-sm font-semibold text-ink no-underline hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45 md:h-9'
const rowClass = 'flex min-h-16 items-center gap-3 border-t border-line py-2 md:gap-4'
const DOCS = 'https://docs.slandr.dev/admins/host-helper'

// The video meter's state (0.10.0, K11): which LiveKit it found, in what it costs people
const meterWords = (t: ReturnType<typeof i18n.getFixedT>, m: HostService['meter']): string | null =>
  m === 'slandr' ? t('The video meter watches every call, at no cost to anyone’s upload')
    : m === 'stock' ? t('The video meter watches calls of two or more: this LiveKit isn’t Slandr’s, so each camera there also sends its sharpest layer')
      : m === 'unknown' ? t('The video meter is running, and learns which LiveKit this is at its first call')
        : m === 'quiet' ? t('The video meter hasn’t checked in for two minutes')
          : null

const ICONS: Record<HostService['id'], string> = {
  server: 'M4.5 4h15A1.5 1.5 0 0 1 21 5.5v3A1.5 1.5 0 0 1 19.5 10h-15A1.5 1.5 0 0 1 3 8.5v-3A1.5 1.5 0 0 1 4.5 4zM4.5 14h15a1.5 1.5 0 0 1 1.5 1.5v3a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5v-3A1.5 1.5 0 0 1 4.5 14zM7 7h.01M7 17h.01',
  web: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M3 12h18M12 3c2.5 2.7 3.5 5.7 3.5 9s-1 6.3-3.5 9c-2.5-2.7-3.5-5.7-3.5-9s1-6.3 3.5-9',
  postgres: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  redis: 'M13 3L5 14h6l-1 7 8-11h-6z',
  livekit: 'M11 5L6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 0 1 0 7M19 5a9 9 0 0 1 0 14',
  meter: 'M4 18a8 8 0 1 1 16 0M12 18l4-6M8 10l1 1M12 8v1.5M16 10l-1 1',
  caddy: 'M7 11h10a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2zM8 11V8a4 4 0 0 1 8 0v3',
  cloudflared: 'M7 18a4.5 4.5 0 0 1-.5-9A6 6 0 0 1 18 8.5a4 4 0 0 1-1 9.5z',
  backup: 'M3 4h18v4H3zM5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8M10 12h4',
}
const CHECK = 'M5 12.5l4.5 4.5L19 7.5'
const ALERT = 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 8v5M12 16.5h.01'
const WARN = 'M12 3l9.5 17h-19zM12 10v4M12 17.5h.01'
const LOCK = ICONS.caddy

type Tone = 'ok' | 'warn' | 'danger' | 'plain'
export const tile = (d: string, tone: Tone, big = false) => (
  <span aria-hidden="true" className={`flex shrink-0 items-center justify-center ${big ? 'h-9 w-9 rounded-12 md:h-11 md:w-11 md:rounded-14' : 'h-10 w-10 rounded-12'} ${tone === 'ok' ? 'bg-ok/15 text-ok' : tone === 'warn' ? 'bg-warn/15 text-warn' : tone === 'danger' ? 'bg-danger-soft text-danger-ink' : 'bg-selected text-ink-soft'}`}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
  </span>
)
const spinner = (size = 14, onAccent = false) => <span aria-hidden="true" className={`inline-block shrink-0 animate-spin rounded-full border-2 ${onAccent ? 'border-on-accent/30 border-t-on-accent' : 'border-accent/30 border-t-accent'}`} style={{ width: size, height: size }} />

/** "4 minutes ago", "2 hours ago", "Oct 16, 9:15 PM" */
export function ago(iso: string | null) {
  if (!iso) return ''
  const t = i18n.getFixedT(null, 'admin')
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return t('just now')
  if (s < 3600) return t('{{count}} minutes ago', { count: Math.round(s / 60), defaultValue_one: '{{count}} minute ago' })
  if (s < 86_400) return t('{{count}} hours ago', { count: Math.round(s / 3600), defaultValue_one: '{{count}} hour ago' })
  return shortDateTime(iso)
}
// (under a minute reads "up 1 minute": the least it says)
const upFor = (seconds: number) => {
  const t = i18n.getFixedT(null, 'admin')
  const d = Math.floor(seconds / 86_400), h = Math.floor(seconds / 3600), m = Math.floor(seconds / 60)
  return d ? t('up {{count}} days', { count: d, defaultValue_one: 'up {{count}} day' }) : h ? t('up {{count}} hours', { count: h, defaultValue_one: 'up {{count}} hour' }) : t('up {{count}} minutes', { count: Math.max(1, m), defaultValue_one: 'up {{count}} minute' })
}

export function StateWord({ state }: { state: HostServiceState }) {
  // (drawn again on a language change: stateWords' words are i18next's)
  useTranslation('admin')
  const [word, tone] = stateWords(state)
  return (
    <span className={`inline-flex items-center gap-[7px] whitespace-nowrap text-[13px] font-semibold ${tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : tone === 'plain' ? 'text-ink-soft' : 'text-danger-ink'}`}>
      <span aria-hidden="true" className="h-2 w-2 rounded-full bg-current" />{word}
    </span>
  )
}

/** A service's line under its name: what it does and how it is, in its own terms (its parts side by side, with · between). */
function serviceLine(s: HostService, view: HostHealthView) {
  const t = i18n.getFixedT(null, 'admin')
  const at = s.docker ? clockTime(s.docker.at) : null
  const restarted = s.ms !== null
  if (s.state === 'oom') {
    return at
      ? (restarted ? t('Stopped by {{time}} for using more than its memory limit, and started again by Docker', { time: at }) : t('Stopped by {{time}} for using more than its memory limit', { time: at }))
      : (restarted ? t('Stopped for using more than its memory limit, and started again by Docker') : t('Stopped for using more than its memory limit'))
  }
  // (Docker's own words, as it says them)
  if (s.state === 'stopped') return s.docker ? t('Docker: {{text}}', { text: s.docker.text }) : t('Stopped')
  if (s.state === 'unhealthy') return t('Running, but failing its own health check · see Recent errors')
  if (s.state === 'no-answer') return s.id === 'backup' ? t('It hasn’t reported in the last few minutes: nothing backs up until it’s back') : t('No answer from the server just now')
  if (s.state === 'slow' && s.ms !== null) return t('Took {{seconds}} s to answer the server', { seconds: decimals(s.ms / 1000, 1) })
  switch (s.id) {
    case 'server': return [t('The app’s API and everyone’s live connection'), upFor(s.upSeconds ?? 0)].join(' · ')
    case 'web': return t('Serves the app, and the page shown while Slandr restarts')
    case 'postgres': return [t('Everything that was ever said here'), ...(s.bytes ? [storageSize(s.bytes)] : [])].join(' · ')
    case 'redis': return [t('Who’s online, rate limits, the restart signal'), ...(s.bytes
      // (of its maxmemory, where it has one: 0.10.0, F7)
      ? [s.maxBytes ? t('{{size}} of {{most}} in memory ({{percent}}%)', { size: storageSize(s.bytes), most: storageSize(s.maxBytes), percent: Math.floor(s.bytes / s.maxBytes * 100) }) : t('{{size}} in memory', { size: storageSize(s.bytes) })]
      : [])].join(' · ')
    case 'livekit': {
      const calls = s.calls !== null && s.calls !== undefined
        ? (s.calls ? labelList([t('{{count, number}} calls', { count: s.calls, defaultValue_one: '{{count, number}} call' }), t('{{count, number}} people', { count: s.people ?? 0, defaultValue_one: '{{count, number}} person' })]) : t('No calls now'))
        : t('Calls and stages')
      // The video meter (0.10.0, K11): on its own row where it runs as a container here; else said here. Off (as it is
      // unless turned on, since k11f) is said plainly, with how to turn it on: information, never a problem
      const elsewhere = view.voice?.where === 'elsewhere'
      const meter = view.services.some((x) => x.id === 'meter') ? null
        : s.meter === 'off' ? (elsewhere ? t('The video meter is off with a LiveKit elsewhere: deploy/voice.sh meter on turns it on, at a cost there')
          : view.helper === 'platform' ? t('The video meter is off: VIDEO_METER=on in this app’s settings turns it on, at a cost in CPU in every call')
            : t('The video meter is off: deploy/voice.sh meter on turns it on, at a cost in CPU in every call'))
          : meterWords(t, s.meter)
      const said = elsewhere ? [t('Elsewhere, at {{address}}', { address: view.voice!.address }), calls] : [calls]
      return [...said, ...(meter ? [meter] : [])].join(' · ')
    }
    case 'meter': return meterWords(t, s.meter) ?? t('Checks what each call’s video and sound really send')
    case 'caddy': return t('The certificate and the public address')
    case 'cloudflared': return s.connections
      ? t('Cloudflare’s tunnel to this machine: ready, {{count, number}} connections', { count: s.connections, defaultValue_one: 'Cloudflare’s tunnel to this machine: ready, {{count, number}} connection' })
      : t('Cloudflare’s tunnel to this machine')
    case 'backup': {
      const parts = [t('The backup service')]
      if (s.lastAt) parts.push(t('the last one {{when}}', { when: ago(s.lastAt) }))
      if (s.nextAt) parts.push(t('the next at {{time}}', { time: clockTime(s.nextAt) }))
      return parts.join(' · ')
    }
  }
}

function Card({ tone, icon, title, children }: { tone: Tone; icon: string; title: string; children: ReactNode }) {
  return (
    <div className={`rounded-2xl border bg-surface px-4 py-3.5 md:px-5 md:py-[18px] ${tone === 'danger' ? 'border-danger-line' : 'border-line'}`}>
      <div className="flex items-start gap-3.5 md:items-center md:gap-4">
        {tile(icon, tone, true)}
        <span className="min-w-0 flex-1">
          <span className="block font-display text-[20px] font-semibold leading-tight tracking-tight md:text-[24px]">{title}</span>
          <span className="mt-0.5 block text-[13px] leading-snug text-muted [overflow-wrap:anywhere]">{children}</span>
        </span>
      </div>
    </div>
  )
}

const toClipboard = (text: string) => navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('no clipboard'))

/** The one install line, with Copy: the helper isn't on this machine (or was taken away). */
function InstallHelper() {
  const { t } = useTranslation('admin')
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null)
  const line = 'deploy/slandr helper install'
  return (
    <section aria-labelledby="h-install" className="mt-4 rounded-2xl border border-line bg-surface px-4 py-4 md:px-5">
      <h2 id="h-install" className="text-[15px] font-semibold">{t('Install the helper on the machine')}</h2>
      <p className="mt-1 text-[13px] leading-snug text-muted">{t('To restart services, read their logs and update Slandr from here, the machine needs Slandr’s helper: two small systemd units that answer a short list of requests and nothing else. Once, in the Slandr folder, as yourself (it asks for your password for sudo):')}</p>
      <div className="mt-3 flex flex-col gap-2 rounded-12 border border-line bg-panel p-2 md:flex-row md:items-center">
        <code className="flex-1 overflow-x-auto px-2 py-1.5 font-mono text-[13px]">{line}</code>
        <button type="button" className={pill} onClick={() => toClipboard(line).then(() => setCopied('yes'), () => setCopied('no'))}>{copied === 'yes' ? t('Copied') : t('Copy')}</button>
      </div>
      {copied === 'no' && <p role="alert" className="mt-2 text-[13px] text-danger">{t('This browser didn’t allow copying. Select the line and copy it.')}</p>}
      <p className="mt-3 text-[13px] text-muted"><Trans t={t}>Take it away any time with <code className="font-mono">deploy/slandr helper uninstall</code>. <a href={DOCS} target="_blank" rel="noreferrer" className="font-semibold text-accent">What it can and can’t do</a></Trans></p>
    </section>
  )
}

function Meter({ label, used, total, warn }: { label: string; used: number; total: number; warn?: boolean }) {
  const pct = total ? Math.min(100, Math.round(used / total * 100)) : 0
  return (
    <span role="img" aria-label={label} className="mt-2 block h-1.5 w-full overflow-hidden rounded-full bg-track">
      <span className={`block h-full rounded-full ${warn ? 'bg-warn' : 'bg-accent'}`} style={{ width: `${pct}%` }} />
    </span>
  )
}

// A host job the page waits for: its check, a restart, or another (a log being read, a ping) that holds the lane
type Pending = { id: string; kind: 'doctor' | 'restart' | 'report' | 'other'; service?: RestartTarget }
// The support report being made in this tab, remembered while Health is left (0.10.0 K9, fix round 1); a finished one
// is offered for this long
const REPORT_JOB_KEY = 'slandr:support-report-job'
const REPORT_KEPT_MS = 30 * 60_000
export function remember(id: string | null) {
  try { if (id) sessionStorage.setItem(REPORT_JOB_KEY, id); else sessionStorage.removeItem(REPORT_JOB_KEY) } catch { /* private mode: only this visit's */ }
}
function remembered() {
  try { return sessionStorage.getItem(REPORT_JOB_KEY) } catch { return null }
}
// The server restarting itself: past this, the page stops waiting and says where to look
const SERVER_BACK_MS = 2 * 60_000

export default function AdminHealth() {
  const { t } = useTranslation('admin')
  const access = useAuthStore((s) => s.instance)
  const isCreator = !!access?.isCreator && !access.passwordFirst
  const desktop = useDesktop()
  const [view, setView] = useState<HostHealthView | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [restartFor, setRestartFor] = useState<RestartTarget | null>(null)
  const [serverBack, setServerBack] = useState<number | null>(null)
  // A support report (0.10.0, K9): being made, or refused (why), with the server's part alone still to be saved
  const navigate = useNavigate()
  const [reporting, setReporting] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const [ready, setReady] = useState<string | null>(null)
  // A report being made survives leaving Health (fix round 1): its job is remembered in this tab, and on coming back
  // it's followed again, or, done, offered without asking the machine again
  useEffect(() => {
    if (!isCreator) return
    const id = remembered()
    if (!id) return
    api.get<{ job: JobView }>(`/api/instance/jobs/${encodeURIComponent(id)}`).then(({ job }) => {
      if (job.kind !== 'report') { remember(null); return }
      if (job.status === 'queued' || job.status === 'running') setPending((p) => p ?? { id: job.id, kind: 'report' })
      else if (job.status === 'done' && job.finishedAt && Date.now() - new Date(job.finishedAt).getTime() < REPORT_KEPT_MS) setReady(job.id)
      else { remember(null); if (job.status === 'failed') setRefused(job.error ?? i18n.t('The machine’s part wasn’t made. On the machine: deploy/slandr helper status')) }
    }).catch(() => remember(null))
  }, [isCreator])

  const load = useCallback(async (fresh = false) => {
    try {
      const v = await api.get<HostHealthView>(`/api/instance/host/health${fresh ? '?fresh=1' : ''}`)
      setView(v)
      setError('')
      return v
    } catch (err) {
      setError(err instanceof ApiError ? err.message : i18n.t('Health couldn’t be read. Try again.'))
      return null
    }
  }, [])
  useEffect(() => { if (isCreator) void load() }, [isCreator, load])
  // A host job someone else started (a check, a restart) is followed too, so the buttons wait for it
  useEffect(() => { if (view?.job && !pending) setPending({ id: view.job.id, kind: view.job.kind === 'restart' ? 'restart' : view.job.kind === 'doctor' ? 'doctor' : view.job.kind === 'report' ? 'report' : 'other' }) }, [view?.job, pending])

  // A host job as it goes: job:updated to the Creator's room, and asked for every few seconds besides
  const current = useRef<Pending | null>(null)
  useEffect(() => { current.current = pending }, [pending])
  const take = useCallback((j: JobView) => {
    const p = current.current
    if (j.lane !== 'host' || !p || j.id !== p.id || j.status === 'queued' || j.status === 'running') return
    current.current = null
    setPending(null)
    // A report: its page once the machine's part is in, the refusal here otherwise
    if (p.kind === 'report') {
      setReporting(false)
      if (j.status === 'done') navigate(`/admin/health/report?job=${encodeURIComponent(j.id)}`)
      else { remember(null); setRefused(j.error ?? i18n.t('The machine’s part wasn’t made. On the machine: deploy/slandr helper status')) }
      return
    }
    // An update or a release check says how it went in Slandr here, above
    if (j.kind === 'update' || j.kind === 'check-release' || j.kind === 'set-domain') { void load(true); return }
    if (j.status === 'failed' || j.status === 'stopped') setNotice({ tone: 'danger', text: j.error ?? i18n.t('It didn’t finish on the machine. On the machine: deploy/slandr helper status') })
    else if (p.kind === 'restart') setNotice({ tone: 'ok', text: p.service === 'all' ? i18n.t('Every service was restarted.') : p.service ? i18n.t('{{service}} was restarted.', { service: serviceName(p.service) }) : i18n.t('Restarted.') })
    void load(true)
    inBackground(useHealthStore.getState().load())
  }, [load, navigate])
  useEffect(() => {
    const socket = getSocket()
    const on = ({ job }: { job: JobView }) => take(job)
    socket.on(SocketEvents.JOB_UPDATED, on)
    return () => { socket.off(SocketEvents.JOB_UPDATED, on) }
  }, [take])
  const pendingId = pending?.id
  useEffect(() => {
    if (!pendingId) return
    const timer = setInterval(() => inBackground(api.get<{ job: JobView }>(`/api/instance/jobs/${pendingId}`).then(({ job }) => take(job))), 2500)
    return () => clearInterval(timer)
  }, [pendingId, take])

  // The server restarting itself: asked for every two seconds until a server that started since answers
  useEffect(() => {
    if (serverBack === null) return
    const timer = setInterval(() => {
      if (Date.now() - serverBack > SERVER_BACK_MS) {
        setServerBack(null)
        setNotice({ tone: 'danger', text: i18n.t('Slandr’s server hasn’t come back in 2 minutes. On the machine: deploy/slandr status, and deploy/slandr logs server says why.') })
        return
      }
      inBackground(api.get<HostHealthView>('/api/instance/host/health?fresh=1').then((v) => {
        const up = v.services.find((s) => s.id === 'server')?.upSeconds ?? Infinity
        if (up * 1000 < Date.now() - serverBack + 1000) {
          setServerBack(null)
          setView(v)
          setNotice({ tone: 'ok', text: i18n.t('Slandr’s server is back.') })
        }
      }).catch(() => undefined))
    }, 2000)
    return () => clearInterval(timer)
  }, [serverBack])

  const [checking, setChecking] = useState(false)
  const checkNow = async () => {
    setNotice(null)
    setChecking(true)
    try {
      if (view?.helper === 'installed') {
        const { job } = await api.post<{ job: JobView }>('/api/instance/host/doctor')
        if (job.status === 'failed') setNotice({ tone: 'danger', text: job.error ?? t('The checks didn’t start.') })
        else setPending({ id: job.id, kind: 'doctor' })
      }
      await load(true)
    } catch (err) {
      if (err instanceof ApiError && err.body.job) setPending({ id: (err.body.job as JobView).id, kind: 'doctor' })
      else setNotice({ tone: 'danger', text: err instanceof ApiError ? err.message : t('That didn’t start. Try again.') })
    } finally {
      setChecking(false)
    }
  }

  // Save a support report: with the machine's part when the helper makes one (a job, followed as a check is), or the
  // server's alone at once (no helper, a platform, an older helper, or `machine: false` after a refusal)
  const saveReport = async (machine = true) => {
    setNotice(null)
    setRefused(null)
    setReporting(true)
    try {
      const r = await api.post<{ job?: JobView; report?: HostReportView }>('/api/instance/host/report', { machine })
      if (r.report) { navigate('/admin/health/report', { state: { report: r.report } }); return }
      if (r.job?.status === 'failed') { setRefused(r.job.error ?? t('The machine’s part wasn’t made.')); setReporting(false); return }
      if (r.job) { remember(r.job.id); setPending({ id: r.job.id, kind: 'report' }) }
    } catch (err) {
      setReporting(false)
      // The host lane busy with an update: its part waits for that (board K9.0's refused state)
      const busyWith = err instanceof ApiError ? (err.body.job as JobView | undefined)?.kind : undefined
      setRefused(busyWith === 'update'
        ? t('The machine is busy updating Slandr, and its part of the report waits for that. Try again when the update is done; Health says when.')
        : err instanceof ApiError ? err.message : t('That didn’t start. Try again.'))
    }
  }

  const restarted = (r: Restarted) => {
    setRestartFor(null)
    setNotice(null)
    if (r.kind === 'server') {
      setServerBack(Date.now())
      return
    }
    if (r.job.status === 'failed') setNotice({ tone: 'danger', text: r.job.error ?? t('The restart didn’t start.') })
    else setPending({ id: r.job.id, kind: 'restart', service: r.service })
  }

  // Who this is isn't known yet: nothing drawn that might be the wrong page
  if (!access) return <AdminLayout title={t('Health')} subtitle=""><Bones label={t('Loading')}><BoneLines lines={6} /></Bones></AdminLayout>
  // Manage access without being the Creator: Slandr here alone, as About had it; anyone else goes back to Instance admin
  if (!isCreator) {
    if (!hasInstanceAccess(access, InstancePermissions.MANAGE_ACCESS)) return <Navigate to="/admin" replace />
    return (
      <AdminLayout title={t('Health')} subtitle={t('The version this instance runs. The rest of Health is the Creator’s: it restarts the machine’s services.')}>
        <SlandrHere first />
      </AdminLayout>
    )
  }

  const installed = view?.helper === 'installed'
  const busy = !!pending || serverBack !== null
  const subtitle = !view ? t('How the instance is, from inside the server and from the machine.')
    : installed ? (view.doctorAt
      ? <Trans t={t}>What <code className="font-mono text-[0.95em]">deploy/slandr doctor</code> checks, from here. Checked {{ when: ago(view.doctorAt) }}, and every 6 hours.</Trans>
      : <Trans t={t}>What <code className="font-mono text-[0.95em]">deploy/slandr doctor</code> checks, from here. Not checked on the machine yet.</Trans>)
      : t('Seen from inside the server, {{when}}.', { when: ago(view.checkedAt) })
  // (pressed while another host job holds the machine, the server answers LANE_BUSY: the refused state, with the
  // server's part still to be saved)
  const making = reporting || pending?.kind === 'report'
  const action = (
    <div className="flex w-full flex-col gap-2 md:w-auto md:items-end">
      <div className="flex flex-col gap-2.5 md:flex-row">
        <button type="button" className={`${pill} w-full md:w-auto`} disabled={!view || checking || busy} onClick={() => void checkNow()}>
          {checking || pending?.kind === 'doctor' ? <>{spinner()}{t('Checking…')}</> : t('Check now')}
        </button>
        <button type="button" className={`${solid} w-full md:w-auto`} disabled={!view || making} onClick={() => void saveReport()}>
          {making ? <>{spinner(14, true)}{t('Making the report…')}</> : t('Save a support report')}
        </button>
      </div>
      <span className="text-[13px] text-muted">{making ? t('The machine is gathering its part. This takes a few seconds.') : t('Nothing is sent anywhere: you see the file first, then save it.')}</span>
    </div>
  )
  return (
    <AdminLayout title={t('Health')} subtitle={subtitle} action={action}>
        {ready && !refused && (
          <p role="status" className="mb-6 rounded-12 bg-ok/10 px-4 py-3 text-sm">
            {t('Your support report is ready.')} <button type="button" className="font-semibold text-accent hover:underline" onClick={() => navigate(`/admin/health/report?job=${encodeURIComponent(ready)}`)}>{t('Open the report')}</button>
          </p>
        )}
        {refused && (
          <div role="status" className="mb-6 flex gap-3.5 rounded-12 border border-warn/40 bg-warn/10 px-4 py-4 text-sm md:px-[18px]">
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-px shrink-0 text-warn"><path d="M12 9v4M12 17h.01" /><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></svg>
            <div className="flex flex-col gap-1">
              <strong className="font-semibold">{t('The report wasn’t made')}</strong>
              <span className="text-ink-soft">{refused}</span>
              <span className="text-ink-soft">{t('Or save the server’s part alone now, without the machine’s:')} <button type="button" className="font-semibold text-accent hover:underline" onClick={() => void saveReport(false)}>{t('Save what the server has')}</button></span>
            </div>
          </div>
        )}
      <SlandrHere first />
      <div className="mt-8 border-t border-line pt-6">
        {error && <p role="alert" className="mb-3 text-sm text-danger">{error}</p>}
        {notice && <p role={notice.tone === 'danger' ? 'alert' : 'status'} className={`mb-3 rounded-12 px-4 py-3 text-sm ${notice.tone === 'danger' ? 'bg-danger-soft text-danger-ink' : 'bg-ok/10'}`}>{notice.text}</p>}
        {serverBack !== null && <p role="status" className="mb-3 flex items-center gap-2 rounded-12 bg-selected px-4 py-3 text-sm">{spinner()}{t('Slandr’s server is restarting. Everyone reconnects by themselves in a few seconds.')}</p>}
        {view ? <Body view={view} desktop={desktop} pending={pending} busy={busy} onRestart={setRestartFor} /> : !error && (
          <Bones label={t('Looking at the instance')}><Bone className="h-24 w-full rounded-2xl" /><BoneLines lines={8} className="mt-10" /></Bones>
        )}
      </div>
      {restartFor && <RestartDialog service={restartFor} view={view} onClose={() => setRestartFor(null)} onRestarted={restarted} />}
    </AdminLayout>
  )
}

/** A problem's page in the docs, after its line */
function DocsLink({ link }: { link: { label: string; url: string } }) {
  return <a href={link.url} target="_blank" rel="noreferrer" className="font-semibold text-accent">{link.label}</a>
}

function Summary({ view }: { view: HostHealthView }) {
  const { t } = useTranslation('admin')
  const first = view.problems[0]
  if (first) {
    const w = problemWords(first)
    const more = view.problems.length - 1
    // (two sentences side by side: the problem's line, then how many more)
    const line = more ? `${w.line} ${t('And {{count}} more things below.', { count: more, defaultValue_one: 'And one more thing below.' })}` : w.line
    // (a problem's page in the docs after its line: the server's memory, 0.10.2)
    return <Card tone={w.tone} icon={w.tone === 'danger' ? ALERT : WARN} title={w.title}>{line}{w.link && <> <DocsLink link={w.link} /></>}</Card>
  }
  if (view.helper === 'installed') {
    const parts = [t('{{count, number}} services', { count: view.services.length, defaultValue_one: '{{count, number}} service' })]
    if (view.certificate) parts.push(t('the certificate'))
    if (view.voice) parts.push(t('voice from the server'))
    return <Card tone="ok" icon={CHECK} title={t('Everything is running')}>{t('{{what}}. Checked {{when}}.', { what: andList(parts), when: ago(view.doctorAt ?? view.checkedAt) })}</Card>
  }
  return (
    <Card tone="ok" icon={CHECK} title={t('Everything the server can reach is answering')}>
      {view.helper === 'platform' ? t('Seen from inside the server. Your platform runs the containers.') : t('Seen from inside the server. Whether each container is running needs the helper.')}
    </Card>
  )
}

/**
 * Running now (0.9.21, board 21.3-7): an account's posts being deleted with it (the erasure lane), for whoever holds
 * Manage users: how far, never whose, and how many more wait their turn. Read from the health rows, again while it runs.
 */
function RunningNow() {
  const { t } = useTranslation('admin')
  const mayRead = useAuthStore((s) => hasInstanceAccess(s.instance, InstancePermissions.MANAGE_USERS))
  const row = useHealthStore((s) => s.rows?.find((r) => r.kind === 'erasure'))
  const running = row?.kind === 'erasure' ? row : null
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => inBackground(useHealthStore.getState().load()), 5000)
    return () => clearInterval(timer)
  }, [running])
  if (!mayRead || !running) return null
  const percent = running.total ? Math.min(100, Math.round((running.done / running.total) * 100)) : 0
  return (
    <section aria-labelledby="h-running" className="mt-8 border-t border-line pt-6">
      <h2 id="h-running" className={sectionHeading}>{t('Running now')}</h2>
      <div className="mt-3 max-w-[760px] rounded-2xl border border-line bg-surface px-4 py-4 md:px-5">
        <div className="text-[15px] font-semibold">{t('An account’s posts are being deleted')}</div>
        <div className="text-[13px] text-muted">{[
          running.startedAt ? t('Asked for by the account itself, as it was deleted · started {{time}}', { time: clockTime(running.startedAt) }) : t('Asked for by the account itself, as it was deleted'),
          running.total ? t('{{done}} of {{total}} so far', { done: running.done, total: running.total }) : t('Starting'),
          running.waiting ? t('{{count}} more waiting', { count: running.waiting }) : '',
        ].filter(Boolean).join(' · ')}</div>
        <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label={t('An account’s posts are being deleted')} className="mt-2 h-2 overflow-hidden rounded-pill bg-hover">
          <div className="h-full rounded-pill bg-accent" style={{ width: `${percent}%` }} />
        </div>
        <p className="mt-3 text-[13px] leading-snug text-muted">{t('Whose isn’t shown here, nor in the audit log until it’s done; each server’s audit log has its removal as the account’s own. One runs at a time; the next waits its turn.')}</p>
      </div>
    </section>
  )
}

function Body({ view, desktop, pending, busy, onRestart }: { view: HostHealthView; desktop: boolean; pending: Pending | null; busy: boolean; onRestart: (s: RestartTarget) => void }) {
  const installed = view.helper === 'installed'
  const canStorage = useAuthStore((s) => hasInstanceAccess(s.instance, InstancePermissions.MANAGE_STORAGE))
  const others = view.errors.services.filter((s) => s.count > 0)
  const errorTotal = view.errors.server + others.reduce((n, s) => n + s.count, 0)
  const { t } = useTranslation('admin')
  const m = view.memory
  // The memory problems worded on their own row (0.10.2): the summary words only the first problem, so a memory
  // warning behind a stopped service was said nowhere. Redis's has its row's own words below
  const memoryProblems = view.problems.filter((p) => p.kind === 'memory' && p.of !== 'redis').map(problemWords)
  // Redis against its maxmemory (0.10.0, F7): a meter beside the disk's, warning from REDIS_WARN_PERCENT
  const rd = view.services.find((s) => s.id === 'redis')
  const redisPercent = rd?.bytes && rd.maxBytes ? Math.floor(rd.bytes / rd.maxBytes * 100) : null
  // The last day's errors: each service's tab and its count, Slandr's server last
  const errorList = labelList([...others.map((s) => `${serviceTab(s.service)} ${s.count}`), ...(view.errors.server ? [`${serviceTab('server')} ${view.errors.server}`] : [])])
  return (
    <>
      <Summary view={view} />
      {view.helper === 'not-installed' && <InstallHelper />}
      {view.helper === 'off' && (
        <p className="mt-4 rounded-2xl border border-line bg-surface px-4 py-4 text-[13px] leading-snug text-muted md:px-5">
          <Trans t={t}><strong className="text-ink">The helper is turned off here</strong> (HOST_HELPER=off in deploy/.env, which an uninstall writes). Restarting services other than the server, their logs and the machine’s checks stay on the command line; <code className="font-mono">deploy/slandr helper install</code> turns it on again.</Trans>
        </p>
      )}
      {view.helper === 'platform' && (
        <p className="mt-4 rounded-2xl border border-line bg-surface px-4 py-4 text-[13px] leading-snug text-muted md:px-5">
          <Trans t={t}><strong className="text-ink">A platform runs this instance.</strong> Your platform updates and restarts Slandr: do both from its dashboard. Backups, and everything the server can see from inside, work here as anywhere.</Trans>
        </p>
      )}

      <RunningNow />

      <section aria-labelledby="h-services" className="mt-8 border-t border-line pt-6">
        <h2 id="h-services" className={sectionHeading}>{t('Services')}</h2>
        <p className={`mt-1 ${sectionLead}`}>
          {installed ? t('Each container, as Docker reports it. Restarting one says first what it interrupts.')
            : view.helper === 'platform' ? t('What the server can reach from inside. Your platform runs the containers and restarts them.')
              : t('What the server can reach from inside. Whether each container is running, its logs and restarting it need the helper; the server can restart itself.')}
        </p>
        <ul className="mt-3">
          {view.services.map((s) => {
            const restarting = pending?.kind === 'restart' && pending.service === s.id
            return (
              <li key={s.id} className={rowClass}>
                {desktop && tile(known(ICONS, s.id, ICONS.server), stateWords(s.state)[1] === 'ok' ? 'plain' : stateWords(s.state)[1])}
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-semibold">{serviceName(s.id)}</span>
                  {desktop ? <span className="block text-[13px] leading-snug text-muted">{serviceLine(s, view)}</span> : <span className="mt-0.5 block"><StateWord state={s.state} /></span>}
                </span>
                {desktop && <StateWord state={s.state} />}
                {s.restart && (
                  <button type="button" className={pill} disabled={busy} onClick={() => onRestart(s.id)} aria-label={s.state === 'stopped' ? t('Start {{service}}', { service: serviceName(s.id) }) : t('Restart {{service}}', { service: serviceName(s.id) })}>
                    {restarting ? <>{spinner()}{t('Restarting…')}</> : s.state === 'stopped' ? t('Start') : t('Restart')}
                  </button>
                )}
              </li>
            )
          })}
          {installed && (
            <li className={rowClass}>
              {desktop && tile('M21 12a9 9 0 1 1-3-6.7M21 4v5h-5', 'plain')}
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold">{t('All of Slandr')}</span>
                <span className="block text-[13px] leading-snug text-muted">{t('Every service in turn: everyone is disconnected for about a minute')}</span>
              </span>
              <button type="button" className={pill} disabled={busy} onClick={() => onRestart('all')}>
                {pending?.kind === 'restart' && pending.service === 'all' ? <>{spinner()}{t('Restarting…')}</> : t('Restart all')}
              </button>
            </li>
          )}
        </ul>
      </section>

      {view.certificate && (
        <section aria-labelledby="h-site" className="mt-8 border-t border-line pt-6">
          <h2 id="h-site" className={sectionHeading}>{t('The site’s address')}</h2>
          <Certificate c={view.certificate} desktop={desktop} />
        </section>
      )}

      {view.voice && (
        <section aria-labelledby="h-voice" className="mt-8 border-t border-line pt-6">
          <h2 id="h-voice" className={sectionHeading}>{t('Voice and video')}</h2>
          <div className={`mt-3 ${rowClass}`}>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold">{t('From the server')}</span>
              <span className="block text-[13px] leading-snug text-muted">{voiceLine(view.voice)}</span>
            </span>
            <StateWord state={view.voice.state === 'answers' ? 'answers' : view.voice.state} />
          </div>
          <VoiceCheck where={desktop ? 'browser' : 'phone'} />
        </section>
      )}

      <section aria-labelledby="h-memory" className="mt-8 border-t border-line pt-6">
        <h2 id="h-memory" className={sectionHeading}>{t('Memory and disk')}</h2>
        <div className="mt-3 border-t border-line py-3">
          <span className="block text-[15px] font-semibold">{t('Memory')}</span>
          {m.machine && m.server.limit ? (
            // The machine's and, under it, the server's against its limit (0.10.2), each with its meter
            <>
              <span className="block text-[13px] leading-snug text-muted">{t('{{used}} of {{total}} used on the machine', { used: storageSize(m.machine.total - m.machine.available), total: storageSize(m.machine.total) })}</span>
              <Meter label={t('{{percent}}% of the machine’s memory used', { percent: Math.round((1 - m.machine.available / m.machine.total) * 100) })} used={m.machine.total - m.machine.available} total={m.machine.total} warn={m.machine.available / m.machine.total < 0.15} />
              <span className="mt-2.5 block text-[13px] leading-snug text-muted">{t('Slandr’s server {{used}} of its {{limit}} limit', { used: storageSize(m.server.used), limit: storageSize(m.server.limit) })}</span>
              <Meter label={t('{{percent}}% of the server’s limit used', { percent: Math.round(m.server.used / m.server.limit * 100) })} used={m.server.used} total={m.server.limit} warn={m.server.used / m.server.limit > 0.85} />
            </>
          ) : (
            <>
              <span className="block text-[13px] leading-snug text-muted">
                {[
                  ...(m.machine ? [t('{{used}} of {{total}} used on the machine', { used: storageSize(m.machine.total - m.machine.available), total: storageSize(m.machine.total) })] : []),
                  m.server.limit ? t('Slandr’s server {{used}} of its {{limit}} limit', { used: storageSize(m.server.used), limit: storageSize(m.server.limit) }) : t('Slandr’s server uses {{used}}', { used: storageSize(m.server.used) }),
                ].join(' · ')}
              </span>
              {m.machine
                ? <Meter label={t('{{percent}}% of the machine’s memory used', { percent: Math.round((1 - m.machine.available / m.machine.total) * 100) })} used={m.machine.total - m.machine.available} total={m.machine.total} warn={m.machine.available / m.machine.total < 0.15} />
                : m.server.limit ? <Meter label={t('{{percent}}% of the server’s limit used', { percent: Math.round(m.server.used / m.server.limit * 100) })} used={m.server.used} total={m.server.limit} warn={m.server.used / m.server.limit > 0.85} /> : null}
            </>
          )}
          {memoryProblems.map((w) => (
            <p key={w.title} className="mt-2.5 text-[13px] leading-snug text-muted [overflow-wrap:anywhere]">
              <span className="block font-semibold text-ink">{w.title}</span>
              {w.line}{w.link && <> <DocsLink link={w.link} /></>}
            </p>
          ))}
        </div>
        {view.disk && (
          <div className="flex items-center gap-4 border-t border-line py-3">
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-semibold">{t('Disk')}</span>
              <span className="block text-[13px] leading-snug text-muted">{t('{{used}} of {{total}} used, {{free}} free', { used: storageSize(view.disk.total - view.disk.free), total: storageSize(view.disk.total), free: storageSize(view.disk.free) })}</span>
              <Meter label={t('{{percent}}% of the disk used', { percent: Math.round((1 - view.disk.free / view.disk.total) * 100) })} used={view.disk.total - view.disk.free} total={view.disk.total} warn={view.disk.low} />
            </span>
            {canStorage && <Link to="/admin/storage" className={pill}>{t('Storage')}</Link>}
          </div>
        )}
        {redisPercent !== null && rd?.bytes && rd.maxBytes && (
          <div className="border-t border-line py-3">
            <span className="block text-[15px] font-semibold">{t('Redis')}</span>
            <span className="block text-[13px] leading-snug text-muted">
              {redisPercent >= REDIS_FULL_PERCENT ? t('Full: it refuses anything new, and sign-ups, password and 2FA checks are refused until it has room')
                : redisPercent >= REDIS_WARN_PERCENT ? t('{{used}} of its {{most}}, {{percent}}%: at its most it refuses anything new', { used: storageSize(rd.bytes), most: storageSize(rd.maxBytes), percent: redisPercent })
                  : t('{{used}} of its {{most}}, {{percent}}%', { used: storageSize(rd.bytes), most: storageSize(rd.maxBytes), percent: redisPercent })}
            </span>
            <Meter label={t('{{percent}}% of Redis’s memory used', { percent: redisPercent })} used={rd.bytes} total={rd.maxBytes} warn={redisPercent >= REDIS_WARN_PERCENT} />
          </div>
        )}
        {view.videos && (
          // Videos waiting their turn (0.9.19, part twelve): the queue, and the room its originals take on the disk
          <div className="border-t border-line py-3">
            <span className="block text-[15px] font-semibold">{t('Videos waiting their turn')}</span>
            <span className="block text-[13px] leading-snug text-muted">{healthQueueLine(view.videos)}</span>
            {view.videos.capBytes > 0 && (view.videos.waiting + view.videos.preparing > 0) && (
              <Meter label={t('Their originals take {{used}} of the {{total}} they may', { used: storageSize(view.videos.bytes), total: storageSize(view.videos.capBytes) })} used={view.videos.bytes} total={view.videos.capBytes} warn={view.videos.bytes / view.videos.capBytes > 0.8} />
            )}
          </div>
        )}
      </section>

      <section aria-labelledby="h-errors" className="mt-8 border-t border-line pt-6">
        <h2 id="h-errors" className={sectionHeading}>{t('Recent errors')}</h2>
        <div className={`mt-3 ${rowClass}`}>
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-semibold">{t('The last day')}</span>
            <span className="block text-[13px] leading-snug text-muted">
              {installed
                ? errorTotal ? t('{{count, number}} errors and warnings: {{list}}. Cleaned of secrets, tokens and addresses.', { count: errorTotal, list: errorList, defaultValue_one: '{{count, number}} error or warning: {{list}}. Cleaned of secrets, tokens and addresses.' })
                  : view.errors.services.length ? t('None. Cleaned of secrets, tokens and addresses.')
                    : t('Slandr’s server: {{errors}}. Cleaned of secrets, tokens and addresses.', { errors: view.errors.server })
                : t('The server’s own errors only: {{errors}} in the last day. Other services’ logs need the helper.', { errors: view.errors.server })}
            </span>
          </span>
          <Link to="/admin/health/errors" className={pill}>{t('Recent errors')}</Link>
        </div>
      </section>
    </>
  )
}

/** What the server sees of voice: where LiveKit answers (and how slowly), and its last call event */
function voiceLine(voice: NonNullable<HostHealthView['voice']>) {
  const t = i18n.getFixedT(null, 'admin')
  const address = voice.address
  const seconds = voice.state === 'slow' && voice.ms !== null ? decimals(voice.ms / 1000, 1) : null
  const answers = voice.state === 'no-answer' ? t('No answer from {{address}}', { address })
    : voice.where === 'elsewhere'
      ? (seconds ? t('LiveKit elsewhere answers at {{address}}, in {{seconds}} s', { address, seconds }) : t('LiveKit elsewhere answers at {{address}}', { address }))
      : (seconds ? t('LiveKit answers at {{address}}, in {{seconds}} s', { address, seconds }) : t('LiveKit answers at {{address}}', { address }))
  return [answers, voice.lastEventAt ? t('its last call event came {{when}}', { when: ago(voice.lastEventAt) }) : t('no call event has reached the server since it started')].join(' · ')
}

function Certificate({ c, desktop }: { c: NonNullable<HostHealthView['certificate']>; desktop: boolean }) {
  const { t } = useTranslation('admin')
  const [state, tone]: [string, Tone] = c.by === 'cloudflare' ? [t('Cloudflare’s'), 'ok']
    : c.error?.startsWith('no certificate yet') ? [t('None yet'), 'danger']
      : c.untrusted ? [t('Not trusted'), 'danger']
        : c.daysLeft === null ? [t('Unknown'), 'warn']
      : c.daysLeft < 0 ? [t('Ran out'), 'danger'] : [t('{{count, number}} days left', { count: c.daysLeft, defaultValue_one: '{{count, number}} day left' }), c.daysLeft < 14 ? 'warn' : 'ok']
  // (the server's own words for what went wrong, as it says them)
  const issuer = c.issuer ?? t('its issuer')
  const line = c.by === 'cloudflare' ? t('{{domain}} is served through a Cloudflare Tunnel, and Cloudflare renews its certificate.', { domain: c.domain })
    : c.error?.startsWith('no certificate yet') ? t('Caddy answers, but has {{error}}', { error: c.error })
      : c.error ? t('Couldn’t be read from here: {{error}}', { error: c.error })
      : c.by === 'caddy' ? [t('From {{issuer}} through Caddy', { issuer }), c.endsAt ? t('renews itself 30 days before it ends, on {{date}}', { date: shortDate(c.endsAt) }) : t('renews itself 30 days before it ends')].join(' · ')
        : [t('From {{issuer}}, as the public sees it', { issuer }), t('renewed by whatever is in front of Slandr'), ...(c.endsAt ? [t('ends {{date}}', { date: shortDate(c.endsAt) })] : [])].join(' · ')
  return (
    <div className={`mt-3 ${rowClass}`}>
      {desktop && tile(LOCK, tone === 'ok' ? 'plain' : tone)}
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold">{c.by === 'cloudflare' ? t('Cloudflare handles it') : t('Certificate for {{domain}}', { domain: c.domain })}</span>
        <span className="block text-[13px] leading-snug text-muted [overflow-wrap:anywhere]">{line}</span>
      </span>
      <span className={`inline-flex items-center gap-[7px] whitespace-nowrap text-[13px] font-semibold ${tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : 'text-danger-ink'}`}>
        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-current" />{state}
      </span>
    </div>
  )
}
