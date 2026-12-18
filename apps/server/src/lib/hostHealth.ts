import type { FastifyInstance } from 'fastify'
import { readFile } from 'node:fs/promises'
import net from 'node:net'
import tls from 'node:tls'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import { tk, nextServerMemory, REDIS_FULL_PERCENT, REDIS_WARN_PERCENT, HostServiceIds as HOST_SERVICE_IDS, type ServerMemoryRaise, type HostCertificate, type HostCheck, type HostErrorLine, type HostErrorsView, type HostHealthView, type HostProblem, type HostService, type HostServiceId, type HostServiceState, type HostView, type JobView } from '@slandr/shared'
import { config } from '../config.js'
import { instanceBackups, instanceJobs } from '../db/index.js'
import { readJob } from './jobs.js'
import { freeSpace } from './storage.js'
import { readBackupSettings, serviceRunning } from './backups.js'
import { availability, hostView } from './hostHelper.js'
import { errorCount, recentErrors } from './errorLog.js'
import { roomService } from './voice.js'
import { METER_LAYERS, meterIn, meterOn, meterSilentNow, meterState } from './meter.js'
import { cleanLine } from './logClean.js'
import { videoQueueView } from './videoQueue.js'
import { videoServiceAnswers } from './video.js'
import { Refusal } from './i18n.js'
import { stillUnderEarlier } from './rootSecret.js'

/**
 * Instance admin → Health (0.9.18): how the instance is, seen from inside the server, and, with the host helper, from
 * the machine. The server asks each service itself over the Compose network, which needs no helper and works on a
 * one-click platform too: Postgres and Redis (a query, a ping), the web server (web:80/nginx-health), Caddy (a
 * connection to caddy:443, then its certificate for the site's name), the tunnel (TUNNEL_READY_URL), LiveKit (its
 * address, here or elsewhere, and the calls in it), the backup service (by its reports), the disk (lib/storage.ts), the
 * machine's memory (/proc/meminfo, which a container reads as the machine's) and its own against its container's limit
 * (the cgroup's memory.max), and its own errors (lib/errorLog.ts). What only the machine knows (whether a container is
 * running, healthy, or was stopped for using too much memory) comes from deploy/slandr doctor's last run through the
 * helper (lib/hostHelper.ts), every six hours or on Check now. What it can't see: a container's state without the
 * helper (a stopped one simply doesn't answer), LiveKit's memory, and whether voice is reachable from outside, which
 * the Creator's own browser tests (the client's VoiceCheck). Every read has a deadline and the whole look has one, so a
 * Postgres or Redis that hangs makes those rows say so rather than hanging the page, or Home.
 */

// Each probe's longest wait; past SLOW_MS an answer counts as slow
const TIMEOUT_MS = 3000
const SLOW_MS = 1500
// The whole look's longest wait: past it, the page is told Health couldn't be put together (and Home shows nothing)
const LOOK_MS = 5000
// The view is kept this long: the page and Home ask often, the probes needn't run each time
const KEEP_MS = 15_000
// doctor's word on a container counts this long once the service answers the server again (an out-of-memory stop
// Docker recovered from, say); a problem in its other checks, until the next run is due
const DOCKER_FRESH_MS = 3600_000
const DOCTOR_FRESH_MS = 7 * 3600_000
// The helper pings every six hours: quiet past this, Health says so
const HELPER_QUIET_MS = 7 * 3600_000
const DAY_MS = 86_400_000
// cloudflared's readiness (1.0.0): its metrics' address on the tunnel's network, which only the server and cloudflared
// join (deploy/compose.yml, its --metrics and health check; deploy/tunnel.sh; templates.test.sh checks they agree)
const TUNNEL_READY_URL = 'http://cloudflared-metrics:2000/ready'

/** The setup this server is in, from its settings: under Compose, and which of the guide's profiles run. */
function setup() {
  const profiles = (process.env.COMPOSE_PROFILES ?? '').split(',').map((p) => p.trim()).filter(Boolean)
  const compose = !!config.HELPER_DIR || process.env.COMPOSE_PROFILES !== undefined
  const host = (() => { try { return new URL(config.LIVEKIT_HOST).hostname } catch { return '' } })()
  const voiceHere = profiles.includes('voice') || (!compose && /^(localhost|127\.0\.0\.1|::1|172\.17\.0\.1|livekit)$/.test(host))
  let domain = process.env.DOMAIN?.trim() || ''
  let https = false
  try {
    const u = new URL(config.CLIENT_URL)
    https = u.protocol === 'https:'
    domain ||= u.hostname
  } catch { /* development's address */ }
  return { compose, profiles, caddy: profiles.includes('caddy'), tunnel: profiles.includes('tunnel'), voiceHere, domain, https }
}

