import type { FastifyInstance } from 'fastify'
import type Redis from 'ioredis'
import { eq } from 'drizzle-orm'
import {
  REPORT_ENV_VALUES, REPORT_SECTIONS, derivedSettings, envNames, installWords, mailWords, memoryWords, renderReport,
  type HostErrorLine, type HostHealthView, type HostProblem, type HostReportMachine, type HostReportView, type HostView, type ReportSection,
  type ReportSectionId, type VoiceCheckOutcome,
} from '@slandr/shared'
import { config, SETTING_NAMES } from '../config.js'
import { VERSION } from './version.js'
import { instanceSettings, type getDb } from '../db/index.js'
import { cleanLine } from './logClean.js'
import { grouped, hostHealth, logLine, withDeadline } from './hostHealth.js'
import { recentErrors } from './errorLog.js'
import { learnStoredSecrets, storedSecretsLearned } from './storedSecrets.js'

type Db = ReturnType<typeof getDb>

/**
 * A support report's server part (0.10.0, K9): what the server adds to the machine's part, and the report put together
 * (packages/shared/src/supportReport.ts has its shape). The machine's part comes as deploy/slandr report --machine
 * --format kv prints it (and the host helper's report operation hands back): key=value lines, each read here as data,
 * never as anything to do.
 *   v=1                     the format
 *   section=<id>            the lines after it are that section's (an id REPORT_SECTIONS doesn't have: they're dropped)
 *   line=<text>             one line of the section, or of the log, it's under
 *   log=<service>           the lines after it are that service's errors and warnings (cleaned on the machine already)
 *   seen=<n>                how many errors and warnings that service had in the day (the lines are only the newest)
 *   env=<NAME>=<value>      a deploy/.env setting: the value for the helper's public settings, "set" for any other
 *                           that is, nothing for one that isn't (no secret's value ever leaves the machine)
 *   memory=<kB>             /proc/meminfo's MemTotal
 *   install=<kind>          how it was installed (SLANDR_INSTALL, or what the machine looks like)
 *   result=ok               the machine's part got to its end
 */

// What a machine's part may hold, at most (a day of errors from every service is far less)
const MAX_LINES = 50_000
const MAX_SECTION_LINES = 2_000
const MAX_LOG_LINES = 500
const MAX_LOGS = 20
const MAX_ENV = 1_000
const SECTION_IDS = new Set<string>(REPORT_SECTIONS.map((s) => s.id))
const SERVICE = /^[a-z][a-z0-9-]{0,30}$/

export interface MachineLog { service: string; seen: number; lines: string[] }

export interface MachineParts {
  sections: Map<ReportSectionId, string[]>
  env: [string, string][]
  logs: MachineLog[]
  memoryKb: number | null
  install: string | null
  /** The machine's part got to its end (result=ok) */
  complete: boolean
}

/** The machine's part, read from its key=value lines. */
export function readMachineParts(text: string): MachineParts {
  const parts: MachineParts = { sections: new Map(), env: [], logs: [], memoryKb: null, install: null, complete: false }
  let section: string[] | null = null
  let log: MachineLog | null = null
  const lines = text.split(/\r?\n/, MAX_LINES)
  for (const raw of lines) {
    const eq = raw.indexOf('=')
    if (eq < 1) continue
    const key = raw.slice(0, eq)
    const value = raw.slice(eq + 1)
    switch (key) {
      case 'section':
        log = null
        if (SECTION_IDS.has(value)) {
          const id = value as ReportSectionId
          if (!parts.sections.has(id)) parts.sections.set(id, [])
          section = parts.sections.get(id) as string[]
        } else section = null
        break
      case 'log':
        section = null
        log = SERVICE.test(value) && parts.logs.length < MAX_LOGS ? { service: value, seen: 0, lines: [] } : null
        if (log) parts.logs.push(log)
        break
      case 'seen':
        if (log && /^\d{1,9}$/.test(value)) log.seen = Number(value)
        break
      case 'line':
        if (log) { if (log.lines.length < MAX_LOG_LINES) log.lines.push(value) }
        else if (section && section.length < MAX_SECTION_LINES) section.push(value)
        break
      case 'env': {
        const at = value.indexOf('=')
        if (at >= 0 && parts.env.length < MAX_ENV) parts.env.push([value.slice(0, at), value.slice(at + 1)])
        break
      }
      case 'memory':
        if (/^\d{1,12}$/.test(value)) parts.memoryKb = Number(value)
        break
      case 'install':
        if (/^[a-z]{1,20}$/.test(value)) parts.install = value
        break
      case 'result':
        parts.complete = value === 'ok'
        break
    }
  }
  return parts
}

