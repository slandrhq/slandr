import type { Server, Socket } from 'socket.io'
import type { FastifyInstance } from 'fastify'
import { eq, inArray, sql } from 'drizzle-orm'
import { SocketEvents, type Presence } from '@slandr/shared'
import { serverMembers, user } from '../../db/index.js'
import { looksOnlyAt, openAdminViews } from '../../lib/access.js'
import { allowed } from '../../lib/rateLimit.js'
import { isStopping, track } from '../../lib/draining.js'
import { listening, tellConnected } from '../../lib/tell.js'
import { sayFailed } from '../../lib/stores.js'
import { forgetSeen } from '../../lib/outgoingSeen.js'

// Hash of userId -> number of open sockets. Someone is online while the count
// is above zero, so closing one of two tabs doesn't mark them offline.
export const PRESENCE_KEY = 'presence'
// Hash of userId -> how many of those sockets are idle (no activity for
// IDLE_AFTER_MS). When all of them are, an Online person shows Away (5.11).
export const IDLE_KEY = 'presence:idle'
// Hash of userId -> when they last did something (ms), for "Active 25 min
// ago" (2.9). Saved to user.last_active_at when their last socket goes.
export const ACTIVE_KEY = 'presence:active'

export const serverRoom = (serverId: string) => `server:${serverId}`
export const userRoom = (userId: string) => `user:${userId}`
// Who hears about forgotten-password requests (1.4) and Instance admin's reports (6.12).
export const ADMINS_ROOM = 'instance-admins'
// Who holds Manage safety (0.9.14): Home's Instance health hears that a server locked down or a raid alert came.
export const SAFETY_ROOM = 'instance-safety'
// Who holds Manage access (0.9.16): Instance admin → Call reports and Home's Instance health hear that a call problem was reported.
export const ACCESS_ROOM = 'instance-access'
// The Creator's (0.9.18): backups and the host, which are theirs alone, hear how a job is going (job:updated).
export const CREATOR_ROOM = 'instance-creator'
// Who holds Manage storage (0.9.18): the disk's jobs (measuring, cleaning up) and running low on room.
export const STORAGE_ROOM = 'instance-storage'
// Who holds Manage users or Manage access (0.9.20): Instance admin → Hosting hears that a request to host came or was answered.
export const HOSTING_ROOM = 'instance-hosting'

// Decrement the socket count (and the idle count, for an idle socket) and,
// at zero, delete both in one atomic step. As separate commands, another
// tab's increment could land between them and be deleted, leaving a
// connected user marked offline.
const DECREMENT = `
local n = redis.call('HINCRBY', KEYS[1], ARGV[1], -1)
if ARGV[2] == '1' then redis.call('HINCRBY', KEYS[2], ARGV[1], -1) end
if n <= 0 then
  redis.call('HDEL', KEYS[1], ARGV[1])
  redis.call('HDEL', KEYS[2], ARGV[1])
end
return n`

// Stamp when someone was last active and give back the stamp it replaces, in one step (0.9.19: the bus's
// person.connected says when they were last active before now).
const SWAP_ACTIVE = `
local before = redis.call('HGET', KEYS[1], ARGV[1])
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
return before`

// person.connected is told again, while someone stays, each time their activity crosses into a new quarter hour: every
// time zone's offset is a whole number of quarter hours, so a listener's own midnight always falls on one, and it
// counts a person once a day by comparing lastActiveAt with its day's start (Slandr never decides when a day starts).
const TELL_EVERY_MS = 15 * 60_000

/**
 * Stamp this person active now. While a module listens for person.connected, the stamp is swapped and the one before
 * returned (null: none, so they weren't connected); otherwise it's only set, as it always was, and null comes back.
 */
async function stampActive(fastify: FastifyInstance, userId: string, now: number): Promise<number | null> {
  if (!listening('person.connected')) {
    await fastify.redis.hset(ACTIVE_KEY, userId, now)
    return null
  }
  const before = (await fastify.redis.eval(SWAP_ACTIVE, 1, ACTIVE_KEY, userId, String(now))) as string | null
  return before ? Number(before) : null
}

export type PresenceInfo = { online: boolean; status: Presence; lastActiveAt: string | null }
type Status = 'online' | 'away' | 'invisible'

/**
 * How a set of people look to others right now: offline (not connected, or
 * Invisible), Away (chosen, or every device idle, with when they were last
 * active) or online.
 */
