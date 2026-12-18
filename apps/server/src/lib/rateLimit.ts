import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type Redis from 'ioredis'
import { config } from '../config.js'
import type { Translate } from '@slandr/shared'
import { guardName } from '../middleware/guardName.js'
import { logNow } from './redisClient.js'
import { STORE_RETRY_SECONDS, noteRedisFailed, redisFull, redisSkipped, sayFailed, storeFailure } from './stores.js'

/**
 * Which limits are on (0.10.0, D7). The API's ceilings (`api` per address, `apiAccount` per account) go with
 * RATE_LIMITS; every named limit (everything else here, the auth paths' among them, a server's rejoins, the members
 * lists) is on with them, and always outside development and test: RATE_LIMITS=off in production lifts the ceilings
 * alone, so the suites (which send faster than any person) run against a server in NODE_ENV=test.
 */
export const globalLimitsOn = config.RATE_LIMITS === 'on'
export const namedLimitsOn = globalLimitsOn || !config.TESTING
/** The ceilings, counted in app.ts */
const GLOBAL: ReadonlySet<string> = new Set(['api', 'apiAccount'])

/**
 * When Redis can't count (0.10.0, F7, S47): full at its maxmemory, away, or not answering in its 2 s. Before, every
 * limit threw then, and with the API's ceiling counted on each request a full Redis answered every /api request 500,
 * signing in included. Now a limit that can't count in Redis is counted in this process instead (below: the same limit
 * and window, kept until Redis counts again), said in the log at most once a minute ("counting a rate limit failed:
 * Redis is full …; counted by each server process until it can"), so with N server processes one account or address
 * gets at most N times its limit meanwhile (fix round 1: before, a full Redis let one account through at line speed,
 * 7,820 requests in 10 s on a lane, and 25 servers made of the 10 an hour), except the floor: the limits on guessing
 * a secret and on mail sent to someone's inbox, which refuse instead (thrown, so answered 503 STORE_UNAVAILABLE with
 * Retry-After 5: app.ts), because a lockout that lifts whenever Redis fills up would be a way round it:
 *  - password checks (Confirm it's you, changing a password) and wrong sign-in passwords per account and address
 *    (lib/passwordChecks.ts, its own connection), and wrong 2FA codes (lib/twoFactor.ts, its own): those throw as they did;
 *  - here, the named limits in FAIL_CLOSED and the mail limits below (`closed`);
 * Health warns from 80%.
 */
export const FAIL_CLOSED: ReadonlySet<string> = new Set<LimitName>(['setupCode'])
const logOf = (target: FastifyInstance | Redis) => ('log' in target && 'redis' in target ? (target as FastifyInstance).log : logNow)
function letThrough(target: FastifyInstance | Redis, err: unknown, closed: boolean) {
  if (closed || storeFailure(err) !== 'redis') throw err
  noteRedisFailed(err)
  sayFailed(logOf(target), 'counting a rate limit', err, 'warn', 'counted by each server process until it can')
}

/**
 * The counts this process keeps while Redis can't (0.10.0, F7 fix round 1, S1): each key a count and the end of its
 * window, as Redis would keep it, so a limit still holds on this process (each process counts on its own: with several,
 * N times the limit at most). Once Redis counts again nothing new is counted here, and what was is added to Redis's
 * count until its window ends, then forgotten: a Redis that's full but now and then has room for a moment would
 * otherwise start every count again each time (2,885 of one account's requests in 10 s passed a limit of 1,200 a
 * minute that way, on a lane). At most LOCAL_MOST keys: past that, the oldest goes (a Map keeps the order keys came
 * in), with no look through the rest (fix round 2: a look through all 50,000 for each new key held the event loop 0.34 ms
 * each). A count with Redis full starts from what Redis last had for its key, read once; with Redis away it can't be read,
 * so each outage starts the count at 0 on each process.
 */
