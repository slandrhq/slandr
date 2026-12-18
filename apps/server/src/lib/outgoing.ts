import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import { isIP } from 'node:net'
import type { FastifyInstance } from 'fastify'
import { and, desc, eq, inArray, notInArray, sql } from 'drizzle-orm'
import {
  WEBHOOK_DELIVERIES_KEPT, WEBHOOK_GIVE_UP_HOURS, WEBHOOK_PAYLOAD_VERSION, WEBHOOK_RETRY_SECONDS, WebhookHeaders,
  inEnglish, type OutgoingWebhookView, type Translate, type WebhookDeliveryView, type WebhookEvent, type WebhookEventData, type WebhookEventName,
} from '@slandr/shared'
import { channels, outgoingWebhooks, servers, user, webhookDeliveries, type OutgoingWebhook, type getDb } from '../db/index.js'
import { config } from '../config.js'
import { auditServer } from './audit.js'
import { getChannelAccess } from './access.js'
import { shutToEveryone } from './overrides.js'
import { remembered } from './outgoingSeen.js'
import { withinLimit } from './rateLimit.js'
import { notify, noticeSubject } from './reports.js'
import { decryptSecret, encryptSecret } from './secrets.js'
import { VERSION } from './version.js'
import { sayFailed } from './stores.js'

type Db = ReturnType<typeof getDb>

/**
 * Outgoing webhooks (0.9.2): the instance calls an address when something
 * happens in a server. Every try checks where the name leads first
 * (checkTarget) and then connects to exactly that address. The other
 * addresses someone types that the server fetches from (an OpenID Connect
 * issuer, the scam sites list: 0.10.0, S103) go through fetchPublic, below,
 * which keeps the same rule.
 *
 * Calls leave from a queue in Redis (a sorted set of what's due), so a slow
 * receiver never holds up the request that caused the event, and a failed
 * call is tried again later: after WEBHOOK_RETRY_SECONDS, then hourly, until
 * the webhook has failed for WEBHOOK_GIVE_UP_HOURS and is turned off.
 */

export const OUTGOING_SECRET = 'outgoing-webhook'
const DUE = 'owh:due'
const jobKey = (id: string) => `owh:job:${id}`
const TIMEOUT_MS = 5000
// How much of an answer is read before hanging up; nothing in it is kept.
const MAX_ANSWER_BYTES = 4096
// Events a webhook may be sent a minute; more are dropped (a flood, or a loop).
const EVENTS_PER_MINUTE = 300

/**
 * How much may wait (0.10.0, F7, S47; decision 1). Before, every event for every webhook waited in Redis with its whole
 * body for 26 hours, bounded only by EVENTS_PER_MINUTE: ten webhooks at a receiver that takes the connection and never
 * answers, sent long messages, filled Redis's 192 MB in minutes, and every other server's calls waited behind them. Now
 * at most WAITING_PER_WEBHOOK calls wait for one webhook, WAITING_PER_SERVER for one server's webhooks together, and
 * WAITING_PER_INSTANCE for the whole instance (about 26 MB of Redis at 4,000-character messages); past any of them an
 * event isn't queued, and its delivery says which (NOT_SENT). The server's share (fix round 3) is so that it takes four
 * servers whose webhooks stop answering to fill the instance's places: with only the instance's, two servers' 20
 * webhooks held all 2,000 for the day their calls are retried, and every other server's events weren't sent. A call
 * waits from its event until it's delivered, given up or its webhook is turned off or gone. The counts are sorted sets
 * beside the queue (ids by when they were queued), trimmed of anything older than a call can wait, so one lost by a
 * crash at the wrong moment frees its place by then.
 */
export const WAITING_PER_WEBHOOK = 100
export const WAITING_PER_SERVER = 500
export const WAITING_PER_INSTANCE = 2_000
export const NOT_SENT = {
  webhook: 'Not sent: too many calls were waiting for this webhook',
  server: 'Not sent: too many calls were waiting for this server’s webhooks',
  instance: 'Not sent: too many calls were waiting on this instance',
  store: 'Not sent: the server couldn’t queue it just now',
} as const
/**
 * The worker (F7): up to IN_FLIGHT calls at once on each server node. A webhook that's answering (its last call went
 * through) has at most IN_FLIGHT_PER_WEBHOOK of them across the nodes; one that hasn't answered yet or whose last call
 * failed, IN_FLIGHT_UNPROVEN; and webhooks whose last call failed share at most IN_FLIGHT_FAILING. So a receiver that
 * never answers (each try held TIMEOUT_MS) holds 2 places, and any number of them hold 10, never the queue, while one
 * that takes a second to answer keeps up with its 5 events a second (fix round 1: held to 2 as well, it fell behind,
 * missed 176 of 450 and ran 44 s late). Free places are
 * filled from what's due every second, as each call ends and as an event is queued, oldest first, past whatever can't
 * have one yet: nothing waits for the slowest of a batch. A call taken is leased for LEASE_MS: one whose node stopped
 * mid-call is due again when its lease ends, so it may arrive twice (a receiver drops it by its id).
 */
export const IN_FLIGHT = 25
export const IN_FLIGHT_PER_WEBHOOK = 10
export const IN_FLIGHT_UNPROVEN = 2
export const IN_FLIGHT_SPARE = 5
export const IN_FLIGHT_FAILING = 10
const LEASE_MS = 120_000
const WAKE_MS = 20
// How far past the due calls the worker looks for ones it may take: past every call the caps let wait, and then some
const SCAN_MOST = 5_000
const RUNNING = 'owh:running'
const WAITING = 'owh:waiting'
const waitingOf = (hookId: string) => `owh:waiting:${hookId}`
const FAILING = 'owh:failing'
// Each webhook's server, written as its calls are queued (fix round 3), so the worker can share places between servers
const SERVER_OF = 'owh:server-of'
// Webhooks whose last call went through (fix round 1): they may have IN_FLIGHT_PER_WEBHOOK calls out, others 2
const ANSWERING = 'owh:answering'
const KEEP_MS = (WEBHOOK_GIVE_UP_HOURS + 2) * 3600_000

// ------------------------------------------------------------------ where it may call

/** An IPv6 address as eight numbers, or null. */
function hextets(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/%.*$/, '')
  const v4 = s.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/)
  if (v4) s = s.slice(0, v4.index) + ((+v4[1] << 8) | +v4[2]).toString(16) + ':' + ((+v4[3] << 8) | +v4[4]).toString(16)
  const [head, tail] = s.split('::')
  const a = head ? head.split(':') : [], b = tail !== undefined && tail ? tail.split(':') : []
  if (tail === undefined && a.length !== 8) return null
  const all = [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b].map((h) => parseInt(h, 16))
  return all.length === 8 && all.every((n) => n >= 0 && n <= 0xffff) ? all : null
}

function publicV4(ip: string) {
  const [a, b, c] = ip.split('.').map(Number)
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false
  if (a === 100 && b >= 64 && b <= 127) return false
  if (a === 169 && b === 254) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false
  if (a === 203 && b === 0 && c === 113) return false
  return true
}