const when = (iso: string | null | undefined) => {
  const d = iso ? new Date(iso) : null
  return d && Number.isFinite(d.getTime()) ? `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'at a time not known'
}
const mb = (bytes: number) => `${Math.round(bytes / 1_048_576).toLocaleString('en-US')} MB`

function problemWords(p: HostProblem): string {
  switch (p.kind) {
    case 'service': return `${p.service} is ${p.state}`
    case 'certificate': return p.missing ? `no certificate yet for ${p.domain} (${p.by})` : p.untrusted ? `browsers won't trust ${p.domain}'s certificate (${p.untrusted})` : `${p.domain}'s certificate ends in ${p.daysLeft ?? '?'} days (${p.by})`
    case 'memory': return p.of === 'redis' ? `Redis is ${p.percent}% full` : `the ${p.of}'s memory is ${p.percent}% used`
    case 'database-role': return `Slandr's own database role: ${p.step}`
    case 'helper': return `the host helper hasn't answered since ${when(p.answeredAt)}`
    case 'check': return `doctor: ${p.text}`
    case 'earlier-secret': return `${p.count} values still under an earlier BETTER_AUTH_SECRET`
    case 'video-service': return "the video service isn't answering: videos are refused"
    case 'video-meter': return "the video meter isn't answering: what calls' video really sends isn't checked"
  }
}

/**
 * Health as the server sees it, in lines (no voice address and no up time: from a report's own process, the server's
 * would be the script's). `serverMemory`: the container's memory is the server's (the script ran inside it).
 */
export function healthLines(view: HostHealthView, { serverMemory = true, server = false }: { serverMemory?: boolean; server?: boolean } = {}): string[] {
  const out = [`Looked ${when(view.checkedAt)}`]
  out.push(`Host helper: ${view.helper}${view.answeredAt ? `, last answered ${when(view.answeredAt)}` : ''}${view.doctorAt ? `; doctor last ran ${when(view.doctorAt)}` : ''}`)
  for (const s of view.services) {
    // (the server's row only from inside the server: from a report's own process, its up time would be the script's)
    if (s.id === 'server' && !server) continue
    const more = [
      s.ms !== null ? `answered in ${s.ms} ms` : '',
      typeof s.upSeconds === 'number' ? `up ${s.upSeconds >= 86_400 ? `${Math.floor(s.upSeconds / 86_400)} days` : s.upSeconds >= 3600 ? `${Math.floor(s.upSeconds / 3600)} hours` : `${Math.floor(s.upSeconds / 60)} minutes`}` : '',
      typeof s.bytes === 'number' ? `${mb(s.bytes)}${typeof s.maxBytes === 'number' ? ` of its ${mb(s.maxBytes)}` : ''}` : '',
      typeof s.calls === 'number' ? `${s.calls} calls, ${s.people ?? 0} people` : '',
      typeof s.connections === 'number' ? `${s.connections} connections` : '',
      s.lastAt ? `last backup ${when(s.lastAt)}` : '',
      s.nextAt ? `next ${when(s.nextAt)}` : '',
    ].filter(Boolean)
    out.push(`${s.id}: ${s.state}${more.length ? ` (${more.join(', ')})` : ''}`)
  }
  const c = view.certificate
  if (c) out.push(`Certificate (${c.by}) for ${c.domain}: ${c.error ? c.error : c.untrusted ? `not trusted by browsers (${c.untrusted})` : c.daysLeft !== null ? `ends in ${c.daysLeft} days${c.issuer ? `, from ${c.issuer}` : ''}` : c.issuer ?? 'kept by Cloudflare'}`)
  if (view.voice) out.push(`Voice: ${view.voice.where === 'here' ? 'beside Slandr' : 'elsewhere'}, ${view.voice.state}${view.voice.ms !== null ? ` in ${view.voice.ms} ms` : ''}; LiveKit last told the server of a call ${view.voice.lastEventAt ? when(view.voice.lastEventAt) : 'never (since it last started)'}`)
  if (view.memory.machine) out.push(`Memory: ${mb(view.memory.machine.available)} available of ${mb(view.memory.machine.total)}`)
  if (serverMemory) out.push(`The server's container: ${mb(view.memory.server.used)} used${view.memory.server.limit ? ` of its ${mb(view.memory.server.limit)}` : ''}`)
  if (view.disk) out.push(`Disk: ${mb(view.disk.free)} free of ${mb(view.disk.total)}${view.disk.low ? ', under Storage\'s warning' : ''}`)
  out.push(`Errors in the last day: the server's own ${view.errors.server}${view.errors.services.map((e) => `, ${e.service} ${e.count} (read ${when(e.at)})`).join('')}`)
  const v = view.videos
  out.push(`Videos: ${v.waiting} waiting, ${v.preparing} being prepared, ${v.failedToday} failed in the last day${v.oldestAt ? `, the oldest waiting since ${when(v.oldestAt)}` : ''}`)
  out.push(...(view.problems.length ? view.problems.map((p) => `Problem: ${problemWords(p)}`) : ['No problems']))
  return out
}