const LOCAL_MOST = 50_000
// (seen: Redis's own count for the key when it last answered, so a count it kept isn't counted again from 0 here)
const localCounts = new Map<string, { n: number; until: number; seen: number }>()
function localCount(key: string, windowSeconds: number) {
  const now = Date.now()
  let c = localCounts.get(key)
  if (c && c.until <= now) { localCounts.delete(key); c = undefined }
  if (!c) {
    while (localCounts.size >= LOCAL_MOST) localCounts.delete(localCounts.keys().next().value as string)
    c = { n: 0, until: now + windowSeconds * 1000, seen: 0 }
    localCounts.set(key, c)
  }
  return c
}
/** A hit counted here: true while within `max` (withinLimit's rule). */
export function countedHere(key: string, max: number, windowSeconds: number) {
  const c = localCount(key, windowSeconds)
  c.n++
  return c.n + c.seen <= max
}
/** A place taken here, refused at `max` without climbing (reserve's rule): the window's end, or false. */
function reservedHere(key: string, max: number, windowSeconds: number): Place | false {
  const c = localCount(key, windowSeconds)
  if (c.n + c.seen >= max) return false
  c.n++
  return { here: true, ends: c.until }
}
function givenBackHere(key: string, place?: Place) {
  const c = localCounts.get(key)
  // (only to the window the place was taken in: one that ended, or was let go and begun again, keeps its count)
  if (place && (!place.here || c?.until !== place.ends || Date.now() >= place.ends)) return
  if (c && c.n > 0) c.n--
}
/** What this process counted for `key` while Redis couldn't, while its window lasts (0 once it ended: forgotten). */
function countedHereSoFar(key: string) {
  const c = localCounts.get(key)
  if (!c) return 0
  if (c.until <= Date.now()) { localCounts.delete(key); return 0 }
  return c.n
}
/** For the tests: how many keys this process is counting itself, their windows not yet ended. */
export const localCountKeys = () => [...localCounts.keys()].filter((k) => countedHereSoFar(k) > 0).length

/**
 * A fixed-window limit in Redis: true while `key` has been hit no more than
 * `max` times in the current `windowSeconds`. Shared by every server node.
 * Counted in this process when Redis can't count, unless `closed` (above), which throws.
 */
export async function withinLimit(target: FastifyInstance | Redis, key: string, max: number, windowSeconds: number, { closed = false, seen }: { closed?: boolean; seen?: Seen } = {}) {
  const redis = 'redis' in target ? target.redis : target
  // (Redis just failed to answer one: not asked again for a few seconds, lib/stores.ts)
  if (!closed && redisSkipped()) return countedHere(`limit:${key}`, max, windowSeconds)
  try {
    // (`seen`, 0.10.0 E3-4 fix round 7: the count and the window's time left, read in the same round trip)
    const multi = redis.multi().incr(`limit:${key}`).expire(`limit:${key}`, windowSeconds, 'NX')
    const [[, count], , left] = (await (seen ? multi.pttl(`limit:${key}`) : multi).exec()) as [[null, number], unknown, [null, number]?]
    if (seen && left && left[1] > 0) { seen.count = count; seen.leftMs = left[1] }
    const here = countedHereSoFar(`limit:${key}`)
    // (kept beside what this process counted, for when Redis fails again within the window)
    if (here) localCounts.get(`limit:${key}`)!.seen = count
    return count + here <= max
  } catch (err) {
    letThrough(target, err, closed)
    // Full, Redis still answers a read: a count that starts here starts from what it has (fix round 2)
    if (redisFull(err) && !countedHereSoFar(`limit:${key}`)) {
      const read = <T,>(ask: () => Promise<T>) => Promise.resolve().then(ask).catch(() => null)
      const [had, left] = await Promise.all([read(() => redis.get(`limit:${key}`)), read(() => redis.pttl(`limit:${key}`))])
      const c = localCount(`limit:${key}`, windowSeconds)
      c.seen = Number(had) || 0
      // …and ends when Redis's window would (fix round 3: it started a whole window of its own here)
      if (c.seen && Number(left) > 0) c.until = Date.now() + Number(left)
    }
    return countedHere(`limit:${key}`, max, windowSeconds)
  }
}
const CLOSED = { closed: true }

/**
 * Whether a limit counted only on failures (callEventRefused, 1.0.0) is used up for this who, read without counting a
 * hit: the failures are counted afterwards with allowed() (app.ts: only posts without a token LiveKit signed for an event
 * meet it).
 * Always false with its kind of limit off. As withinLimit counts: Redis's count beside what this process counted while
 * Redis couldn't, or that alone while it can't.
 */
export async function spent(target: FastifyInstance | Redis, name: LimitName, who: string) {
  if (!(GLOBAL.has(name) ? globalLimitsOn : namedLimitsOn)) return false
  const key = `limit:${name}:${who}`, max = limitMax(name, who)
  const here = countedHereSoFar(key)
  if (!redisSkipped()) {
    try {
      return (Number(await ('redis' in target ? target.redis : target).get(key)) || 0) + here >= max
    } catch (err) {
      letThrough(target, err, false)
    }
  }
  return here + (localCounts.get(key)?.seen ?? 0) >= max
}

/** Asking for a password reset: 3 an hour per address, 10 per IP. */
/**
 * What a per-address limit counts (0.9.0): an IPv4 address as it is, an
 * IPv6 address by its /64, since a home or a phone holds a whole /64 and
 * can change addresses within it. (Over IPv4, phone carriers put thousands
 * of people behind one address, which is why instances want IPv6 at all.)
 */