/** Whether an address is out on the internet: not this machine, a private network, link-local or reserved. */
export function isPublicAddress(ip: string): boolean {
  if (isIP(ip) === 4) return publicV4(ip)
  const h = hextets(ip)
  if (!h) return false
  // An IPv4 address inside an IPv6 one (mapped, compatible, NAT64) is judged as that IPv4 address.
  const inner = `${h[6] >> 8}.${h[6] & 255}.${h[7] >> 8}.${h[7] & 255}`
  if (h.slice(0, 5).every((n) => n === 0) && (h[5] === 0xffff || h[5] === 0)) return h[5] === 0xffff && publicV4(inner)
  if (h[0] === 0x64 && h[1] === 0xff9b) return false
  // (1.0.0, review B N1) 6to4 is judged by the IPv4 address it carries; SIIT's ::ffff:0:0/96, site-local fec0::/10,
  // the discard prefix 100::/64 and Teredo 2001::/32 reach something only on a host with routes for them: never public
  if (h[0] === 0x2002) return publicV4(`${h[1] >> 8}.${h[1] & 255}.${h[2] >> 8}.${h[2] & 255}`)
  if (h.slice(0, 4).every((n) => n === 0) && h[4] === 0xffff && h[5] === 0) return false
  if ((h[0] & 0xffc0) === 0xfec0) return false
  if (h[0] === 0x100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return false
  if (h[0] === 0x2001 && h[1] === 0) return false
  if ((h[0] & 0xfe00) === 0xfc00) return false // unique local
  if ((h[0] & 0xffc0) === 0xfe80) return false // link-local
  if ((h[0] & 0xff00) === 0xff00) return false // multicast
  if (h[0] === 0x2001 && h[1] === 0xdb8) return false // documentation
  // (1.0.0 fix round 3, read 2 N4) documentation 3fff::/20, ORCHID 2001:10::/28 and 2001:20::/28, benchmarking
  // 2001:2::/48, SRv6 SIDs 5f00::/16: not routed on the internet
  if (h[0] === 0x3fff && (h[1] & 0xf000) === 0) return false
  if (h[0] === 0x2001 && ((h[1] & 0xfff0) === 0x10 || (h[1] & 0xfff0) === 0x20 || (h[1] === 2 && h[2] === 0))) return false
  if (h[0] === 0x5f00) return false
  return true
}

/** checkTarget's answer when the lookup, a wait for one of its pool's slots included, ran past its deadline (1.0.0) */
export const NAME_TOO_SLOW = 'The name took too long to look up'

export type Target = { ok: true; url: URL; address: string; family: 4 | 6 } | { ok: false; error: string }

/**
 * Where a webhook's address leads, checked before every try: HTTPS, no
 * sign-in in the address, and every address its name has must be public.
 * Outside production (or with WEBHOOK_TEST_ENDPOINTS=on, as CI sets for the
 * suites), this machine by `localhost` or `127.0.0.1` is allowed over HTTP, so
 * a receiver can be tried in development; nothing else private is.
 */
// How long a webhook's address may take to look up (1.0.0, review B S2): at the routes, at each try (then the call has
// its own TIMEOUT_MS) and for the test call. Its lookups count in LOOKUPS_AT_ONCE, below, apart from fetchPublic's.
export const LOOKUP_MS = 3000

export async function checkTarget(raw: string, deadline = Date.now() + LOOKUP_MS): Promise<Target> {
  let url: URL
  try { url = new URL(raw) } catch { return { ok: false, error: 'Not an address' } }
  if (url.username || url.password) return { ok: false, error: 'Refused: the address carries a sign-in' }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const devLoopback = config.WEBHOOK_TEST_ENDPOINTS === 'on' && (host === 'localhost' || host === '127.0.0.1')
  if (url.protocol !== 'https:' && !(devLoopback && url.protocol === 'http:')) return { ok: false, error: 'Refused: HTTPS only' }
  if (devLoopback) return { ok: true, url, address: '127.0.0.1', family: 4 }
  // (with a deadline, 1.0.0: a name whose lookup never answers held one of the resolver's few threads each, unbounded)
  const reach = await reachOf(host, [], deadline, 'webhook')
  if (!reach.ok) return { ok: false, error: reach.why === 'name' ? 'The name can’t be found' : reach.why === 'timeout' ? NAME_TOO_SLOW : 'Refused: a private address' }
  return { ok: true, url, address: reach.address, family: reach.family }
}

/** A host as it's compared with a list of names (OIDC_PRIVATE_ISSUERS): lower case, no brackets, no final dot. */
export const hostKey = (host: string) => host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')

export type Reach = { ok: true; address: string; family: 4 | 6 } | { ok: false; why: 'name' | 'private' | 'timeout' }

// Lookups in progress at once, at most, per pool (0.10.0, Codex F8 C-SHOULD 2; fix round 5, read 4 S1): each holds one
// of the few threads the machine's resolver has (libuv's 4, shared with files, sharp and zlib) until the resolver
// answers, so it keeps its slot until then, the deadline's giving up on it included. A lookup past the cap isn't
// refused at once (fix round 4, read 3 B3: honest bursts of calls were): it waits for a slot until its own deadline.
// So slow or hung names hold at most this many threads per pool, and the server's other lookups and files keep the
// rest (read 4 S1: counting only lookups given up on let names answering in 2.9 s fill them all). Webhooks' addresses
// count apart from fetchPublic's (fix round 3, read 2 S4): any server owner chooses a webhook's name, so their slow
// names can't take the slots the OIDC check and the scam-site list need. A name already being looked up in a pool is
// waited on, not looked up again, so one busy webhook takes one slot.
const LOOKUPS_AT_ONCE = 2
type LookupPool = 'fetch' | 'webhook'
type Found = { address: string; family: number }[] | 'name'
type Pool = { running: number; waiting: (() => void)[]; byName: Map<string, Promise<Found>> }
const pools: Record<LookupPool, Pool> = {
  fetch: { running: 0, waiting: [], byName: new Map() },
  webhook: { running: 0, waiting: [], byName: new Map() },
}
/** A slot freed: handed straight to the lookup that has waited longest, if one is waiting. */
const freeSlot = (p: Pool) => { const next = p.waiting.shift(); if (next) next(); else p.running-- }

/** A name's addresses, or 'name' when it has none, or 'timeout' at `deadline` (a time, Date.now()'s), a slot's wait included. */
async function lookupBy(name: string, deadline: number, pool: LookupPool): Promise<Found | 'timeout'> {
  if (deadline - Date.now() <= 0) return 'timeout'
  const p = pools[pool]
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<'timeout'>((done) => { timer = setTimeout(() => done('timeout'), deadline - Date.now()) })
  try {
    let work = p.byName.get(name)
    if (!work) {
      if (p.running < LOOKUPS_AT_ONCE) p.running++
      else {
        let handed!: () => void
        const slot = new Promise<'slot'>((got) => { handed = () => got('slot') })
        p.waiting.push(handed)
        if (await Promise.race([slot, late]) === 'timeout') {
          const at = p.waiting.indexOf(handed)
          // (still waiting: out of the line; handed a slot in the same moment: passed on)
          if (at >= 0) p.waiting.splice(at, 1)
          else freeSlot(p)
          return 'timeout'
        }
        // (the same name may have started while this one waited: then wait on that, and pass the slot on)
        work = p.byName.get(name)
        if (work) freeSlot(p)
      }
      if (!work) {
        const started: Promise<Found> = lookup(name, { all: true }).then((found) => found, () => 'name' as const)
          .finally(() => { if (p.byName.get(name) === started) p.byName.delete(name); freeSlot(p) })
        p.byName.set(name, started)
        work = started
      }
    }
    return await Promise.race([work, late])
  } finally { clearTimeout(timer) }
}

/**
 * Where a host leads, looked up once: every address its name has must be public, unless it's one of `privateHosts`
 * (names whoever runs the machine allowed). The address given back is the one to connect to, so the name can't lead
 * somewhere else a moment later. With a `deadline` (a time, Date.now()'s: fetchPublic's and the OIDC check's), the
 * lookup ends there, and waits while LOOKUPS_AT_ONCE are in progress in its `pool` (webhooks' checkTarget has its own, 1.0.0).
 */
export async function reachOf(host: string, privateHosts: readonly string[] = [], deadline?: number, pool: LookupPool = 'fetch'): Promise<Reach> {
  const bare = hostKey(host)
  let found: { address: string; family: number }[]
  if (isIP(bare)) found = [{ address: bare, family: isIP(bare) }]
  else if (deadline !== undefined) {
    const got = await lookupBy(bare, deadline, pool)
    if (got === 'name' || got === 'timeout') return { ok: false, why: got }
    found = got
  } else {
    try { found = await lookup(bare, { all: true }) } catch { return { ok: false, why: 'name' } }
  }
  if (!found.length) return { ok: false, why: 'name' }
  if (!privateHosts.includes(bare) && !found.every((f) => isPublicAddress(f.address))) return { ok: false, why: 'private' }
  return { ok: true, address: found[0].address, family: found[0].family === 6 ? 6 : 4 }
}

/** A connection's lookup that answers the address already checked, whatever the name says now. */
const pinnedTo = (address: string, family: 4 | 6) =>
  ((_host: string, opts: { all?: boolean }, cb: (...args: unknown[]) => void) =>
    opts.all ? cb(null, [{ address, family }]) : cb(null, address, family)) as never

// ------------------------------------------------------------------ fetching from an address someone typed (0.10.0, S103)

/** Redirects followed at most, each checked as the first address was. */
export const MAX_REDIRECTS = 4

/**
 * Why fetchPublic didn't fetch: `scheme` (not http(s), or not https where only that will do), `private` (an address
 * not on the open internet, and not allowed by name), `name` (it can't be found), `hops` (more than MAX_REDIRECTS
 * redirects), `size` (more than `max` bytes), `timeout` or `connect`. `url` is the address it was at.
 */
export class NotFetched extends Error {
  constructor(readonly why: 'scheme' | 'private' | 'name' | 'hops' | 'size' | 'timeout' | 'connect', readonly url: URL) {
    super(`${url.origin}: ${why}`)
    this.name = 'NotFetched'
  }
}

export interface PublicFetch {
  /** Bytes read at most */
  max: number
  /** For the whole fetch, every redirect included */
  timeoutMs: number
  accept: string
  /** Only https (the scam sites list); otherwise http too */
  httpsOnly?: boolean
  /** Host names that may be on a private network (OIDC_PRIVATE_ISSUERS), compared as hostKey writes them */
  privateHosts?: readonly string[]
}

export interface Fetched { url: URL; status: number; type: string; body: Buffer }

/**
 * GET an address someone typed: its name looked up once and judged (reachOf), then connected to at exactly that
 * address (TLS still checked for the name), each redirect judged the same way before it's followed, at most `max`
 * bytes read, all within `timeoutMs`, each lookup included. Any status comes back as it is; a 3xx without a Location too.
 */
export async function fetchPublic(raw: string | URL, opts: PublicFetch): Promise<Fetched> {
  let url = new URL(raw)
  const deadline = Date.now() + opts.timeoutMs
  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'https:' && (opts.httpsOnly || url.protocol !== 'http:')) throw new NotFetched('scheme', url)
    // (its lookup within the same time: Codex F8 C-SHOULD 2)
    const reach = await reachOf(url.hostname, opts.privateHosts, deadline)
    if (!reach.ok) throw new NotFetched(reach.why, url)
    if (Date.now() >= deadline) throw new NotFetched('timeout', url)
    const got = await getOnce(url, reach, opts, deadline)
    if (got.location === null) return { url, status: got.status, type: got.type, body: got.body }
    if (hop >= MAX_REDIRECTS) throw new NotFetched('hops', url)
    url = new URL(got.location, url)
  }
}

