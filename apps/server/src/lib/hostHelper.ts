import type { FastifyInstance } from 'fastify'
import { createHmac, hkdfSync, randomUUID } from 'node:crypto'
import { open, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { tk, HostLogServices, HostOps, HostRestartServices, HostUpdateSteps, HOST_LOG_LINES_MAX, RELEASE_VERSION, SocketEvents, type HostCheck, type HostDoctor, type HostMachine,
  type HostDomainResult, type HostOp, type HostUpdateResult, type HostUpdateStep, type HostView, type JobView } from '@slandr/shared'
import { config } from '../config.js'
import { hostState, instanceJobs, instanceSettings, type InstanceJob } from '../db/index.js'
import { createJob, emitJob, finishJob, readJob } from './jobs.js'
import { cleanLine } from './logClean.js'
import { restartSoon } from './restart.js'
import { getInstanceSettings, instanceName } from './instance.js'
import { composeEmail, EmailOffError, sendEmail } from './mailer.js'
import { creators } from './mailServer.js'
import { audit } from './audit.js'
import { releasesUrl } from './versionCheck.js'
import { CREATOR_ROOM } from '../socket/handlers/presence.js'
import { domainEnded, domainRefusal } from './hostDomain.js'
import { Refusal, languageOf, emailDateLocale, tFor } from './i18n.js'

/**
 * The host helper (0.9.18): deploy/helper.sh on the machine, started by systemd as the deploying user when a request
 * lands in its inbox. The server never gets Docker or the host; it asks the helper through two folders under
 * HELPER_DIR (deploy/compose.yml mounts them on the server alone):
 *  - inbox/<id>.req: a request, written here (under a temporary name, then renamed; mode 0644, no secret in it):
 *      v=1, id=<the job's id>, op=<ping|doctor|logs|restart|check-release|update|set-domain>, its arguments (service=,
 *      lines=, version=, domain=), by=<who asked>,
 *      expires=<unix seconds, five minutes on>, then mac=<hex HMAC-SHA256 of the lines before it>, under a key both
 *      sides derive from deploy/.env's BETTER_AUTH_SECRET (HKDF, "slandr host helper"). The helper refuses anything
 *      that isn't exactly that, line by line, and checks each argument again itself, under its own limits.
 *  - outbox/<id>.status (state=running|done|failed|refused and what the operation adds), <id>.out (doctor's checks, a
 *    log), and helper.status (that it's here, and what it knows of the checkout), all written by the helper; this
 *    server mounts the folder read-only.
 * Each request is a job in the `host` lane (lib/jobs.ts: one at a time). While one is open, the server reads its
 * answer every second (watching a bind mount isn't reliable), and mirrors it into the job's row; on start, every half
 * minute and whenever a job is read, every open host job is read again, so an answer that came while the server was
 * down (an update replacing it, later) is taken up when it's back. Whoever takes a request first wins: the helper
 * moves it out of the inbox, and a request nobody took in ten seconds is taken back here ("isn't answering").
 *
 * An update (0.9.18) replaces this server partway: deploy/update.sh writes each step into the job's answer, the
 * server goes away while its container is recreated, and the new one takes up the answer as it starts (mergeHostJobs),
 * then the end: done, or failed saying whether it went back by itself or how to go back. Either way it's in the audit
 * log (host.update.finished) and the Creators are emailed.
 */

const REQUEST_SECONDS = 300
// No word from the helper in this long: it isn't answering (systemd starts it at once when a request lands)
const ANSWER_MS = 10_000
// Taken out of the inbox, but no word in this long: the helper refused it before checking its signature (it answers
// nothing it can't trust), or stopped before it began; its log says which (it says "running" as soon as it starts)
const TAKEN_MS = 30_000
// A job dated further ahead than this was asked while the clock was ahead (then put right)
const AHEAD_MS = 10 * 60_000
// What a host job found (a log's lines, doctor's checks) is kept this long, then only that it ran
const KEEP_RESULTS = sql`interval '30 days'`
// Past its expiry, how long each may still be running before it counts as cut off
const LONGEST_MS: Record<HostOp, number> = { ping: 60_000, doctor: 6 * 60_000, logs: 2 * 60_000, restart: 6 * 60_000, 'check-release': 2 * 60_000, update: 2 * 3600_000,
  // Compose twice (the change, and going back) and two waits of five minutes for an address to answer
  'set-domain': 45 * 60_000,
  // doctor's checks and every service's log (deploy/slandr report, ten minutes at most on the machine)
  report: 11 * 60_000 }
// Answers bigger than this aren't read whole (a log is 500 lines at most, of 1,000 characters at most once cleaned)
const MAX_READ = 768 * 1024
// The machine's part of a support report (0.10.0, K9): a day's errors from every service, the newest 60 of each; past
// this it's cut, and the report says its end is missing
const REPORT_READ = 4 * 1024 * 1024

export const NOT_ANSWERING = 'The helper on the machine isn’t answering. On the machine: deploy/slandr helper status'
export const STOPPED_ANSWERING = 'The helper on the machine stopped answering partway. On the machine: deploy/slandr helper status'
export const TAKEN_SILENT = 'The helper took this up but didn’t act on it: it refuses a request it can’t trust (its signature didn’t match, say, if deploy/.env’s BETTER_AUTH_SECRET changed and the server wasn’t restarted). On the machine: deploy/slandr helper status'
export const CANT_WRITE = 'The server can’t write to the helper’s inbox (deploy/helper/inbox). On the machine: deploy/slandr helper install sets it up.'
const REFUSED: Record<string, string> = {
  expired: 'The helper refused it: it was taken up after it expired (the machine was busy, or its clock jumped).',
  limit: 'The helper refused it: too many of these in the last hour or day, past its own limit. Try again later.',
  service: 'The helper refused it: that service isn’t one it can do this to on this machine.',
  lines: 'The helper refused it: a log is 500 lines at most.',
  'nothing-running': 'Nothing but the server is running, so there was nothing else to restart.',
  older: 'The helper refused it: that isn’t a later version than the one on the machine. Nothing changed.',
  'not-newest': 'The helper refused it: that isn’t the newest release in the repository any more. Check for a release, then update. Nothing changed.',
  branch: 'The helper refused it: this copy of Slandr follows a branch, not a release, so it’s updated on the command line (deploy/slandr update). Nothing changed.',
  changed: 'The helper refused it: Slandr’s code on the machine was changed by hand, so it’s updated on the command line (deploy/slandr update). Nothing changed.',
  domain: 'The helper refused it: that isn’t a domain it can move Slandr to. Nothing changed.',
  'already-set': 'The helper refused it: this instance isn’t on its temporary address any more, so its domain is changed on the command line. Nothing changed.',
  dns: 'The helper refused it: the domain’s DNS doesn’t point at this machine yet. Nothing changed.',
}
const refusedWords = (reason: string | undefined) => {
  const r = reason && /^[a-z-]{1,30}$/.test(reason) ? reason : 'unknown'
  return REFUSED[r] ?? `The helper refused it (${r}). On the machine: deploy/slandr helper status`
}

/** The key requests are signed with: HKDF-SHA256 of BETTER_AUTH_SECRET, as deploy/lib.sh's helper_key makes it. */
let key: Buffer | null = null
const helperKey = () => (key ??= Buffer.from(hkdfSync('sha256', Buffer.from(config.BETTER_AUTH_SECRET, 'utf8'), Buffer.alloc(0), Buffer.from('slandr host helper'), 32)))

/** A request's text: its lines, then mac= over exactly them. */
export function requestText(fields: [string, string][], signingKey: Buffer = helperKey()) {
  const body = fields.map(([k, v]) => `${k}=${v}\n`).join('')
  return `${body}mac=${createHmac('sha256', signingKey).update(body).digest('hex')}\n`
}

const dir = () => config.HELPER_DIR!
const inboxFile = (id: string) => path.join(dir(), 'inbox', `${id}.req`)
const outboxFile = (name: string) => path.join(dir(), 'outbox', name)

/** A file of the helper's, at most `max` bytes of it, or null when it isn't there. */
async function readSome(file: string, max = MAX_READ) {
  let handle
  try {
    handle = await open(file, 'r')
    const buf = Buffer.alloc(max)
    const { bytesRead } = await handle.read(buf, 0, max, 0)
    return buf.subarray(0, bytesRead).toString('utf8')
  } catch {
    return null
  } finally {
    await handle?.close()
  }
}

/** One of the helper's key=value files (its first value for each key), or null. */
async function readKv(file: string) {
  const text = await readSome(file, 16 * 1024)
  if (text === null) return null
  const kv: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const m = /^([a-z_]{1,20})=(.*)$/.exec(line)
    if (m && !(m[1] in kv)) kv[m[1]] = m[2].slice(0, 1000)
  }
  return kv
}