export async function presenceOf(fastify: FastifyInstance, userIds: string[]): Promise<Map<string, PresenceInfo>> {
  if (userIds.length === 0) return new Map()
  const [counts, idle, active, rows] = await Promise.all([
    fastify.redis.hmget(PRESENCE_KEY, ...userIds),
    fastify.redis.hmget(IDLE_KEY, ...userIds),
    fastify.redis.hmget(ACTIVE_KEY, ...userIds),
    fastify.db.select({ id: user.id, status: user.presenceStatus, lastActiveAt: user.lastActiveAt }).from(user).where(inArray(user.id, userIds)),
  ])
  const byId = new Map(rows.map((r) => [r.id, r]))
  return new Map(userIds.map((id, i): [string, PresenceInfo] => {
    const row = byId.get(id)
    const sockets = Number(counts[i] ?? 0)
    if (sockets <= 0 || !row || row.status === 'invisible') return [id, { online: false, status: 'offline', lastActiveAt: null }]
    const away = row.status === 'away' || Number(idle[i] ?? 0) >= sockets
    const last = active[i] ? new Date(Number(active[i])).toISOString() : row.lastActiveAt?.toISOString() ?? null
    return [id, away ? { online: true, status: 'away', lastActiveAt: last } : { online: true, status: 'online', lastActiveAt: null }]
  }))
}

/** Just connected or not, as others see it (Away counts as connected). */
export async function onlineStatus(fastify: FastifyInstance, userIds: string[]) {
  const presence = await presenceOf(fastify, userIds)
  return new Map([...presence].map(([id, p]) => [id, p.online]))
}

/** One person's presence fields for a reply ({ online, status, lastActiveAt }). */
export const presenceFields = (presence: Map<string, PresenceInfo>, id: string): PresenceInfo =>
  presence.get(id) ?? { online: false, status: 'offline', lastActiveAt: null }

/**
 * Who sees someone's presence: the people in their servers (one room per
 * server), and their friends and the people in their DMs and groups, who
 * may share no server with them.
 */
export async function presenceAudience(fastify: FastifyInstance, userId: string): Promise<string[]> {
  const [memberships, people] = await Promise.all([
    fastify.db.select({ serverId: serverMembers.serverId }).from(serverMembers).where(eq(serverMembers.userId, userId)),
    fastify.db.execute<{ id: string }>(sql`
      select friend_id as id from friends where user_id = ${userId}
      union
      select other.user_id from dm_participants mine
      join dm_participants other on other.channel_id = mine.channel_id and other.user_id <> mine.user_id
      where mine.user_id = ${userId}`),
  ])
  return [...memberships.map((m) => serverRoom(m.serverId)), ...people.rows.map((p) => userRoom(p.id))]
}

/** Tell everyone who can see it how someone looks now. */
export async function announcePresence(fastify: FastifyInstance, userId: string) {
  const [presence, rooms] = await Promise.all([presenceOf(fastify, [userId]), presenceAudience(fastify, userId)])
  if (rooms.length === 0) return
  const { status, lastActiveAt } = presenceFields(presence, userId)
  fastify.io.to(rooms).emit(SocketEvents.PRESENCE_UPDATE, { userId, status, lastActiveAt })
}

/**
 * A small allowance that fills again over time: `burst` at once, then one every `everyMs`. Whether one is left now
 * (and it's taken). Kept in memory by its owner (a socket, a person on this node).
 */
type Allowance = { left: number; at: number }
function take(a: Allowance, burst: number, everyMs: number, now = Date.now()) {
  a.left = Math.min(burst, a.left + (now - a.at) / everyMs)
  a.at = now
  if (a.left < 1) return false
  a.left -= 1
  return true
}

// Idle and active from one connection (0.10.0, S8): the app sends one when a tab goes idle or comes back, and while
// someone is active at most once a minute, so ten at once and then one every three seconds is far more than any tab
// sends. Past it they're ignored: each one costs Redis and may announce the person to every server they're in.
const PRESENCE_EVENTS_BURST = 10
const PRESENCE_EVENTS_EVERY_MS = 3_000
export function presenceEventAllowed(socket: Socket, now = Date.now()) {
  const a = (socket.data.presenceAllowance ??= { left: PRESENCE_EVENTS_BURST, at: now }) as Allowance
  return take(a, PRESENCE_EVENTS_BURST, PRESENCE_EVENTS_EVERY_MS, now)
}

