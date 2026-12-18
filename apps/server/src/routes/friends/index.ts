import type { FastifyInstance, FastifyPluginAsync } from 'fastify'
import { and, desc, eq, ilike, isNull, ne, or, sql } from 'drizzle-orm'
import { FriendRequestSchema, FriendSettingsSchema, SocketEvents, issueWords } from '@slandr/shared'
import { blocks, friendRequests, friends, user } from '../../db/index.js'
import { requireAuth, requireNotDemo, requirePerson } from '../../middleware/requireAuth.js'
import { DEMO_UNREACHABLE, isDemo } from '../../lib/demo.js'
import { avatarOf } from '../../lib/avatar.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { blockedEitherWay, friendState, linkedTo, makeFriends, mayRequest, newFriendCode, unfriend } from '../../lib/people.js'
import { announcePresence, presenceFields, presenceOf, userRoom } from '../../socket/handlers/presence.js'
import { isBot } from '../../lib/bots.js'
import { blockEndsCall, inConversationCalls } from '../../lib/dmCalls.js'

type Target = { userId: string }

/** Both people's Friends lists changed; each reloads. */
function friendsChanged(fastify: FastifyInstance, ...userIds: string[]) {
  fastify.io.to(userIds.map(userRoom)).emit(SocketEvents.FRIENDS_CHANGED)
}

/** New friends see each other's presence at once, without a reconnect. */
async function introduce(fastify: FastifyInstance, a: string, b: string) {
  friendsChanged(fastify, a, b)
  await Promise.all([announcePresence(fastify, a), announcePresence(fastify, b)])
}

