import type { FastifyPluginAsync } from 'fastify'
import { and, eq, gt, inArray } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { AddBotSchema, Permissions, issueWords } from '@slandr/shared'
import { memberRoles, roles, serverBans, serverMembers, user } from '../../db/index.js'
import { confirmedRecently, requireAuth } from '../../middleware/requireAuth.js'
import { requirePermission } from '../../middleware/serverAccess.js'
import { mayGive, outranks } from '../../lib/access.js'
import { auditServer } from '../../lib/audit.js'
import { avatarOf } from '../../lib/avatar.js'
import { addMember } from '../../lib/invites.js'
import { mayAddBot } from '../../lib/bots.js'
import { announceLeft, deleteMembership } from '../../lib/membership.js'
import { announceJoin } from '../invites/index.js'
import { rolesChanged } from '../roles/index.js'

// ------------------------------------------------------------------
// /api/servers/:serverId/bots — the bots in a server (0.8.0). Adding and
// removing one takes Manage server; once in, a bot is a member like any
// other (roles from the Members page, channel permissions, kicks and bans).
// ------------------------------------------------------------------
const serverBotRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/bots — who's here, who made each, its roles.
  // ----------------------------------------------------------------
  fastify.get('/', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_SERVER)],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const owner = alias(user, 'owner')
      const bots = await fastify.db
        .select({ id: user.id, name: user.name, image: avatarOf(user), bio: user.bio, addedAt: serverMembers.joinedAt, deactivated: user.deactivatedAt, owner: { id: owner.id, name: owner.name } })
        .from(serverMembers)
        .innerJoin(user, and(eq(user.id, serverMembers.userId), eq(user.isBot, true)))
        .innerJoin(owner, eq(owner.id, user.botOwnerId))
        .where(eq(serverMembers.serverId, serverId))
        .orderBy(serverMembers.joinedAt)
      const ids = bots.map((b) => b.id)
      const grants = ids.length
        ? await fastify.db
            .select({ userId: memberRoles.userId, roleId: memberRoles.roleId })
            .from(memberRoles)
            .innerJoin(roles, eq(roles.id, memberRoles.roleId))
            .where(and(eq(memberRoles.serverId, serverId), inArray(memberRoles.userId, ids), gt(roles.position, 0)))
        : []
      return reply.send({
        bots: bots.map((b) => ({ ...b, deactivated: !!b.deactivated, roleIds: grants.filter((g) => g.userId === b.id).map((g) => g.roleId) })),
      })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/bots  { botId, roleIds }
  // Add a bot, with the roles it starts with (only roles below your own).
  // Only a public bot, or your own, unless you're an instance Admin with
  // Manage users (0.10.0): 403 BOT_NOT_PUBLIC.
  // Confirm it's you first (0.9.18, part five): a borrowed session could
  // add its own bot, whose token outlasts the session.
  // ----------------------------------------------------------------
  fastify.post('/', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_SERVER), confirmedRecently],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const parsed = AddBotSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const { botId, roleIds } = parsed.data
      const [bot] = await fastify.db
        .select({ id: user.id, name: user.name, deactivatedAt: user.deactivatedAt, public: user.botPublic, ownerId: user.botOwnerId })
        .from(user)
        .where(and(eq(user.id, botId), eq(user.isBot, true), eq(user.isWebhook, false)))
        .limit(1)
      if (!bot || bot.deactivatedAt) return reply.status(404).send({ error: request.t('Not found'), message: request.t('No such bot.') })
      // A bot goes only where its owner allows (0.10.0, S7): one that isn't public, by its owner or an Admin alone
      if (!mayAddBot(request.user!, bot)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Only whoever made {{name}} can add it to a server: it isn’t public.', { name: bot.name }), code: 'BOT_NOT_PUBLIC' })
      const [ban] = await fastify.db.select({ userId: serverBans.userId }).from(serverBans).where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, botId))).limit(1)
      if (ban) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('{{name}} is banned from this server. Lift the ban first.', { name: bot.name }) })
      const [already] = await fastify.db.select({ userId: serverMembers.userId }).from(serverMembers).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, botId))).limit(1)
      if (already) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('{{name}} is already in this server.', { name: bot.name }) })

      const wanted = roleIds.length
        ? await fastify.db.select({ id: roles.id, name: roles.name, position: roles.position, permissions: roles.permissions }).from(roles).where(and(eq(roles.serverId, serverId), inArray(roles.id, roleIds)))
        : []
      if (wanted.length !== new Set(roleIds).size) return reply.status(404).send({ error: request.t('Not found'), message: request.t('One of those roles is gone.') })
      const access = request.serverAccess!
      const tooHigh = wanted.find((r) => r.position > 0 && !outranks(access, r.position))
      if (tooHigh) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can only give roles below your own ({{name}} isn\'t).', { name: tooHigh.name }) })
      // Only roles whose permissions you hold yourself (0.9.21), as when giving a role to a person
      const tooMuch = wanted.find((r) => r.position > 0 && !mayGive(access, r.permissions))
      if (tooMuch) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can only give roles whose permissions you have yourself ({{name}} has more).', { name: tooMuch.name }) })

      await fastify.db.transaction(async (tx) => {
        await addMember(tx, botId, serverId)
        // Added by someone who answers for it: the steps are done.
        await tx.update(serverMembers).set({ onboardedAt: new Date() }).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, botId)))
        const give = wanted.filter((r) => r.position > 0)
        if (give.length) await tx.insert(memberRoles).values(give.map((r) => ({ userId: botId, serverId, roleId: r.id }))).onConflictDoNothing()
        await auditServer(tx, {
          actorId: request.user!.id, serverId, category: 'servers', action: 'bot.add', targetUserId: botId,
          details: { name: bot.name, roles: give.map((r) => r.name) },
        })
      })
      await announceJoin(fastify, botId, serverId, { via: 'bot' })
      if (wanted.some((r) => r.position > 0)) await rolesChanged(fastify, serverId, true)
      return reply.status(201).send({ ok: true })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId/bots/:botId — take it out. (A kick or
  // ban from the Members page does the same.)
  // ----------------------------------------------------------------
  fastify.delete('/:botId', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_SERVER)],
    async handler(request, reply) {
      const { serverId, botId } = request.params as { serverId: string; botId: string }
      const [bot] = await fastify.db
        .select({ id: user.id, name: user.name })
        .from(serverMembers)
        .innerJoin(user, and(eq(user.id, serverMembers.userId), eq(user.isBot, true)))
        .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, botId)))
        .limit(1)
      if (!bot) return reply.status(404).send({ error: request.t('Not found') })
      await fastify.db.transaction(async (tx) => {
        await deleteMembership(tx, botId, serverId)
        await auditServer(tx, { actorId: request.user!.id, serverId, category: 'servers', action: 'bot.remove', targetUserId: botId, details: { name: bot.name } })
      })
      await announceLeft(fastify, botId, serverId, 'removed')
      return reply.status(204).send()
    },
  })
}

export default serverBotRoutes