/** `work`, or `fallback` once `ms` have gone by (what it does after that is nobody's: its failure is swallowed). */
export function withDeadline<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  work.catch(() => {})
  return Promise.race([work, new Promise<T>((ok) => setTimeout(() => ok(fallback), ms).unref())]).catch(() => fallback)
}

async function timed<T>(fn: () => Promise<T>): Promise<{ ok: true; ms: number; value: T } | { ok: false; ms: null; error: string }> {
  const t = performance.now()
  try {
    const work = fn()
    work.catch(() => {})
    const value = await Promise.race([work, new Promise<never>((_, no) => setTimeout(() => no(new Error('no answer in 3 seconds')), TIMEOUT_MS).unref())])
    return { ok: true, ms: Math.round(performance.now() - t), value }
  } catch (err) {
    return { ok: false, ms: null, error: err instanceof Error ? err.message : String(err) }
  }
}

/** An HTTP GET that must answer 2xx; its text (at most 4 KB). */
async function get(url: string) {
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'manual' })
  const text = (await res.text()).slice(0, 4096)
  if (!res.ok) throw new Error(`answered ${res.status}`)
  return text
}

/** Whether `host:port` takes a connection (Caddy's liveness, apart from whether it has a certificate to hand out). */
function connects(host: string, port: number) {
  return new Promise<true>((resolve, reject) => {
    const socket = net.connect({ host, port, timeout: TIMEOUT_MS }, () => { socket.destroy(); resolve(true) })
    socket.on('timeout', () => { socket.destroy(); reject(new Error('no answer in 3 seconds')) })
    socket.on('error', reject)
  })
}

/**
 * The TLS certificate `host:443` hands out for `name`: when it ends, who issued it, and, when browsers wouldn't trust
 * it, why (Node's word: self-signed, an issuer it doesn't know such as Let's Encrypt's staging, a broken chain, another
 * name). Read without refusing an untrusted one, so it can be described.
 */
function certificateAt(host: string, name: string) {
  return new Promise<{ endsAt: Date; issuer: string | null; untrusted: string | null }>((resolve, reject) => {
    // nosemgrep: problem-based-packs.insecure-transport.js-node.bypass-tls-verification.bypass-tls-verification (Health reads the certificate to describe it; nothing is sent or trusted on this socket)
    const socket = tls.connect({ host, port: 443, servername: name, rejectUnauthorized: false, timeout: TIMEOUT_MS }, () => {
      const cert = socket.getPeerCertificate()
      const chain = socket.authorized ? null : (typeof socket.authorizationError === 'string' ? socket.authorizationError : (socket.authorizationError as Error | undefined)?.message ?? 'UNTRUSTED')
      socket.end()
      if (!cert?.valid_to) return reject(new Error('no certificate'))
      const wrongName = tls.checkServerIdentity(name, cert)
      const issuer = cert.issuer?.O ?? cert.issuer?.CN ?? null
      resolve({
        endsAt: new Date(cert.valid_to),
        issuer: typeof issuer === 'string' ? issuer : Array.isArray(issuer) ? issuer[0] ?? null : null,
        untrusted: chain ?? (wrongName ? 'ERR_TLS_CERT_ALTNAME_INVALID' : null),
      })
    })
    socket.on('timeout', () => { socket.destroy(); reject(new Error('no answer in 3 seconds')) })
    socket.on('error', reject)
  })
}

async function readNumber(file: string) {
  const raw = (await readFile(file, 'utf8').catch(() => '')).trim()
  return /^\d+$/.test(raw) ? Number(raw) : null
}

/**
 * What the server holds of its container's limit (0.10.2), from the texts of its cgroup's memory.current and
 * memory.stat: everything charged to it, less the file cache the kernel gives back when memory is wanted (`file`
 * less `shmem`, `file_dirty` and `file_writeback`: tmpfs and shared memory are counted in `file` and can't be dropped,
 * and neither can a file's pages not yet written to disk, until they are; read S3). memory.current alone counts
 * every file the container read or wrote lately, so a server that serves uploads from its disk read near its limit
 * with nothing held. Never below 0; memory.current as it is when memory.stat can't be read; null when neither can.
 */
export function serverMemoryUsed(current: string, stat: string): number | null {
  const all = /^\d+$/.test(current.trim()) ? Number(current.trim()) : null
  if (all === null) return null
  const of = (key: string) => Number(new RegExp(`^${key} (\\d+)$`, 'm').exec(stat)?.[1] ?? 0)
  const cache = Math.max(0, of('file') - of('shmem') - of('file_dirty') - of('file_writeback'))
  return Math.max(0, all - cache)
}

