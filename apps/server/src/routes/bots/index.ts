import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, count, eq, ilike, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { BotStandingSchema, BotUsageSchema, CreateBotSchema, Permissions, InstancePermissions, UpdateBotSchema, hasInstanceAccess, issueWords } from '@slandr/shared'
import { botTokens, botUsage, channels, serverMembers, servers, user } from '../../db/index.js'
import { ageOpenSql, can, channelPermissionsOf, effectivePermissions, getServerAccess, visibleChannelsSql } from '../../lib/access.js'
import { confirmedRecently, requireAuth, requirePerson } from '../../middleware/requireAuth.js'
import { botFields, botsOf, createBot, makeToken, mayAddBot } from '../../lib/bots.js'
import { audit } from '../../lib/audit.js'
import { authEvents } from '../../lib/authEvents.js'
import { avatarOf } from '../../lib/avatar.js'
import { deleteImage, storeImage } from '../../lib/media.js'
import { filesOfAccount, removeAccountFiles } from '../../lib/accountFiles.js'
import { releaseMessages } from '../../lib/accountDeletion.js'
import { announceProfile, dropRevokedSockets } from '../../lib/profile.js'

import { rateLimit } from '../../lib/rateLimit.js'
import { requireRoom } from '../../lib/storage.js'
import { readUpload } from '../media/index.js'
import { config } from '../../config.js'
import { beforeDeleting } from '../../lib/deletions.js'
import { limits } from '../../lib/entitlements.js'

/** Where a bot's add link points: the bot's page in the app. */
export const addLinkOf = (botId: string) => `${config.CLIENT_URL}/bots/${botId}`