export interface ServerParts {
  health: string[]
  mail: string
  /** The server's own recent errors, or null when they're left out (`errorsSeen` says how many there were) */
  errors: HostErrorLine[] | null
  errorsSeen: number | null
}

/**
 * What the server knows that the machine doesn't: Health, the mail server's line and its own recent errors (left out,
 * counted, when the stored secrets couldn't be looked up: K9-D2). Every part within its own time; one that fails says so.
 */
export async function serverParts(db: Db, redis: Redis, { secretsKnown, serverMemory, health: look = true }: { secretsKnown: boolean; serverMemory: boolean; health?: boolean }): Promise<ServerParts> {
  const quiet = { info() {}, warn() {}, error() {}, debug() {} }
  // (the app's form looks at Health itself, through the server's own: one look a report, fix round 1)
  const health = !look ? [] : await hostHealth({ db, redis, log: quiet } as unknown as FastifyInstance, { fresh: true })
    .then((view) => healthLines(view, { serverMemory }))
    .catch(() => ["The server couldn't look in time (Postgres or Redis may not be answering)"])
  const mail = await withDeadline((async () => mailWords((await db.select({
    host: instanceSettings.smtpHost, port: instanceSettings.smtpPort, encryption: instanceSettings.smtpEncryption,
    username: instanceSettings.smtpUsername, password: instanceSettings.smtpPassword,
  }).from(instanceSettings).where(eq(instanceSettings.id, 1)).limit(1))[0] ?? {}))(), 5000, null)
    .catch(() => null) ?? "Mail server: not read (the database didn't answer)"
  const all = await withDeadline(recentErrors(redis), 5000, null).catch(() => null)
  const seen = all ? all.reduce((n, l) => n + l.count, 0) : null
  return { health, mail, errors: secretsKnown ? all : null, errorsSeen: seen }
}

const errorLine = (l: HostErrorLine) => `  ${l.at ? l.at.slice(0, 19).replace('T', ' ') : '(no time)'}  ${l.level}  ${l.text}${l.count > 1 ? ` (${l.count} times)` : ''}`

/**
 * The report from the machine's part and the server's: every line of the machine's cleaned again here with the values
 * this process knows (its settings' and, once learned, the stored ones), its log lines also with addresses cut. With
 * the stored secrets not looked up, no log line is in it, only how many were left out (K9-D2).
 */
