import type { FastifyInstance } from 'fastify'
import { fromNodeHeaders } from 'better-auth/node'
import { registerChannelHandlers } from './handlers/channel.js'
import { registerMessageHandlers } from './handlers/message.js'
import { registerVoiceHandlers } from './handlers/voice.js'
import { IDLE_KEY, PRESENCE_KEY, registerPresenceHandlers } from './handlers/presence.js'
import { authEvents } from '../lib/authEvents.js'
import { announceProfile, dropRevokedSockets } from '../lib/profile.js'
import { openResetRequests } from '../routes/passwordResets/index.js'
import { ACCESS_ROOM, ADMINS_ROOM, CREATOR_ROOM, HOSTING_ROOM, SAFETY_ROOM, STORAGE_ROOM, serverRoom, userRoom } from './handlers/presence.js'
import { InstancePermissions, SocketEvents, hasInstanceAccess } from '@slandr/shared'
import { getInstanceAccess } from '../lib/instanceAccess.js'
import { endCallOf } from '../lib/voice.js'
import { emailWaitOver } from '../lib/talk.js'
import { accountFromToken, bearerToken, looksLikeToken, tokenSessionId } from '../lib/bots.js'
import { isStopping } from '../lib/draining.js'
import { foreignHandshake } from '../lib/origin.js'
import { duplicateAuthCookie } from '../lib/sessionCookies.js'
import { addressKey, allowed } from '../lib/rateLimit.js'
import { CLIENT_ADDRESS_HEADER, bareAddress, proxies } from '../lib/trustProxy.js'
import { SOCKET_MOST, listTooLong } from '../lib/longLists.js'
import { connectAnswered, isTooLong } from '../lib/socketParser.js'
import { socketT } from '../lib/i18n.js'
import { eq } from 'drizzle-orm'
import { user } from '../db/index.js'
import { sessionExpiresAt } from '../lib/access.js'
import type { Socket } from 'socket.io'

/** The Creator's and Admins' connections. */
const inAdminsRoom = (access: Awaited<ReturnType<typeof getInstanceAccess>>) =>
  hasInstanceAccess(access, InstancePermissions.RESET_PASSWORDS) || hasInstanceAccess(access, InstancePermissions.HANDLE_REPORTS)
/** Manage safety's (0.9.14): its own room, so the Admins' room carries nothing more. */
const inSafetyRoom = (access: Awaited<ReturnType<typeof getInstanceAccess>>) => hasInstanceAccess(access, InstancePermissions.MANAGE_SAFETY)
/** Manage access's (0.9.16): its own room too, for the call problems people report. */
const inAccessRoom = (access: Awaited<ReturnType<typeof getInstanceAccess>>) => hasInstanceAccess(access, InstancePermissions.MANAGE_ACCESS)
/** The Creator's (0.9.18): backups and the host. Not while they have no password (passwordFirst), as Instance admin isn't. */
const inCreatorRoom = (access: Awaited<ReturnType<typeof getInstanceAccess>>) => !!access?.isCreator && !access.passwordFirst
/** Manage storage's (0.9.18): the disk's jobs and its room. */
const inStorageRoom = (access: Awaited<ReturnType<typeof getInstanceAccess>>) => hasInstanceAccess(access, InstancePermissions.MANAGE_STORAGE)

/** Hosting's (0.9.20): Manage users answers requests to host, Manage access sees them. */
const inHostingRoom = (access: Awaited<ReturnType<typeof getInstanceAccess>>) =>
  hasInstanceAccess(access, InstancePermissions.MANAGE_USERS) || hasInstanceAccess(access, InstancePermissions.MANAGE_ACCESS)

// The most live connections one account holds open at once (0.10.0, S8): a tab each, the desktop app, a phone, a bot's
// few. Past it the next is refused, and the app asks again later as for any refusal (hooks/useSocket.ts).
export const SOCKETS_PER_ACCOUNT = 32