export function addressKey(ip: string | undefined) {
  // A request whose connection closed before its hooks ran has no address left (seen in 0.9.19's release run)
  if (!ip) return 'unknown'
  if (!ip.includes(':')) return ip
  // Drop an IPv4-mapped prefix, then keep the first four hextets.
  const bare = ip.replace(/^::ffff:/i, '')
  if (!bare.includes(':')) return bare
  const [head, tail = ''] = bare.split('::')
  const parts = head.split(':').filter(Boolean)
  const rest = tail.split(':').filter(Boolean)
  const full = [...parts, ...Array(Math.max(0, 8 - parts.length - rest.length)).fill('0'), ...rest]
  return `${full.slice(0, 4).map((h) => h.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64`
}

/**
 * Asking for a reset link (always on): 3 an hour for one email, whatever the address (what keeps a person's inbox), and
 * 10 an hour from one address. While the sign-up check is on (`checked`, 0.10.0 K4-D2) each request has passed it, and
 * the address's 10 grows with API_REQUESTS_PER_ADDRESS over its 600, as signing in does: a campus behind one address.
 */
export async function resetRequestAllowed(fastify: FastifyInstance, ip: string, email: string, checked = false) {
  const byIp = await withinLimit(fastify, `reset:ip:${addressKey(ip)}`, checked ? scaled(10) : 10, 3600, CLOSED)
  const byAddress = await withinLimit(fastify, `reset:email:${email.trim().toLowerCase()}`, 3, 3600, CLOSED)
  return byIp && byAddress
}

/**
 * Asking for your confirmation link again (0.10.0, K4-D2): signed in only, so 3 an hour for the account, and no count for
 * the address (three hundred people on a campus's one address asking on their first day all get theirs).
 */
export const resendAllowed = (fastify: FastifyInstance, userId: string) => withinLimit(fastify, `verify:account:${userId}`, 3, 3600, CLOSED)

/** Changing your email: 3 an hour for the new address, and 10 an hour from one address. */
export async function verifyRequestAllowed(fastify: FastifyInstance, ip: string, email: string) {
  const byIp = await withinLimit(fastify, `verify:ip:${addressKey(ip)}`, 10, 3600, CLOSED)
  const byAddress = await withinLimit(fastify, `verify:email:${email.trim().toLowerCase()}`, 3, 3600, CLOSED)
  return byIp && byAddress
}

/**
 * The mail path (0.9.13), always on like the two above: a change to the email settings by anyone but the Creator mails
 * the Creator and the old Send as address, so 10 an hour per person; and 10 test emails an hour per person, each one
 * sent through the instance's (or a proposed) mail server.
 */
export const mailChangeAllowed = (fastify: FastifyInstance, userId: string) => withinLimit(fastify, `mail-change:${userId}`, 10, 3600, CLOSED)
export const mailTestAllowed = (fastify: FastifyInstance, userId: string) => withinLimit(fastify, `mail-test:${userId}`, 10, 3600, CLOSED)