/** One GET to the checked address: a redirect's Location, or the body. A new connection each time, never a kept one. */
function getOnce(url: URL, reach: Extract<Reach, { ok: true }>, opts: PublicFetch, deadline: number): Promise<{ status: number; type: string; location: string | null; body: Buffer }> {
  return new Promise((resolve, reject) => {
    let done = false
    const end = (fail: NotFetched | null, value?: { status: number; type: string; location: string | null; body: Buffer }) => {
      if (done) return
      done = true
      clearTimeout(timer)
      req.destroy()
      if (fail) reject(fail)
      else resolve(value!)
    }
    const lib = url.protocol === 'https:' ? https : http
    const req = lib.request(url, {
      method: 'GET',
      agent: false,
      headers: { accept: opts.accept, 'user-agent': `Slandr/${VERSION}` },
      lookup: pinnedTo(reach.address, reach.family),
    }, (res) => {
      const status = res.statusCode ?? 0
      const type = String(res.headers['content-type'] ?? '')
      const location = status >= 300 && status < 400 && res.headers.location ? res.headers.location : null
      if (location !== null) return end(null, { status, type, location, body: Buffer.alloc(0) })
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > opts.max) end(new NotFetched('size', url))
        else chunks.push(chunk)
      })
      res.on('end', () => end(null, { status, type, location: null, body: Buffer.concat(chunks) }))
      res.on('error', () => end(new NotFetched('connect', url)))
    })
    const timer = setTimeout(() => end(new NotFetched('timeout', url)), Math.max(0, deadline - Date.now()))
    req.on('error', () => end(new NotFetched('connect', url)))
    req.end()
  })
}

// ------------------------------------------------------------------ one call

export const signature = (secret: string, timestamp: number, body: string) => `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`

type Outcome = { ok: boolean; status: number | null; error: string | null; ms: number }

/** POST the body to the checked address. Redirects aren't followed; anything but 2xx is a failure. */
function send(target: Extract<Target, { ok: true }>, headers: Record<string, string>, body: string): Promise<Outcome> {
  const started = Date.now()
  return new Promise((resolve) => {
    let done = false
    const finish = (o: Omit<Outcome, 'ms'>) => {
      if (done) return
      done = true
      clearTimeout(timer)
      req.destroy()
      resolve({ ...o, ms: Date.now() - started })
    }
    const lib = target.url.protocol === 'https:' ? https : http
    const req = lib.request(target.url, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) },
      // Connect to the address that was checked, whatever the name says a moment later.
      lookup: pinnedTo(target.address, target.family),
    }, (res) => {
      const status = res.statusCode ?? 0
      let read = 0
      res.on('data', (chunk: Buffer) => { read += chunk.length; if (read > MAX_ANSWER_BYTES) finish(answer(status)) })
      res.on('end', () => finish(answer(status)))
      res.on('error', () => finish(answer(status)))
    })
    const answer = (status: number) => ({ ok: status >= 200 && status < 300, status, error: status >= 300 && status < 400 ? 'Redirects aren’t followed' : null })
    const timer = setTimeout(() => finish({ ok: false, status: null, error: `No answer within ${TIMEOUT_MS / 1000} seconds` }), TIMEOUT_MS)
    req.on('error', (err: NodeJS.ErrnoException) => finish({ ok: false, status: null, error: err.code === 'ECONNREFUSED' ? 'Connection refused' : (err.code ?? 'Couldn’t connect') }))
    req.end(body)
  })
}