export function machineReport(parts: MachineParts, server: ServerParts | null, { madeAt, secretsKnown, why }: { madeAt: Date; secretsKnown: boolean; why: string }) {
  const kept = (id: ReportSectionId) => (parts.sections.get(id) ?? []).map((l) => cleanLine(l, { addresses: false }))
  const sections: ReportSection[] = []
  sections.push({ id: 'slandr', lines: [...kept('slandr'), `Installed: ${installWords(parts.install)}`] })
  sections.push({ id: 'machine', lines: [`Memory: ${parts.memoryKb ? memoryWords(parts.memoryKb) : 'not known'}`, ...kept('machine')] })
  sections.push({ id: 'doctor', lines: kept('doctor') })
  sections.push({ id: 'voice', lines: kept('voice') })
  if (server) sections.push({ id: 'health', lines: server.health })

  const env = new Map(parts.env)
  const settings = [...kept('settings'), ...(parts.env.length ? envNames(parts.env) : ['(no deploy/.env read)']), '', ...derivedSettings((name) => env.get(name))]
  if (server) settings.push(server.mail)
  sections.push({ id: 'settings', lines: settings })

  const errors: string[] = []
  const missing: string[] = []
  if (secretsKnown && server?.errors) {
    errors.push(`[server, as it kept them] ${server.errors.reduce((n, l) => n + l.count, 0)} in the last day`, ...server.errors.map(errorLine))
  }
  for (const log of parts.logs) {
    if (!secretsKnown) continue
    const lines = grouped(log.lines.map(logLine))
    errors.push(`[${log.service}] ${log.seen} errors and warnings in the last day${log.seen > log.lines.length ? `, the newest ${log.lines.length} here` : ''}`, ...lines.map(errorLine))
  }
  if (!secretsKnown) {
    const counts = [
      ...(server?.errorsSeen ? [`the server's own ${server.errorsSeen}`] : []),
      ...parts.logs.filter((l) => l.lines.length).map((l) => `${l.service} ${l.lines.length}`),
    ]
    errors.push(`Left out: ${counts.length ? counts.join(', ') : 'none were found anyway'}.`)
    missing.push(`Every log line (the errors above are only counted): the secrets kept in the database couldn't be looked up to take them out (${why}).`)
  }
  sections.push({ id: 'errors', lines: errors.length ? errors : ['None in the last day'] })
  if (!server) missing.push("Health as the server sees it, and the mail server: the server's part couldn't run.")
  missing.push('The last voice check from a browser or phone: the machine can\'t see it.')
  if (!parts.complete) missing.push("The rest of the machine's part: it stopped before its end.")
  missing.push('What people wrote, their names, email addresses and files: never in a report.')
  sections.push({ id: 'missing', lines: missing })
  return renderReport(sections, { madeAt, form: 'machine' })
}

// ------------------------------------------------------------------ the app's form (0.10.0, K9c)

/** The last voice check from a browser or phone (Health's Voice from this browser), kept 30 days, the newest only. */
export const VOICE_CHECK_KEY = 'slandr:voice:last-check'
const VOICE_CHECK_SECONDS = 30 * 86_400

/** Where a check ran from, read from its request's User-Agent: a phone or a browser (and which), or the desktop app. */
export function whereFrom(userAgent: string | undefined) {
  const ua = (userAgent ?? '').slice(0, 512)
  const browser = /Slandr\//.test(ua) || /Electron\//.test(ua) ? 'the desktop app'
    : /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'a browser'
  const phone = /Mobi|Android|iPhone|iPad/.test(ua)
  return { device: phone ? 'phone' as const : 'browser' as const, browser }
}

export async function keepVoiceCheck(redis: Redis, outcome: VoiceCheckOutcome, userAgent: string | undefined) {
  const { device, browser } = whereFrom(userAgent)
  await redis.set(VOICE_CHECK_KEY, JSON.stringify({ outcome, device, browser, at: Date.now() }), 'EX', VOICE_CHECK_SECONDS)
}

const OUTCOME_WORDS: Record<VoiceCheckOutcome, string> = {
  passed: 'Passed (UDP straight through)',
  'udp-blocked': "UDP didn't reach the machine; calls fell back to TCP",
  'turn-only': "UDP didn't reach the machine; calls went through TURN",
  'nothing-back': 'Nothing came back: calls from there would have no sound',
  unreachable: "LiveKit couldn't be reached",
}

/** The voice check's line for a report, or that there's none yet. */
export async function voiceCheckLines(redis: Redis): Promise<string[]> {
  const raw = await withDeadline(redis.get(VOICE_CHECK_KEY), 3000, null).catch(() => null)
  let kept: { outcome?: string; device?: string; browser?: string; at?: number } | null
  try { kept = raw ? JSON.parse(raw) : null } catch { kept = null }
  const words = kept && Object.prototype.hasOwnProperty.call(OUTCOME_WORDS, kept.outcome ?? '') ? OUTCOME_WORDS[kept.outcome as VoiceCheckOutcome] : null
  if (!kept || !words || typeof kept.at !== 'number') return ['No voice check from a browser or phone yet (Health, Voice from this browser)']
  const from = kept.browser === 'the desktop app' ? 'the desktop app' : `${kept.device === 'phone' ? 'a phone' : 'a browser'}${typeof kept.browser === 'string' && kept.browser !== 'a browser' ? ` (${kept.browser.slice(0, 20)})` : ''}`
  return [`${words}, from ${from}, ${when(new Date(kept.at).toISOString())}`]
}