// Announcing someone (0.10.0, S8) reads Redis and the database and reaches every server they're in, so each person's
// announcements from this node are held to five at once and then one a second. One that comes too soon waits for its
// turn, and only one waits: when it goes it says how they look by then, so the last change always arrives.
const ANNOUNCE_BURST = 5
const ANNOUNCE_EVERY_MS = 1_000
const announcing = new Map<string, Allowance & { waiting: ReturnType<typeof setTimeout> | null }>()
export async function announcePresenceSoon(fastify: FastifyInstance, userId: string) {
  const now = Date.now()
  // Forget people whose allowance is full again and who have nothing waiting, now and then
  if (announcing.size > 1000) {
    for (const [id, a] of announcing) if (!a.waiting && now - a.at > ANNOUNCE_BURST * ANNOUNCE_EVERY_MS) announcing.delete(id)
  }
  let a = announcing.get(userId)
  if (!a) announcing.set(userId, a = { left: ANNOUNCE_BURST, at: now, waiting: null })
  if (a.waiting) return
  if (take(a, ANNOUNCE_BURST, ANNOUNCE_EVERY_MS, now)) return announcePresence(fastify, userId)
  const turn = a
  turn.waiting = setTimeout(() => {
    turn.waiting = null
    if (isStopping()) return
    take(turn, ANNOUNCE_BURST, ANNOUNCE_EVERY_MS)
    announcePresence(fastify, userId).catch((err) => fastify.log.error({ err }, 'announcing presence failed'))
  }, Math.ceil((1 - turn.left) * ANNOUNCE_EVERY_MS))
  turn.waiting.unref?.()
}