// ------------------------------------------------------------------ who answers for a webhook (1.0.0)

/**
 * One person answers for each webhook (1.0.0, after review B of the private-category fix): its `created_by`, whoever
 * chose its address: set when it's made, and moved only when someone gives it an address (a new one, or any address
 * when turning back on one whose person is gone; fix round 3, read 2 S1 and S3). Editing its channels, renaming it or
 * turning it off or on never moves it. Only someone who can see every channel it ticks may give it an address, change
 * its channels, reset its secret or turn it on (routes/outgoingWebhooks), so it moves only to someone who can see
 * them all; a ticked channel goes unseen only when its person loses access later, or someone who sees it ticks a
 * channel its person can't (then it's not sent, and said). A webhook sends a channel's events only while that person can see the
 * channel (getChannelAccess: their roles, the channel's permissions and its category's, a ban from it, the age gate),
 * and nothing at all once they're no longer in the server: it turns off and says why. This is judged when an event is
 * queued and again right before each try is sent (stopped, below: fix round 4, read 3 B1), so a call waiting for its
 * retry never follows a new address or person. So nobody can make a webhook send
 * anything its responsible person can't read in the app, a moderator's channel ban or a Muted role doesn't stop
 * anyone else's webhook, and losing access stops what it sends at once (lib/outgoingSeen.ts). Before, the person saving was checked
 * only for channels "not everyone may see", which missed a channel opened only by a role grant and the age gate, a
 * manager who couldn't see a ticked channel could point the webhook at their own address, and nothing stopped it when
 * its maker lost access or left.
 */
/** Whether someone can see a channel now, as the app would show it them (kept SEEN_MS). */
const sees = (db: Db, userId: string, channelId: string) => remembered(`c:${userId}:${channelId}`, async () => !!(await getChannelAccess(db, userId, channelId)))
/** Whether someone is still in a server: a member, or its Principal, with an account not deactivated (kept SEEN_MS). */
async function inServer(db: Db, userId: string | null, serverId: string) {
  if (!userId) return false
  return remembered(`s:${userId}:${serverId}`, () => inServerNow(db, userId, serverId))
}
/** The same, asked of the database now (nothing remembered) */
async function inServerNow(db: Db, userId: string | null, serverId: string) {
  if (!userId) return false
  // (fix round 3, read 2 S2: a deactivated account keeps its memberships, and the app refuses it everything)
  const { rows } = await db.execute<{ in: boolean }>(sql`select exists (select 1 from "user" where id = ${userId} and deactivated_at is null)
    and (exists (select 1 from server_members where user_id = ${userId} and server_id = ${serverId}::uuid)
      or exists (select 1 from servers where id = ${serverId}::uuid and owner_id = ${userId})) as in`)
  return rows[0]?.in === true
}

/** Why a webhook whose responsible person left is off (stored, as the 24-hour one is; shown in the reader's words) */
export const ANSWERLESS = 'Nobody answers for it: whoever gave it its address is gone from this server. To turn it back on, give it an address yourself.'

/** A webhook whose responsible person is gone: off, saying why (once: a second node or event finds it off already) */
async function answerless(fastify: FastifyInstance, hook: OutgoingWebhook) {
  const [off] = await fastify.db.update(outgoingWebhooks).set({ enabled: false, disabledReason: ANSWERLESS, disabledAt: new Date() })
    .where(and(eq(outgoingWebhooks.id, hook.id), eq(outgoingWebhooks.enabled, true))).returning({ id: outgoingWebhooks.id })
  forgetOutgoing(hook.serverId)
  if (off) await auditServer(fastify.db, { actorId: null, serverId: hook.serverId, category: 'servers', action: 'outgoing_webhook.off', details: { name: hook.name, reason: ANSWERLESS, why: 'answerless' } })
}

/** Whether a webhook's responsible person is gone (left, removed, banned, deactivated, or the account deleted) */
export const answerGone = (db: Db, hook: Pick<OutgoingWebhook, 'createdBy' | 'serverId'>) => inServer(db, hook.createdBy, hook.serverId).then((yes) => !yes)

/** The ids of a webhook's ticks whose channels still exist in its server (fix round 3, read 2 B1: a deleted one is no tick) */
async function stillThere(db: Db, serverId: string, ids: readonly string[]) {
  const unique = [...new Set(ids)]
  if (!unique.length) return new Set<string>()
  const rows = await db.select({ id: channels.id }).from(channels).where(and(eq(channels.serverId, serverId), inArray(channels.id, unique)))
  return new Set(rows.map((r) => r.id))
}

/**
 * The channels a webhook ticks that this person can't see (channels since deleted aside): they may not give it an
 * address, change its channels, reset its secret or turn it on while there are any.
 */
export async function unseenTicks(db: Db, hook: Pick<OutgoingWebhook, 'channelIds' | 'serverId'>, userId: string) {
  const out: string[] = []
  for (const id of await stillThere(db, hook.serverId, hook.channelIds)) if (!(await getChannelAccess(db, userId, id))) out.push(id)
  return out
}

// ------------------------------------------------------------------ the rows

export const newSecret = () => `whsec_${randomBytes(24).toString('base64url')}`
export const storeSecret = (secret: string) => encryptSecret(secret, OUTGOING_SECRET)

/**
 * A server's webhooks as its settings list them, to this person: channels they can't see are counted, not named. One
 * whose responsible person is gone is turned off here too, so the list says why before its next event would.
 */
export async function outgoingOf(fastify: FastifyInstance, serverId: string, viewerId: string, t: Translate = inEnglish): Promise<(OutgoingWebhookView & { hiddenChannels: number })[]> {
  const db = fastify.db
  const rows = await db
    .select({ hook: outgoingWebhooks, maker: user.name })
    .from(outgoingWebhooks)
    .leftJoin(user, eq(user.id, outgoingWebhooks.createdBy))
    .where(eq(outgoingWebhooks.serverId, serverId))
    .orderBy(outgoingWebhooks.createdAt)
  for (const r of rows) {
    if (!r.hook.enabled || !(await answerGone(db, r.hook))) continue
    await answerless(fastify, r.hook)
    Object.assign(r.hook, { enabled: false, disabledReason: ANSWERLESS, disabledAt: new Date() })
  }
  const seen = new Set<string>()
  const there = await stillThere(db, serverId, rows.flatMap((r) => r.hook.channelIds))
  for (const id of there) if (await getChannelAccess(db, viewerId, id)) seen.add(id)
  return rows.map(({ hook, maker }) => {
    const hidden = [...new Set(hook.channelIds)].filter((id) => there.has(id) && !seen.has(id))
    return {
      id: hook.id, name: hook.name, url: hook.url, events: hook.events as WebhookEventName[],
      channelIds: hook.channelIds.filter((id) => seen.has(id)), hiddenChannels: hidden.length,
      enabled: hook.enabled,
      disabledReason: hook.disabledReason === ANSWERLESS
        ? t('Nobody answers for it: whoever gave it its address is gone from this server. To turn it back on, give it an address yourself.')
        : hook.disabledReason,
      disabledAt: hook.disabledAt?.toISOString() ?? null,
      failingSince: hook.failingSince?.toISOString() ?? null, lastDeliveryAt: hook.lastDeliveryAt?.toISOString() ?? null,
      createdAt: hook.createdAt.toISOString(), createdBy: maker,
    }
  })
}

