import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, desc, eq, exists, gt, inArray, isNull, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { BAN_REVIEW_MONTHS, BanLengthSchema, BanSchema, DeleteRecentSchema, KeepBanSchema, Permissions, SocketEvents, type ServerRemoval, issueWords, tk } from '@slandr/shared'
import { auditLog, banMatches, keptBans, serverBans, servers, user } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requireMember, requirePermission } from '../../middleware/serverAccess.js'
import { getServerAccess, type ServerAccess } from '../../lib/access.js'
import { announceLeft, deleteMembership } from '../../lib/membership.js'
import { audit, auditServer } from '../../lib/audit.js'
import { deleteRecent, moderatedChannels, recentCount } from '../../lib/cleanup.js'
import { userRoom } from '../../socket/handlers/presence.js'
import { avatarOf } from '../../lib/avatar.js'
import { banMatchList, endKeptBan, holdChanged, keepSignals, keptBansOf, matchedBy } from '../../lib/evasion.js'
import { reportsChanged } from '../../lib/reports.js'
import { freshReview, keepKeptBan, keepServerBan, reviewJoin, reviewView, undoKeep, type Prev } from '../../lib/banReview.js'
import { randomBytes } from 'node:crypto'

type Params = { serverId: string; userId: string }

// Acting from an instance Admin's Moderator view (6.3), not as a member.
const byAdmin = (request: FastifyRequest) => !!request.serverAccess?.adminView

/** The rank rule for acting on a member: the Principal outranks all; nobody outranks the Principal. */
export function outranksMember(actor: ServerAccess, target: ServerAccess) {
  if (target.isOwner) return false
  return actor.isOwner || target.rank < actor.rank
}

// Why a ban can't be changed or lifted by whoever asks (0.10.0 F9, W2-9; F9-D2)
const BAN_ABOVE_YOU = tk('Only for bans made by someone whose highest role is below yours.')
const BAN_BY_ADMIN = tk('Only the Principal or an instance Admin changes this ban.')

/**
 * Who may change a ban's length or lift it (0.10.0 F9, W2-9: Ban members alone let a junior shorten or lift a senior's
 * ban; decided: the rank rule covers editing and lifting bans). The person banned is no longer a member, so
 * the rank compared is the ban's maker's, now: the Principal may; the maker may; an instance Admin's moderating look
 * outranks every role but not the Principal; anyone else outranks the maker by outranksMember. A maker who left, or whose
 * account is gone, ranks below everyone. A ban made from a look (by_admin, F9-D2) only the Principal or a look changes.
 * Returns null when allowed, else the reason (BAN_ABOVE_YOU or BAN_BY_ADMIN). `makers` keeps each maker's lookup for a
 * list.
 */
export type BanMakers = Map<string, Promise<ServerAccess | null>>
export async function banRefusal(db: Parameters<typeof getServerAccess>[0], actor: { id: string; access: ServerAccess }, serverId: string,
  ban: { bannedById: string | null; byAdmin: boolean }, makers: BanMakers = new Map()): Promise<string | null> {
  if (actor.access.isOwner) return null
  if (ban.byAdmin) return actor.access.adminView ? null : BAN_BY_ADMIN
  if (!ban.bannedById || ban.bannedById === actor.id) return null
  // The lookup itself is kept, before any await, so a list's rows (run at once) share one per maker (F9b read, SHOULD 1)
  let pending = makers.get(ban.bannedById)
  if (!pending) makers.set(ban.bannedById, (pending = getServerAccess(db, ban.bannedById, serverId)))
  const maker = await pending
  // (someone only looking in now isn't a member: below everyone, as one who left)
  if (!maker || maker.adminView) return null
  return outranksMember(actor.access, maker) ? null : BAN_ABOVE_YOU
}