/** The machine's memory, and the server's own against its container's limit (none outside a container that sets one). */
export async function memory(): Promise<HostHealthView['memory']> {
  const info = await readFile('/proc/meminfo', 'utf8').catch(() => '')
  const kb = (key: string) => { const m = new RegExp(`^${key}:\\s+(\\d+) kB`, 'm').exec(info); return m ? Number(m[1]) * 1024 : null }
  const total = kb('MemTotal'), available = kb('MemAvailable')
  // This process's cgroup (v2): "0::/" in a container, a slice of the session outside one
  const group = /^0::(\/.*)$/m.exec(await readFile('/proc/self/cgroup', 'utf8').catch(() => ''))?.[1] ?? '/'
  const base = `/sys/fs/cgroup${group === '/' ? '' : group}`
  const limit = await readNumber(`${base}/memory.max`)
  // (without the file cache, 0.10.2: serverMemoryUsed)
  const current = limit ? serverMemoryUsed(await readFile(`${base}/memory.current`, 'utf8').catch(() => ''), await readFile(`${base}/memory.stat`, 'utf8').catch(() => '')) : null
  return {
    machine: total && available !== null ? { total, available } : null,
    server: { used: current ?? process.memoryUsage().rss, limit },
  }
}

/** When the nightly backup next runs: today's HH:MM in UTC, or tomorrow's once it has passed. */
function nextNightly(timeUtc: string) {
  const [h, m] = timeUtc.split(':').map(Number)
  const now = new Date()
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m))
  if (at.getTime() <= now.getTime()) at.setUTCDate(at.getUTCDate() + 1)
  return at.toISOString()
}

/**
 * doctor's word on each container (its "containers" checks, deploy/slandr): running (and healthy), running but
 * unhealthy, stopped for using too much memory, or stopped. Whether Redis asks for its password is in an area of its
 * own ("redis"), which problemsOf reads.
 */