/**
 * The channels a save may tick (1.0.0): the server's own, each one the person saving can see now. Null when an id isn't
 * allowed. (Someone who can't see a channel the webhook already ticks can't save its channels at all, fix round 3, so
 * there are no hidden ticks to keep.) `privateIds` notes those closed to @everyone, for the audit log; what leaves is
 * decided at each event by who answers for the webhook (above).
 */
export async function tickedChannels(db: Db, serverId: string, actorId: string, wanted: string[]) {
  const ids = [...new Set(wanted)]
  const rows = ids.length
    ? await db.select({ id: channels.id, type: channels.type }).from(channels).where(and(eq(channels.serverId, serverId), inArray(channels.id, ids)))
    : []
  if (rows.length !== ids.length || rows.some((c) => c.type === 'category')) return null
  for (const id of ids) if (!(await getChannelAccess(db, actorId, id))) return null
  const privateIds: string[] = []
  for (const id of ids) if (await shutToEveryone(db, id)) privateIds.push(id)
  return { channelIds: ids, privateIds }
}

/** The start of a "Not sent" delivery's error as stored (then the channel's id): it's said in the reader's words */
const UNSEEN = 'unseen:'
/**
 * A queued call stopped at its try (fix round 4, read 3 B1 and S1), as stored: its address or who answers for it
 * changed since it was queued; that person is gone; it was queued before calls carried what they were judged for; or
 * the webhook was turned off before it was sent (fix round 5, read 4 N3: before, its row stayed as it was). Said in the
 * reader's words (deliveriesOf). A deleted webhook's deliveries go with it.
 */
const STOPPED = { moved: 'stopped:moved', gone: 'stopped:gone', unchecked: 'stopped:unchecked', off: 'stopped:off' } as const

/**
 * A webhook's last deliveries, to this person. A "Not sent: the person responsible can't see #channel" line is named
 * here, at reading, and shown only to someone who can see that channel (a channel gone, or hidden from them: not shown).
 */
export async function deliveriesOf(db: Db, webhookId: string, viewerId: string, t: Translate = inEnglish): Promise<WebhookDeliveryView[]> {
  const rows = await db.select().from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, webhookId)).orderBy(desc(webhookDeliveries.createdAt)).limit(WEBHOOK_DELIVERIES_KEPT)
  const unseen = [...new Set(rows.flatMap((d) => (d.error?.startsWith(UNSEEN) ? [d.error.slice(UNSEEN.length)] : [])))]
  const names = new Map<string, string>()
  for (const id of unseen) {
    if (!/^[0-9a-f-]{36}$/.test(id) || !(await getChannelAccess(db, viewerId, id))) continue
    const [c] = await db.select({ name: channels.name }).from(channels).where(eq(channels.id, id)).limit(1)
    if (c) names.set(id, c.name)
  }
  return rows.flatMap((d) => {
    let error = d.error
    if (error === STOPPED.moved) error = t('Not sent: its address, or who answers for it, changed after this call was queued.')
    else if (error === STOPPED.gone) error = t('Not sent: whoever gave this webhook its address is gone from this server.')
    else if (error === STOPPED.unchecked) error = t('Not sent: it was queued before an update and can’t be checked again.')
    else if (error === STOPPED.off) error = t('Not sent: the webhook was turned off before this call was sent.')
    else if (error?.startsWith(UNSEEN)) {
      const name = names.get(error.slice(UNSEEN.length))
      if (name === undefined) return []
      error = t('Not sent: the person responsible for this webhook can’t see #{{channel}}', { channel: name })
    }
    return [{ id: d.id, event: d.event, status: d.status, error, ms: d.ms, tries: d.tries, ok: d.ok, createdAt: d.createdAt.toISOString(), lastTriedAt: d.lastTriedAt.toISOString() }]
  })
}

// ------------------------------------------------------------------ sending

/**
 * A queued call. `url`, `createdBy` and `channelId` (fix round 4, read 3 B1 and S1) are what it was judged for when it
 * was queued: the webhook's address and the person answering for it then, and the channel whose event it is (none for
 * a server-wide event, or a channel that's gone). At each try it goes out only if they still hold (sendable, below).
 */
interface Job { id: string; hookId: string; event: string; body: string; tries: number; firstAt: number; url?: string; createdBy?: string | null; channelId?: string }

// A server's enabled webhooks, kept a few seconds: most messages are in servers with none.
const cache = new Map<string, { at: number; hooks: OutgoingWebhook[] }>()
export const forgetOutgoing = (serverId: string) => cache.delete(serverId)
/** Every server's (an account deactivated, back, or erased: fix round 3, read 2 S2 and N2) */
export const forgetAllOutgoing = () => cache.clear()
async function hooksOf(db: Db, serverId: string) {
  const hit = cache.get(serverId)
  if (hit && Date.now() - hit.at < 5000) return hit.hooks
  const hooks = await db.select().from(outgoingWebhooks).where(and(eq(outgoingWebhooks.serverId, serverId), eq(outgoingWebhooks.enabled, true)))
  cache.set(serverId, { at: Date.now(), hooks })
  return hooks
}

const payload = <E extends keyof WebhookEventData>(serverId: string, event: E, data: WebhookEventData[E]): WebhookEvent<E> =>
  ({ version: WEBHOOK_PAYLOAD_VERSION, id: randomUUID(), event, createdAt: new Date().toISOString(), instance: config.CLIENT_URL, serverId, data })

async function record(db: Db, hook: OutgoingWebhook, event: string) {
  const [row] = await db.insert(webhookDeliveries).values({ webhookId: hook.id, event }).returning({ id: webhookDeliveries.id })
  // Only the last few are kept.
  await db.delete(webhookDeliveries).where(and(eq(webhookDeliveries.webhookId, hook.id), notInArray(webhookDeliveries.id,
    db.select({ id: webhookDeliveries.id }).from(webhookDeliveries).where(eq(webhookDeliveries.webhookId, hook.id)).orderBy(desc(webhookDeliveries.createdAt)).limit(WEBHOOK_DELIVERIES_KEPT))))
  return row.id
}

/** A channel about to be deleted, as webhooks will judge its `channel.deleted`: worked out before it (and its permissions) go */
// (`tickedBy`: the webhooks that ticked it, since its id leaves their ticks with it: fix round 3, read 2 B1)
export type GoneChannel = { shut: boolean; seenBy: Set<string>; tickedBy: Set<string> }
export async function channelGoing(db: Db, serverId: string, channelId: string): Promise<GoneChannel> {
  const seenBy = new Set<string>()
  const hooks = await hooksOf(db, serverId)
  for (const who of new Set(hooks.map((h) => h.createdBy))) if (who && (await getChannelAccess(db, who, channelId))) seenBy.add(who)
  return { shut: await shutToEveryone(db, channelId), seenBy, tickedBy: new Set(hooks.filter((h) => h.channelIds.includes(channelId)).map((h) => h.id)) }
}

/**
 * A ticked channel's event not sent because the person responsible for the webhook can't see the channel (1.0.0): a
 * "Not sent" line in its deliveries, once an hour per channel at most, so the stop is never silent. Named at reading,
 * to those who can see the channel (deliveriesOf).
 */
async function notSeen(fastify: FastifyInstance, hook: OutgoingWebhook, event: string, channelId: string) {
  const first = await fastify.redis.set(`owh:unseen:${hook.id}:${channelId}`, '1', 'EX', 3600, 'NX').catch(() => null)
  if (first !== 'OK') return
  const id = await record(fastify.db, hook, event)
  await fastify.db.update(webhookDeliveries).set({ ok: false, error: `${UNSEEN}${channelId}`, lastTriedAt: new Date() }).where(eq(webhookDeliveries.id, id))
}