/**
 * Where a connection comes from: its address, or behind a proxy TRUST_PROXY names the one it says, as for a request
 * (0.10.0, S123: lib/trustProxy.ts; with `true`, anyone's, leftmost).
 */
export function socketAddress(handshake: { address: string; headers: Record<string, string | string[] | undefined> }) {
  return proxies().clientOf(handshake.address, handshake.headers['x-forwarded-for'])
}

/** Join or leave one of the rooms a permission decides, as `inside` says. */
function joinIf(socket: { join(room: string): unknown; leave(room: string): unknown }, room: string, inside: boolean) {
  if (inside) socket.join(room)
  else socket.leave(room)
}

/**
 * Someone's instance role changed (or a role's permissions did, for
 * everyone): their open tabs join or leave the Admins' room, so the
 * reset-request badge follows at once. Joining sends the current count.
 */
export async function syncAdminsRoom(fastify: FastifyInstance, userId?: string) {
  const sockets = await (userId ? fastify.io.in(userRoom(userId)) : fastify.io).fetchSockets()
  const accessOf = new Map<string, Promise<Awaited<ReturnType<typeof getInstanceAccess>>>>()
  let open: number | null = null
  for (const socket of sockets) {
    const id = socket.data.userId as string | undefined
    if (!id) continue
    if (!accessOf.has(id)) accessOf.set(id, getInstanceAccess(fastify.db, id))
    const access = await accessOf.get(id)!
    const admin = inAdminsRoom(access)
    const inRoom = socket.rooms.has(ADMINS_ROOM)
    socket.data.isAdmin = admin
    socket.data.isSafety = !socket.data.bot && inSafetyRoom(access)
    if (socket.data.isSafety) socket.join(SAFETY_ROOM)
    else socket.leave(SAFETY_ROOM)
    socket.data.isAccess = !socket.data.bot && inAccessRoom(access)
    if (socket.data.isAccess) socket.join(ACCESS_ROOM)
    else socket.leave(ACCESS_ROOM)
    // A Creator handed on (make-creator) leaves the Creator's room, and the new one joins it
    socket.data.isCreator = !socket.data.bot && inCreatorRoom(access)
    joinIf(socket, CREATOR_ROOM, socket.data.isCreator)
    socket.data.isStorage = !socket.data.bot && inStorageRoom(access)
    joinIf(socket, STORAGE_ROOM, socket.data.isStorage)
    socket.data.isHosting = !socket.data.bot && inHostingRoom(access)
    joinIf(socket, HOSTING_ROOM, socket.data.isHosting)
    if (admin && !inRoom) {
      socket.join(ADMINS_ROOM)
      open ??= await openResetRequests(fastify)
      socket.emit(SocketEvents.RESET_REQUESTS_CHANGED, { open })
    } else if (!admin && inRoom) {
      socket.leave(ADMINS_ROOM)
    }
  }
}

/**
 * The live connection, and what goes over it.
 *
 * Nearly everything a person does is an HTTP request; the socket is how
 * everyone else hears about it. A route makes the change, then announces it
 * to a room. Only what has to be instant comes in over the socket itself:
 * sending a message (acknowledged, and safe to send again: its nonce stops
 * a double post), joining and leaving a channel, typing, idle and active,
 * and your own mute in a call.
 *
 * Who hears what is decided by rooms, joined on the server's side only:
 *  - user:<id>: every connection of one person, for what's theirs alone
 *    (notifications, their list of DMs, their own settings on another
 *    device);
 *  - server:<id>: every member's connections, joined when they connect and
 *    kept in step by syncServerRoom. Presence, the channel list, and a
 *    channel's activity without its content (for unread marks);
 *  - channel:<id>: joined on request, after the same access check as
 *    reading it over HTTP. Message content and typing go only here, so a
 *    channel someone can't see never reaches their browser;
 *  - instance-admins: those who answer reset requests or handle reports;
 *  - instance-safety: those who hold Manage safety (0.9.14, Home's Instance health);
 *  - instance-access: those who hold Manage access (0.9.16, call reports);
 *  - instance-creator: the Creator (0.9.18, backups and the host's jobs);
 *  - instance-storage: those who hold Manage storage (0.9.18, the disk's jobs).
 * The Redis adapter (plugins/socket.ts) carries rooms across server nodes.
 *
 * A connection is checked once, as it connects (a session cookie, or a
 * bot's token). A session can end while its socket stays open, so sending
 * a message and joining a channel ask isSessionActive first, and a revoked
 * session's sockets are dropped as soon as Better Auth says so (authEvents).
 *
 * Nothing missed is replayed. On reconnecting, the app joins its channels
 * again and fetches what it shows (socket:ready), which is simpler to get
 * right than keeping every socket's missed events.
 */