// ------------------------------------------------------------------
// /api/friends — friends, requests, your friend link and blocking
// (2.4–2.10, 5.12). Requests go to people you already know: someone you
// share a server or a conversation with, found in Add a friend's list or on
// their profile card. Nobody else can find you; a friend link makes friends
// of whoever opens it.
// ------------------------------------------------------------------
const friendRoutes: FastifyPluginAsync = async (fastify) => {
  const person = { id: user.id, name: user.name, image: avatarOf(user) }
  // A server you share with them now, for "in Book Club with you".
  const sharedServer = (me: string, other: typeof user.id) => sql<string | null>`(
    select s.name from server_members mine
    join server_members theirs on theirs.server_id = mine.server_id and theirs.user_id = ${other}
    join servers s on s.id = mine.server_id
    where mine.user_id = ${me} order by s.name limit 1)`

  // ----------------------------------------------------------------
  // GET /api/friends
  // Your friends (with presence, and inCall: in a call in a DM or a group
  // now, never with whom, 0.9.18), requests both ways, the people you've
  // blocked, who may send you requests, and who can ring you (0.9.18).
  // ----------------------------------------------------------------
  fastify.get('/', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const [mine, incoming, outgoing, blocked, [settings]] = await Promise.all([
        fastify.db.select({ ...person, since: friends.createdAt, sharedServer: sharedServer(me, user.id) })
          .from(friends).innerJoin(user, eq(user.id, friends.friendId))
          .where(and(eq(friends.userId, me), isNull(user.deactivatedAt))).orderBy(user.name),
        fastify.db.select({ ...person, at: friendRequests.createdAt, sharedServer: sharedServer(me, user.id) })
          .from(friendRequests).innerJoin(user, eq(user.id, friendRequests.fromId))
          .where(and(eq(friendRequests.toId, me), isNull(user.deactivatedAt))).orderBy(desc(friendRequests.createdAt)),
        fastify.db.select({ ...person, at: friendRequests.createdAt })
          .from(friendRequests).innerJoin(user, eq(user.id, friendRequests.toId))
          .where(and(eq(friendRequests.fromId, me), isNull(user.deactivatedAt))).orderBy(desc(friendRequests.createdAt)),
        fastify.db.select({ ...person, at: blocks.createdAt })
          .from(blocks).innerJoin(user, eq(user.id, blocks.blockedId))
          .where(eq(blocks.blockerId, me)).orderBy(desc(blocks.createdAt)),
        fastify.db.select({ requestsFrom: user.friendRequests, ringFrom: user.ringFrom }).from(user).where(eq(user.id, me)).limit(1),
      ])
      const [presence, inCall] = await Promise.all([presenceOf(fastify, mine.map((f) => f.id)), inConversationCalls(fastify, mine.map((f) => f.id))])
      return reply.send({
        friends: mine.map((f) => ({ ...f, ...presenceFields(presence, f.id), inCall: inCall.has(f.id) })),
        incoming, outgoing, blocked,
        requestsFrom: settings?.requestsFrom ?? 'servers',
        ringFrom: settings?.ringFrom ?? 'everyone',
      })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/friends/people?q=
  // Add a friend's list: everyone you share a server or a conversation
  // with who isn't your friend yet, found by name, with where you stand
  // (a request either way) and whether their setting lets you ask (5.12).
  // No bots, deactivated accounts or blocks either way. The first 50, and
  // whether there are more (type to narrow).
  // ----------------------------------------------------------------
  fastify.get<{ Querystring: { q?: string } }>('/people', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const q = request.query.q?.trim().slice(0, 100) ?? ''
      const escaped = q.replace(/[\\%_]/g, (c) => `\\${c}`)
      const known = sql`(
        select theirs.user_id from server_members mine join server_members theirs on theirs.server_id = mine.server_id where mine.user_id = ${me}
        union
        select theirs.user_id from dm_participants mine join dm_participants theirs on theirs.channel_id = mine.channel_id where mine.user_id = ${me})`
      const rows = await fastify.db
        .select({
          ...person,
          sharedServer: sharedServer(me, user.id),
          setting: user.friendRequests,
          sent: sql<boolean>`exists (select 1 from friend_requests r where r.from_id = ${me} and r.to_id = ${user.id})`,
          received: sql<boolean>`exists (select 1 from friend_requests r where r.from_id = ${user.id} and r.to_id = ${me})`,
        })
        .from(user)
        .where(and(
          sql`${user.id} in ${known}`,
          ne(user.id, me),
          eq(user.isBot, false),
          // A demo account (0.9.19) takes no friend requests: never suggested
          isNull(user.demoAt),
          isNull(user.deactivatedAt),
          sql`not exists (select 1 from blocks b where (b.blocker_id = ${me} and b.blocked_id = ${user.id}) or (b.blocker_id = ${user.id} and b.blocked_id = ${me}))`,
          sql`not exists (select 1 from friends f where f.user_id = ${me} and f.friend_id = ${user.id})`,
          q ? ilike(user.name, `%${escaped}%`) : undefined,
        ))
        // Names that start with what you typed come first
        .orderBy(...(q ? [sql`${user.name} ilike ${`${escaped}%`} desc`] : []), sql`lower(${user.name})`, user.id)
        .limit(51)
      const people = rows.slice(0, 50).map(({ setting, sent, received, ...p }) => {
        const state = received ? 'received' : sent ? 'sent' : 'none'
        // In the list means a server or a conversation in common; People in my servers needs the server
        const canRequest = state === 'none' && (setting === 'everyone' || (setting === 'servers' && p.sharedServer !== null))
        return { ...p, state, canRequest }
      })
      return reply.send({ people, more: rows.length > 50 })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/friends/with/:userId
  // Where you stand with someone (2.9): friends, a request either way,
  // whether you've blocked them, and whether you may send a request.
  // ----------------------------------------------------------------
  fastify.get<{ Params: Target }>('/with/:userId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const them = request.params.userId
      if (them === me) return reply.send({ state: 'self', blocked: false, canRequest: false })
      const [iBlocked] = await fastify.db.select({ one: sql`1` }).from(blocks).where(and(eq(blocks.blockerId, me), eq(blocks.blockedId, them))).limit(1)
      const state = await friendState(fastify.db, me, them)
      const may = state === 'none' ? await mayRequest(fastify.db, me, them) : 'ok'
      return reply.send({ state, blocked: !!iBlocked, canRequest: state === 'none' && may === 'ok' })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/friends/requests  { userId }
  // Ask to be friends. If they'd already asked you, you're friends now.
  // Their setting decides (5.12); a block either way looks like nobody's there.
  // ----------------------------------------------------------------
  fastify.post('/requests', {
    preHandler: [requireAuth, requirePerson, requireNotDemo, rateLimit('friendRequest')],
    async handler(request, reply) {
      const parsed = FriendRequestSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const me = request.user!.id
      const them = parsed.data.userId
      if (them === me) return reply.status(400).send({ error: request.t('Bad request'), message: request.t("You can't add yourself.") })
      // A bot (0.8.0) has no friends: message it instead.
      if (await isBot(fastify.db, them)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t("Bots don't have friends. Message it instead."), code: 'BOT' })
      // Nor a demo account (0.9.19), either way
      if (await isDemo(fastify.db, them)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(DEMO_UNREACHABLE), code: 'DEMO' })
      const state = await friendState(fastify.db, me, them)
      if (state === 'friends') return reply.send({ state: 'friends' })
      if (state === 'sent') return reply.send({ state: 'sent' })
      if (state === 'received') {
        if (await blockedEitherWay(fastify.db, me, them)) return reply.status(404).send({ error: request.t('Not found') })
        await makeFriends(fastify.db, me, them)
        await introduce(fastify, me, them)
        return reply.send({ state: 'friends' })
      }
      const may = await mayRequest(fastify.db, me, them)
      if (may === 'hidden') return reply.status(404).send({ error: request.t('Not found') })
      if (may === 'closed') return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('They aren’t taking friend requests.') })
      await fastify.db.insert(friendRequests).values({ fromId: me, toId: them }).onConflictDoNothing()
      friendsChanged(fastify, me, them)
      return reply.status(201).send({ state: 'sent' })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/friends/requests/:userId/accept — say yes to their request.
  // ----------------------------------------------------------------
  fastify.post<{ Params: Target }>('/requests/:userId/accept', {
    preHandler: [requireAuth, requireNotDemo],
    async handler(request, reply) {
      const me = request.user!.id
      const them = request.params.userId
      const [asked] = await fastify.db.select({ one: sql`1` }).from(friendRequests)
        .where(and(eq(friendRequests.fromId, them), eq(friendRequests.toId, me))).limit(1)
      if (!asked || (await blockedEitherWay(fastify.db, me, them))) return reply.status(404).send({ error: request.t('Not found') })
      await makeFriends(fastify.db, me, them)
      await introduce(fastify, me, them)
      return reply.send({ state: 'friends' })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/friends/requests/:userId
  // Cancel your request to them, or decline theirs. They aren't told
  // which; the request just goes.
  // ----------------------------------------------------------------
  fastify.delete<{ Params: Target }>('/requests/:userId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const them = request.params.userId
      const gone = await fastify.db.delete(friendRequests)
        .where(or(and(eq(friendRequests.fromId, me), eq(friendRequests.toId, them)), and(eq(friendRequests.fromId, them), eq(friendRequests.toId, me))))
        .returning({ fromId: friendRequests.fromId })
      if (gone.length === 0) return reply.status(404).send({ error: request.t('Not found') })
      friendsChanged(fastify, me, them)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/friends/:userId — Remove friend. Your conversation stays.
  // ----------------------------------------------------------------
  fastify.delete<{ Params: Target }>('/:userId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const them = request.params.userId
      const gone = await fastify.db.delete(friends)
        .where(or(and(eq(friends.userId, me), eq(friends.friendId, them)), and(eq(friends.userId, them), eq(friends.friendId, me))))
        .returning({ userId: friends.userId })
      if (gone.length === 0) return reply.status(404).send({ error: request.t('Not found') })
      friendsChanged(fastify, me, them)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/friends/settings  { requestsFrom?, ringFrom? } — Privacy
  // (5.12): who may send you friend requests, and who can ring you (0.9.18).
  // ----------------------------------------------------------------
  fastify.patch('/settings', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const parsed = FriendSettingsSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const { requestsFrom, ringFrom } = parsed.data
      const [saved] = await fastify.db.update(user).set({ ...(requestsFrom && { friendRequests: requestsFrom }), ...(ringFrom && { ringFrom }), updatedAt: new Date() })
        .where(eq(user.id, request.user!.id)).returning({ requestsFrom: user.friendRequests, ringFrom: user.ringFrom })
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(saved)
    },
  })

  // ----------------------------------------------------------------
  // GET /api/friends/link — your friend link (2.5), made the first time.
  // POST /api/friends/link/reset — a new one; the old one stops working.
  // ----------------------------------------------------------------
  const myLink = async (userId: string, reset: boolean) => {
    const [row] = await fastify.db.select({ code: user.friendCode, at: user.friendCodeAt }).from(user).where(eq(user.id, userId)).limit(1)
    if (row?.code && !reset) return { code: row.code, createdAt: row.at }
    for (;;) {
      const code = newFriendCode()
      const at = new Date()
      try {
        await fastify.db.update(user).set({ friendCode: code, friendCodeAt: at }).where(eq(user.id, userId))
        return { code, createdAt: at }
      } catch (err) {
        // Two people drew the same code: draw again.
        if ((err as { code?: string }).code !== '23505') throw err
      }
    }
  }
  fastify.get('/link', {
    preHandler: [requireAuth, requireNotDemo],
    async handler(request, reply) {
      return reply.send(await myLink(request.user!.id, false))
    },
  })
  fastify.post('/link/reset', {
    preHandler: [requireAuth, requireNotDemo, rateLimit('friendLinkReset')],
    async handler(request, reply) {
      return reply.send(await myLink(request.user!.id, true))
    },
  })

  // ----------------------------------------------------------------
  // GET /api/friends/links/:code — whose link it is (2.6), and where you
  // stand with them. A reset link, a deactivated account or a block either
  // way all look the same: 404, so a link never says why it stopped.
  // POST /api/friends/links/:code — become friends with them.
  // ----------------------------------------------------------------
  const linkOwner = async (code: string, me: string) => {
    const [owner] = await fastify.db.select({ ...person, since: user.createdAt, deactivatedAt: user.deactivatedAt })
      .from(user).where(eq(user.friendCode, code)).limit(1)
    if (!owner || owner.deactivatedAt) return null
    if (owner.id !== me && (await blockedEitherWay(fastify.db, me, owner.id))) return null
    const { deactivatedAt: _, ...shown } = owner
    return shown
  }
  fastify.get<{ Params: { code: string } }>('/links/:code', {
    preHandler: [requireAuth, rateLimit('friendLink')],
    async handler(request, reply) {
      const me = request.user!.id
      const owner = await linkOwner(request.params.code, me)
      if (!owner) return reply.status(404).send({ error: request.t('Not found') })
      const state = owner.id === me ? 'self' : await friendState(fastify.db, me, owner.id)
      const presence = await presenceOf(fastify, [owner.id])
      return reply.send({ user: { ...owner, ...presenceFields(presence, owner.id) }, state })
    },
  })
  fastify.post<{ Params: { code: string } }>('/links/:code', {
    preHandler: [requireAuth, requirePerson, requireNotDemo, rateLimit('friendLink')],
    async handler(request, reply) {
      const me = request.user!.id
      const owner = await linkOwner(request.params.code, me)
      if (!owner) return reply.status(404).send({ error: request.t('Not found') })
      if (owner.id === me) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('That’s your own friend link.') })
      if (await isDemo(fastify.db, owner.id)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(DEMO_UNREACHABLE), code: 'DEMO' })
      await makeFriends(fastify.db, me, owner.id)
      await introduce(fastify, me, owner.id)
      return reply.send({ state: 'friends', userId: owner.id })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/friends/blocks/:userId — Block (2.10). Ends a friendship and
  // any requests; they aren't told.
  // DELETE /api/friends/blocks/:userId — Unblock.
  // ----------------------------------------------------------------
  fastify.put<{ Params: Target }>('/blocks/:userId', {
    preHandler: [requireAuth, rateLimit('block')],
    async handler(request, reply) {
      const me = request.user!.id
      const them = request.params.userId
      if (them === me) return reply.status(400).send({ error: request.t('Bad request'), message: request.t("You can't block yourself.") })
      // A block needs a link (0.9.18): a server or a conversation in common, friends, or a friend request either way.
      // Without one, or for an id that's no one's, the same 404 GET /api/users/:id gives, so it can't tell whether an
      // account exists. Blocks made before stay
      const [exists] = await fastify.db.select({ id: user.id }).from(user).where(eq(user.id, them)).limit(1)
      if (!exists || !(await linkedTo(fastify.db, me, them, { requests: true }))) return reply.status(404).send({ error: request.t('Not found') })
      await fastify.db.insert(blocks).values({ blockerId: me, blockedId: them }).onConflictDoNothing()
      await unfriend(fastify.db, me, them)
      // A call in your DM with them ends (0.9.18): a block stops a call as it stops a message
      await blockEndsCall(fastify, me, them)
      // Only your own lists change; theirs just loses you, without a reason.
      friendsChanged(fastify, me, them)
      return reply.status(204).send()
    },
  })
  fastify.delete<{ Params: Target }>('/blocks/:userId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const gone = await fastify.db.delete(blocks)
        .where(and(eq(blocks.blockerId, me), eq(blocks.blockedId, request.params.userId)))
        .returning({ id: blocks.blockedId })
      // A block you don't have answers the same (0.9.18): it doesn't tell whether the account exists
      if (gone.length) friendsChanged(fastify, me)
      return reply.status(204).send()
    },
  })
}

export default friendRoutes