// ------------------------------------------------------------------
// /api/bots — bot accounts (0.8.0): making them, their tokens, and what
// anyone can learn about one before adding it to a server.
// ------------------------------------------------------------------
const botRoutes: FastifyPluginAsync = async (fastify) => {
  /** One of your bots, or a reply saying why not (404 for anyone else's: a bot's owner is private). */
  async function ownBot(request: FastifyRequest, reply: FastifyReply) {
    const { botId } = request.params as { botId: string }
    const [bot] = await fastify.db.select(botFields).from(user).where(and(eq(user.id, botId), eq(user.isBot, true))).limit(1)
    if (!bot || bot.ownerId !== request.user!.id) {
      reply.status(404).send({ error: request.t('Not found') })
      return null
    }
    return bot
  }

  // ----------------------------------------------------------------
  // GET /api/bots/mine — your bots, with their tokens' names and where they are.
  // ----------------------------------------------------------------
  fastify.get('/mine', {
    preHandler: [requireAuth, requirePerson],
    async handler(request, reply) {
      const bots = await botsOf(fastify.db, request.user!.id)
      const { 'account.bots': botsPerAccount } = await limits(fastify.db, ['account.bots'], { userId: request.user!.id })
      // `allowed` (0.9.0): whether your rank lets you make bots at all. Without
      // it the bots you have keep working, and this page still manages them.
      return reply.send({
        bots: bots.map((b) => ({ ...b, addLink: addLinkOf(b.id) })),
        limit: botsPerAccount,
        allowed: hasInstanceAccess(request.user!.instance, InstancePermissions.MAKE_BOTS),
      })
    },
  })

  // ----------------------------------------------------------------
  // GET / PUT /api/bots/me/about  { bio } — a bot's own About, by its token (0.9.19): a bot can say on its card
  // what it reads and where that goes. Its owner still edits it with PATCH /api/bots/:botId.
  // ----------------------------------------------------------------
  const selfBot = async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.user?.bot) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Only a bot sets its own About here; its owner edits it from Bots.') })
  }
  fastify.get('/me/about', { preHandler: [requireAuth, selfBot] }, async (request, reply) => {
    const [row] = await fastify.db.select({ bio: user.bio }).from(user).where(eq(user.id, request.user!.id)).limit(1)
    return reply.send({ bio: row?.bio ?? null })
  })
  fastify.put('/me/about', { preHandler: [requireAuth, selfBot] }, async (request, reply) => {
    const parsed = UpdateBotSchema.pick({ bio: true }).safeParse(request.body ?? {})
    if (!parsed.success || parsed.data.bio === undefined) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.success ? undefined : parsed.error.flatten((i) => issueWords(i, request.t)) })
    const bio = parsed.data.bio?.trim() || null
    const [before] = await fastify.db.select({ bio: user.bio, name: user.name }).from(user).where(eq(user.id, request.user!.id)).limit(1)
    if ((before?.bio ?? null) === bio) return reply.send({ bio })
    await fastify.db.update(user).set({ bio, updatedAt: new Date() }).where(eq(user.id, request.user!.id))
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'bot.about', targetUserId: request.user!.id, details: { name: before?.name, bio, before: before?.bio ?? null } })
    await announceProfile(fastify, request.user!.id)
    return reply.send({ bio })
  })

  // ----------------------------------------------------------------
  // POST /api/bots/me/usage  { cap } — a bot's own count for today (UTC),
  // by its token (0.10.0, S7): one more, unless today's count has reached
  // `cap`. { ok, used? }. Kept in the database, so a bot's overall daily
  // cap holds across its restarts. Days before yesterday go as it counts.
  // ----------------------------------------------------------------
  fastify.post('/me/usage', { preHandler: [requireAuth, selfBot] }, async (request, reply) => {
    const parsed = BotUsageSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
    const botId = request.user!.id
    const today = sql`(now() at time zone 'utc')::date`
    // One statement: today's first, or one more only while under the cap, however many ask at once. No row back: spent
    const [counted] = await fastify.db.insert(botUsage).values({ botId, day: today, n: 1 })
      .onConflictDoUpdate({ target: [botUsage.botId, botUsage.day], set: { n: sql`bot_usage.n + 1` }, where: sql`bot_usage.n < ${parsed.data.cap}` })
      .returning({ n: botUsage.n })
    await fastify.db.delete(botUsage).where(and(eq(botUsage.botId, botId), lt(botUsage.day, sql`(now() at time zone 'utc')::date - 1`)))
    // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
    return reply.send(counted ? { ok: true, used: counted.n } : { ok: false })
  })

  // ----------------------------------------------------------------
  // POST /api/bots/me/standing  { serverId, userId, channelIds? } — what a
  // member of a server the bot is in may do there, by the bot's token (0.10.0,
  // S25): a bot that acts for someone (setting a server up on their yes,
  // say) checks each step against what they could do by hand, besides
  // what the API checks of the bot itself. 404 unless both are members.
  // { isOwner, rank (null for the Principal), permissions, channels, moderates }:
  // `permissions` what they hold server-wide (less what a lock withholds), and
  // for each of `channelIds` the bot sees (the others are left out), what they
  // hold there (its overrides, a channel moderator's two, a lock) or null where
  // they can't see it (an 18+ channel before they've said they're 18 or older);
  // `moderates`, those of them they moderate. Bits as decimal strings. The
  // channels only for a bot that holds Manage channels here (fix round 1): what
  // a channel's overrides give someone is otherwise its managers' to know, so
  // any other bot gets `channels` and `moderates` null. An 18+ channel is null
  // for every member, the Principal too (fix round 2): no age signal.
  // ----------------------------------------------------------------
  fastify.post('/me/standing', { preHandler: [requireAuth, selfBot] }, async (request, reply) => {
    const parsed = BotStandingSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
    const { serverId, userId } = parsed.data
    const botId = request.user!.id
    const notFound = () => reply.status(404).send({ error: request.t('Not found') })
    // Both members (an Admin looking in isn't one, nor is anyone for a bot outside the server)
    const [bot, member] = await Promise.all([getServerAccess(fastify.db, botId, serverId), getServerAccess(fastify.db, userId, serverId)])
    if (!bot || bot.adminView || !member || member.adminView) return notFound()
    const standing = { isOwner: member.isOwner, rank: member.isOwner ? null : member.rank, permissions: effectivePermissions(member).toString() }
    if (!can(bot, Permissions.MANAGE_CHANNELS)) return reply.send({ ...standing, channels: null, moderates: null })
    const ids = [...new Set(parsed.data.channelIds)]
    const seenBy = async (who: string, access: typeof bot) => ids.length ? fastify.db
      .select({ id: channels.id, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced, ageRestricted: channels.ageRestricted, moderator: sql<boolean>`exists (select 1 from channel_moderators cm where cm.channel_id = "channels"."id" and cm.user_id = ${who})` })
      .from(channels).where(and(inArray(channels.id, ids), visibleChannelsSql(access, who, serverId), ageOpenSql(who))) : []
    const [botSees, memberSees] = await Promise.all([seenBy(botId, bot), seenBy(userId, member)])
    const theirs = await channelPermissionsOf(fastify.db, userId, serverId, member, memberSees)
    const known = new Set(botSees.map((c) => c.id))
    // An 18+ channel is null for everyone (fix round 2): what someone holds there would say whether they've told the
    // instance they're 18 or older, which is theirs alone; a bot acting for someone doesn't act there
    const adult = new Set(botSees.filter((c) => c.ageRestricted).map((c) => c.id))
    const out: Record<string, string | null> = {}
    for (const id of ids) {
      if (!known.has(id)) continue
      if (adult.has(id)) { out[id] = null; continue }
      const bits = theirs.get(id)
      out[id] = bits !== undefined && (bits & Permissions.VIEW_CHANNEL) !== 0n ? bits.toString() : null
    }
    return reply.send({
      ...standing,
      channels: out, moderates: memberSees.filter((c) => c.moderator && known.has(c.id) && out[c.id] !== null).map((c) => c.id),
    })
  })

  // ----------------------------------------------------------------
  // POST /api/bots  { name, bio? }
  // Make a bot, with its first token (shown once, here). A token is a way
  // in that outlives signing out everywhere and a new password, so it asks
  // Confirm it's you first (0.9.18, part five), as another token does.
  // ----------------------------------------------------------------
  fastify.post('/', {
    preHandler: [requireAuth, requirePerson, confirmedRecently, rateLimit('createServer')],
    async handler(request, reply) {
      const parsed = CreateBotSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      // Make bots (0.9.0): an instance permission, the Hosts' and Admins' by default.
      if (!hasInstanceAccess(request.user!.instance, InstancePermissions.MAKE_BOTS)) {
        return reply.status(403).send({ error: request.t('Forbidden'), code: 'MAKE_BOTS', message: request.t("Your rank on this instance doesn't let you make bots.") })
      }
      const me = request.user!.id
      const bot = await createBot(fastify.db, me, parsed.data)
      if (!bot) {
        const { 'account.bots': botsPerAccount } = await limits(fastify.db, ['account.bots'], { userId: me })
        return reply.status(403).send({
          error: request.t('Forbidden'), code: 'BOT_LIMIT',
          message: botsPerAccount === 0 ? request.t("This instance doesn't let people make bots.") : request.t('You can have {{count}} bots.', { count: botsPerAccount, defaultValue_one: 'You can have one bot.' }),
        })
      }
      const { token, row } = await makeToken(fastify.db, bot.id)
      await audit(fastify.db, { actorId: me, category: 'access', action: 'bot.create', targetUserId: bot.id, details: { name: bot.name } })
      const [made] = await botsOf(fastify.db, me).then((all) => all.filter((b) => b.id === bot.id))
      return reply.status(201).send({ bot: { ...made, addLink: addLinkOf(bot.id) }, token, tokenId: row.id })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/bots/search?q= — bots by name, for adding one to a server.
  // The bots you may add (0.10.0): public ones and your own; an instance
  // Admin with Manage users finds any.
  // ----------------------------------------------------------------
  fastify.get<{ Querystring: { q?: string } }>('/search', {
    preHandler: [requireAuth, rateLimit('search')],
    async handler(request, reply) {
      const q = request.query.q?.trim() ?? ''
      if (q.length < 1) return reply.send({ bots: [] })
      const owner = alias(user, 'owner')
      const bots = await fastify.db
        .select({ id: user.id, name: user.name, image: avatarOf(user), bio: user.bio, owner: owner.name })
        .from(user)
        .innerJoin(owner, eq(owner.id, user.botOwnerId))
        .where(and(eq(user.isBot, true), eq(user.isWebhook, false), isNull(user.deactivatedAt), ilike(user.name, `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`),
          hasInstanceAccess(request.user!.instance, InstancePermissions.MANAGE_USERS) ? undefined : or(eq(user.botPublic, true), eq(user.botOwnerId, request.user!.id))))
        .orderBy(user.name)
        .limit(20)
      return reply.send({ bots })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/bots/:botId — a bot's card: name, About, who made it, how
  // many servers it's in, whether it's public and whether you may add it
  // (0.10.0). For the add page and Server settings → Bots.
  // ----------------------------------------------------------------
  fastify.get('/:botId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { botId } = request.params as { botId: string }
      const owner = alias(user, 'owner')
      const [bot] = await fastify.db
        .select({ id: user.id, name: user.name, image: avatarOf(user), bio: user.bio, createdAt: user.createdAt, deactivated: sql<boolean>`${user.deactivatedAt} is not null`, public: user.botPublic, owner: { id: owner.id, name: owner.name, image: avatarOf(owner) } })
        .from(user)
        .innerJoin(owner, eq(owner.id, user.botOwnerId))
        .where(and(eq(user.id, botId), eq(user.isBot, true), eq(user.isWebhook, false)))
        .limit(1)
      if (!bot) return reply.status(404).send({ error: request.t('Not found') })
      const [{ n }] = await fastify.db.select({ n: count() }).from(serverMembers).where(eq(serverMembers.userId, botId))
      // The servers you and the bot are both in, so the page can say so.
      const mine = alias(serverMembers, 'mine')
      const shared = await fastify.db
        .select({ id: servers.id, name: servers.name })
        .from(serverMembers)
        .innerJoin(mine, and(eq(mine.serverId, serverMembers.serverId), eq(mine.userId, request.user!.id), ne(mine.userId, serverMembers.userId)))
        .innerJoin(servers, eq(servers.id, serverMembers.serverId))
        .where(eq(serverMembers.userId, botId))
      return reply.send({ bot: { ...bot, servers: n, inServers: shared, mine: bot.owner.id === request.user!.id, addable: mayAddBot(request.user!, { public: bot.public, ownerId: bot.owner.id }) } })
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/bots/:botId  { name?, bio?, public? } — its owner edits its
  // profile, and (0.10.0) whether anyone with Manage server may add it.
  // ----------------------------------------------------------------
  fastify.patch('/:botId', {
    preHandler: [requireAuth, requirePerson],
    async handler(request, reply) {
      const bot = await ownBot(request, reply)
      if (!bot) return
      const parsed = UpdateBotSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const changes: Partial<typeof user.$inferInsert> = { updatedAt: new Date() }
      if (parsed.data.name !== undefined) changes.name = parsed.data.name.trim()
      if (parsed.data.bio !== undefined) changes.bio = parsed.data.bio?.trim() || null
      if (parsed.data.public !== undefined) changes.botPublic = parsed.data.public
      await fastify.db.update(user).set(changes).where(eq(user.id, bot.id))
      await announceProfile(fastify, bot.id)
      const [updated] = await botsOf(fastify.db, request.user!.id).then((all) => all.filter((b) => b.id === bot.id))
      return reply.send({ bot: { ...updated, addLink: addLinkOf(bot.id) } })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/bots/:botId — gone for good: out of every server, its
  // tokens with it; its messages stay, from "Deleted User".
  // ----------------------------------------------------------------
  fastify.delete('/:botId', {
    preHandler: [requireAuth, requirePerson],
    async handler(request, reply) {
      const bot = await ownBot(request, reply)
      if (!bot) return
      await beforeDeleting({ kind: 'bot', ids: [bot.id], actorId: request.user!.id, reason: 'deleted' })
      const memberships = await fastify.db.select({ serverId: serverMembers.serverId }).from(serverMembers).where(eq(serverMembers.userId, bot.id))
      // Its files go with it (0.9.19): the picture, and its banner and server profiles' pictures, read before its rows go
      const files = await filesOfAccount(fastify.db, bot.id)
      // (its messages let go of a batch at a time first: lib/accountDeletion.ts)
      await releaseMessages(fastify.db, bot.id)
      await fastify.db.transaction(async (tx) => {
        await audit(tx, { actorId: request.user!.id, category: 'access', action: 'bot.delete', targetUserId: null, details: { name: bot.name } })
        await tx.delete(user).where(eq(user.id, bot.id))
      })
      await removeAccountFiles(fastify.db, fastify.log, files)
      for (const socket of await fastify.io.in(`user:${bot.id}`).fetchSockets()) socket.disconnect(true)
      for (const { serverId } of memberships) fastify.io.to(`server:${serverId}`).emit('member:left', { serverId, userId: bot.id })
      authEvents.emit('accountDeleted', { userId: bot.id })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/bots/:botId/tokens — another token (shown once).
  // DELETE /api/bots/:botId/tokens/:tokenId — revoke one: its live
  // connections drop at once.
  // ----------------------------------------------------------------
  fastify.post('/:botId/tokens', {
    preHandler: [requireAuth, requirePerson, confirmedRecently],
    async handler(request, reply) {
      const bot = await ownBot(request, reply)
      if (!bot) return
      const [{ n }] = await fastify.db.select({ n: count() }).from(botTokens).where(and(eq(botTokens.botId, bot.id), isNull(botTokens.revokedAt)))
      if (n >= 5) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('A bot can have five tokens. Revoke one first.') })
      const { token, row } = await makeToken(fastify.db, bot.id)
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'bot.token', targetUserId: bot.id, details: { name: bot.name, prefix: row.prefix } })
      return reply.status(201).send({ token, tokenId: row.id, prefix: row.prefix, createdAt: row.createdAt })
    },
  })

  fastify.delete('/:botId/tokens/:tokenId', {
    preHandler: [requireAuth, requirePerson],
    async handler(request, reply) {
      const bot = await ownBot(request, reply)
      if (!bot) return
      const { tokenId } = request.params as { tokenId: string }
      if (!/^[0-9a-f-]{36}$/.test(tokenId)) return reply.status(404).send({ error: request.t('Not found') })
      const [revoked] = await fastify.db
        .update(botTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(botTokens.id, tokenId), eq(botTokens.botId, bot.id), isNull(botTokens.revokedAt)))
        .returning({ prefix: botTokens.prefix })
      if (!revoked) return reply.status(404).send({ error: request.t('Not found') })
      await dropRevokedSockets(fastify, bot.id)
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'bot.token-revoke', targetUserId: bot.id, details: { name: bot.name, prefix: revoked.prefix } })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST / DELETE /api/bots/:botId/avatar — its picture (multipart, "file").
  // ----------------------------------------------------------------
  fastify.post('/:botId/avatar', {
    preHandler: [requireAuth, requirePerson, rateLimit('upload'), requireRoom],
    async handler(request, reply) {
      const bot = await ownBot(request, reply)
      if (!bot) return
      const image = await readUpload(request, reply, 'avatar')
      if (!image) return reply
      const url = await storeImage(fastify, 'avatars', bot.id, image)
      const [before] = await fastify.db.select({ image: user.image }).from(user).where(eq(user.id, bot.id)).limit(1)
      await fastify.db.update(user).set({ image: url, avatarStyle: 'photo', updatedAt: new Date() }).where(eq(user.id, bot.id))
      await deleteImage(fastify, before?.image)
      await announceProfile(fastify, bot.id)
      return reply.send({ image: url })
    },
  })

  fastify.delete('/:botId/avatar', {
    preHandler: [requireAuth, requirePerson],
    async handler(request, reply) {
      const bot = await ownBot(request, reply)
      if (!bot) return
      const [before] = await fastify.db.select({ image: user.image }).from(user).where(eq(user.id, bot.id)).limit(1)
      await fastify.db.update(user).set({ image: null, avatarStyle: null, updatedAt: new Date() }).where(eq(user.id, bot.id))
      await deleteImage(fastify, before?.image)
      await announceProfile(fastify, bot.id)
      return reply.status(204).send()
    },
  })
}

export default botRoutes