// The limits: api and apiAccount follow RATE_LIMITS, the rest are always on in production (namedLimitsOn, above).
// Generous for people, tight for scripts.
export const LIMITS = {
  // Every API request (0.10.0): signed out, per address (API_REQUESTS_PER_ADDRESS, 600 unless set: a campus behind one
  // address raises it); signed in, per account, whatever the address, so many people behind one address don't share one
  // count. The account's sized at over twice the busiest honest minute measured: five tabs of one person on a busy
  // server (see docs/self-hosting/troubleshooting.md); a bot half
  api: { max: config.API_REQUESTS_PER_ADDRESS, window: 60 },
  apiAccount: { max: 1_200, window: 60 },
  // Signing in and the rest of /api/auth (0.10.0: Slandr's own, Better Auth's limiter off; lib/authPaths.ts's
  // AUTH_LIMITS names one for each path). Per account when signed in, per address when not. Today's numbers: email
  // and password 10 a minute, a provider 18 (Better Auth's 3 in 10 seconds), sign-in's second step (a 2FA code, a
  // passkey) and a module's own paths 100; signing up 10 an hour, asking for a reset 5 in 10 minutes, a reset link and a
  // confirmation link 100 a minute (asking for one again: per account since K4, authAccount; and resendAllowed's 3 an
  // hour). Signing up and asking for a reset grow with API_REQUESTS_PER_ADDRESS while the sign-up check is on (K4-D2),
  // the links always (SCALED); the signed-in ones per account as Better Auth had them per address
  signInEmail: { max: 10, window: 60 },
  signInProvider: { max: 18, window: 60 },
  signInStep: { max: 100, window: 60 },
  authModule: { max: 100, window: 60 },
  signUp: { max: 10, window: 3600 },
  // Signing up through a group invite (0.10.0, K4-D2; k4c, S122: lib/invites.ts's groupInvite): its uses count the accounts made, so a
  // sign-up takes a place here instead of in `signUp` and gives it back once it has made one (routes/auth, reserve): one
  // address is counted only for the tries through such invites that failed, 500 an hour, scaled with
  // API_REQUESTS_PER_ADDRESS (SCALED)
  signUpInvite: { max: 500, window: 3600 },
  resetRequest: { max: 5, window: 600 },
  authLink: { max: 100, window: 60 },
  changePassword: { max: 10, window: 600 },
  changeEmail: { max: 5, window: 600 },
  deleteUser: { max: 5, window: 600 },
  linkSocial: { max: 10, window: 600 },
  authAccount: { max: 100, window: 60 },
  // Per person
  upload: { max: 20, window: 600 },
  // Installing themes (0.9.16): a package is sent twice, checked and then installed, so 40 is twenty themes in a row,
  // a whole set; on its own, so it neither uses up nor is used up by everyone's other uploads
  themeInstall: { max: 40, window: 600 },
  // A server's own theme (0.9.18, part ten): a moderator's upload or check, apart from an Admin's installs; every one
  // has its fonts decoded and encoded again, so fewer
  serverTheme: { max: 10, window: 600 },
  // The owner's title (0.9.20): the Principal naming it, an Admin putting it back; each a word filter's read and a message
  // to everyone in the server
  ownerTitle: { max: 20, window: 600 },
  // Files for messages (3.18): up to ten a message, so more room than avatars
  attach: { max: 60, window: 600 },
  // A picture's alt text written or changed (0.9.18): ten a message, and each read by the filters
  altText: { max: 120, window: 600 },
  // Link previews (3.21): each reader asks for the links they see. A preview fetched from its site (no row, or one past
  // its time: 0.10.0, S26, F4-D2) counts besides, per account and for the whole instance, so nobody makes the server
  // fetch and store pictures without end and one instance doesn't hammer a site; reading a kept one counts only here
  linkPreview: { max: 120, window: 60 },
  previewFetch: { max: 30, window: 600 },
  previewFetchAll: { max: 600, window: 600 },
  search: { max: 60, window: 60 },
  // An encrypted conversation's deleted messages between two of its messages (0.10.0 E3-5 fix round 1, C5): the app asks
  // at most once each 400 ms a conversation, about once a page of history it loads (35 asks over 38 pages read back
  // through 1,900 messages in the tests); each ask reads at most 50,000 index entries
  deletedRanges: { max: 60, window: 60 },
  // The Media view's pages (0.9.18): sixty pictures a page, read as someone scrolls or steps through the viewer; its own,
  // so scrolling through a server's pictures doesn't use up searching it
  mediaView: { max: 90, window: 60 },
  // Messages' files asked again after a reconnect (0.9.19, part twelve): once a reconnect, up to 100 messages a time
  filesAgain: { max: 30, window: 60 },
  // Home's lists across all your servers (0.9.14): calls, events, what waits for moderators; a card refreshing one server's part counts too.
  // Each list counted on its own (0.10.0, rateLimit's part): mentions, threads, calls, events, held, a server's threads and
  // an erasure's progress. A tab asks for one again at once after a change, then once every three seconds at most
  // (the app's lib/refetchSoon.ts): 21 a minute while something changes all the time (a reply a second in a followed
  // thread). Five tabs of one person at that are 105, measured 100; 240 is more than twice it.
  homeLists: { max: 240, window: 60 },
  // Saving, creating and restoring pages (0.7.4)
  pageSave: { max: 30, window: 60 },
  openDm: { max: 30, window: 60 },
  // Where you've read to, moved on purpose (0.9.18): Mark unread, and Mark as read for a whole server (which writes
  // every channel there); reading itself has no limit
  readMarks: { max: 60, window: 60 },
  // A conversation's mute and closing it (0.9.18)
  dmSettings: { max: 60, window: 60 },
  // Friends (2.4–2.6): asking, and looking up or using friend links
  friendRequest: { max: 30, window: 600 },
  friendLink: { max: 30, window: 60 },
  friendLinkReset: { max: 10, window: 600 },
  // Blocking (0.9.18): a block is a link that lets you report someone, so not a way to try ids by the hundred
  block: { max: 30, window: 600 },
  // Joining voice channels (each join asks for a token)
  voiceJoin: { max: 30, window: 60 },
  // Inviting people to your call
  voiceInvite: { max: 30, window: 600 },
  // Ringing people with a call in a DM or a group (0.9.18): starting a call, or ringing someone again from it
  dmRing: { max: 30, window: 600 },
  createServer: { max: 10, window: 3600 },
  // Invite codes, per address: looking them up and using them
  invitePreview: { max: 60, window: 60 },
  // Check my Discord roles again (0.9.10): a few calls to Discord each
  discordRoles: { max: 6, window: 60 },
  inviteAccept: { max: 20, window: 3600 },
  // Asking whether a word is free for a server's own link (0.9.2), as it's typed
  vanityCheck: { max: 60, window: 60 },
  // Trying first-run setup codes, per address
  setupCode: { max: 10, window: 600 },
  // The sign-up check's challenges (0.10.0, K4), per address: each costs an HMAC and stores nothing, and a page asks
  // one as it opens and again for each submit; scaled with API_REQUESTS_PER_ADDRESS (SCALED)
  signUpChallenge: { max: 300, window: 60 },
  // Answers sent to an outside provider's siteverify (0.10.0 k4d: hCaptcha), per address, each one counted before the
  // provider is asked: what made-up tokens from one address cost the instance's provider account. Above a group
  // invite's 500 an hour, and scaled with API_REQUESTS_PER_ADDRESS (SCALED)
  signUpVerify: { max: 600, window: 3600 },
  // Live events, per person
  message: { max: 20, window: 10 },
  typing: { max: 30, window: 10 },
  // Reactions (3.17): adding and taking away; and votes in polls (0.10.0), which take what reacting takes
  react: { max: 30, window: 10 },
  // Editing a message (0.10.0): everyone in the channel is told of each one. Fixing words now and then is far under it
  edit: { max: 30, window: 60 },
  // What makes every member's app fetch the server's roles again (0.10.0): picking your roles in onboarding, and staff
  // giving and taking roles (a role to each of sixty newcomers in a minute still passes)
  rolePick: { max: 10, window: 60 },
  roleGrant: { max: 60, window: 60 },
  // Your status and custom status (0.10.0): everyone you share a server with hears each change
  status: { max: 20, window: 60 },
  // Lists that read across a server (0.10.0): its members, per person and server, and the invites of a server (its
  // Invites page). The members' sized for several tabs of one person on one server: each tab fetches every member list
  // it has open again when the server's roles or members change, at most once at once and then once every three
  // seconds (lib/refetchSoon.ts), 21 a minute; a large server's panel holds five lists (online, offline, demo, two
  // counts) and a search or picker makes six, so five tabs are 5 × 6 × 21 = 630 a minute, with room for scrolling. All
  // of a person's servers together, 1,500 (two busy servers at once and then some). The by-id batches (?ids=, the
  // authors a channel shows) count apart: about one a tab at each refetch, more as a long history scrolls.
  memberList: { max: 750, window: 60 },
  memberListAll: { max: 1_500, window: 60 },
  memberIds: { max: 600, window: 60 },
  // Looking for someone to message (0.10.0): asked as the name is typed
  people: { max: 120, window: 60 },
  inviteList: { max: 30, window: 60 },
  channelJoin: { max: 120, window: 60 },
  // Opening a live connection (0.10.0), per address, before the sign-in is read: an app opens one a tab and again after
  // each drop; each one costs a session lookup and a few queries. SOCKET_CONNECTS_PER_MINUTE, for many people on one address
  socketConnect: { max: config.SOCKET_CONNECTS_PER_MINUTE, window: 60 },
  voiceState: { max: 30, window: 10 },
  // Reports (3.47), and asking for your data (5.17)
  report: { max: 20, window: 3600 },
  // Confirm it's you (0.9.13): its own, so filing reports never locks someone out of confirming
  reauth: { max: 10, window: 600 },
  dataExport: { max: 3, window: 86400 },
  // A device's mark (0.9.18, part four): sent as the app starts and after signing in, so a few an hour; more is a
  // script trying marks
  deviceMark: { max: 60, window: 3600 },
  // Exporting a server (0.9.2), per person
  serverExport: { max: 6, window: 86400 },
  // Uploading an archive to import (0.9.2), per person
  serverImport: { max: 10, window: 86400 },
  // Turning push notifications on or off (0.7.1), and test pushes
  push: { max: 20, window: 600 },
  // Encryption (0.9.2 to 0.10.2): registering a device, claiming key packages, and a conversation's group changing, per
  // person. 1.0.0 keeps them on the /api/e2ee routes that answer E2EE_OFF (routes/e2ee), so an older app retrying them
  // is held to what it was
  e2eeDevice: { max: 30, window: 600 },
  e2eeClaim: { max: 120, window: 600 },
  e2eeCommit: { max: 1200, window: 600 },
  // Posting through an incoming webhook (0.8.0), per webhook
  webhook: { max: 30, window: 60 },
  // "Send a test call" on an outgoing webhook (0.9.2): each one calls out
  webhookTest: { max: 10, window: 60 },
  // Giving an outgoing webhook an address, making one or changing where it calls (1.0.0): each new one is looked up
  webhookAddress: { max: 20, window: 600 },
  // Signed events from outside services (0.9.2), per address, before the signature is checked
  eventReceiver: { max: 120, window: 60 },
  // LiveKit's call events (POST /api/voice/webhook, 1.0.0): outside the API's ceiling, which counted every one of them
  // against the one address LiveKit posts from (nginx's, 127.0.0.1) and refused them past 600 a minute. What it counts
  // instead is the posts there without a token LiveKit signed for an event (it carries the body's sha256): none, a
  // call's join token, one not signed with its key, or an expired one, per address. Past 60 a minute such posts from that
  // address are refused before their body is read (app.ts). A post with an event's token, unexpired, is never counted
  // nor refused by it, whatever the route answers it
  callEventRefused: { max: 60, window: 60 },
  // Instance admin → Storage (0.9.18): reading the page (it sizes the database and counts what Slandr holds), and
  // measuring, previewing and running a cleanup, each of which walks the files or many rows
  storageRead: { max: 60, window: 60 },
  storageCleanup: { max: 60, window: 600 },
  // "This storage is this instance's" (0.9.18, the Creator's)
  storageClaim: { max: 10, window: 600 },
  // Instance admin → Backups (0.9.18): Back up now and saving the schedule, each of which can start a job that
  // reads every file
  backupNow: { max: 20, window: 3600 },
  // …and copies off the machine: saving and testing where they go, and reading an SSH server's host key, each of which
  // connects out from the backup service
  backupOffsite: { max: 20, window: 3600 },
  // The host helper (0.9.18): what Instance admin asks of the machine (a ping, its checks, a log, a restart). The helper
  // keeps its own limits for each besides (deploy/helper.sh).
  hostJob: { max: 60, window: 3600 },
  // …and restarts, the server's own (which never reach the helper) among them
  hostRestart: { max: 10, window: 3600 },
  // Updating (0.9.18): a few a day, as the helper's own limit (three a day) has it
  hostUpdate: { max: 5, window: 86400 },
  // A domain of your own (0.9.18): the change a few a day, as the helper's own limit (three a day); its DNS check, which
  // asks the domain's name servers, more often
  hostDomain: { max: 5, window: 86400 },
  hostDomainCheck: { max: 30, window: 3600 },
  // The voice check from the Creator's browser (Instance admin → Health): a throwaway room on LiveKit each time
  voiceTest: { max: 20, window: 3600 },
  // How a voice check ended, kept for a support report (0.10.0 K9, fix round 1): its own count, so a check costs one
  // of voiceTest's again; three for each check it allows, so it never runs out first
  voiceCheck: { max: 60, window: 3600 },
} as const
export type LimitName = keyof typeof LIMITS