/** Take a request back from the inbox: true when it was still there (the helper never took it). */
async function withdraw(id: string) {
  try {
    await unlink(inboxFile(id))
    return true
  } catch {
    return false
  }
}

/** Whether the helper here can update (its helper.status lists the operation: a helper from before 0.9.18's update can't). */
export const canUpdate = (status: Record<string, string> | null) => !!status?.ops?.split(',').includes('update')
/** …and move to a domain of the Creator's (set-domain, helper version 3). */
export const canSetDomain = (status: Record<string, string> | null) => !!status?.ops?.split(',').includes('set-domain')
/** …and make the machine's part of a support report (report, 0.10.0 K9). */
export const canReport = (status: Record<string, string> | null) => !!status?.ops?.split(',').includes('report')

/** Whether there's a helper to ask here, from its folders: none (a one-click platform), turned off, or installed. */
export async function availability(): Promise<{ state: HostView['helper']; status: Record<string, string> | null }> {
  if (!config.HELPER_DIR) return { state: 'platform', status: null }
  if (config.HOST_HELPER === 'off') return { state: 'off', status: null }
  // deploy/slandr helper install has the helper answer a ping, which writes helper.status; uninstall removes it
  const status = await readKv(outboxFile('helper.status'))
  return status?.v === '1' ? { state: 'installed', status } : { state: 'not-installed', status: null }
}

/** Asking the helper when there's none to ask: 409, with what to do. */
export class HelperUnavailable extends Refusal {
  constructor(readonly state: HostView['helper']) {
    super(state === 'platform'
      ? tk('There’s no helper to ask on this machine: your platform restarts and updates Slandr.')
      : state === 'off'
        ? tk('The helper is turned off here (HOST_HELPER=off in deploy/.env). On the machine: deploy/slandr helper install')
        : tk('The helper isn’t installed on the machine. On the machine: deploy/slandr helper install'))
  }
}

type Args = { service?: string; lines?: number; version?: string; domain?: string }
const SERVICE = /^[a-z][a-z0-9-]{0,30}$/
const BY = /^[A-Za-z0-9_-]{1,64}$/

/** The request's lines for a job, its arguments checked again here (the helper checks them once more). */
function requestFields(id: string, op: HostOp, args: Args, by: string | null, expires: number): [string, string][] {
  if (!HostOps.includes(op)) throw new Error(`not a host operation: ${op}`)
  const fields: [string, string][] = [['v', '1'], ['id', id], ['op', op]]
  if (op === 'logs' || op === 'restart') {
    const allowed: readonly string[] = op === 'logs' ? HostLogServices : [...HostRestartServices, 'all']
    if (!args.service || !SERVICE.test(args.service) || !allowed.includes(args.service)) throw new Error(`not a service the helper ${op}s: ${args.service}`)
    fields.push(['service', args.service])
  }
  if (op === 'logs') {
    if (!Number.isInteger(args.lines) || args.lines! < 1 || args.lines! > HOST_LOG_LINES_MAX) throw new Error('lines out of range')
    fields.push(['lines', String(args.lines)])
  }
  if (op === 'update') {
    if (!args.version || !RELEASE_VERSION.test(args.version)) throw new Error(`not a release's version: ${args.version}`)
    fields.push(['version', args.version])
  }
  if (op === 'set-domain') {
    if (!args.domain || domainRefusal(args.domain)) throw new Error(`not a domain the helper moves to: ${args.domain}`)
    fields.push(['domain', args.domain])
  }
  fields.push(['by', by && BY.test(by) ? by : 'server'], ['expires', String(expires)])
  return fields
}

/**
 * Ask the helper: a job in the host lane (LaneBusy, 409, while another is open), and its request in the inbox. Throws
 * HelperUnavailable when there's no helper to ask. A request that can't be written ends the job failed at once.
 * `alsoServer`: once a restart of everything else is done, the server restarts itself too. `guard`: asked once the
 * job holds the lane and before the request is written; a word back ends the job failed with it, nothing written
 * (an update and a backup in two lanes, which one lane's lock can't keep apart).
 */