export function registerSocketHandlers(fastify: FastifyInstance) {
  const { io, auth } = fastify

  // Connection counts from before a restart are stale: every socket they
  // counted is gone. Only safe with a single server node; with several, each
  // node would need its own counts so one restart doesn't wipe the others'.
  void fastify.redis.del(PRESENCE_KEY, IDLE_KEY)

  // Each check below, with its refusal answering the connection's CONNECT (0.10.2, lib/socketParser.ts): until it's
  // answered, another CONNECT on the same engine connection closes it, and a few in all do too
  type Check = Parameters<typeof io.use>[0]
  const use = (check: Check) => io.use((socket, next) => check(socket, (err) => {
    if (err) connectAnswered(socket)
    next(err)
  }))

  // Authenticate socket connections via session cookie
  use(async (socket, next) => {
    // Whom it comes from, first (0.10.0, S123): TRUST_PROXY's names looked up again if a peer it doesn't hold forwards
    // an address (as app.ts's first hook does for a request), and that address written into the one header Better Auth
    // reads, over whatever the handshake carried there
    await proxies().ensure(socket.handshake.address, socket.handshake.headers['x-forwarded-for'])
    const from = socketAddress(socket.handshake)
    const ip = bareAddress(from)
    if (ip) socket.handshake.headers[CLIENT_ADDRESS_HEADER] = ip
    else delete socket.handshake.headers[CLIENT_ADDRESS_HEADER]
    // Opening connections, per address (0.10.0, S8), before anything is looked up
    if (!(await allowed(fastify, 'socketConnect', `ip:${addressKey(from)}`).catch(() => true))) return next(new Error('Too many requests'))
    // A bot (0.8.0) or a demo account (0.9.19): its token in the handshake's
    // auth, or an Authorization header (Node clients can send one; browsers can't).
    const handshakeToken = (socket.handshake.auth as { token?: unknown } | undefined)?.token
    const token = looksLikeToken(handshakeToken) ? handshakeToken : bearerToken(socket.handshake.headers)
    // Sent with someone's cookie from another site or address (0.10.0, S19; lib/origin.ts, as plugins/socket.ts refuses
    // it at the engine): only a token signs this connection in otherwise
    if (!token && foreignHandshake(socket.handshake.headers)) return next(new Error('Foreign origin'))
    // …and one carrying a sign-in cookie twice (0.10.0, S62; lib/sessionCookies.ts)
    if (!token && duplicateAuthCookie(socket.handshake.headers.cookie)) return next(new Error('Duplicate session cookie'))
    if (token) {
      const holder = await accountFromToken(fastify.db, token)
      if (!holder) return next(new Error('Unauthorized'))
      if (holder.deactivatedAt) return next(new Error('Deactivated'))
      socket.data.userId = holder.id
      socket.data.userName = holder.name
      socket.data.sessionId = tokenSessionId(holder.tokenId)
      socket.data.bot = holder.kind === 'bot'
      socket.data.demo = holder.kind === 'demo'
      // Its own rate limits (lib/rateLimit.ts): a bot's tighter ones, a demo account's kept apart from everyone's.
      socket.data.limitKey = `${holder.kind}:${holder.id}`
      socket.data.isAdmin = false
      socket.data.isSafety = false
      socket.data.isAccess = false
      socket.data.isCreator = false
      socket.data.isStorage = false
      socket.data.isHosting = false
      return next()
    }
    // Nothing is renewed here: the answer couldn't carry the cookie's half
    // (plugins/auth.ts). The app's next request does both.
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(socket.handshake.headers as Record<string, string>),
      query: { disableCookieCache: true, disableRefresh: true },
    })
    if (!session?.user) {
      return next(new Error('Unauthorized'))
    }
    // A deactivated account signs in only to reactivate; no live connection.
    if (session.user.deactivatedAt) {
      return next(new Error('Deactivated'))
    }
    // A demo account (0.9.19) connects only with its token: a session (one racing Make a demo account) doesn't count
    const [kind] = await fastify.db.select({ demoAt: user.demoAt }).from(user).where(eq(user.id, session.user.id)).limit(1)
    if (kind?.demoAt) return next(new Error('Unauthorized'))
    socket.data.userId = session.user.id
    socket.data.userName = session.user.name
    socket.data.sessionId = session.session.id
    // When the session runs out (0.10.0 F9a): the connection closes then (watchSession, below)
    socket.data.sessionExpiresAt = new Date(session.session.expiresAt).getTime()
    socket.data.bot = false
    socket.data.demo = false
    socket.data.limitKey = session.user.id
    // Its words' language (0.9.20, lib/i18n.ts's socketT): kept here, and changed with the account's below
    socket.data.language = (session.user as { language?: string | null }).language ?? null
    // Who answers forgotten-password requests or handles reports hears about them.
    const access = await getInstanceAccess(fastify.db, session.user.id)
    socket.data.isAdmin = inAdminsRoom(access)
    socket.data.isSafety = inSafetyRoom(access)
    socket.data.isAccess = inAccessRoom(access)
    socket.data.isCreator = inCreatorRoom(access)
    socket.data.isStorage = inStorageRoom(access)
    socket.data.isHosting = inHostingRoom(access)
    next()
  })
  // One account's connections open at once (0.10.0, S8): counted as presence counts them
  use(async (socket, next) => {
    const open = Number(await fastify.redis.hget(PRESENCE_KEY, socket.data.userId as string).catch(() => 0)) || 0
    if (open >= SOCKETS_PER_ACCOUNT) return next(new Error('Too many connections'))
    next()
  })
  // The last check before a connection is let in (0.9.21): one whose sign-in check above was still running when the
  // stop began wasn't among the connections preClose closed (plugins/socket.ts), and would hold the stop open. Its
  // transport is closed rather than the connection refused, which socket.io-client would take as final: the client
  // hears its transport closing and comes back, as it does when a server goes away.
  use((socket, next) => {
    if (isStopping()) { socket.conn.close(); return }
    next()
  })

  // Account changes made inside Better Auth (lib/auth.ts).
  const onProfile = ({ userId }: { userId: string }) =>
    announceProfile(fastify, userId).catch((err) => fastify.log.error({ err }, 'announcing a profile change failed'))
  const onSessions = ({ userId }: { userId: string }) =>
    dropRevokedSockets(fastify, userId).catch((err) => fastify.log.error({ err }, 'dropping revoked sockets failed'))
  // One session signed out (0.10.0 F9a): its connections, on every node (the Redis adapter carries it)
  const onSessionEnded = ({ sessionId }: { sessionId: string }) => { io.in(sessionRoom(sessionId)).disconnectSockets(true) }
  // The Creator and Admins see forgot-password requests arrive (1.4).
  const onResetRequests = () =>
    openResetRequests(fastify)
      .then((open) => io.to(ADMINS_ROOM).emit(SocketEvents.RESET_REQUESTS_CHANGED, { open }))
      .catch((err) => fastify.log.error({ err }, 'announcing reset requests failed'))
  const onVerified = ({ userId, email }: { userId: string; email: string }) => {
    io.to(userRoom(userId)).emit(SocketEvents.EMAIL_VERIFIED, { email })
    // A call of theirs waiting for a confirmed email opens to them (0.9.18, part seven)
    emailWaitOver(fastify, userId).catch((err) => fastify.log.error({ err }, 'ending an email wait in a call failed'))
  }
  // An account gone (0.10.0, S63): every live connection of it and of its bots closes, on every node (the Redis
  // adapter carries it), within the moment; the servers each was in hear it leave, as Delete bot says it; calls end.
  // Until then the other tabs and the bots' sockets stayed open and heard everything.
  const onDeleted = ({ userId, serverIds = [], bots = [] }: { userId: string; serverIds?: string[]; bots?: { id: string; serverIds: string[] }[] }) => {
    for (const gone of [{ id: userId, serverIds }, ...bots]) {
      io.in(userRoom(gone.id)).disconnectSockets(true)
      for (const serverId of gone.serverIds) io.to(serverRoom(serverId)).emit(SocketEvents.MEMBER_LEFT, { serverId, userId: gone.id })
      endCallOf(fastify, gone.id).catch((err) => fastify.log.error({ err }, 'ending a deleted account\'s call failed'))
    }
  }
  // Use servers' themes (0.9.18, part ten): their other devices ask what to wear again
  const onServerThemes = ({ userId }: { userId: string }) => { io.to(userRoom(userId)).emit(SocketEvents.SERVER_THEMES_MINE, {}) }
  // The language (0.9.20): their other tabs and devices change to it at once
  const onLanguage = ({ userId, language }: { userId: string; language: string | null }) => {
    io.to(userRoom(userId)).emit(SocketEvents.LANGUAGE_MINE, { language })
    // what this process's sockets of theirs answer in (socketT)
    void io.in(userRoom(userId)).local.fetchSockets().then((mine) => { for (const s of mine) s.data.language = language }).catch(() => {})
  }
  authEvents.on('profileChanged', onProfile)
  authEvents.on('sessionsChanged', onSessions)
  authEvents.on('sessionEnded', onSessionEnded)
  authEvents.on('resetRequestsChanged', onResetRequests)
  authEvents.on('emailVerified', onVerified)
  authEvents.on('accountDeleted', onDeleted)
  authEvents.on('serverThemesChanged', onServerThemes)
  authEvents.on('languageChanged', onLanguage)
  fastify.addHook('onClose', async () => {
    authEvents.off('profileChanged', onProfile)
    authEvents.off('sessionsChanged', onSessions)
    authEvents.off('sessionEnded', onSessionEnded)
    authEvents.off('resetRequestsChanged', onResetRequests)
    authEvents.off('emailVerified', onVerified)
    authEvents.off('accountDeleted', onDeleted)
    authEvents.off('serverThemesChanged', onServerThemes)
    authEvents.off('languageChanged', onLanguage)
  })

  io.on('connection', async (socket) => {
    connectAnswered(socket)
    // An event carrying more than any Slandr takes (0.10.0, lib/longLists.ts) is refused before its handler reads it: its
    // ack, when it asked for one, says so
    socket.use((packet, next) => {
      // (one lib/socketParser.ts didn't parse at all carries its mark; listTooLong, at a live event's ceilings, is a second look)
      if (!packet.some(isTooLong) && !listTooLong(packet, SOCKET_MOST)) return next()
      const ack = packet[packet.length - 1]
      if (typeof ack === 'function') ack({ success: false, error: socketT(socket)('Validation failed'), code: 'LIST_TOO_LONG' })
    })
    const userId = socket.data.userId as string
    // At debug, off in production (0.10.0, F7, S99): at info the server's log, kept by size alone, was a record of when
    // each account connected
    fastify.log.debug({ userId }, 'Socket connected')
    // Every listener before the first await (0.10.0, K1a): an event the app sends the moment it's connected (joining the
    // channel it has open) arrives while the lines below wait on Redis and the database, and with no listener yet it was
    // dropped, so an instance Admin's first channel join went unanswered
    registerChannelHandlers(socket, fastify, userId)
    registerMessageHandlers(io, socket, fastify, userId)
    registerVoiceHandlers(socket, fastify, userId)
    watchSession(fastify, socket)
    // The rest waits on Redis and the database: a failure there is logged and the connection closed, so the app comes
    // back on a fresh one rather than staying on one half set up (and it never reaches the process: S79)
    try {
      if (socket.data.isAdmin) {
        await socket.join(ADMINS_ROOM)
        socket.emit(SocketEvents.RESET_REQUESTS_CHANGED, { open: await openResetRequests(fastify) })
      }
      if (socket.data.isSafety) await socket.join(SAFETY_ROOM)
      if (socket.data.isAccess) await socket.join(ACCESS_ROOM)
      if (socket.data.isCreator) await socket.join(CREATOR_ROOM)
      if (socket.data.isStorage) await socket.join(STORAGE_ROOM)
      if (socket.data.isHosting) await socket.join(HOSTING_ROOM)
      // Gone while the lines above waited: nothing to count (presence counts a connection and hears it close in the same
      // turn, so one that had already closed would stay counted)
      if (socket.disconnected) return
      await registerPresenceHandlers(io, socket, fastify, userId)
    } catch (err) {
      fastify.log.error({ err, userId }, 'setting up a live connection failed')
      socket.disconnect(true)
    }
  })
}