/**
 * The signed-out per-address limits a campus meets as it signs in, opens invites and clicks the links in its emails
 * (0.10.0, K1-D5; the links since the seams batch: 300 confirmation links clicked in one minute behind one address
 * stopped at 100): each grows with API_REQUESTS_PER_ADDRESS over its 600, never below its own figure. Asking for a new
 * confirmation link isn't counted per address at all (signed in only, per account: authAccount and resendAllowed), nor
 * anything else counted per account.
 */
const SCALED: ReadonlySet<LimitName> = new Set<LimitName>(['authLink', 'signInEmail', 'signInProvider', 'signInStep', 'authModule', 'invitePreview', 'signUpChallenge', 'signUpVerify', 'signUpInvite'])
/**
 * The ones that grow with it only while the sign-up check is on (0.10.0, K4-D2): signing up with open registration or an
 * invite with no bound, and asking for a reset link. The check makes each one cost a solve, which is what makes a raised
 * count safe; with it off they stay at their own figures.
 */
const SCALED_WHILE_CHECKED: ReadonlySet<LimitName> = new Set<LimitName>(['signUp', 'resetRequest'])
export const ADDRESS_SCALE = Math.max(1, config.API_REQUESTS_PER_ADDRESS / 600)
/** A per-address figure grown with API_REQUESTS_PER_ADDRESS over its 600, never below itself, capped */
const scaled = (max: number) => Math.min(1_000_000, Math.max(max, Math.floor(max * ADDRESS_SCALE)))