export async function askHelper(fastify: FastifyInstance, op: HostOp, args: Args, requestedBy: string | null,
  { alsoServer = false, guard, payload = {}, exclusiveWith }: { alsoServer?: boolean; guard?: () => Promise<string | null>; payload?: Record<string, unknown>; exclusiveWith?: { lane: 'storage' | 'backup' | 'host'; kind?: string } } = {}) {
  const { state } = await availability()
  if (state !== 'installed') throw new HelperUnavailable(state)
  const id = randomUUID()
  const expires = Math.floor(Date.now() / 1000) + REQUEST_SECONDS
  const fields = requestFields(id, op, args, requestedBy, expires)
  const job = await createJob(fastify, { id, lane: 'host', kind: op, requestedBy, payload: { ...payload, ...args, expires, ...(alsoServer && { alsoServer: true }) }, exclusiveWith })
  const refused = guard ? await guard() : null
  if (refused) {
    await finishJob(fastify, id, { status: 'failed', error: refused })
    return (await readJob(fastify.db, id))!.job
  }
  const tmp = path.join(dir(), 'inbox', `.${id}.tmp`)
  try {
    await writeFile(tmp, requestText(fields), { mode: 0o644, flag: 'wx' })
    await rename(tmp, inboxFile(id))
  } catch (err) {
    fastify.log.warn({ err }, 'writing a request for the host helper failed')
    await unlink(tmp).catch(() => {})
    await finishJob(fastify, id, { status: 'failed', error: CANT_WRITE })
    return (await readJob(fastify.db, id))!.job
  }
  watch(fastify, id)
  return job
}

// ------------------------------------------------------------------ reading the answers

/** What helper.status says of the machine. */
function machineOf(status: Record<string, string> | null): HostMachine | null {
  if (!status?.helper) return null
  return {
    helper: status.helper.slice(0, 20),
    slandr: (status.slandr ?? '').slice(0, 40),
    tag: /^v\d+\.\d+\.\d+$/.test(status.tag ?? '') ? status.tag! : null,
    clean: status.clean === 'yes',
    registry: status.registry ? status.registry.slice(0, 200) : null,
    by: status.by === 'systemd' ? 'systemd' : 'hand',
  }
}

/** doctor --format kv's lines: version=, then level= area= text=, then result=. */
export function doctorOf(text: string, ok: boolean): HostDoctor {
  const checks: HostCheck[] = []
  let version: string | null = null
  for (const line of text.split('\n')) {
    const v = /^version=([0-9A-Za-z.+-]{1,40})$/.exec(line)
    if (v) { version = v[1]; continue }
    const m = /^level=(ok|warn|bad|info) area=([a-z]{0,20}) text=(.*)$/.exec(line)
    if (m && checks.length < 200) checks.push({ level: m[1] as HostCheck['level'], area: m[2], text: cleanLine(m[3], { addresses: false }) })
  }
  return { ok, version, checks }
}

const iso = (seconds: string | undefined) => (seconds && /^\d{9,11}$/.test(seconds) ? new Date(Number(seconds) * 1000).toISOString() : null)

/** End a job, and what follows when it ends (once, on whichever node ends it): an update's audit entry and email always. */
async function end(fastify: FastifyInstance, job: InstanceJob, status: 'done' | 'failed', result: Record<string, unknown> | null, error: string | null, after?: () => Promise<void>) {
  const won = await finishJob(fastify, job.id, { status, result, error })
  if (!won) return
  if (after) await after()
  if (job.kind === 'update') await updateEnded(fastify, job, status, result, error)
  if (job.kind === 'set-domain') await domainEnded(fastify, job, status, result, error)
}

/** A change of domain's progress from its answer: the step, how many are behind it, and the two names. */
const DOMAIN_STEPS = new Set(['dns', 'settings', 'restart', 'https', 'rollback'])
const NAME = /^[a-z0-9][a-z0-9.-]{2,99}$/
const DOMAIN_OUTCOMES = new Set(['rolled-back', 'stuck', 'unknown', 'unchanged'])
const DOMAIN_BACKUP = /^domain-[0-9a-f-]{36}\.env$/

/** Whether a move got past its DNS check (the last step heard of): from there on its settings copy exists. */
const pastDns = (job: InstanceJob) => !!job.progress?.step && job.progress.step !== 'dns'

function domainProgress(job: InstanceJob, st: Record<string, string>): NonNullable<JobView['progress']> {
  const n = Number(st.step_n)
  return {
    step: DOMAIN_STEPS.has(st.step) ? st.step : 'dns',
    done: Number.isInteger(n) ? Math.max(0, Math.min(4, n - 1)) : 0,
    total: 4,
    from: NAME.test(st.from ?? '') ? st.from : (typeof job.payload.from === 'string' ? job.payload.from : undefined),
    to: NAME.test(st.to ?? '') ? st.to : (typeof job.payload.domain === 'string' ? job.payload.domain : undefined),
  }
}

// ------------------------------------------------------------------ updating (0.9.18)

const STEP_NAMES = new Set<string>([...HostUpdateSteps, 'prepare', 'rollback'])
const stepOf = (s: string | undefined): HostUpdateStep | null => (s && STEP_NAMES.has(s) ? s as HostUpdateStep : null)
const versionOf = (s: string | undefined) => (s && RELEASE_VERSION.test(s) ? s : null)
const BACKUP_STAMP = /^\d{4}-\d{2}-\d{2}T\d{6}Z$/
const OUTCOMES = new Set(['updated', 'unchanged', 'rolled-back', 'stuck', 'unknown'])

/** An update's progress from its answer: the step it's on, how many are behind it, and the two versions. */
function updateProgress(job: InstanceJob, st: Record<string, string>): NonNullable<JobView['progress']> {
  const n = Number(st.step_n)
  return {
    step: stepOf(st.step) ?? 'prepare',
    done: Number.isInteger(n) ? Math.max(0, Math.min(HostUpdateSteps.length, n - 1)) : 0,
    total: HostUpdateSteps.length,
    from: versionOf(st.from) ?? (typeof job.payload.from === 'string' ? job.payload.from : undefined),
    to: versionOf(st.to) ?? (typeof job.payload.version === 'string' ? job.payload.version : undefined),
  }
}

/** An update's end from its answer and its log (<id>.out): how it ended, where, how long, and what to do. */
async function updateResult(job: InstanceJob, st: Record<string, string>): Promise<HostUpdateResult> {
  const text = (await readSome(outboxFile(`${job.id}.out`))) ?? ''
  // An end that doesn't say how (the helper ran into an error) may have changed anything: never "nothing changed"
  const outcome = OUTCOMES.has(st.outcome) ? st.outcome as HostUpdateResult['outcome'] : st.state === 'done' ? 'updated' : 'unknown'
  const seconds = Number(st.seconds)
  const from = versionOf(st.from) ?? (typeof job.payload.from === 'string' ? job.payload.from : null)
  // Where to go back to: what update.sh said, or (cut off before it could) the version it was updating from
  const tag = /^v\d+\.\d+\.\d+$/.test(st.goback_tag ?? '') ? st.goback_tag! : outcome === 'unknown' && from ? `v${from}` : null
  return {
    outcome,
    from,
    to: versionOf(st.to) ?? (typeof job.payload.version === 'string' ? job.payload.version : null),
    step: stepOf(st.failed_step) ?? stepOf(st.step),
    seconds: Number.isInteger(seconds) && seconds >= 0 ? seconds : Math.round((Date.now() - job.createdAt.getTime()) / 1000),
    backup: BACKUP_STAMP.test(st.backup ?? '') ? st.backup : null,
    goBack: (outcome === 'stuck' || outcome === 'unknown') && tag ? { folder: st.folder ? cleanLine(st.folder.slice(0, 200), { addresses: false }) : null, tag } : null,
    lines: text.split('\n').filter((l) => l.length).slice(-60).map((l) => cleanLine(l)),
  }
}