/** The machine's part as a job keeps it: every line cleaned now (log lines with their addresses cut), so it's stored clean. */
export function cleanMachineParts(parts: MachineParts): MachineParts {
  const sections = new Map<ReportSectionId, string[]>()
  for (const [id, lines] of parts.sections) sections.set(id, lines.map((l) => cleanLine(l, { addresses: false })))
  return {
    ...parts, sections,
    logs: parts.logs.map((l) => ({ ...l, lines: l.lines.map((x) => cleanLine(x)) })),
    env: parts.env.map(([n, v]) => [n, cleanLine(v, { addresses: false })] as [string, string]),
  }
}
/** …and back from the job's JSON (sections as [id, lines] pairs), checked as the machine's lines are. */
export function machinePartsJson(parts: MachineParts) {
  return { ...parts, sections: [...parts.sections.entries()] }
}
export function machinePartsFrom(json: unknown): MachineParts | null {
  if (!json || typeof json !== 'object') return null
  const j = json as { sections?: unknown; env?: unknown; logs?: unknown; memoryKb?: unknown; install?: unknown; complete?: unknown }
  const str = (x: unknown) => (typeof x === 'string' ? x : '')
  const sections = new Map<ReportSectionId, string[]>()
  if (Array.isArray(j.sections)) for (const s of j.sections) if (Array.isArray(s) && SECTION_IDS.has(s[0]) && Array.isArray(s[1])) sections.set(s[0], s[1].map(str).slice(0, MAX_SECTION_LINES))
  return {
    sections,
    env: Array.isArray(j.env) ? j.env.filter((e) => Array.isArray(e)).map((e) => [str(e[0]), str(e[1])] as [string, string]).slice(0, MAX_ENV) : [],
    logs: Array.isArray(j.logs) ? j.logs.slice(0, MAX_LOGS).flatMap((l) => {
      const x = l as { service?: unknown; seen?: unknown; lines?: unknown }
      return typeof x.service === 'string' && SERVICE.test(x.service)
        ? [{ service: x.service, seen: Number.isInteger(x.seen) ? x.seen as number : 0, lines: Array.isArray(x.lines) ? x.lines.map(str).slice(0, MAX_LOG_LINES) : [] }] : []
    }) : [],
    memoryKb: typeof j.memoryKb === 'number' ? j.memoryKb : null,
    install: typeof j.install === 'string' && /^[a-z]{1,20}$/.test(j.install) ? j.install : null,
    complete: j.complete === true,
  }
}

const HELPER_WORDS: Record<HostView['helper'], string> = { installed: 'installed', 'not-installed': 'not installed', off: 'turned off (HOST_HELPER=off)', platform: 'none (a one-click platform)' }

/** What isn't in an app's report without the machine's part, and where to get it. */
function missingWords(machine: HostReportMachine): string[] {
  const here = 'On the machine, deploy/slandr report makes a report with them.'
  switch (machine) {
    case 'included': return []
    case 'platform': return [
      "The machine, doctor's checks and the services' own logs aren't here: this instance runs on a platform, so the server can't reach them.",
      "Your platform's logs for each service: copy the last day of server, web and livekit from its dashboard and send them beside this file.",
    ]
    case 'not-asked': return [`The machine, doctor's checks and the services' own logs aren't here: this was saved with the server's part alone. ${here}`]
    case 'older': return [`The machine, doctor's checks and the services' own logs aren't here: the host helper on the machine is older and doesn't make reports (deploy/slandr helper install brings it up to date). ${here}`]
    case 'off': return [`The machine, doctor's checks and the services' own logs aren't here: the host helper is turned off (HOST_HELPER=off). ${here}`]
    case 'not-installed': return [`The machine, doctor's checks and the services' own logs aren't here: the host helper isn't installed. ${here}`]
  }
}