/**
 * A limit's most for this who: scaled for an address (SCALED, and SCALED_WHILE_CHECKED while `checked`: the sign-up
 * check is on), halved for a bot (outside BOTS_IN_FULL).
 */
export function limitMax(name: LimitName, who: string, checked = false) {
  const { max } = LIMITS[name]
  if (who.startsWith('ip:') && (SCALED.has(name) || (checked && SCALED_WHILE_CHECKED.has(name)))) return scaled(max)
  // A bot is a program: it gets half of what a person does, but where it does a person's work at a person's pace
  // (BOTS_IN_FULL: a welcome bot giving a role to each of a wave of newcomers, 0.10.0)
  return who.startsWith('bot:') && !BOTS_IN_FULL.has(name) ? Math.max(1, Math.floor(max / 2)) : max
}

/** The limit key for an account: a bot's (0.8.0) starts with `bot:`, which halves its limits. */
export const limitKeyOf = (u: { id: string; bot?: boolean }) => (u.bot ? `bot:${u.id}` : u.id)

/** The limits a bot has in full, as a person does (0.10.0). */
const BOTS_IN_FULL: ReadonlySet<LimitName> = new Set<LimitName>(['roleGrant'])

/** A count as Redis gave it, with the time left in its window (withinLimit's `seen`) */
export type Seen = { count?: number; leftMs?: number }
/**
 * Whether this person (or address, or bot) may do this now; always true with its kind of limit off (above). `seen`
 * (0.10.0 E3-4 fix round 7) is given the count and the time left in the window, when Redis counted it
 */