/** A move (set-domain) the helper went quiet in partway, past the DNS check: which address it's on isn't known. */
function domainCutOff(job: InstanceJob): Record<string, unknown> {
  const p = domainProgress(job, {})
  const past = pastDns(job)
  const result: HostDomainResult = { outcome: past ? 'unknown' : 'unchanged', from: p.from ?? null, to: p.to ?? null,
    backup: past ? `domain-${job.id}.env` : null, lines: [] }
  return { ...result }
}

/** An update the helper went quiet in partway: whether it changed anything isn't known (never "nothing changed"). */
function cutOff(job: InstanceJob): Record<string, unknown> | null {
  if (job.kind === 'set-domain') return domainCutOff(job)
  if (job.kind !== 'update') return null
  const from = typeof job.payload.from === 'string' ? job.payload.from : null
  const result: HostUpdateResult = {
    outcome: 'unknown', from, to: typeof job.payload.version === 'string' ? job.payload.version : null, step: stepOf(job.progress?.step),
    seconds: Math.round((Date.now() - job.createdAt.getTime()) / 1000), backup: null, goBack: from ? { folder: null, tag: `v${from}` } : null, lines: [],
  }
  return { ...result }
}

/** An update ended, however it did: in the audit log, and the Creators emailed (someone with a stolen session could start one). */
async function updateEnded(fastify: FastifyInstance, job: InstanceJob, status: 'done' | 'failed', result: Record<string, unknown> | null, error: string | null) {
  const r = (result ?? {}) as Partial<HostUpdateResult>
  const from = r.from ?? (typeof job.payload.from === 'string' ? job.payload.from : null)
  const to = r.to ?? (typeof job.payload.version === 'string' ? job.payload.version : null)
  const seconds = r.seconds ?? Math.round((Date.now() - job.createdAt.getTime()) / 1000)
  const outcome = status === 'done' ? 'updated' : r.outcome ?? 'unchanged'
  try {
    await audit(fastify.db, { actorId: job.requestedBy, category: 'access', action: 'host.update.finished', details: { from, to, seconds, outcome, jobId: job.id } })
  } catch (err) {
    fastify.log.warn({ err }, 'writing an update’s end in the audit log failed')
  }
  // Home's Instance health card: the version row goes (or stays)
  fastify.io.to(CREATOR_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})
  await tellCreatorsUpdate(fastify, { phase: 'end', from, to, outcome, error, by: null })
}

/** The newest release the helper found (check-release), kept for Health and, while the check is on, as the check's answer. */
async function keepRelease(fastify: FastifyInstance, latest: string | null) {
  await fastify.db.update(hostState).set({ latestTag: latest ? `v${latest}` : null, latestTagAt: sql`now()`, updatedAt: sql`now()` }).where(eq(hostState.id, 1))
  // The check's answer, from the helper, only while it's on and no address is named (an address is asked instead), as
  // the check reads it (releasesUrl: the integration tests may name their own, or none, over an image's address)
  if (latest && !(await releasesUrl(fastify))) {
    await fastify.db.update(instanceSettings).set({ latestVersion: latest, versionCheckedAt: new Date(), versionCheckedUrl: 'git' })
      .where(and(eq(instanceSettings.id, 1), eq(instanceSettings.versionCheck, true)))
  }
  fastify.io.to(CREATOR_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})
}