export async function registerPresenceHandlers(
  io: Server,
  socket: Socket,
  fastify: FastifyInstance,
  userId: string
) {
  // Count this socket and register its disconnect handler before any other
  // await. Otherwise a socket that drops during the membership lookup would
  // be counted but never uncounted, leaving its user "online" for good.
  // Redis runs commands from this connection in order, so the increment
  // always lands before this socket's own decrement.
  socket.data.idle = false
  // (a count Redis can't take, full or away, leaves them uncounted rather than the connection unmade: they show offline
  // to others until their next connection, and their app works; 0.10.0, F7, S47)
  const counted = fastify.redis.hincrby(PRESENCE_KEY, userId, 1).catch((err: unknown) => {
    sayFailed(fastify.log, 'counting a live connection', err)
    return null
  })
  // Connected (the bus's person.connected, 0.9.19, while a module listens): when they were last active before now,
  // from another open tab's stamp, else what was saved when their last one closed
  const connectedAt = Date.now()
  void stampActive(fastify, userId, connectedAt).then(async (before) => {
    if (!listening('person.connected')) return
    const last = before ?? (await fastify.db.select({ at: user.lastActiveAt }).from(user).where(eq(user.id, userId)).limit(1))[0]?.at?.getTime() ?? null
    void tellConnected(fastify.db, userId, last === null ? null : new Date(last))
  }).catch((err) => sayFailed(fastify.log, 'stamping a connection', err, 'error'))

  // Kept until it settles (0.9.21, lib/draining.ts): a stop closes every connection, and this must finish before Redis
  // and the database close
  socket.on('disconnecting', () => track((async () => {
    const wasIdle = socket.data.idle === true
    socket.data.idle = false
    // (never counted: nothing to take back)
    if ((await counted) === null) return
    const remaining = (await fastify.redis.eval(DECREMENT, 2, PRESENCE_KEY, IDLE_KEY, userId, wasIdle ? '1' : '0')) as number
    if (remaining <= 0) {
      // Gone: keep when they were last active for "Active … ago".
      const last = Number(await fastify.redis.hget(ACTIVE_KEY, userId)) || Date.now()
      await fastify.redis.hdel(ACTIVE_KEY, userId)
      await fastify.db.update(user).set({ lastActiveAt: new Date(last) }).where(eq(user.id, userId))
    }
    // Invisible people were never announced, so there's nothing to take back.
    // Otherwise they went offline, or their last active tab closed (Away).
    if (socket.data.status !== 'invisible' && (remaining <= 0 || !wasIdle)) await announcePresenceSoon(fastify, userId)
  })(), (err) => { sayFailed(fastify.log, 'writing down a disconnection', err, 'error') }))

  // Idle and active again, from the tab (5.11). Sent at most once a minute
  // while someone is active; more than a tab ever sends is ignored (0.10.0).
  // (Each listener's failure is logged, never left to the process: S79, 0.10.0)
  socket.on(SocketEvents.PRESENCE_IDLE, () => void (async () => {
    if (socket.data.idle || !presenceEventAllowed(socket)) return
    socket.data.idle = true
    const [idle, sockets] = await Promise.all([fastify.redis.hincrby(IDLE_KEY, userId, 1), fastify.redis.hget(PRESENCE_KEY, userId)])
    if (socket.data.status === 'online' && idle >= Number(sockets ?? 0)) await announcePresenceSoon(fastify, userId)
  })().catch((err) => fastify.log.error({ err }, 'noting an idle tab failed')))
  socket.on(SocketEvents.PRESENCE_ACTIVE, () => void (async () => {
    if (!presenceEventAllowed(socket)) return
    const now = Date.now()
    const before = await stampActive(fastify, userId, now)
    if (before !== null && Math.floor(before / TELL_EVERY_MS) !== Math.floor(now / TELL_EVERY_MS)) void tellConnected(fastify.db, userId, new Date(before))
    if (!socket.data.idle) return
    socket.data.idle = false
    const [idle, sockets] = await Promise.all([fastify.redis.hincrby(IDLE_KEY, userId, -1), fastify.redis.hget(PRESENCE_KEY, userId)])
    // Every tab was idle until now: they're back from Away.
    if (socket.data.status === 'online' && idle + 1 >= Number(sockets ?? 0)) await announcePresenceSoon(fastify, userId)
  })().catch((err) => fastify.log.error({ err }, 'noting an active tab failed')))

  // Presence goes to people who share a server (one room per server; routes
  // keep these rooms in step when memberships change, see syncServerRoom),
  // and to friends and DM partners through their own rooms.
  const memberships = await fastify.db
    .select({ serverId: serverMembers.serverId })
    .from(serverMembers)
    .where(eq(serverMembers.userId, userId))
  const [me] = await fastify.db.select({ status: user.presenceStatus }).from(user).where(eq(user.id, userId)).limit(1)
  socket.data.status = (me?.status ?? 'online') as Status
  // Servers they're looking in on as an instance Admin (6.3) are live too,
  // while the look stands (its time, and the permission it needs).
  const viewing = await openAdminViews(fastify.db, userId)
  const rooms = [...memberships, ...viewing].map((m) => serverRoom(m.serverId))
  await socket.join([userRoom(userId), ...rooms])
  // Anything the client fetched before this point may already be stale.
  socket.emit(SocketEvents.SOCKET_READY)

  // The first tab, or a new one while every other tab was idle (Away → online).
  const idle = Number(await fastify.redis.hget(IDLE_KEY, userId).catch(() => 0))
  if (socket.connected && socket.data.status !== 'invisible' && ((await counted) === 1 || idle > 0)) await announcePresenceSoon(fastify, userId)

  // Typing updates only go to a channel this socket has joined, and joining
  // is access-checked (handlers/channel.ts), so they can't be sprayed into
  // arbitrary channels. The payload is untrusted, so don't destructure it.
  const relayTyping = async (data: unknown, typing: boolean) => {
    const channelId = (data as { channelId?: unknown } | null)?.channelId
    if (typeof channelId !== 'string') return
    const room = `channel:${channelId}`
    if (!socket.rooms.has(room)) return
    // Past the limit, typing updates are just dropped.
    if (!(await allowed(fastify, 'typing', (socket.data.limitKey as string | undefined) ?? userId).catch(() => false))) return
    // An instance Admin looking in read-only can't post, and isn't shown typing.
    if (await looksOnlyAt(fastify.db, userId, channelId).catch((err) => { fastify.log.warn({ err }, 'typing: could not tell whether a look is read-only'); return true })) return
    socket.to(room).emit(SocketEvents.TYPING_UPDATE, { channelId, userId, typing })
  }

  const relay = (data: unknown, typing: boolean) => { relayTyping(data, typing).catch((err) => fastify.log.error({ err }, 'passing on typing failed')) }
  socket.on(SocketEvents.TYPING_START, (data: unknown) => relay(data, true))
  socket.on(SocketEvents.TYPING_STOP, (data: unknown) => relay(data, false))
}

/**
 * Keep a user's sockets in step with a membership change made over HTTP
 * (accepting an invite, leaving, a server being deleted), so presence starts
 * or stops without waiting for a reconnect. Works across nodes through the
 * Redis adapter.
 */
export function syncServerRoom(io: Server, userId: string, serverId: string, member: boolean) {
  // (what outgoing webhooks remember of who's in, 1.0.0)
  forgetSeen()
  const sockets = io.in(userRoom(userId))
  if (member) sockets.socketsJoin(serverRoom(serverId))
  else sockets.socketsLeave(serverRoom(serverId))
}

/**
 * Set your status: your sockets remember it, and everyone who can see your
 * presence sees you go offline (Invisible), Away, or come back online, if
 * you're connected.
 */
export async function setPresenceStatus(fastify: FastifyInstance, userId: string, status: Status) {
  await fastify.db.update(user).set({ presenceStatus: status, updatedAt: new Date() }).where(eq(user.id, userId))
  const sockets = await fastify.io.in(userRoom(userId)).fetchSockets()
  for (const s of sockets) s.data.status = status
  const connected = Number(await fastify.redis.hget(PRESENCE_KEY, userId)) > 0
  if (connected) await announcePresenceSoon(fastify, userId)
}