export async function allowed(target: FastifyInstance | Redis, name: LimitName, who: string, checked = false, seen?: Seen) {
  if (!(GLOBAL.has(name) ? globalLimitsOn : namedLimitsOn)) return true
  return withinLimit(target, `${name}:${who}`, limitMax(name, who, checked), LIMITS[name].window, { closed: FAIL_CLOSED.has(name), seen })
}

/** "3 minutes", "2 hours": a wait, rounded up, for people. */
const waitWords = (seconds: number, t: Translate) => (seconds <= 90 * 60
  ? t('{{count}} minutes', { count: Math.ceil(seconds / 60), defaultValue_one: '{{count}} minute' })
  : t('{{count}} hours', { count: Math.ceil(seconds / 3600), defaultValue_one: '{{count}} hour' }))

/** The wait's sentence of a refusal, from its seconds left: under a minute, a moment */
export const waitSentence = (wait: number, t: Translate) => (wait < 60 ? t('Wait a moment and try again.') : t('Try again in {{length}}.', { length: waitWords(wait, t) }))

/**
 * The answer when a limit is reached (0.9.16): Retry-After is the time left in
 * this window (the key's own), not the whole window, and the message says when,
 * where it's a minute or more. Rounded up to a whole second, never past the
 * time left (0.10.0 F9a, S111: in a window's last second the key's TTL read 0
 * and the whole window was answered); a key already gone answers 1, one with no
 * time on it the window.
 */
export async function tooMany(fastify: FastifyInstance, reply: FastifyReply, name: LimitName, who: string, extra: Record<string, unknown> = {}) {
  return waitAnswer(reply, await secondsLeft(fastify, name, who), extra)
}

/** The seconds left in a limit's window for this key, as tooMany says them; for a route that answers in its own words. */
export async function secondsLeft(fastify: FastifyInstance, name: LimitName, who: string) {
  // (a refusal this process counted itself, while Redis couldn't: its own window's end)
  const here = localCounts.get(`limit:${name}:${who}`)
  if (here && here.until > Date.now()) return Math.max(1, Math.ceil((here.until - Date.now()) / 1000))
  // (Redis counted the refusal but can't say its time now: a moment, as a store that's failing is answered, F7)
  const ms = await fastify.redis.pttl(`limit:${name}:${who}`).catch((err: unknown) => {
    if (storeFailure(err) !== 'redis') throw err
    return null
  })
  if (ms === null) return STORE_RETRY_SECONDS
  return ms === -1 ? LIMITS[name].window : Math.max(1, Math.ceil(Math.max(ms, 0) / 1000))
}

/**
 * A place reserved in a count, and given back (0.10.0, K4-D2, fix rounds 1 and 2): a sign-up through a group invite
 * (k4c, S122: lib/invites.ts's groupInvite) takes a place in its address's `signUpInvite` (500 an hour, scaled) while it's answered,
 * and gives it back once it has made the account, so the address is counted only for the tries that failed, where the
 * invite's uses count the accounts. Unlike withinLimit, a request the count refuses isn't counted (one script: read,
 * refuse at the most, else take a place), so a burst past the most, refused, doesn't climb the count after it and lock
 * the address for the window. A place is given back only to the window it was taken in (0.10.0 k4c, the give-back
 * across a window): the reservation answers with that window's end, in Redis's own clock, and the give-back, one script
 * again, does nothing once that end has passed, so a sign-up answered after its window ended takes no place from the
 * next window's count (and a window the key let go isn't made again, without an end). Nothing with named limits off.
 */