/**
 * The app's report (Health, Save a support report): the machine's part when the helper made one, the server's own
 * (Health, the voice check from a browser, the mail server, its settings by name, its kept errors), every line cleaned
 * again here with what this server knows (its settings' values and the stored secrets, learned at start). The browser
 * adds the app's section and renders the file (renderReport), which cleans each line once more.
 */
export async function appReport(fastify: FastifyInstance, { parts, machine, helper }: { parts: MachineParts | null; machine: HostReportMachine; helper: HostView['helper'] }): Promise<HostReportView> {
  const c = (lines: string[]) => lines.map((l) => cleanLine(l, { addresses: false }))
  const sections: ReportSection[] = []
  const kind = parts?.install ?? (process.env.SLANDR_INSTALL?.trim() || (config.HELPER_DIR ? 'compose' : 'platform'))
  sections.push({ id: 'slandr', lines: parts ? [...c(parts.sections.get('slandr') ?? []), `Installed: ${installWords(kind)}`]
    : [`Version: ${VERSION}`, `Host helper: ${HELPER_WORDS[helper]}`, `Installed: ${installWords(kind)}`] })
  if (parts) {
    sections.push({ id: 'machine', lines: [`Memory: ${parts.memoryKb ? memoryWords(parts.memoryKb) : 'not known'}`, ...c(parts.sections.get('machine') ?? [])] })
    sections.push({ id: 'doctor', lines: c(parts.sections.get('doctor') ?? []) })
    sections.push({ id: 'voice', lines: c(parts.sections.get('voice') ?? []) })
  }
  const health = await hostHealth(fastify).then((view) => healthLines(view, { server: true })).catch(() => ["The server couldn't look in time (Postgres or Redis may not be answering)"])
  sections.push({ id: 'health', lines: health })
  sections.push({ id: 'voice-browser', lines: await voiceCheckLines(fastify.redis) })

  // The stored secrets this server learned as it started (lib/storedSecrets.ts): if that failed, once more now; if it
  // fails again, no log line goes in, only how many (K9-D2, as the machine's form does; fix round 1)
  const secretsKnown = storedSecretsLearned() || await withDeadline(learnStoredSecrets(fastify.db).then(() => true, () => false), 10_000, false)
  const server = await serverParts(fastify.db, fastify.redis, { secretsKnown, serverMemory: true, health: false })
  // The settings: deploy/.env's names from the machine, or this server's own (every one it reads, and the five shown)
  const own: [string, string][] = [...new Set<string>([...REPORT_ENV_VALUES, ...SETTING_NAMES])].map((n) => [n, process.env[n] ?? ''])
  const env = parts?.env.length ? parts.env : own
  const values = new Map(env)
  sections.push({ id: 'settings', lines: [...(parts?.env.length ? [] : ["(the server's own settings: deploy/.env's other names, the machine's, aren't here)"]),
    ...envNames(env), '', ...derivedSettings((n) => (parts?.env.length ? values.get(n) : process.env[n])), server.mail] })

  const errors: string[] = []
  if (server.errors) errors.push(`[server, as it kept them] ${server.errors.reduce((n, l) => n + l.count, 0)} in the last day`, ...server.errors.map(errorLine))
  for (const log of secretsKnown ? parts?.logs ?? [] : []) {
    errors.push(`[${log.service}] ${log.seen} errors and warnings in the last day${log.seen > log.lines.length ? `, the newest ${log.lines.length} here` : ''}`,
      ...grouped(log.lines.map(logLine)).map(errorLine))
  }
  if (!secretsKnown) {
    const counts = [...(server.errorsSeen ? [`the server's own ${server.errorsSeen}`] : []), ...(parts?.logs ?? []).filter((l) => l.lines.length).map((l) => `${l.service} ${l.lines.length}`)]
    errors.push(`Left out: ${counts.length ? counts.join(', ') : 'none were found anyway'}.`)
  }
  sections.push({ id: 'errors', lines: errors.length ? errors : ['None in the last day'] })
  const missing = [...missingWords(machine), ...(parts && !parts.complete ? ["The rest of the machine's part: it stopped before its end."] : []),
    ...(secretsKnown ? [] : ["Every log line (the errors above are only counted): the secrets kept in the database couldn't be read to take them out."])]
  if (missing.length) sections.push({ id: 'missing', lines: missing })
  let host = 'slandr'
  try { host = new URL(config.CLIENT_URL).hostname || host } catch { /* development's address */ }
  return { sections, machine, host }
}