/**
 * Something happened in a server: queue a call to each of its webhooks that
 * asked for it. Never awaited by the code that did the thing, and never
 * throws. `channelId` is where it happened, for message and channel events;
 * `gone` is channelGoing's answer for a channel that's already deleted.
 *
 * Who it's sent to (1.0.0): webhooks whose responsible person is still in the server (one whose person is gone turns
 * off), and for a channel's events, only while that person can see the channel. A message event needs the channel
 * ticked; a channel's being made, changed or deleted goes to every webhook that asked for it, unless the channel is
 * closed to @everyone (then only to webhooks that tick it).
 */
export function outgoing<E extends WebhookEventName>(fastify: FastifyInstance, serverId: string | null | undefined, event: E, data: WebhookEventData[E], channelId?: string, gone?: GoneChannel) {
  if (!serverId) return
  void (async () => {
    const db = fastify.db
    const serverHooks = await hooksOf(db, serverId)
    // Someone left: every webhook they answered for turns off now, not only those that asked for member.left (fix round
    // 4, read 3 S1: one that didn't stayed on until its next event, its waiting calls still retrying)
    if (event === 'member.left') for (const hook of serverHooks) if (!hook.events.includes(event) && (await answerGone(db, hook))) await answerless(fastify, hook)
    const asked = serverHooks.filter((h) => h.events.includes(event))
    if (!asked.length) return
    const hooks: OutgoingWebhook[] = []
    let shut: boolean | undefined
    for (const hook of asked) {
      if (await answerGone(db, hook)) { await answerless(fastify, hook); continue }
      if (channelId) {
        const ticked = gone ? gone.tickedBy.has(hook.id) : hook.channelIds.includes(channelId)
        if (!ticked && (event.startsWith('message.') || (shut ??= gone ? gone.shut : await shutToEveryone(db, channelId)))) continue
        if (!(gone ? gone.seenBy.has(hook.createdBy!) : await sees(db, hook.createdBy!, channelId))) {
          if (ticked && !gone) await notSeen(fastify, hook, event, channelId)
          continue
        }
      }
      hooks.push(hook)
    }
    for (const hook of hooks) {
      if (!(await withinLimit(fastify, `owh:${hook.id}`, EVENTS_PER_MINUTE, 60))) continue
      const body = JSON.stringify(payload(serverId, event, data))
      const job: Job = { id: await record(db, hook, event), hookId: hook.id, event, body, tries: 0, firstAt: Date.now(),
        url: hook.url, createdBy: hook.createdBy, ...(channelId && !gone && { channelId }) }
      // (the server's share counts the calls waiting for each of its webhooks: all of them, not only this event's)
      const refused = await queue(fastify, job, serverId, serverHooks.map((h) => h.id)).catch((err: unknown) => {
        sayFailed(fastify.log, 'queueing a webhook call', err, 'error')
        return 'store' as const
      })
      if (!refused) wakeWorker?.()
      if (refused) await db.update(webhookDeliveries).set({ ok: false, error: NOT_SENT[refused], lastTriedAt: new Date() }).where(eq(webhookDeliveries.id, job.id))
    }
  })().catch((err) => sayFailed(fastify.log, 'queueing a webhook call', err, 'error'))
}

/**
 * A call into the queue, in one step on Redis, unless its webhook, its server's webhooks together (KEYS[6] on: each of
 * the server's webhooks' waiting set; KEYS[5] notes the webhook's server for the worker) or the instance has as many waiting as they may (then which). A job is due in
 * `owh:due` as `<webhook>/<job>`, so the worker knows its webhook without reading it.
 */
const QUEUE = `
local now = tonumber(ARGV[1])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - tonumber(ARGV[2]))
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now - tonumber(ARGV[2]))
if redis.call('ZCARD', KEYS[2]) >= tonumber(ARGV[3]) then return 1 end
redis.call('HSET', KEYS[5], ARGV[10], ARGV[11])
local server = 0
for i = 6, #KEYS do
  if KEYS[i] ~= KEYS[2] then redis.call('ZREMRANGEBYSCORE', KEYS[i], '-inf', now - tonumber(ARGV[2])) end
  server = server + redis.call('ZCARD', KEYS[i])
end
if server >= tonumber(ARGV[9]) then return 3 end
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[4]) then return 2 end
redis.call('SET', KEYS[3], ARGV[5], 'EX', ARGV[6])
redis.call('ZADD', KEYS[1], now, ARGV[7])
redis.call('ZADD', KEYS[2], now, ARGV[7])
redis.call('ZADD', KEYS[4], now, ARGV[8])
return 0`
async function queue(fastify: FastifyInstance, job: Job, serverId: string, serverHookIds: string[]): Promise<'webhook' | 'server' | 'instance' | null> {
  const ofServer = [...new Set([job.hookId, ...serverHookIds])].map(waitingOf)
  const answer = await fastify.redis.eval(QUEUE, 5 + ofServer.length, WAITING, waitingOf(job.hookId), jobKey(job.id), DUE, SERVER_OF, ...ofServer,
    Date.now(), KEEP_MS, WAITING_PER_WEBHOOK, WAITING_PER_INSTANCE, JSON.stringify(job), Math.ceil(KEEP_MS / 1000), job.id, `${job.hookId}/${job.id}`, WAITING_PER_SERVER, job.hookId, serverId)
  return answer === 1 ? 'webhook' : answer === 3 ? 'server' : answer === 2 ? 'instance' : null
}

/**
 * Whether a queued call may still go out, asked at its try right before it's sent (fix round 4, read 3 B1 and S1), of
 * the database now, nothing remembered: null when it may, else why not (as stored), or 'off'. Access was judged when it
 * was queued, for whoever answered for the webhook then, and the body was fixed then; so it goes only to the address it
 * was judged for, while the same person answers for it, is still in the server, and (a channel's event) can still see
 * the channel. Before, a call waiting for its retry went to whatever address the webhook had by then: a manager who
 * couldn't see #staff, given the webhook once #staff was unticked or deleted, got #staff's waiting messages.
 */
// (`sendingTo`: the address the try looked up and is about to call, read before; it too must be the call's own, or an
// address changed and changed back during the lookup would be checked as the old one and called as the new)
async function stopped(fastify: FastifyInstance, job: Job, sendingTo: string): Promise<string | 'off' | null> {
  const db = fastify.db
  const [hook] = await db.select().from(outgoingWebhooks).where(eq(outgoingWebhooks.id, job.hookId)).limit(1)
  if (!hook || !hook.enabled) return 'off'
  // (one queued before 1.0.0's update carries none of it: not sent, rather than sent unjudged)
  if (job.url === undefined) return STOPPED.unchecked
  if (hook.url !== job.url || sendingTo !== job.url || hook.createdBy !== job.createdBy) return STOPPED.moved
  if (!(await inServerNow(db, hook.createdBy, hook.serverId))) {
    await answerless(fastify, hook)
    return STOPPED.gone
  }
  if (job.channelId && !(await getChannelAccess(db, hook.createdBy!, job.channelId))) return `${UNSEEN}${job.channelId}`
  return null
}