/** One open host job against its answer: running, ended, or no word yet. Returns whether it's still open. */
async function mirror(fastify: FastifyInstance, job: InstanceJob): Promise<boolean> {
  const op = job.kind as HostOp
  const expiresMs = Number(job.payload.expires) * 1000
  const longest = expiresMs + (LONGEST_MS[op] ?? 60_000)
  const st = await readKv(outboxFile(`${job.id}.status`))
  if (!st || st.v !== '1' || !st.state) {
    const age = Date.now() - job.createdAt.getTime()
    // (asked while the clock was ahead, then put right, its age is negative: one dated more than 10 minutes ahead is
    // too old, or it would hold the host lane until real time passed it)
    const ahead = age < -AHEAD_MS
    // (logged once, by the node whose end wins)
    const logAhead = ahead ? async () => { fastify.log.info({ job: job.id, createdAt: job.createdAt.toISOString() }, 'an open helper job dated ahead (asked while the clock was ahead) was ended as not answered') } : undefined
    if (job.status === 'queued' && (age > ANSWER_MS || ahead) && (await withdraw(job.id))) {
      await end(fastify, job, 'failed', null, NOT_ANSWERING, logAhead)
      return false
    }
    if (age > TAKEN_MS || ahead) {
      await end(fastify, job, 'failed', null, TAKEN_SILENT, logAhead)
      return false
    }
    if (Date.now() > longest) {
      await withdraw(job.id)
      await end(fastify, job, 'failed', cutOff(job), STOPPED_ANSWERING)
      return false
    }
    return true
  }
  switch (st.state) {
    case 'running': {
      if (job.status === 'queued') {
        const step = st.step && /^[a-z-]{1,20}$/.test(st.step) ? st.step : undefined
        const progress = op === 'update' ? updateProgress(job, st) : op === 'set-domain' ? domainProgress(job, st) : step ? { step } : null
        const started = await fastify.db.update(instanceJobs).set({ status: 'running', startedAt: sql`now()`, heartbeatAt: sql`now()`, progress })
          .where(and(eq(instanceJobs.id, job.id), eq(instanceJobs.status, 'queued'))).returning({ id: instanceJobs.id })
        if (started.length) await emitJob(fastify, job.id)
      } else if (op === 'update' || op === 'set-domain') {
        // Each step as update.sh (or set-domain) writes it
        const progress = op === 'update' ? updateProgress(job, st) : domainProgress(job, st)
        if (JSON.stringify(progress) !== JSON.stringify(job.progress)) {
          const moved = await fastify.db.update(instanceJobs).set({ progress, heartbeatAt: sql`now()` })
            .where(and(eq(instanceJobs.id, job.id), eq(instanceJobs.status, 'running'))).returning({ id: instanceJobs.id })
          if (moved.length) await emitJob(fastify, job.id)
        }
      }
      if (Date.now() > longest) {
        await end(fastify, job, 'failed', cutOff(job), STOPPED_ANSWERING)
        return false
      }
      return true
    }
    case 'done': {
      if (op === 'ping') {
        const status = await readKv(outboxFile('helper.status'))
        const machine = machineOf(status)
        await end(fastify, job, 'done', { machine }, null, async () => {
          await fastify.db.update(hostState).set({ helperVersion: machine?.helper ?? null, helper: machine, lastPingAt: sql`now()`, updatedAt: sql`now()` }).where(eq(hostState.id, 1))
        })
      } else if (op === 'doctor') {
        const doctor = doctorOf((await readSome(outboxFile(`${job.id}.out`))) ?? '', st.result === 'ok')
        await end(fastify, job, 'done', { ...doctor }, null, async () => {
          await fastify.db.update(hostState).set({ doctor, doctorAt: sql`now()`, updatedAt: sql`now()` }).where(eq(hostState.id, 1))
        })
      } else if (op === 'logs') {
        const text = (await readSome(outboxFile(`${job.id}.out`))) ?? ''
        const lines = text.split('\n').filter((l) => l.length).slice(-HOST_LOG_LINES_MAX).map((l) => cleanLine(l))
        await end(fastify, job, 'done', { service: job.payload.service ?? null, lines }, null)
      } else if (op === 'report') {
        // The machine's part, cleaned again here before it's kept (the stored secrets this server knows, which the
        // machine can't): the report is put together when it's opened (GET /api/instance/host/report/:id)
        // (imported here: lib/supportReport.ts reads Health, which reads this file)
        const { cleanMachineParts, machinePartsJson, readMachineParts } = await import('./supportReport.js')
        // (cut at REPORT_READ, its last line is left out whole, so nothing the cleaning takes out is left half there)
        let text = (await readSome(outboxFile(`${job.id}.out`), REPORT_READ)) ?? ''
        if (Buffer.byteLength(text) >= REPORT_READ - 4) text = text.slice(0, text.lastIndexOf('\n') + 1)
        const parts = cleanMachineParts(readMachineParts(text))
        await end(fastify, job, 'done', { machine: machinePartsJson(parts) }, null)
      } else if (op === 'check-release') {
        const latest = versionOf(st.latest)
        await end(fastify, job, 'done', { latest, current: versionOf(st.current) }, null, () => keepRelease(fastify, latest))
      } else if (op === 'update') {
        const result = await updateResult(job, st)
        await end(fastify, job, 'done', { ...result }, null)
      } else if (op === 'set-domain') {
        const p = domainProgress(job, st)
        const result: HostDomainResult = { outcome: 'changed', from: p.from ?? null, to: p.to ?? null,
          warning: st.warning ? cleanLine(st.warning.slice(0, 300), { addresses: false }) : null }
        await end(fastify, job, 'done', { ...result }, null)
      } else {
        const services = (st.services ?? '').split(',').filter((s) => SERVICE.test(s))
        await end(fastify, job, 'done', { services }, null, async () => {
          // Everything else is back: now the server itself (every node, through Redis), as a restart of the server alone does
          if (job.payload.alsoServer) restartSoon(fastify, 'the Control panel’s restart')
        })
      }
      return false
    }
    case 'failed': {
      if (op === 'set-domain') {
        const p = domainProgress(job, st)
        const lines = ((await readSome(outboxFile(`${job.id}.out`))) ?? '').split('\n').filter((l) => l.length).slice(-40).map((l) => cleanLine(l))
        // Only the helper's own word says nothing changed; a failure it didn't describe (an error it ran into) may have
        // left anything, so it's unknown, never "unchanged"
        const outcome: HostDomainResult['outcome'] = DOMAIN_OUTCOMES.has(st.outcome) ? st.outcome as HostDomainResult['outcome'] : 'unknown'
        const backup = DOMAIN_BACKUP.test(st.backup ?? '') ? st.backup! : (outcome === 'stuck' || outcome === 'unknown') && pastDns(job) ? `domain-${job.id}.env` : null
        const result: HostDomainResult = { outcome, from: p.from ?? null, to: p.to ?? null, backup, lines }
        await end(fastify, job, 'failed', { ...result }, cleanLine(st.message || 'It failed on the machine. On the machine: deploy/slandr helper status', { addresses: false }))
        return false
      }
      const result = op === 'update' ? { ...(await updateResult(job, st)) } : st.services ? { services: st.services.split(',').filter((s) => SERVICE.test(s)) } : null
      await end(fastify, job, 'failed', result, cleanLine(st.message || 'It failed on the machine. On the machine: deploy/slandr helper status'))
      return false
    }
    case 'refused': {
      const refused = /^[a-z-]{1,30}$/.test(st.reason ?? '') ? st.reason : 'unknown'
      // An update refused changed nothing; the newest release it found instead is kept, so the page offers that one
      const latest = op === 'update' ? versionOf(st.latest) : null
      if (latest) await keepRelease(fastify, latest)
      if (op === 'set-domain') {
        const p = domainProgress(job, st)
        // Its DNS not pointing here: the name it looked at, what it found and this machine's address, for the page
        const ip = /^\d{1,3}(\.\d{1,3}){3}$/.test(st.want ?? '') ? st.want! : null
        const found = (st.found ?? '').split(',').filter((a) => /^[0-9a-f.:]{2,45}$/i.test(a))
        const dns = refused === 'dns' && ip && NAME.test(st.name ?? '') ? { name: st.name!, found, want: ip } : null
        await end(fastify, job, 'failed', { refused, outcome: 'unchanged', from: p.from ?? null, to: p.to ?? null, dns },
          dns ? `${dns.name} ${found.length ? `points to ${found.join(', ')}` : 'doesn’t point anywhere yet'}, not this machine (${dns.want}). Nothing changed.` : refusedWords(st.reason))
        return false
      }
      await end(fastify, job, 'failed', op === 'update'
        ? { refused, outcome: 'unchanged', from: typeof job.payload.from === 'string' ? job.payload.from : null, to: typeof job.payload.version === 'string' ? job.payload.version : null, latest }
        : { refused }, refusedWords(st.reason))
      return false
    }
    default:
      return true
  }
}

// Open host jobs this node reads every second
const watching = new Set<string>()
let timer: NodeJS.Timeout | null = null
let polling = false

function watch(fastify: FastifyInstance, id: string) {
  watching.add(id)
  if (timer) return
  timer = setInterval(() => void pollWatched(fastify), 1000)
  timer.unref()
}