/** A signed-in session's own room (0.10.0 F9a): every connection of that session, so signing out closes them together. */
const sessionRoom = (sessionId: string) => `session:${sessionId}`

// The longest a session's timer waits before it looks again (0.10.0 F9a): a day, well under setTimeout's 24.8 days
const SESSION_LOOK_MOST_MS = 24 * 3600_000

/**
 * A signed-in connection closes when its session runs out (0.10.0 F9a, S112): a timer at the session's time, which
 * then reads the session's row again. Renewed meanwhile (the app's get-session moves the time on), it waits for the
 * new time; gone or run out, the connection closes. Until then a socket outlived its session until it next sent a
 * message or joined a channel, hearing its rooms. A bot's or a demo account's token has no time (its revocation closes
 * it: dropRevokedSockets). One timer per connection, cleared when it closes; never longer than a day at a time. Its
 * first look is at once, after the connection joins its session's room, so a sign-out in between is caught too.
 */
export function watchSession(fastify: FastifyInstance, socket: Socket) {
  if (!socket.data.sessionExpiresAt) return
  void socket.join(sessionRoom(socket.data.sessionId as string))
  let timer: NodeJS.Timeout | undefined
  const arm = (when: number) => {
    // (a few milliseconds past the time, so the row read then has run out by the database's clock too)
    timer = setTimeout(look, Math.min(Math.max(when - Date.now(), 0) + 25, SESSION_LOOK_MOST_MS))
  }
  const look = async () => {
    if (socket.disconnected) return
    try {
      const expires = await sessionExpiresAt(fastify.db, socket.data.sessionId as string)
      if (socket.disconnected) return
      if (!expires || expires.getTime() <= Date.now()) socket.disconnect(true)
      else arm(expires.getTime())
    } catch (err) {
      // (the database away for a moment: look again in a minute rather than close every connection)
      fastify.log.error({ err }, 'looking at a session\'s time failed')
      arm(Date.now() + 60_000)
    }
  }
  socket.on('disconnect', () => clearTimeout(timer))
  // Read once now, after joining the session's room (fix round 1): a sign-out answered between the handshake and the
  // join told a room this connection wasn't in yet, so the row is asked; from here on the room hears any sign-out
  void look()
}