const RESERVE = "local c = tonumber(redis.call('get', KEYS[1]) or '0') if c >= tonumber(ARGV[1]) then return {0, 0} end redis.call('incr', KEYS[1]) redis.call('expire', KEYS[1], ARGV[2], 'NX') local t = redis.call('time') local left = redis.call('pttl', KEYS[1]) if left < 0 then left = tonumber(ARGV[2]) * 1000 end return {1, tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000) + left}"
const GIVE_BACK = "local t = redis.call('time') if tonumber(ARGV[1]) > 0 and tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000) >= tonumber(ARGV[1]) then return -2 end if redis.call('exists', KEYS[1]) == 1 then return redis.call('decr', KEYS[1]) end return -1"
/** A place reserve took: its window's end (ms; Redis's clock, or this process's for a place counted `here`). */
export type Place = { ends: number; here?: true }
const NO_LIMIT: Place = { ends: Number.MAX_SAFE_INTEGER, here: true }
export async function reserve(fastify: FastifyInstance, name: LimitName, who: string, checked = false): Promise<Place | false> {
  if (!(GLOBAL.has(name) ? globalLimitsOn : namedLimitsOn)) return NO_LIMIT
  const key = `limit:${name}:${who}`
  if (!FAIL_CLOSED.has(name) && redisSkipped()) return reservedHere(key, limitMax(name, who, checked), LIMITS[name].window)
  try {
    // (less what this process took meanwhile, while that window lasts)
    const [took, ends] = (await fastify.redis.eval(RESERVE, 1, key, Math.max(0, limitMax(name, who, checked) - countedHereSoFar(key)), LIMITS[name].window)) as [number, number]
    return took === 1 ? { ends: Number(ends) } : false
  } catch (err) {
    letThrough(fastify, err, FAIL_CLOSED.has(name))
    return reservedHere(key, limitMax(name, who, checked), LIMITS[name].window)
  }
}
/** A place given back, to the window `place` (reserve's answer) was taken in, while that window lasts; without one, now. */
export async function giveBack(fastify: FastifyInstance, name: LimitName, who: string, place?: Place) {
  if (!(GLOBAL.has(name) ? globalLimitsOn : namedLimitsOn)) return
  const key = `limit:${name}:${who}`
  // (a place this process took while Redis couldn't count is given back here)
  if (place?.here || redisSkipped()) return givenBackHere(key, place)
  // (and when Redis fails here: a place it took is kept, failing closed; one without its window, as before, here)
  await fastify.redis.eval(GIVE_BACK, 1, key, place ? place.ends : 0).catch((err: unknown) => { letThrough(fastify, err, false); givenBackHere(key, place) })
}

/** The same answer for a wait of `wait` seconds that a limit of its own worked out (0.10.0). */
export function waitAnswer(reply: FastifyReply, wait: number, extra: Record<string, unknown> = {}) {
  const t = reply.request.t
  return reply.status(429).header('Retry-After', String(wait))
    // (in the asker's words, 0.9.20: two sentences side by side)
    .send({ error: t('Too many requests'), message: `${t('That was a lot at once.')} ${waitSentence(wait, t)}`, ...extra })
}

/**
 * A route guard: signed in, per person (or bot); otherwise per address. 429 when over. `part` (0.10.0) counts one of a
 * limit's routes on its own, at the limit's size: Home's lists, so a busy one can't use up the others.
 */
export function rateLimit(name: LimitName, part?: string) {
  // Named rateLimit(createServer) (rateLimit(homeLists:dms) for a part) for the route inventory (0.10.0, K2)
  return guardName(async function (this: FastifyInstance, request: FastifyRequest, reply: FastifyReply) {
    if (!namedLimitsOn) return
    const who = `${request.user ? limitKeyOf(request.user) : `ip:${addressKey(request.ip)}`}${part ? `:${part}` : ''}`
    if (await allowed(request.server, name, who)) return
    return tooMany(request.server, reply, name, who)
  }, `rateLimit(${name}${part ? `:${part}` : ''})`)
}

/**
 * Whether this account may make the server fetch a link's preview now (0.10.0, S26): a place in its own count (30 in 10
 * minutes; a bot's half) and one in the instance's (600 in 10 minutes), reserved so that a refused fetch isn't counted;
 * the account's is given back when the instance's count refuses. Nothing with named limits off.
 */
export async function mayFetchPreview(fastify: FastifyInstance, user: { id: string; bot?: boolean }) {
  const who = limitKeyOf(user)
  const place = await reserve(fastify, 'previewFetch', who)
  if (!place) return false
  if (await reserve(fastify, 'previewFetchAll', 'instance')) return true
  await giveBack(fastify, 'previewFetch', who, place)
  return false
}