async function pollWatched(fastify: FastifyInstance) {
  if (polling) return
  polling = true
  try {
    const ids = [...watching]
    if (!ids.length) {
      if (timer) clearInterval(timer)
      timer = null
      return
    }
    const rows = await fastify.db.select().from(instanceJobs).where(inArray(instanceJobs.id, ids))
    const found = new Set(rows.map((r) => r.id))
    for (const id of ids) if (!found.has(id)) watching.delete(id)
    for (const job of rows) {
      if (job.status !== 'queued' && job.status !== 'running') {
        // Ended here (stopped while it waited, say): a request still in the inbox is taken back, unanswered
        watching.delete(job.id)
        await withdraw(job.id)
        continue
      }
      if (!(await mirror(fastify, job))) watching.delete(job.id)
    }
  } catch (err) {
    fastify.log.warn({ err }, 'reading the host helper’s answers failed')
  } finally {
    polling = false
  }
}

/**
 * Every open host job against its answer: when the server starts (an answer that came while it was down), every half
 * minute (a job another node asked for, whose node went away) and when a job is read. Only jobs this server wrote a
 * request for (with an expiry): nothing else is the helper's to answer.
 */
export async function mergeHostJobs(fastify: FastifyInstance) {
  if (!config.HELPER_DIR) return
  const rows = await fastify.db.select().from(instanceJobs)
    .where(and(eq(instanceJobs.runner, 'host'), inArray(instanceJobs.status, ['queued', 'running'])))
  for (const job of rows) {
    if (typeof job.payload?.expires !== 'number') continue
    if (await mirror(fastify, job)) watch(fastify, job.id)
  }
}

// ------------------------------------------------------------------ an update's end the database lost (0.10.0, K1f)

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// How old an answer may be to count: the helper keeps its answers a week; a restore from further back than this isn't
// one that undid an update it can still say anything about
const RESTORED_DAYS = 30
// Answers already known to have a row here (or not to be an update's end), so the half-minute look reads only new ones
const settled = new Set<string>()

/**
 * An update's end the helper wrote whose job this database has no row for: `deploy/slandr restore` put back the backup
 * made just before the update, and backups leave the jobs' rows out (apps/backup's pg_dump --exclude-table-data
 * instance_jobs), so the update and its end were gone from Instance admin and the audit log, and mergeHostJobs, which
 * reads only the answers of jobs it has, never read it. Each such answer (a well-formed id, op=update, done or failed,
 * a file under 30 days old) is recorded once: a finished job with that id, which shows where updates show, and
 * host.update.finished in the audit log with `restored: true`. No email: whoever restored is at the machine. On start
 * and in the half-minute sweep (app.ts), once per answer whichever node finds it (the row's id).
 */
export async function recordRestoredUpdates(fastify: FastifyInstance) {
  if (!config.HELPER_DIR || config.HOST_HELPER === 'off') return 0
  const names = await readdir(path.join(dir(), 'outbox')).catch(() => [] as string[])
  const ids = names.map((n) => /^(.+)\.status$/.exec(n)?.[1]).filter((id): id is string => !!id && UUID.test(id) && !settled.has(id))
  if (!ids.length) return 0
  const known = new Set((await fastify.db.select({ id: instanceJobs.id }).from(instanceJobs).where(inArray(instanceJobs.id, ids))).map((r) => r.id))
  let recorded = 0
  for (const id of ids) {
    if (known.has(id)) { settled.add(id); continue }
    const file = outboxFile(`${id}.status`)
    const at = await stat(file).then((s) => s.mtime, () => null)
    const st = at ? await readKv(file) : null
    if (!at || !st || st.v !== '1' || st.op !== 'update' || (st.state !== 'done' && st.state !== 'failed')) { if (st && st.op !== 'update') settled.add(id); continue }
    if (Date.now() - at.getTime() > RESTORED_DAYS * 86_400_000) { settled.add(id); continue }
    const seconds = Number(st.seconds)
    const createdAt = new Date(at.getTime() - (Number.isInteger(seconds) && seconds >= 0 && seconds < 86_400 ? seconds * 1000 : 0))
    const jobLike = { id, kind: 'update', payload: {}, progress: null, createdAt } as unknown as InstanceJob
    const result = { ...(await updateResult(jobLike, st)), restored: true }
    const status = st.state === 'done' ? 'done' as const : 'failed' as const
    const error = status === 'failed' ? cleanLine(st.message || 'It failed on the machine. On the machine: deploy/slandr helper status') : null
    const made = await fastify.db.insert(instanceJobs).values({
      id, lane: 'host', runner: 'host', kind: 'update', status, requestedBy: null, payload: { restored: true }, result, error,
      createdAt, startedAt: createdAt, finishedAt: at,
    }).onConflictDoNothing().returning({ id: instanceJobs.id })
    settled.add(id)
    if (!made.length) continue
    recorded++
    const r = result as Partial<HostUpdateResult>
    try {
      await audit(fastify.db, { actorId: null, category: 'access', action: 'host.update.finished',
        details: { from: r.from ?? null, to: r.to ?? null, seconds: r.seconds ?? null, outcome: status === 'done' ? 'updated' : r.outcome ?? 'unknown', jobId: id, restored: true } })
    } catch (err) {
      fastify.log.warn({ err }, 'writing a restored update’s end in the audit log failed')
    }
    fastify.log.info({ jobId: id, outcome: r.outcome }, 'recorded an update’s end the database had lost (restored from a backup made before it)')
    fastify.io.to(CREATOR_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})
  }
  return recorded
}

// ------------------------------------------------------------------ checking on an update gone quiet (0.10.0, K1f)

// An update with no word for this long may be one whose run was cut off (the machine restarted partway): its job holds
// the host lane, so nothing else can be asked, until two hours past its request
export const UPDATE_QUIET_MS = 10 * 60_000
const CHECK_KEY = 'host:update-check'

/** When an open update last had a word (its answer last changed), or null when none is open. */
export async function openUpdate(fastify: FastifyInstance) {
  const [job] = await fastify.db.select().from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'host'), eq(instanceJobs.kind, 'update'), inArray(instanceJobs.status, ['queued', 'running']))).limit(1)
  return job ? { job, heardAt: job.heartbeatAt ?? job.startedAt ?? job.createdAt } : null
}

/** The last check on an open update: when it was sent. */
export async function lastCheck(fastify: FastifyInstance): Promise<{ id: string; at: string } | null> {
  const raw = await fastify.redis.get(CHECK_KEY).catch(() => null)
  try { return raw ? JSON.parse(raw) as { id: string; at: string } : null } catch { return null }
}

/**
 * Check on an update: a ping, written to the helper's inbox outside the host lane (no job of its own: the update holds
 * the lane). Its helper runs one at a time and each run first answers a run cut off before it (deploy/helper.sh's
 * interrupted()), so the ping ends an update whose run is gone, as cut off, and mergeHostJobs reads that end; behind a
 * run still going it waits, and changes nothing. It never ends the update itself. One at a time: a check the helper
 * hasn't taken yet isn't sent again. 'sent', or why not: no helper, no update open, or (unless `atStart`) not quiet
 * for ten minutes yet.
 */