/** One try of one call; says what to do next. `gate` (a queued call's: stopped, above) is asked last, before sending. */
async function attempt(fastify: FastifyInstance, hook: OutgoingWebhook, job: Job, gate?: () => Promise<string | null>): Promise<Outcome & { stopped?: true }> {
  const secret = decryptSecret(hook.secret, OUTGOING_SECRET)
  const target = await checkTarget(hook.url)
  let outcome: Outcome
  const why = secret && target.ok && gate ? await gate() : null
  if (why !== null) {
    // (not sent, and never tried again)
    await fastify.db.update(webhookDeliveries).set({ ok: false, error: why === 'off' ? STOPPED.off : why, lastTriedAt: new Date() }).where(eq(webhookDeliveries.id, job.id))
    return { ok: false, status: null, error: why, ms: 0, stopped: true }
  }
  if (!secret) outcome = { ok: false, status: null, error: 'The secret can’t be read: reset it', ms: 0 }
  else if (!target.ok) outcome = { ok: false, status: null, error: target.error, ms: 0 }
  else {
    const timestamp = Math.floor(Date.now() / 1000)
    outcome = await send(target, {
      'user-agent': `Slandr-Webhooks/${VERSION}`,
      [WebhookHeaders.EVENT]: job.event,
      [WebhookHeaders.DELIVERY]: (JSON.parse(job.body) as { id: string }).id,
      [WebhookHeaders.TIMESTAMP]: String(timestamp),
      [WebhookHeaders.SIGNATURE]: signature(secret, timestamp, job.body),
    }, job.body)
  }
  const now = new Date()
  await fastify.db.update(webhookDeliveries)
    .set({ ok: outcome.ok, status: outcome.status, error: outcome.error, ms: outcome.ms, tries: job.tries + 1, lastTriedAt: now })
    .where(eq(webhookDeliveries.id, job.id))
  return outcome
}

async function turnOff(fastify: FastifyInstance, hook: OutgoingWebhook) {
  const reason = `Every call failed for ${WEBHOOK_GIVE_UP_HOURS} hours.`
  await fastify.db.update(outgoingWebhooks).set({ enabled: false, disabledReason: reason, disabledAt: new Date() }).where(eq(outgoingWebhooks.id, hook.id))
  forgetOutgoing(hook.serverId)
  const [server] = await fastify.db.select({ name: servers.name, ownerId: servers.ownerId }).from(servers).where(eq(servers.id, hook.serverId)).limit(1)
  await auditServer(fastify.db, { actorId: null, serverId: hook.serverId, category: 'servers', action: 'outgoing_webhook.off', details: { name: hook.name, reason } })
  // (never someone no longer in the server, 1.0.0: it named the server and the webhook to a maker who'd been banned)
  for (const who of new Set([server?.ownerId, hook.createdBy])) {
    if (who && (await inServer(fastify.db, who, hook.serverId))) await notify(fastify, who, (t) => (server ? t('The webhook “{{webhook}}” in {{server}} was turned off: every call to it failed for {{count}} hours. Fix its address in Server settings → Webhooks, then turn it back on.', { webhook: hook.name, server: server.name, count: WEBHOOK_GIVE_UP_HOURS }) : t('The webhook “{{webhook}}” in your server was turned off: every call to it failed for {{count}} hours. Fix its address in Server settings → Webhooks, then turn it back on.', { webhook: hook.name, count: WEBHOOK_GIVE_UP_HOURS })), 'webhook-off', noticeSubject.webhook(hook.id))
  }
}

/** A job's member of the queue (`<webhook>/<job>`; a plain id for one queued before 0.10.0) as its parts */
const partsOf = (member: string) => {
  const at = member.indexOf('/')
  return at < 0 ? { hookId: null, id: member } : { hookId: member.slice(0, at), id: member.slice(at + 1) }
}

/**
 * A webhook deleted, or its address changed (fix round 2): out of the answering and failing sets, so a deleted one's id
 * doesn't stay there and one pointed somewhere new starts as one that hasn't answered yet (2 at once). A Redis that
 * can't answer leaves them, as a call for a webhook that's gone takes it out too.
 */
export async function forgetStanding(fastify: FastifyInstance, hookId: string) {
  await fastify.redis.multi().srem(ANSWERING, hookId).srem(FAILING, hookId).hdel(SERVER_OF, hookId).exec().catch(() => {})
}

/** A call that's over (delivered, given up, its webhook off or gone): out of the queue, its place given back */
function ended(fastify: FastifyInstance, member: string, hookId: string | null) {
  const { id } = partsOf(member)
  const m = fastify.redis.multi().zrem(RUNNING, member).del(jobKey(id)).zrem(WAITING, id)
  if (hookId) m.zrem(waitingOf(hookId), id)
  return m.exec()
}

async function run(fastify: FastifyInstance, member: string) {
  const parts = partsOf(member)
  const raw = await fastify.redis.get(jobKey(parts.id))
  if (!raw) return void (await ended(fastify, member, parts.hookId))
  const job = JSON.parse(raw) as Job
  const [hook] = await fastify.db.select().from(outgoingWebhooks).where(eq(outgoingWebhooks.id, job.hookId)).limit(1)
  if (!hook || !hook.enabled) {
    if (!hook) await fastify.redis.multi().srem(FAILING, job.hookId).srem(ANSWERING, job.hookId).exec()
    else await fastify.db.update(webhookDeliveries).set({ ok: false, error: STOPPED.off, lastTriedAt: new Date() }).where(eq(webhookDeliveries.id, job.id))
    return void (await ended(fastify, member, job.hookId))
  }
  const outcome = await attempt(fastify, hook, job, () => stopped(fastify, job, hook.url))
  if (outcome.stopped) return void (await ended(fastify, member, job.hookId))
  if (outcome.ok) {
    await fastify.db.update(outgoingWebhooks).set({ failingSince: null, lastDeliveryAt: new Date() }).where(eq(outgoingWebhooks.id, hook.id))
    if (hook.failingSince) forgetOutgoing(hook.serverId)
    await fastify.redis.srem(FAILING, hook.id)
    // (its mark as answering is a write a full Redis refuses: then it's held to 2 a while longer, and the call still ends)
    // Only while it's still there at the address that answered (fix round 3): a call out when it was deleted or moved
    // would otherwise give it back its standing (forgetStanding)
    const [still] = await fastify.db.select({ url: outgoingWebhooks.url }).from(outgoingWebhooks).where(eq(outgoingWebhooks.id, hook.id)).limit(1)
    if (still?.url === hook.url) await fastify.redis.sadd(ANSWERING, hook.id).catch(() => {})
    return void (await ended(fastify, member, job.hookId))
  }
  // (failing: its calls share IN_FLIGHT_FAILING places with every other failing webhook's until one goes through)
  await fastify.redis.srem(ANSWERING, hook.id)
  await fastify.redis.sadd(FAILING, hook.id)
  const failingSince = hook.failingSince ?? new Date()
  if (!hook.failingSince) await fastify.db.update(outgoingWebhooks).set({ failingSince }).where(and(eq(outgoingWebhooks.id, hook.id), sql`${outgoingWebhooks.failingSince} is null`))
  const giveUp = WEBHOOK_GIVE_UP_HOURS * 3600_000
  if (Date.now() - failingSince.getTime() >= giveUp) {
    await turnOff(fastify, hook)
    return void (await ended(fastify, member, job.hookId))
  }
  if (Date.now() - job.firstAt >= giveUp) return void (await ended(fastify, member, job.hookId))
  const wait = (WEBHOOK_RETRY_SECONDS[job.tries] ?? 3600) * 1000
  const next: Job = { ...job, tries: job.tries + 1 }
  // (one step: due again, and out of the running; if Redis refuses it, the lease brings it back)
  await fastify.redis.multi().set(jobKey(parts.id), JSON.stringify(next), 'KEEPTTL').zadd(DUE, Date.now() + wait, member).zrem(RUNNING, member).exec()
}