// ------------------------------------------------------------------
// Moderation (3.7): removing (kicking) and banning members, and lifting
// bans. The rank rule applies: you can only act on someone whose highest
// role is below yours. The Principal can act on anyone; nobody on the Principal.
// Banning keeps the person's messages.
// ------------------------------------------------------------------
const moderationRoutes: FastifyPluginAsync = async (fastify) => {
  /**
   * The member being acted on, if the rank rule allows it; otherwise the
   * reply has been sent and this returns null.
   */
  async function actOn(request: FastifyRequest<{ Params: Params }>, reply: FastifyReply) {
    const { serverId, userId } = request.params
    if (userId === request.user!.id) {
      reply.status(400).send({ error: request.t('Bad request'), message: request.t("You can't remove or ban yourself. Leave the server instead.") })
      return null
    }
    const target = await getServerAccess(fastify.db, userId, serverId)
    // An instance Admin only looking in (6.3) isn't a member (0.9.18, part five): banning them made a ban row while the
    // look went on reading, and removing them removed nothing
    if (!target || target.adminView) {
      reply.status(404).send({ error: request.t('Not found'), message: request.t("They're not a member of this server.") })
      return null
    }
    if (!outranksMember(request.serverAccess!, target)) {
      reply.status(403).send({
        error: request.t('Forbidden'),
        message: target.isOwner ? request.t('Nobody can remove or ban the Principal.') : request.t('You can only remove or ban people whose highest role is below yours.'),
      })
      return null
    }
    const [row] = await fastify.db
      .select({ name: user.name, serverName: servers.name })
      .from(user)
      .innerJoin(servers, eq(servers.id, serverId))
      .where(eq(user.id, userId))
      .limit(1)
    return { name: row.name, serverName: row.serverName }
  }

  /**
   * A living account's ban, if whoever asks may change or lift it (banRefusal): the condition that finds that same ban
   * (its maker as read, so a ban lifted and made again by someone else meanwhile is left alone), else null with the reply
   * sent (404 when there's no ban, 403 BAN_ABOVE_YOU when it's above them).
   */
  async function changeableBan(request: FastifyRequest<{ Params: Params }>, reply: FastifyReply, serverId: string, userId: string) {
    const [ban] = await fastify.db.select({ bannedById: serverBans.bannedById, byAdmin: serverBans.byAdmin }).from(serverBans)
      .where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, userId))).limit(1)
    if (!ban) { reply.status(404).send({ error: request.t('Not found'), message: request.t("They aren't banned.") }); return null }
    const why = await banRefusal(fastify.db, { id: request.user!.id, access: request.serverAccess! }, serverId, ban)
    if (why) { reply.status(403).send({ error: request.t('Forbidden'), code: 'BAN_ABOVE_YOU', message: request.t(why) }); return null }
    return and(eq(serverBans.serverId, serverId), eq(serverBans.userId, userId), eq(serverBans.byAdmin, ban.byAdmin),
      ban.bannedById ? eq(serverBans.bannedById, ban.bannedById) : isNull(serverBans.bannedById))!
  }

  // Their open tabs show the removed or banned screen (3.7).
  const tell = (userId: string, removal: ServerRemoval) =>
    fastify.io.to(userRoom(userId)).emit(SocketEvents.SERVER_REMOVED, removal)

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId/members/:userId
  // Remove (kick). They can rejoin with a new invite.
  // ----------------------------------------------------------------
  fastify.delete<{ Params: Params }>('/members/:userId', {
    preHandler: [requireAuth, requirePermission(Permissions.KICK_MEMBERS)],
    async handler(request, reply) {
      const { serverId, userId } = request.params
      const found = await actOn(request, reply)
      if (!found) return
      await fastify.db.transaction(async (tx) => {
        await deleteMembership(tx, userId, serverId)
        await audit(tx, {
          actorId: request.user!.id, serverId, category: 'moderation', action: 'member.kick', targetUserId: userId,
          details: { name: found.name, server: found.serverName, ...(byAdmin(request) && { byAdmin: true }) },
        })
      })
      await announceLeft(fastify, userId, serverId, 'removed')
      tell(userId, { serverId, serverName: found.serverName, banned: false, reason: null, byAdmin: byAdmin(request) })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/bans
  // Who's banned, newest first, with the reason and who did it.
  // ----------------------------------------------------------------
  const banner = alias(user, 'banner')
  // Where a ban for good stands in its yearly review (0.9.21, lib/banReview.ts), and who last kept it
  const review = reviewJoin(serverBans)
  fastify.get<{ Params: { serverId: string } }>('/bans', {
    preHandler: [requireAuth, requirePermission(Permissions.BAN_MEMBERS)],
    async handler(request, reply) {
      const bans = await fastify.db
        .select({
          user: { id: user.id, name: user.name, image: avatarOf(user) },
          reason: serverBans.reason,
          createdAt: serverBans.createdAt,
          // A ban with a length (0.9.12): when it ends by itself
          expiresAt: serverBans.expiresAt,
          bannedById: banner.id,
          bannedByName: banner.name,
          byAdmin: serverBans.byAdmin,
          ...review.fields,
        })
        .from(serverBans)
        .innerJoin(user, eq(serverBans.userId, user.id))
        .leftJoin(banner, eq(serverBans.bannedById, banner.id))
        .leftJoin(review.keeper, review.on)
        // One that has run its length is over, whether or not the sweep has taken it off yet.
        .where(and(eq(serverBans.serverId, request.params.serverId), or(isNull(serverBans.expiresAt), gt(serverBans.expiresAt, new Date()))))
        .orderBy(desc(serverBans.createdAt))
      // Whether whoever asks may change or lift each (0.10.0 F9, W2-9): the Bans page disables Change length and Lift
      // with the reason where not; each maker's access read once
      const { serverId } = request.params
      const actor = { id: request.user!.id, access: request.serverAccess! }
      const makers: BanMakers = new Map()
      const refusal = (b: { bannedById: string | null; byAdmin: boolean }) => banRefusal(fastify.db, actor, serverId, b, makers)
      const kept = await keptBansOf(fastify.db, serverId)
      const keptMakers = kept.length ? await fastify.db.select({ id: keptBans.id, bannedById: keptBans.bannedById, byAdmin: keptBans.byAdmin }).from(keptBans).where(inArray(keptBans.id, kept.map((k) => k.id))) : []
      const changeOf = async (why: string | null) => (why ? { canChange: false, cantChange: request.t(why) } : { canChange: true })
      return reply.send({
        bans: await Promise.all(bans.map(async ({ bannedById, bannedByName, byAdmin: madeByAdmin, reviewDueAt, keptAt, keptReason, keptById, keptByName, signalsDroppedAt, ...b }) => ({
          ...b,
          bannedBy: bannedById ? { id: bannedById, name: bannedByName } : null,
          ...reviewView({ reviewDueAt, keptAt, keptReason, keptById, keptByName, signalsDroppedAt }),
          ...(await changeOf(await refusal({ bannedById, byAdmin: madeByAdmin }))),
        }))),
        // Bans whose account was deleted while they held (0.9.18, part four): kept, by the name it had, until they end
        deleted: await Promise.all(kept.map(async (k) => {
          const row = keptMakers.find((m) => m.id === k.id)
          return { ...k, ...(await changeOf(row ? await refusal(row) : null)) }
        })),
      })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/servers/:serverId/bans/:userId  { reason?, expiresAt?, deleteHours? }
  // Ban a member: removed now, and invites stop working for them, for good
  // or until a time (0.9.12). Their messages stay unless the ban says to
  // delete the recent ones, which Ban members is enough for: every channel.
  // ----------------------------------------------------------------
  fastify.put<{ Params: Params }>('/bans/:userId', {
    preHandler: [requireAuth, requirePermission(Permissions.BAN_MEMBERS)],
    async handler(request, reply) {
      const parsed = BanSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const { serverId, userId } = request.params
      const found = await actOn(request, reply)
      if (!found) return
      const { reason, deleteHours } = parsed.data
      const expiresAt = parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null
      let wasWaiting = false
      await fastify.db.transaction(async (tx) => {
        await deleteMembership(tx, userId, serverId)
        await tx
          .insert(serverBans)
          // A ban for good comes up for review in twelve months (0.9.21); banned again, it starts over
          .values({ serverId, userId, reason, bannedById: request.user!.id, byAdmin: byAdmin(request), expiresAt, ...freshReview(expiresAt) })
          .onConflictDoUpdate({
            target: [serverBans.serverId, serverBans.userId],
            set: { reason, bannedById: request.user!.id, byAdmin: byAdmin(request), createdAt: new Date(), expiresAt, ...freshReview(expiresAt) },
          })
        // What the ban keeps (0.9.18, part four), never shown to anyone: an account of theirs joining again is held
        await keepSignals(tx, serverId, userId)
        // Banned while something waited about them (they may have been someone banned before): nothing left to answer
        const answered = await tx.delete(banMatches).where(and(eq(banMatches.serverId, serverId), eq(banMatches.userId, userId), eq(banMatches.status, 'waiting'))).returning({ id: banMatches.id })
        if (answered.length) wasWaiting = true
        await audit(tx, {
          actorId: request.user!.id, serverId, category: 'moderation', action: 'member.ban', targetUserId: userId,
          details: { name: found.name, server: found.serverName, reason, until: expiresAt?.toISOString() ?? null, ...(byAdmin(request) && { byAdmin: true }) },
        })
      })
      await announceLeft(fastify, userId, serverId, 'banned')
      if (wasWaiting) reportsChanged(fastify, 'server', serverId)
      tell(userId, { serverId, serverName: found.serverName, banned: true, reason, expiresAt: expiresAt?.toISOString() ?? null, byAdmin: byAdmin(request) })
      const cleaned = deleteHours ? await deleteRecent(fastify, { serverId, targetId: userId, actorId: request.user!.id, hours: deleteHours, reach: null, byBan: true }) : null
      return cleaned ? reply.send({ deleted: cleaned.deleted }) : reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/servers/:serverId/bans/:userId  { expiresAt }
  // Change how long a ban lasts: a time ahead, or null for until it's lifted.
  // ----------------------------------------------------------------
  fastify.patch<{ Params: Params }>('/bans/:userId', {
    preHandler: [requireAuth, requirePermission(Permissions.BAN_MEMBERS)],
    async handler(request, reply) {
      const parsed = BanLengthSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const { serverId, userId } = request.params
      const expiresAt = parsed.data.expiresAt ? new Date(parsed.data.expiresAt) : null
      // The rank rule, on the ban's maker (0.10.0 F9, W2-9), read with the row it guards: a ban lifted meanwhile is 404
      const same = await changeableBan(request, reply, serverId, userId)
      if (!same) return reply
      // Made for good, it comes up for review in twelve months (unless it already has a date, or its signals already went
      // unreviewed); given a length, it ends by itself and has none (0.9.21)
      const reviewDueAt = expiresAt ? null : sql`case when ${serverBans.signalsDroppedAt} is null then coalesce(${serverBans.reviewDueAt}, now() + make_interval(months => ${BAN_REVIEW_MONTHS})) end`
      const [row] = await fastify.db.update(serverBans).set({ expiresAt, reviewDueAt }).where(same).returning({ userId: serverBans.userId })
      if (!row) return reply.status(404).send({ error: request.t('Not found'), message: request.t("They aren't banned.") })
      const [who] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1)
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: 'member.ban-length', targetUserId: userId, details: { name: who?.name, until: expiresAt?.toISOString() ?? null } })
      return reply.send({ expiresAt: expiresAt?.toISOString() ?? null })
    },
  })

  // ----------------------------------------------------------------
  // Deleting one person's recent messages (0.9.12), for anyone who holds
  // Manage messages somewhere in the server: in those channels, or in one of them.
  // GET  /api/servers/:serverId/members/:userId/recent-messages?hours=24&channelId=
  // POST /api/servers/:serverId/members/:userId/delete-messages  { hours, channelId? }
  // For people whose highest role is below yours, like removing and banning. The person needn't be a member any
  // more: what they left behind can go too.
  // ----------------------------------------------------------------
  async function reachOf(request: FastifyRequest<{ Params: Params }>, reply: FastifyReply, channelId: string | undefined) {
    // The rank rule, as for removing and banning: one message of anyone's can be deleted by whoever holds Manage
    // messages, but a week of someone's messages at once only when their highest role is below yours. A member
    // with no role above @everyone is below anyone who moderates (someone who moderates one channel holds no
    // role for it), and someone who has left is nobody's superior.
    const target = await getServerAccess(fastify.db, request.params.userId, request.params.serverId)
    const plain = !!target && !target.isOwner && target.rank <= 0
    if (target && !target.adminView && !plain && !outranksMember(request.serverAccess!, target)) {
      reply.status(403).send({ error: request.t('Forbidden'), message: target.isOwner ? request.t('Nobody deletes the Principal’s messages all at once.') : request.t('Only for people whose highest role is below yours.') })
      return null
    }
    const mine = await moderatedChannels(fastify, request.user!.id, request.params.serverId, request.serverAccess!)
    if (!mine.length) { reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Deleting other people’s messages takes Manage messages.') }); return null }
    if (channelId && !mine.some((c) => c.id === channelId)) { reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You don’t hold Manage messages in that channel.') }); return null }
    return channelId ? [channelId] : mine.map((c) => c.id)
  }

  fastify.get<{ Params: Params; Querystring: { hours?: string; channelId?: string } }>('/members/:userId/recent-messages', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const parsed = DeleteRecentSchema.safeParse({ hours: Number(request.query.hours), ...(request.query.channelId && { channelId: request.query.channelId }) })
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const reach = await reachOf(request, reply, parsed.data.channelId)
      if (!reach) return
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await recentCount(fastify, { serverId: request.params.serverId, targetId: request.params.userId, hours: parsed.data.hours, reach }))
    },
  })

  fastify.post<{ Params: Params }>('/members/:userId/delete-messages', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      if (request.params.userId === request.user!.id) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Delete your own messages one at a time.') })
      // Who may first (the rank rule and Manage messages somewhere), then the body and its channel (0.10.0 F9a, S115)
      const mine = await reachOf(request, reply, undefined)
      if (!mine) return
      const parsed = DeleteRecentSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const reach = parsed.data.channelId ? await reachOf(request, reply, parsed.data.channelId) : mine
      if (!reach) return
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await deleteRecent(fastify, { serverId: request.params.serverId, targetId: request.params.userId, actorId: request.user!.id, hours: parsed.data.hours, reach }))
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId/bans/:userId
  // Lift a ban. They can rejoin with an invite; nothing else changes.
  // ----------------------------------------------------------------
  fastify.delete<{ Params: Params }>('/bans/:userId', {
    preHandler: [requireAuth, requirePermission(Permissions.BAN_MEMBERS)],
    async handler(request, reply) {
      const { serverId, userId } = request.params
      // The rank rule, on the ban's maker (0.10.0 F9, W2-9: lifting too)
      const same = await changeableBan(request, reply, serverId, userId)
      if (!same) return reply
      // Whoever the ban's matches hold or flag (0.9.18, part four): the ban takes its signals and matches with it
      const released = await matchedBy(fastify.db, serverId, userId)
      const lifted = await fastify.db.transaction(async (tx) => {
        const [gone] = await tx
          .delete(serverBans)
          .where(same)
          .returning({ userId: serverBans.userId })
        if (!gone) return false
        const [row] = await tx
          .select({ name: user.name, serverName: servers.name })
          .from(user)
          .innerJoin(servers, eq(servers.id, serverId))
          .where(eq(user.id, userId))
        await audit(tx, {
          actorId: request.user!.id, serverId, category: 'moderation', action: 'member.unban', targetUserId: userId,
          details: { name: row?.name, server: row?.serverName },
        })
        return true
      })
      if (!lifted) return reply.status(404).send({ error: request.t('Not found'), message: request.t("They aren't banned.") })
      await holdChanged(fastify, serverId, released)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/bans/:userId/keep       { reason }
  // POST /api/servers/:serverId/kept-bans/:keptId/keep  { reason }
  // Keep a ban for good that's up for review (0.9.21, lib/banReview.ts): why, written on the ban with who kept it; the
  // next review in twelve months. The person banned isn't told. 409 for a ban that isn't up for review.
  // ----------------------------------------------------------------
  // The answer, with a token the Kept toast's Undo hands back (ten minutes; what was replaced is kept in Redis)
  const keepAnswer = async (request: FastifyRequest, reply: FastifyReply, kept: { reviewDueAt: Date; keptAt: Date; prev: Prev } | null, exists: boolean, ban: { serverId: string; userId?: string; keptId?: string }) => {
    if (!exists) return reply.status(404).send({ error: request.t('Not found'), message: request.t('That ban isn’t there any more.') })
    if (!kept) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('That ban isn’t up for review.') })
    const undo = randomBytes(18).toString('base64url')
    await fastify.redis.set(`ban-keep-undo:${undo}`, JSON.stringify({ ...ban, keptAt: kept.keptAt, prev: kept.prev }), 'EX', 600)
    return reply.send({ reviewDueAt: kept.reviewDueAt.toISOString(), undo })
  }
  fastify.post<{ Params: Params }>('/bans/:userId/keep', {
    preHandler: [requireAuth, requirePermission(Permissions.BAN_MEMBERS)],
    async handler(request, reply) {
      const parsed = KeepBanSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const { serverId, userId } = request.params
      const kept = await keepServerBan(fastify.db, serverId, userId, request.user!.id, parsed.data.reason)
      const exists = kept ? true : (await fastify.db.select({ userId: serverBans.userId }).from(serverBans).where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, userId))).limit(1)).length > 0
      if (kept) {
        const [srv] = await fastify.db.select({ name: servers.name }).from(servers).where(eq(servers.id, serverId)).limit(1)
        await audit(fastify.db, {
          actorId: request.user!.id, serverId, category: 'moderation', action: 'member.ban-kept', targetUserId: userId,
          details: { name: kept.name, server: srv?.name, reason: parsed.data.reason, ...(byAdmin(request) && { byAdmin: true }) },
        })
      }
      return keepAnswer(request, reply, kept, exists, { serverId, userId })
    },
  })
  fastify.post<{ Params: { serverId: string; keptId: string } }>('/kept-bans/:keptId/keep', {
    preHandler: [requireAuth, requirePermission(Permissions.BAN_MEMBERS)],
    async handler(request, reply) {
      const parsed = KeepBanSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const { serverId, keptId } = request.params
      if (!/^[0-9a-f-]{36}$/i.test(keptId)) return reply.status(404).send({ error: request.t('Not found') })
      const kept = await keepKeptBan(fastify.db, keptId, serverId, request.user!.id, parsed.data.reason)
      const exists = kept ? true : (await fastify.db.select({ id: keptBans.id }).from(keptBans).where(and(eq(keptBans.id, keptId), eq(keptBans.serverId, serverId))).limit(1)).length > 0
      if (kept) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: 'member.ban-kept', details: { name: kept.name, deleted: true, reason: parsed.data.reason, ...(byAdmin(request) && { byAdmin: true }) } })
      }
      return keepAnswer(request, reply, kept, exists, { serverId, keptId })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/ban-keeps/undo  { undo }
  // The Kept toast's Undo (board 21.2-3): the ban's review back as it was before that Keep, within ten minutes and
  // only while nothing has changed it since. In the audit log (member.ban-keep-undone).
  // ----------------------------------------------------------------
  fastify.post<{ Params: { serverId: string }; Body: { undo?: unknown } }>('/ban-keeps/undo', {
    preHandler: [requireAuth, requirePermission(Permissions.BAN_MEMBERS)],
    async handler(request, reply) {
      const token = typeof request.body?.undo === 'string' ? request.body.undo : ''
      const raw = /^[A-Za-z0-9_-]{16,40}$/.test(token) ? await fastify.redis.getdel(`ban-keep-undo:${token}`) : null
      const ban = raw ? JSON.parse(raw) as { serverId: string; userId?: string; keptId?: string; keptAt: string; prev: Record<keyof Prev, string | null> } : null
      if (!ban || ban.serverId !== request.params.serverId) return reply.status(404).send({ error: request.t('Not found'), message: request.t('It can’t be undone any more.') })
      const date = (v: string | null) => (v ? new Date(v) : null)
      const name = await undoKeep(fastify.db, { ...ban, keptAt: new Date(ban.keptAt), prev: { reviewDueAt: date(ban.prev.reviewDueAt), keptAt: date(ban.prev.keptAt), keptReason: ban.prev.keptReason, keptById: ban.prev.keptById } })
      if (name === null) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('It can’t be undone any more.') })
      await auditServer(fastify.db, { actorId: request.user!.id, serverId: ban.serverId, category: 'moderation', action: 'member.ban-keep-undone', targetUserId: ban.userId ?? null, details: { name, ...(ban.keptId && { deleted: true }) } })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId/kept-bans/:keptId
  // Lift a ban whose account was deleted (0.9.18, part four): what it kept goes, and whoever it held is let go.
  // ----------------------------------------------------------------
  fastify.delete<{ Params: { serverId: string; keptId: string } }>('/kept-bans/:keptId', {
    preHandler: [requireAuth, requirePermission(Permissions.BAN_MEMBERS)],
    async handler(request, reply) {
      const { serverId, keptId } = request.params
      if (!/^[0-9a-f-]{36}$/i.test(keptId)) return reply.status(404).send({ error: request.t('Not found') })
      // The rank rule, on the ban's maker, as for a living account's (0.10.0 F9, W2-9)
      const [k] = await fastify.db.select({ bannedById: keptBans.bannedById, byAdmin: keptBans.byAdmin }).from(keptBans).where(and(eq(keptBans.id, keptId), eq(keptBans.serverId, serverId))).limit(1)
      if (!k) return reply.status(404).send({ error: request.t('Not found'), message: request.t('That ban isn’t there any more.') })
      const why = await banRefusal(fastify.db, { id: request.user!.id, access: request.serverAccess! }, serverId, k)
      if (why) return reply.status(403).send({ error: request.t('Forbidden'), code: 'BAN_ABOVE_YOU', message: request.t(why) })
      const ended = await endKeptBan(fastify.db, keptId, serverId)
      if (!ended) return reply.status(404).send({ error: request.t('Not found'), message: request.t('That ban isn’t there any more.') })
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: 'member.unban', details: { name: ended.name, deleted: true } })
      await holdChanged(fastify, serverId, ended.released)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // Ban evasion (0.9.18, part four), for whoever holds Ban members:
  // GET  /api/servers/:serverId/ban-matches             members who may belong to someone banned here, oldest first
  // POST /api/servers/:serverId/ban-matches/:id/let-in  not them: no longer held, and not held again for that ban
  // Banning one is the ban itself (PUT /bans/:userId). Neither says which signal matched, only strong or weak.
  // ----------------------------------------------------------------
  fastify.get<{ Params: { serverId: string } }>('/ban-matches', {
    preHandler: [requireAuth, requirePermission(Permissions.BAN_MEMBERS)],
    async handler(request, reply) {
      // Whether whoever asks may Let in each (0.10.0 F9: it lifts the ban for them), each maker's access read once
      const { serverId } = request.params
      const actor = { id: request.user!.id, access: request.serverAccess! }
      const makers: BanMakers = new Map()
      return reply.send({
        matches: await banMatchList(fastify.db, serverId, async (ban) => {
          const why = await banRefusal(fastify.db, actor, serverId, ban, makers)
          return why ? { canChange: false, cantChange: request.t(why) } : { canChange: true }
        }),
      })
    },
  })

  fastify.post<{ Params: { serverId: string; matchId: string } }>('/ban-matches/:matchId/let-in', {
    preHandler: [requireAuth, requirePermission(Permissions.BAN_MEMBERS)],
    async handler(request, reply) {
      const { serverId, matchId } = request.params
      if (!/^[0-9a-f-]{36}$/i.test(matchId)) return reply.status(404).send({ error: request.t('Not found') })
      const answered = () => reply.status(404).send({ error: request.t('Not found'), message: request.t('Someone answered this already.') })
      // Let in lifts the ban for them (0.10.0 F9, decided 2026-11-05): the rank rule on the ban's maker, as
      // lifting asks. A living account's ban is let in on only as read: lifted and made again by someone else meanwhile,
      // it's left alone. A kept ban's maker never changes (only to none, when that account goes).
      const [m] = await fastify.db.select({ bannedUserId: banMatches.bannedUserId, keptBanId: banMatches.keptBanId }).from(banMatches)
        .where(and(eq(banMatches.id, matchId), eq(banMatches.serverId, serverId), eq(banMatches.status, 'waiting'))).limit(1)
      if (!m) return answered()
      const [ban] = m.bannedUserId
        ? await fastify.db.select({ bannedById: serverBans.bannedById, byAdmin: serverBans.byAdmin }).from(serverBans).where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, m.bannedUserId))).limit(1)
        : await fastify.db.select({ bannedById: keptBans.bannedById, byAdmin: keptBans.byAdmin }).from(keptBans).where(eq(keptBans.id, m.keptBanId!)).limit(1)
      if (!ban) return answered()
      const why = await banRefusal(fastify.db, { id: request.user!.id, access: request.serverAccess! }, serverId, ban)
      if (why) return reply.status(403).send({ error: request.t('Forbidden'), code: 'BAN_ABOVE_YOU', message: request.t(why) })
      const asRead = m.bannedUserId
        ? exists(fastify.db.select({ one: sql`1` }).from(serverBans).where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, m.bannedUserId), eq(serverBans.byAdmin, ban.byAdmin),
          ban.bannedById ? eq(serverBans.bannedById, ban.bannedById) : isNull(serverBans.bannedById))))
        : undefined
      const [row] = await fastify.db.update(banMatches).set({ status: 'let-in', handledById: request.user!.id, handledAt: new Date() })
        .where(and(eq(banMatches.id, matchId), eq(banMatches.serverId, serverId), eq(banMatches.status, 'waiting'), asRead))
        .returning({ userId: banMatches.userId })
      if (!row) return answered()
      // Another ban they also match may still hold them: each is answered on its own. The log names who was let in,
      // never who they may be (a ban check is all it says)
      const [who] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, row.userId)).limit(1)
      await auditServer(fastify.db, {
        actorId: request.user!.id, serverId, category: 'moderation', action: 'member.let-in', targetUserId: row.userId, details: { name: who?.name },
      })
      await holdChanged(fastify, serverId, [row.userId])
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/my-removal
  // For the person removed or banned (3.7), when the live event was missed
  // (offline, a reload): banned, with the reason; or removed, if the log
  // says you were and you haven't rejoined. Otherwise null, the same as for
  // a server you were never in (a normal answer, so not a 404).
  // ----------------------------------------------------------------
  fastify.get<{ Params: { serverId: string } }>('/my-removal', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId } = request.params
      const userId = request.user!.id
      if (await getServerAccess(fastify.db, userId, serverId)) return reply.send({ removal: null })
      // The latest removal or ban on record says who did it.
      const [last] = await fastify.db
        .select({ action: auditLog.action, details: auditLog.details, serverName: servers.name })
        .from(auditLog)
        .innerJoin(servers, eq(auditLog.serverId, servers.id))
        .where(and(eq(auditLog.serverId, serverId), eq(auditLog.targetUserId, userId), inArray(auditLog.action, ['member.kick', 'member.ban'])))
        .orderBy(desc(auditLog.createdAt))
        .limit(1)
      const byAdmin = (last?.details as { byAdmin?: boolean } | undefined)?.byAdmin === true
      const [ban] = await fastify.db
        .select({ serverName: servers.name, reason: serverBans.reason, expiresAt: serverBans.expiresAt })
        .from(serverBans)
        .innerJoin(servers, eq(serverBans.serverId, servers.id))
        .where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, userId), or(isNull(serverBans.expiresAt), gt(serverBans.expiresAt, new Date()))))
        .limit(1)
      if (ban) return reply.send({ removal: { serverId, serverName: ban.serverName, banned: true, reason: ban.reason, expiresAt: ban.expiresAt?.toISOString() ?? null, byAdmin } satisfies ServerRemoval })
      if (last?.action !== 'member.kick') return reply.send({ removal: null })
      return reply.send({ removal: { serverId, serverName: last.serverName, banned: false, reason: null, byAdmin } satisfies ServerRemoval })
    },
  })
}

export default moderationRoutes