export async function checkOnUpdate(fastify: FastifyInstance, { by, atStart = false }: { by: string | null; atStart?: boolean }): Promise<'sent' | 'waiting' | 'no-helper' | 'none' | 'not-quiet'> {
  const { state } = await availability()
  if (state !== 'installed') return 'no-helper'
  const open = await openUpdate(fastify)
  if (!open) return 'none'
  if (!atStart && Date.now() - open.heardAt.getTime() < UPDATE_QUIET_MS) return 'not-quiet'
  const last = await lastCheck(fastify)
  if (last && (await stat(inboxFile(last.id)).then(() => true, () => false))) return 'waiting'
  const id = randomUUID()
  const tmp = path.join(dir(), 'inbox', `.${id}.tmp`)
  try {
    await writeFile(tmp, requestText(requestFields(id, 'ping', {}, by, Math.floor(Date.now() / 1000) + REQUEST_SECONDS)), { mode: 0o644, flag: 'wx' })
    await rename(tmp, inboxFile(id))
  } catch (err) {
    await unlink(tmp).catch(() => {})
    throw err
  }
  await fastify.redis.set(CHECK_KEY, JSON.stringify({ id, at: new Date().toISOString() }), 'EX', 86_400)
  fastify.log.info({ jobId: open.job.id, atStart }, 'checking on an update gone quiet (a ping to the host helper)')
  return 'sent'
}

/**
 * Hourly: what old host jobs found goes (a log's cleaned lines, doctor's checks) once they're 30 days old, leaving
 * that they ran; and, while the helper is installed, a ping every six hours, and doctor's checks every six hours for
 * Instance admin → Health and Home (the ping first when both are due; a busy lane waits for the next hour).
 */
export async function sweepHost(fastify: FastifyInstance) {
  await fastify.db.execute(sql`update ${instanceJobs} set result = null, lines = '{}'::text[]
    where lane = 'host' and finished_at < now() - ${KEEP_RESULTS} and (result is not null or cardinality(lines) > 0)`)
  const { state } = await availability()
  if (state !== 'installed') return
  const [row] = await fastify.db.select({ at: hostState.lastPingAt, doctorAt: hostState.doctorAt }).from(hostState).where(eq(hostState.id, 1)).limit(1)
  const due = (at: Date | null | undefined) => !at || Date.now() - at.getTime() >= 6 * 3600_000 - 60_000
  const op: HostOp | null = due(row?.at) ? 'ping' : due(row?.doctorAt) ? 'doctor' : null
  if (!op) return
  try {
    await askHelper(fastify, op, {}, null)
  } catch { /* another host job holds the lane, or the helper went: the next sweep */ }
}

/** GET /api/instance/host */
export async function hostView(fastify: FastifyInstance): Promise<HostView> {
  const { state, status } = await availability()
  const [row] = await fastify.db.select().from(hostState).where(eq(hostState.id, 1)).limit(1)
  const [open] = await fastify.db.select({ id: instanceJobs.id }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'host'), inArray(instanceJobs.status, ['queued', 'running']))).limit(1)
  return {
    helper: state,
    answeredAt: iso(status?.at),
    version: status?.helper?.slice(0, 20) ?? null,
    machine: machineOf(status) ?? row?.helper ?? null,
    doctor: row?.doctor && row.doctorAt ? { ...row.doctor, at: row.doctorAt.toISOString() } : null,
    job: open ? (await readJob(fastify.db, open.id))?.view ?? null : null,
  }
}

/**
 * Tell the Creators a restart was asked for in Instance admin (0.9.18): someone with a stolen session could do it,
 * and the email is how the Creator hears. Sent as it's asked for, before it's done. Quiet when the instance has no email.
 */