/** "Send a test call": one `ping`, now, never retried; the answer is what the page shows. */
export async function sendTest(fastify: FastifyInstance, hook: OutgoingWebhook) {
  const body = JSON.stringify(payload(hook.serverId, 'ping', { message: 'A test call from Slandr.' }))
  const id = await record(fastify.db, hook, 'ping')
  const outcome = await attempt(fastify, hook, { id, hookId: hook.id, event: 'ping', body, tries: 0, firstAt: Date.now() })
  if (outcome.ok) await fastify.db.update(outgoingWebhooks).set({ lastDeliveryAt: new Date() }).where(eq(outgoingWebhooks.id, hook.id))
  return { ...outcome, id }
}

/**
 * Taking due calls, in one step on Redis (so two nodes never take one at once): leases that ran out are due again
 * first; then the due calls are gathered by webhook (oldest first, up to the most each may still take), and each free
 * place goes to the server with the fewest calls running, within it the webhook with the fewest, the oldest due first
 * among equals (fix round 3: by webhook alone, three servers' thirty slow webhooks each had a call out before another
 * server's one did) (fix round 2: oldest first
 * alone let three webhooks whose receiver answers in 4.5 s hold all 25 places, and another server's events waited 50 s).
 * A webhook has at most IN_FLIGHT_PER_WEBHOOK running while it's answering, IN_FLIGHT_UNPROVEN else, and a failing one
 * none while failing webhooks have IN_FLIGHT_FAILING. And IN_FLIGHT_SPARE of a node's places are only for a server with
 * no call out: slow webhooks' calls end together (all taken at once, all answered 4.5 s later), so without places kept
 * free another server's call still waited for that end, half of them over 2 s. Each one taken is leased (in `owh:running` until its lease ends).
 * Writes come before the removes they pair with, so a Redis that refuses a write midway loses nothing.
 */
const CLAIM = `
local now = tonumber(ARGV[1])
for _, m in ipairs(redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', now)) do
  redis.call('ZADD', KEYS[1], now, m)
  redis.call('ZREM', KEYS[2], m)
end
local slots, perHook, failingMost, perUnproven, spare = tonumber(ARGV[3]), tonumber(ARGV[4]), tonumber(ARGV[5]), tonumber(ARGV[7]), tonumber(ARGV[8])
local out = {}
if slots <= 0 then return out end
local per, failing, known, most = {}, 0, {}, {}
local function hookOf(m) return string.match(m, '^([^/]+)/') or m end
local function isFailing(h)
  if known[h] == nil then known[h] = redis.call('SISMEMBER', KEYS[3], h) == 1 end
  return known[h]
end
local serverOf, perServer = {}, {}
local function serverFor(h)
  if serverOf[h] == nil then serverOf[h] = redis.call('HGET', KEYS[5], h) or h end
  return serverOf[h]
end
local function mostFor(h)
  if most[h] == nil then
    most[h] = (not isFailing(h) and redis.call('SISMEMBER', KEYS[4], h) == 1) and perHook or perUnproven
  end
  return most[h]
end
for _, m in ipairs(redis.call('ZRANGE', KEYS[2], 0, -1)) do
  local h = hookOf(m)
  per[h] = (per[h] or 0) + 1
  perServer[serverFor(h)] = (perServer[serverFor(h)] or 0) + 1
  if isFailing(h) then failing = failing + 1 end
end
-- Each webhook's due calls, oldest first, as many as it could take; the webhooks in the order of their oldest
local queue, order = {}, {}
local offset, scanMost = 0, tonumber(ARGV[6])
while offset < scanMost do
  local due = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', now, 'LIMIT', offset, 500)
  if #due == 0 then break end
  for _, m in ipairs(due) do
    local h = hookOf(m)
    local q = queue[h]
    if q == nil then q = {}; queue[h] = q; order[#order + 1] = h end
    if #q < mostFor(h) - (per[h] or 0) then q[#q + 1] = m end
  end
  offset = offset + #due
end
local nextOf = {}
while #out < slots do
  local best, bestServer, bestPer = nil, nil, nil
  for _, h in ipairs(order) do
    local i = nextOf[h] or 1
    local s = perServer[serverFor(h)] or 0
    -- (a server with a call out takes none of the node's last \`spare\` places)
    if queue[h][i] and (per[h] or 0) < mostFor(h) and (not isFailing(h) or failing < failingMost) and (s == 0 or #out < slots - spare) then
      if best == nil or s < bestServer or (s == bestServer and (per[h] or 0) < bestPer) then best, bestServer, bestPer = h, s, (per[h] or 0) end
    end
  end
  if best == nil then break end
  local i = nextOf[best] or 1
  local m = queue[best][i]
  nextOf[best] = i + 1
  redis.call('ZADD', KEYS[2], now + tonumber(ARGV[2]), m)
  redis.call('ZREM', KEYS[1], m)
  per[best] = (per[best] or 0) + 1
  perServer[serverFor(best)] = (perServer[serverFor(best)] or 0) + 1
  if isFailing(best) then failing = failing + 1 end
  out[#out + 1] = m
end
return out`

// (the worker on this node, asked to look at once when an event is queued here, rather than at its next second)
let wakeWorker: (() => void) | null = null

/** The queue's worker: every second, due calls into whatever places are free (above). */
export function startOutgoing(fastify: FastifyInstance) {
  let taking = false
  let again = false
  let inFlight = 0
  // (a look soon, not one per call ended or event queued: at most one every WAKE_MS, so a flood of either doesn't run the
  // queue's script on Redis without a pause)
  let waking: ReturnType<typeof setTimeout> | null = null
  const soon = () => { waking ??= setTimeout(() => { waking = null; void tick() }, WAKE_MS) }
  const tick = async () => {
    if (inFlight >= IN_FLIGHT) return
    if (taking) return void (again = true)
    taking = true
    again = false
    try {
      const taken = (await fastify.redis.eval(CLAIM, 5, DUE, RUNNING, FAILING, ANSWERING, SERVER_OF, Date.now(), LEASE_MS, IN_FLIGHT - inFlight, IN_FLIGHT_PER_WEBHOOK, IN_FLIGHT_FAILING, SCAN_MOST, IN_FLIGHT_UNPROVEN, IN_FLIGHT_SPARE)) as string[]
      for (const member of taken) {
        inFlight++
        // (one that fails here stays leased, and is due again when its lease ends)
        void run(fastify, member)
          .catch((err) => sayFailed(fastify.log, 'a webhook call', err, 'error'))
          // (its place taken again within WAKE_MS, so a webhook that answers quickly isn't held to its most a second)
          .finally(() => { inFlight--; soon() })
      }
    } catch (err) {
      // (a Redis that isn't answering said at most once a minute, not every second: lib/stores.ts)
      sayFailed(fastify.log, 'reading the webhook queue', err)
    } finally {
      taking = false
    }
    if (again) soon()
  }
  wakeWorker = soon
  // Like the hourly sweeps: it dies with the process.
  setInterval(tick, 1000).unref()
}