export function containersOf(checks: HostCheck[]): Map<string, { state: 'running' | 'unhealthy' | 'oom' | 'stopped'; text: string }> {
  const out = new Map<string, { state: 'running' | 'unhealthy' | 'oom' | 'stopped'; text: string }>()
  for (const c of checks) {
    if (c.area !== 'containers') continue
    const m = /^([a-z][a-z0-9-]{0,30}) (.*)$/.exec(c.text)
    if (!m) continue
    const [, name, rest] = m
    const state = /^was stopped for using too much memory/.test(rest) ? 'oom'
      : /^is running but unhealthy/.test(rest) ? 'unhealthy'
        : /^is running/.test(rest) ? 'running'
          : /^(isn't running|is (exited|dead|created|paused|restarting|removing))/.test(rest) ? 'stopped'
            : null
    // An out-of-memory stop outranks the line that says it's running again
    if (state && !(out.get(name)?.state === 'oom' && state === 'running')) out.set(name, { state, text: c.text })
  }
  return out
}

let kept: { at: number; view: HostHealthView } | null = null
let running: Promise<HostHealthView> | null = null
// The services that were slow at the last look: slow twice in a row is a problem, once is a moment
let slowBefore = new Set<HostServiceId>()

/** Asking for Health took longer than its deadline: Postgres or Redis may be hanging. */
export class HealthTooSlow extends Refusal {
  constructor() { super(tk('Health couldn’t be put together in 5 seconds: the database or Redis may not be answering. On the machine: deploy/slandr doctor')) }
}

/** Forget the view kept (a check finished, a restart asked for): the next look asks every service again. */
export function forgetHealth() {
  kept = null
}

/**
 * Health as it is now (kept for 15 seconds unless `fresh`; one look at a time). A look that outlasts its deadline
 * rejects with HealthTooSlow, and the next caller starts a new one: a stuck look is never handed on.
 */
/**
 * Redis's memory from its INFO memory (0.10.0, F7): what it uses, and its maxmemory (null for none, read from Redis,
 * whatever started it). Its most only under noeviction, Slandr's own: a Redis that evicts at its most (an LRU or LFU
 * policy, a self-hoster's own or a managed one) sits near it for good and never refuses, so Health calls it neither full
 * nor nearly (fix round 1).
 */
export function redisMemoryOf(info: string) {
  const evicts = (/^maxmemory_policy:(\S+)/m.exec(info)?.[1] ?? 'noeviction') !== 'noeviction'
  return { used: Number(/^used_memory:(\d+)/m.exec(info)?.[1] ?? 0), max: evicts ? null : Number(/^maxmemory:(\d+)/m.exec(info)?.[1] ?? 0) || null }
}

export async function hostHealth(fastify: FastifyInstance, { fresh = false } = {}): Promise<HostHealthView> {
  if (!fresh && kept && Date.now() - kept.at < KEEP_MS) return kept.view
  if (!running) {
    const look1 = look(fastify).then((view) => { kept = { at: Date.now(), view }; return view })
    look1.catch(() => {})
    const timeout = new Promise<never>((_, no) => setTimeout(() => no(new HealthTooSlow()), LOOK_MS).unref())
    running = Promise.race([look1, timeout]).finally(() => { running = null })
  }
  return running
}

/**
 * What Home's Instance health card shows of Health: the problems of the view kept (looked again in the background
 * once it's old), and on the first look, the look itself if it's done within 2 seconds; otherwise nothing yet.
 */
export async function healthProblems(fastify: FastifyInstance): Promise<HostProblem[]> {
  const background = () => hostHealth(fastify).catch((err) => { fastify.log.warn({ err }, 'looking at the instance’s health failed') })
  if (kept) {
    if (Date.now() - kept.at >= KEEP_MS) void background()
    return kept.view.problems
  }
  const view = await withDeadline(hostHealth(fastify).catch(() => null), 2000, null)
  return view?.problems ?? []
}

async function look(fastify: FastifyInstance): Promise<HostHealthView> {
  const s = setup()
  const avail = await availability()
  // The helper's state from its files; what the database keeps of it (doctor's last run, the job) within its deadline
  const host = await withDeadline<HostView>(hostView(fastify), 2500, { helper: avail.state, answeredAt: null, version: null, machine: null, doctor: null, job: null })
  const installed = host.helper === 'installed'
  const doctorAt = host.doctor ? new Date(host.doctor.at) : null
  const docker = installed && host.doctor ? containersOf(host.doctor.checks) : new Map()
  const dockerFresh = !!doctorAt && Date.now() - doctorAt.getTime() < DOCKER_FRESH_MS
  const lk = roomService()
  const READ_MS = 2500

  const [pg, pgSize, rd, web, cf, live, rooms, caddyUp, cert, backups, newest, mem, room, serverErrors, lastEventRaw, read] = await Promise.all([
    // Postgres: a query that does nothing, for whether it answers and how fast; its size apart, outside that time
    timed(() => fastify.db.execute(sql`select 1`)),
    withDeadline((async () => Number((await fastify.db.execute<{ bytes: string }>(sql`select pg_database_size(current_database())::bigint as bytes`)).rows[0]?.bytes ?? 0))(), READ_MS, null),
    timed(async () => {
      await fastify.redis.ping()
      const info = await fastify.redis.info('memory')
      return redisMemoryOf(info)
    }),
    s.compose ? timed(() => get('http://web:80/nginx-health')) : null,
    s.tunnel ? timed(async () => { const t = await get(TUNNEL_READY_URL); return Number((JSON.parse(t) as { readyConnections?: number }).readyConnections ?? 0) }) : null,
    config.VOICE ? timed(() => get(config.LIVEKIT_HOST.replace(/\/$/, '') + '/')) : null,
    lk ? timed(async () => (await lk.listRooms()).filter((r) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(r.name))) : null,
    // Caddy: that it takes connections, and apart from that, the certificate it hands out (none yet is its own trouble)
    s.caddy ? timed(() => connects('caddy', 443)) : null,
    s.tunnel ? null
      : s.caddy ? timed(() => certificateAt('caddy', s.domain))
        : s.compose && s.https && s.domain ? timed(() => certificateAt(s.domain, s.domain)) : null,
    withDeadline(readBackupSettings(fastify.db).then((b) => b as Awaited<ReturnType<typeof readBackupSettings>> | null), READ_MS, null),
    withDeadline(fastify.db.select({ at: instanceBackups.createdAt }).from(instanceBackups)
      .where(eq(instanceBackups.complete, true)).orderBy(desc(instanceBackups.createdAt)).limit(1).then((r) => r[0]?.at ?? null), READ_MS, null),
    memory(),
    withDeadline(freeSpace(fastify), READ_MS, null),
    withDeadline(errorCount(fastify.redis), READ_MS, null),
    config.VOICE ? withDeadline(fastify.redis.get(VOICE_EVENT_KEY), READ_MS, null) : null,
    withDeadline(servicesRead(fastify), READ_MS, []),
  ])
  const lastEventAt = lastEventRaw && /^\d+$/.test(lastEventRaw) ? new Date(Number(lastEventRaw)).toISOString() : null

  // A service's state: the server's answer now, and doctor's word on its container (the helper's last check)
  const stateOf = (id: HostServiceId, probe: { ok: boolean; ms: number | null } | null): HostServiceState => {
    const d = docker.get(id)
    if (probe && !probe.ok) return d && d.state !== 'running' ? d.state : 'no-answer'
    if (d && dockerFresh && (d.state === 'oom' || d.state === 'unhealthy')) return d.state
    if (probe?.ms !== null && probe?.ms !== undefined && probe.ms > SLOW_MS) return 'slow'
    if (!probe && d) return d.state
    // It answers now, and Docker had it (running, or since started again): running; without the helper's word, it answers
    return d ? 'running' : 'answers'
  }
  // The video meter (0.10.0, K11) runs as a container of its own where Compose runs it: beside LiveKit here, or with a
  // LiveKit elsewhere once deploy/voice.sh meter on added its profile
  const meterHere = meterOn() && s.compose && (s.voiceHere || s.profiles.includes('meter'))
  const restartable = (id: HostServiceId) => id === 'server' || (installed && (id !== 'livekit' || s.voiceHere) && (id !== 'meter' || meterHere))
  const row = (id: HostServiceId, probe: { ok: boolean; ms: number | null } | null, more: Partial<HostService> = {}): HostService => ({
    id, state: stateOf(id, probe), ms: probe?.ms ?? null,
    docker: docker.get(id) && doctorAt ? { text: docker.get(id)!.text, at: doctorAt.toISOString() } : null,
    restart: restartable(id), logs: id === 'server' || (installed && (id !== 'livekit' || s.voiceHere) && (id !== 'meter' || meterHere)), ...more,
  })

  const services: HostService[] = [{ ...row('server', { ok: true, ms: null }), state: 'running', upSeconds: Math.round(process.uptime()) }]
  if (web) services.push(row('web', web))
  services.push(row('postgres', pg, { bytes: pg.ok ? pgSize : null }), row('redis', rd, { bytes: rd.ok ? rd.value.used : null, maxBytes: rd.ok ? rd.value.max : null }))
  const meterNow = config.VOICE ? await meterState(fastify) : 'off'
  if (live) {
    const r = rooms?.ok ? rooms.value : null
    // People, not the video meter (0.10.0, K11): LiveKit counts its hidden listeners in each call it's in, one a layer
    const metered = r ? await meterIn(fastify) : new Set<string>()
    services.push(row('livekit', live, { calls: r ? r.length : null, people: r ? r.reduce((n, x) => n + Math.max(0, x.numParticipants - (metered.has(x.name) ? METER_LAYERS : 0)), 0) : null, meter: meterNow }))
  }
  // The video meter's own row (k11d): its container as Docker sees it (the helper), and what it found; no probe of its
  // own (it has no address: it asks the server, which Health's video-meter problem reads)
  if (meterHere) services.push(row('meter', null, { meter: meterNow }))
  if (s.caddy) services.push(row('caddy', caddyUp))
  if (cf) services.push(row('cloudflared', cf, { connections: cf.ok ? cf.value : null }))
  if (s.compose || backups?.serviceSeenAt) {
    const up = !!backups && serviceRunning(backups.serviceSeenAt)
    services.push({
      ...row('backup', null),
      state: up ? stateOf('backup', { ok: true, ms: null }) : stateOf('backup', { ok: false, ms: null }),
      lastAt: newest?.toISOString() ?? null,
      nextAt: up && backups?.nightly ? nextNightly(backups.timeUtc) : null,
    })
  }

  let certificate: HostCertificate | null = null
  if (s.tunnel && s.domain) certificate = { by: 'cloudflare', domain: s.domain, endsAt: null, daysLeft: null, issuer: 'Cloudflare', error: null, untrusted: null }
  else if (cert) {
    const by = s.caddy ? 'caddy' as const : 'outside' as const
    certificate = cert.ok
      ? { by, domain: s.domain, endsAt: cert.value.endsAt.toISOString(), daysLeft: Math.floor((cert.value.endsAt.getTime() - Date.now()) / DAY_MS), issuer: cert.value.issuer, error: null, untrusted: cert.value.untrusted }
      : {
          by, domain: s.domain, endsAt: null, daysLeft: null, issuer: null, untrusted: null,
          // Caddy answering but handing out nothing for the domain: it has no certificate yet (the domain doesn't point
          // here, or Let's Encrypt can't reach it); otherwise why the connection failed
          error: by === 'caddy' && caddyUp?.ok ? 'no certificate yet: check the domain points here' : cleanLine(cert.error),
        }
  }

  const voice: HostHealthView['voice'] = live
    ? {
        where: s.voiceHere ? 'here' : 'elsewhere',
        address: (() => { try { return new URL(config.LIVEKIT_HOST).host } catch { return config.LIVEKIT_HOST } })(),
        state: !live.ok ? 'no-answer' : live.ms > SLOW_MS ? 'slow' : 'answers',
        ms: live.ok ? live.ms : null,
        lastEventAt,
      }
    : null

  const disk = room?.least ? { free: room.least.free, total: room.least.total, low: room.low } : null
  // Videos waiting their turn (0.9.19, part twelve): read within the look's time, or none shown
  const videos = await withDeadline(videoQueueView(fastify), TIMEOUT_MS, { waiting: 0, preparing: 0, oldestAt: null, bytes: 0, capBytes: 0, lanes: 0, failedToday: 0 })
  const view: HostHealthView = {
    helper: host.helper, answeredAt: host.answeredAt, doctorAt: doctorAt?.toISOString() ?? null, job: host.job,
    checkedAt: new Date().toISOString(), services, certificate, voice, memory: mem, disk,
    errors: { server: serverErrors ?? 0, services: read }, videos, problems: [],
  }
  const checks = installed && host.doctor && doctorAt && Date.now() - doctorAt.getTime() < DOCTOR_FRESH_MS ? host.doctor.checks : []
  // Values still under an earlier root secret (0.10.0, S97): only with BETTER_AUTH_PREVIOUS_SECRETS set, within the look's time
  const earlier = await withDeadline(stillUnderEarlier(fastify.db).catch(() => 0), TIMEOUT_MS, 0)
  // The video service (0.10.0, lib/video.ts): asked within the look's time, else its last answer; null where there's none
  const videoService = await videoServiceAnswers(TIMEOUT_MS)
  view.problems = problemsOf(view, checks, slowBefore, earlier, videoService, await meterSilentNow(fastify).catch(() => false))
  slowBefore = new Set(services.filter((x) => x.state === 'slow').map((x) => x.id))
  return view
}

const SERVICE_RANK: Record<string, number> = { 'no-answer': 0, stopped: 0, oom: 0, unhealthy: 1, slow: 4 }

/** What the scripts' last start made of Slandr's own database role (compose.yml passes SLANDR_DB_ROLE_STEP on), if not done. */
export function dbRoleProblem(step = process.env.SLANDR_DB_ROLE_STEP ?? ''): Extract<HostProblem, { kind: 'database-role' }> | null {
  return step === 'failed' || step === 'superuser' ? { kind: 'database-role', step } : null
}

/**
 * How the server's memory limit is raised here (0.10.2), from what the server's container was started with:
 * HELPER_DIR (deploy/compose.yml alone sets it) is `deploy`; a Compose file that isn't CasaOS's or umbrelOS's
 * (COMPOSE_PROFILES is set by every template; SLANDR_INSTALL names those two) is `platform`; anything else, where the
 * limit isn't Slandr's setting, is `elsewhere`.
 */
export function memoryRaiseHow(env: { helperDir?: string; profiles?: string; install?: string } = { helperDir: config.HELPER_DIR, profiles: process.env.COMPOSE_PROFILES, install: process.env.SLANDR_INSTALL }): ServerMemoryRaise['how'] {
  if (env.helperDir) return 'deploy'
  if (env.profiles === undefined) return 'elsewhere'
  return ['casaos', 'umbrel'].includes((env.install ?? '').trim().toLowerCase()) ? 'elsewhere' : 'platform'
}

/** What the machine must still have available once a higher limit were used in full: a tenth of its memory, and 256 MiB */
const MACHINE_ROOM_BYTES = 256 * 1024 ** 2

/**
 * The server near its memory limit (over 90% of it), with what would help (0.10.2): the next size up and how it is
 * set here, when the machine would still have room after the server used the whole raise; otherwise the machine's
 * own total and available, since a higher limit on a short machine only moves where memory runs out. Null under 90%
 * or with no limit.
 */
export function serverMemoryProblem(m: HostHealthView['memory'], how: ServerMemoryRaise['how']): Extract<HostProblem, { kind: 'memory' }> | null {
  const { used, limit } = m.server
  if (!limit || used / limit <= 0.9) return null
  const base = { kind: 'memory' as const, of: 'server' as const, percent: Math.min(100, Math.round(used / limit * 100)), limit }
  const next = nextServerMemory(limit)
  const after = m.machine ? m.machine.available - (next ? next.bytes - limit : 0) : null
  if (m.machine && after !== null && after < Math.max(m.machine.total * 0.1, MACHINE_ROOM_BYTES)) return { ...base, machine: { total: m.machine.total, available: m.machine.available } }
  return { ...base, raise: next ? { how, to: next.size } : { how } }
}

/**
 * What needs the Creator, worst first. A service slow to answer is a problem only when it was slow at the look before
 * too (`slowBefore`): one slow answer is a busy moment, two in a row (15 seconds or more apart) is worth a look.
 */
export function problemsOf(view: HostHealthView, checks: HostCheck[], slowBefore: Set<HostServiceId> = new Set(), earlierSecret = 0, videoService: boolean | null = null, meterSilent = false, raiseHow: ServerMemoryRaise['how'] = memoryRaiseHow()): HostProblem[] {
  const ranked: [number, HostProblem][] = []
  // The video service not answering (0.10.0): every video is refused meanwhile, beside a stopped service
  if (videoService === false) ranked.push([1, { kind: 'video-service' }])
  // The video meter silent during a call it should watch (0.10.0, K11): beside the video service; not when its row
  // already says its container is stopped (that problem says it)
  const meterRow = view.services.find((x) => x.id === 'meter')
  if (meterSilent && !(meterRow && meterRow.state in SERVICE_RANK)) ranked.push([1, { kind: 'video-meter' }])
  if (earlierSecret > 0) ranked.push([2, { kind: 'earlier-secret', count: earlierSecret }])
  for (const s of view.services) {
    if (s.id === 'server' || !(s.state in SERVICE_RANK)) continue
    if (s.state === 'slow' && !slowBefore.has(s.id)) continue
    ranked.push([SERVICE_RANK[s.state], { kind: 'service', service: s.id, state: s.state as Extract<HostProblem, { kind: 'service' }>['state'], at: s.docker?.at ?? null }])
  }
  const c = view.certificate
  if (c && c.by !== 'cloudflare') {
    const ended = c.daysLeft !== null && c.daysLeft < 0
    const missing = !!c.error && c.error.startsWith('no certificate yet')
    if (ended || missing || c.untrusted || (c.daysLeft !== null && c.daysLeft < 14)) {
      ranked.push([ended || missing || c.untrusted ? 0 : 2, { kind: 'certificate', by: c.by, domain: c.domain, daysLeft: c.daysLeft, untrusted: c.untrusted, missing }])
    }
  }
  // doctor's ✗ checks about anything but the containers (above) and the backups (their own rows), three at most. Redis
  // answering without its password (0.10.0, its own area) always shows, next to a stopped service: anyone on the
  // machine or the Compose network can then read and write what it holds
  let shown = 0
  for (const ch of checks) {
    if (ch.level !== 'bad' || ch.area === 'containers' || ch.area === 'backups') continue
    if (ch.area === 'redis') ranked.push([1, { kind: 'check', text: ch.text }])
    else if (shown++ < 3) ranked.push([3, { kind: 'check', text: ch.text }])
  }
  const m = view.memory
  const role = dbRoleProblem()
  if (role) ranked.push([role.step === 'superuser' ? 1 : 2, role])
  if (m.machine && m.machine.available / m.machine.total < 0.1) ranked.push([5, { kind: 'memory', of: 'machine', percent: Math.round((1 - m.machine.available / m.machine.total) * 100) }])
  // The server near its limit, with what would help (0.10.2)
  const own = serverMemoryProblem(m, raiseHow)
  if (own) ranked.push([5, own])
  // Redis near its maxmemory (0.10.0, F7, S47): a warning from REDIS_WARN_PERCENT; full, beside a stopped service
  const redis = view.services.find((x) => x.id === 'redis')
  if (redis?.bytes && redis.maxBytes) {
    const percent = Math.floor(redis.bytes / redis.maxBytes * 100)
    if (percent >= REDIS_WARN_PERCENT) ranked.push([percent >= REDIS_FULL_PERCENT ? 1 : 5, { kind: 'memory', of: 'redis', percent }])
  }
  if (view.helper === 'installed' && (!view.answeredAt || Date.now() - new Date(view.answeredAt).getTime() > HELPER_QUIET_MS)) ranked.push([6, { kind: 'helper', answeredAt: view.answeredAt }])
  return ranked.sort((a, b) => a[0] - b[0]).map(([, p]) => p)
}

// ---------------------------------------------------------------- Recent errors

/** When LiveKit last told the server of anything in a call (its webhook, routes/voice), in milliseconds. */
export const VOICE_EVENT_KEY = 'slandr:voice:event-at'

const STAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\s+/
const WARN_WORDS = /"level":(?:40|"warn(?:ing)?")|\b(?:warn|warning|wrn)\b|\[warn\]/i
const ERROR_WORDS = /"level":(?:50|60|"(?:error|fatal|panic)")|\b(?:error|err|fatal|panic|crit|critical|alert|emerg)\b|\[(?:error|crit|alert|emerg)\]/i

/**
 * A log line the helper read (deploy/helper.sh: errors and warnings, Docker's time first, cleaned) as Recent errors
 * shows it: its time, error or warning, and its words (a pino line of the backup service's, its message and error).
 */
export function logLine(raw: string): Omit<HostErrorLine, 'count'> {
  let at: string | null = null
  let text = raw
  const m = STAMP.exec(raw)
  if (m) {
    const d = new Date(m[1])
    if (!Number.isNaN(d.getTime())) at = d.toISOString()
    text = raw.slice(m[0].length)
  }
  let level: HostErrorLine['level'] = ERROR_WORDS.test(text) ? 'error' : WARN_WORDS.test(text) ? 'warn' : 'error'
  if (text.startsWith('{')) {
    try {
      const j = JSON.parse(text) as { level?: unknown; msg?: unknown; err?: { message?: unknown } }
      if (typeof j.level === 'number') level = j.level >= 50 ? 'error' : 'warn'
      const words = [typeof j.msg === 'string' ? j.msg : '', typeof j.err?.message === 'string' && j.err.message !== j.msg ? j.err.message : ''].filter(Boolean).join(': ')
      if (words) text = words
    } catch { /* not JSON after all: the line as it is */ }
  }
  return { at, level, text: cleanLine(text) }
}

/** Lines said again and again in a row, once with how many times (numbers aside: "loss 0.31", "loss 0.29"). */
export function grouped(lines: Omit<HostErrorLine, 'count'>[]): HostErrorLine[] {
  const out: (HostErrorLine & { key: string })[] = []
  for (const l of lines) {
    const key = `${l.level} ${l.text.replace(/\d+(?:\.\d+)?/g, '#')}`
    const last = out[out.length - 1]
    if (last && last.key === key) {
      last.count++
      last.at = l.at ?? last.at
      last.text = l.text
      continue
    }
    out.push({ ...l, count: 1, key })
  }
  return out.map(({ key: _key, ...l }) => l)
}

/** When a log line the helper read was written (Docker's time at its start), or null. */
function stampOf(line: string) {
  const m = STAMP.exec(line)
  const t = m ? new Date(m[1]).getTime() : NaN
  return Number.isNaN(t) ? null : t
}

/** The last time the helper read each service's log in the last day, and how many errors and warnings it found. */
async function servicesRead(fastify: FastifyInstance) {
  const rows = await fastify.db.execute<{ service: string; lines: unknown; finished_at: Date | string }>(sql`
    select distinct on (result->>'service') result->>'service' as service, result->'lines' as lines, finished_at
    from ${instanceJobs}
    where lane = 'host' and kind = 'logs' and status = 'done' and finished_at > now() - interval '1 day' and result ? 'service'
    order by result->>'service', finished_at desc`)
  const out: { service: HostServiceId; count: number; at: string }[] = []
  for (const r of rows.rows) {
    if (!r.service || r.service === 'server' || !(HOST_SERVICE_IDS as readonly string[]).includes(r.service)) continue
    const finished = new Date(r.finished_at)
    const since = finished.getTime() - DAY_MS
    const lines = Array.isArray(r.lines) ? r.lines : []
    const count = lines.filter((l) => typeof l === 'string' && (stampOf(l) ?? since) >= since).length
    out.push({ service: r.service as HostServiceId, count, at: finished.toISOString() })
  }
  return out
}

/** GET /api/instance/host/errors?service=: the server's own from Redis; another's from the helper's last reading. */
export async function errorsView(fastify: FastifyInstance, service: HostServiceId): Promise<HostErrorsView> {
  if (service === 'server') return { service, lines: await withDeadline(recentErrors(fastify.redis), 3000, []), readAt: new Date().toISOString(), job: null }
  const open = await fastify.db.select({ id: instanceJobs.id, payload: instanceJobs.payload }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'host'), eq(instanceJobs.kind, 'logs'), inArray(instanceJobs.status, ['queued', 'running'])))
  const mine = open.find((j) => (j.payload as { service?: string }).service === service)
  const job: JobView | null = mine ? (await readJob(fastify.db, mine.id))?.view ?? null : null
  const [last] = await fastify.db.select({ result: instanceJobs.result, finishedAt: instanceJobs.finishedAt }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'host'), eq(instanceJobs.kind, 'logs'), eq(instanceJobs.status, 'done'), sql`${instanceJobs.result}->>'service' = ${service}`))
    .orderBy(desc(instanceJobs.finishedAt)).limit(1)
  if (!last?.finishedAt) return { service, lines: [], readAt: null, job }
  const since = last.finishedAt.getTime() - DAY_MS
  const raw = (((last.result as { lines?: unknown } | null)?.lines ?? []) as unknown[]).filter((l): l is string => typeof l === 'string')
  const lines = raw.map(logLine).filter((l) => !l.at || new Date(l.at).getTime() >= since)
  return { service, lines: grouped(lines), readAt: last.finishedAt.toISOString(), job }
}