export async function tellCreatorsRestart(fastify: FastifyInstance, service: string, by: string | null) {
  try {
    const instance = instanceName()
    // Each Creator in their own language (0.9.20), each sentence whole
    for (const c of await creators(fastify.db)) {
      const language = languageOf(c)
      const t = tFor(language)
      const time = t('{{time}} UTC', { time: new Intl.DateTimeFormat(emailDateLocale(language), { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(new Date()) })
      const v = { name: by, instance, service, time }
      const asked = service === 'all'
        ? (by ? t('{{name}} asked for a restart of every service of {{instance}} from the Control panel on {{time}}.', v) : t('Someone asked for a restart of every service of {{instance}} from the Control panel on {{time}}.', v))
        : service === 'server'
          ? (by ? t('{{name}} asked for a restart of {{instance}}’s server from the Control panel on {{time}}.', v) : t('Someone asked for a restart of {{instance}}’s server from the Control panel on {{time}}.', v))
          : (by ? t('{{name}} asked for a restart of {{instance}}’s {{service}} service from the Control panel on {{time}}.', v) : t('Someone asked for a restart of {{instance}}’s {{service}} service from the Control panel on {{time}}.', v))
      // What it interrupts, as the page said before it was asked for
      const drop = service === 'postgres' || service === 'redis' ? t('Everyone is disconnected for about 10 seconds while it comes back.')
        : service === 'all' ? t('Everyone is disconnected and every call drops for about a minute while it comes back.')
          : service === 'livekit' ? t('Everyone in a call drops, and rejoins in about 15 seconds.')
            : t('Calls and connections drop for a moment while it comes back.')
      const { text, html } = composeEmail({
        instanceName: instance,
        language,
        heading: service === 'all' ? t('A restart of Slandr was asked for') : t('A restart was asked for: {{service}}', v),
        paragraphs: [`${asked} ${drop}`, t('If that wasn’t you, someone else is using your account. Sign in, change your password, and look at the Audit log.')],
        action: { label: t('Open the Audit log'), url: `${config.CLIENT_URL.replace(/\/$/, '')}/admin/audit` },
        footnote: t('Sent to the Creator whenever a restart is asked for in the Control panel.'),
      })
      const subject = service === 'all' ? t('A restart of {{instance}} was asked for', v) : service === 'server' ? t('{{instance}}: a restart of the server was asked for', v) : t('{{instance}}: a restart of {{service}} was asked for', v)
      await sendEmail(fastify.db, { to: c.email, subject, text, html })
    }
  } catch (err) {
    if (!(err instanceof EmailOffError)) fastify.log.warn({ err }, 'telling the Creator about a restart failed')
  }
}

/**
 * Tell the Creators about an update asked for in Instance admin (0.9.18): as it starts, and how it ended. Someone with a
 * stolen session could start one, and the email is how the Creator hears. Quiet when the instance has no email.
 * (0.9.20: each Creator in their own language; the helper's own words, `error`, as it wrote them)
 */
export async function tellCreatorsUpdate(fastify: FastifyInstance, u: { phase: 'start' | 'end'; from: string | null; to: string | null; outcome?: string; error?: string | null; by: string | null }) {
  try {
    const instance = instanceName()
    const health = `${config.CLIENT_URL.replace(/\/$/, '')}/admin/health`
    for (const c of await creators(fastify.db)) {
      const language = languageOf(c)
      const t = tFor(language)
      const time = t('{{time}} UTC', { time: new Intl.DateTimeFormat(emailDateLocale(language), { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(new Date()) })
      const v = { instance, time, name: u.by, to: u.to ?? t('the newest release'), from: u.from ?? t('the version before') }
      let heading: string, subject: string, paragraphs: string[]
      if (u.phase === 'start') {
        heading = t('An update to Slandr {{to}} was asked for', v)
        subject = t('{{instance}}: an update to Slandr {{to}} was asked for', v)
        paragraphs = [
          u.by
            ? t('{{name}} asked for an update of {{instance}} from Slandr {{from}} to {{to}} from the Control panel on {{time}}. A backup comes first, then calls and connections drop for about a minute while it restarts.', v)
            : t('Someone asked for an update of {{instance}} from Slandr {{from}} to {{to}} from the Control panel on {{time}}. A backup comes first, then calls and connections drop for about a minute while it restarts.', v),
          t('If that wasn’t you, someone else is using your account. Sign in, change your password, and look at the Audit log.'),
        ]
      } else if (u.outcome === 'updated') {
        heading = t('{{instance}} runs Slandr {{to}} now', v)
        subject = t('{{instance}} was updated to Slandr {{to}}', v)
        paragraphs = [t('The update from Slandr {{from}} to {{to}} finished on {{time}}. The backup made first is kept with the others.', v)]
      } else if (u.outcome === 'rolled-back') {
        heading = t('The update to Slandr {{to}} went back by itself', v)
        subject = t('{{instance}}: the update to Slandr {{to}} went back to {{from}}', v)
        paragraphs = [`${t('Slandr {{to}} wouldn’t start, and hadn’t changed the database, so {{instance}} went back to {{from}} by itself on {{time}}. Nothing was lost.', v)} ${u.error ?? ''}`.trim(), t('Control panel → Health shows why.')]
      } else if (u.outcome === 'stuck' || u.outcome === 'unknown') {
        heading = t('The update to Slandr {{to}} didn’t finish', v)
        subject = t('{{instance}}: the update to Slandr {{to}} didn’t finish', v)
        paragraphs = [u.error ?? t('The update didn’t finish.'), t('Control panel → Health shows the commands for going back, if it opens; otherwise, on the machine in the Slandr folder, deploy/slandr helper status prints them with the log.')]
      } else {
        heading = t('The update to Slandr {{to}} didn’t start', v)
        subject = t('{{instance}}: the update to Slandr {{to}} didn’t start', v)
        paragraphs = [u.error ?? t('Nothing changed.'), t('{{instance}} still runs Slandr {{from}}.', v)]
      }
      const { text, html } = composeEmail({
        instanceName: instance, language, heading, paragraphs,
        action: { label: t('Open Health'), url: health },
        footnote: t('Sent to the Creator whenever an update is asked for in the Control panel, and when it ends.'),
      })
      await sendEmail(fastify.db, { to: c.email, subject, text, html })
    }
  } catch (err) {
    if (!(err instanceof EmailOffError)) fastify.log.warn({ err }, 'telling the Creator about an update failed')
  }
}

/**
 * Updating, for GET /api/instance/version (the Creator's): whether Update now can be offered (a newer release known, a
 * helper that can update), the helper's last ping, how long the last backup took, and the update or release check
 * going on now, or the last update's end for a while after.
 */
export async function updateView(fastify: FastifyInstance, newer: string | null) {
  const { state, status } = await availability()
  const helper = state === 'installed' && !canUpdate(status) ? 'not-installed' as const : state
  const [row] = await fastify.db.select({ at: hostState.lastPingAt }).from(hostState).where(eq(hostState.id, 1)).limit(1)
  const [open] = await fastify.db.select({ id: instanceJobs.id }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'host'), inArray(instanceJobs.kind, ['update', 'check-release']), inArray(instanceJobs.status, ['queued', 'running'])))
    .orderBy(sql`${instanceJobs.createdAt} desc`).limit(1)
  // The last update's end: a day when it didn't finish, half an hour when it did
  const [last] = open ? [] : await fastify.db.select({ id: instanceJobs.id }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'host'), eq(instanceJobs.kind, 'update'), sql`((${instanceJobs.status} = 'done' and ${instanceJobs.finishedAt} > now() - interval '30 minutes')
      or (${instanceJobs.status} <> 'done' and ${instanceJobs.finishedAt} > now() - interval '1 day'))`))
    .orderBy(sql`${instanceJobs.createdAt} desc`).limit(1)
  const id = open?.id ?? last?.id
  const backup = await fastify.db.execute<{ seconds: number | null }>(sql`select extract(epoch from (finished_at - started_at))::int as seconds from ${instanceJobs}
    where lane = 'backup' and kind = 'backup-now' and status = 'done' and started_at is not null order by finished_at desc limit 1`)
  return {
    available: !!newer && helper === 'installed',
    helper,
    pingedAt: row?.at?.toISOString() ?? null,
    backupSeconds: backup.rows[0]?.seconds ?? null,
    job: id ? (await readJob(fastify.db, id))?.view ?? null : null,
    // (0.10.0, K1f) an open update's last word, and the last check on it, for "Check on the update"
    ...(open ? await quietOf(fastify) : {}),
  }
}

async function quietOf(fastify: FastifyInstance) {
  const open = await openUpdate(fastify)
  if (!open || open.job.kind !== 'update') return {}
  const check = await lastCheck(fastify)
  return { quietSince: open.heardAt.toISOString(), checkedAt: check && Date.parse(check.at) >= open.job.createdAt.getTime() ? check.at : null }
}

/** Whether the helper answered a ping in the last ten minutes (Update now needs one: it's about to be relied on for an hour). */
export async function pingedRecently(fastify: FastifyInstance) {
  const [row] = await fastify.db.select({ at: hostState.lastPingAt }).from(hostState).where(eq(hostState.id, 1)).limit(1)
  return !!row?.at && Date.now() - row.at.getTime() < 10 * 60_000
}

/** The newest release this instance knows of, as GET /api/instance/version says it (kept by the check, from either source). */
export async function newestKnown(fastify: FastifyInstance) {
  const s = await getInstanceSettings(fastify.db)
  return s.versionCheck ? s.latestVersion : null
}
