import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, eq, gt, inArray } from 'drizzle-orm'
import { ChannelAccessSchema, Permissions, hasPermission, issueWords } from '@slandr/shared'
import { channelModerators, channels, roles, serverMembers, servers, user } from '../../db/index.js'
import { everyoneRoleId, overrideSource, overridesOf, setOverride } from '../../lib/overrides.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requirePermission } from '../../middleware/serverAccess.js'
import { can, channelViewers, getChannelAccess, getServerAccess, outranks } from '../../lib/access.js'
import { outranksMember } from '../moderation/index.js'
import { channelVisibilityChanged } from '../../lib/channelEvents.js'
import { auditServer } from '../../lib/audit.js'
import { avatarOf } from '../../lib/avatar.js'

type Params = { serverId: string; channelId: string }

// ------------------------------------------------------------------
// Private channels and channel moderators (4.1). Who can see a private
// channel: the Principal and anyone who can manage channels (always), its
// moderators, and the roles and people listed here. Since 0.7.5 the list is
// the channel's View channel allows (its permissions; the private switch is
// @everyone's View channel deny), so this is a simpler way to the same
// thing. Moderators delete anyone's messages in this channel only. Changes
// are audited. As with a channel's permissions, you change only roles and
// people below you (0.9.21).
// ------------------------------------------------------------------
const channelAccessRoutes: FastifyPluginAsync = async (fastify) => {
  /** The channel, if it's in this server; otherwise the reply is sent. */
  async function channelIn(request: FastifyRequest<{ Params: Params }>, reply: FastifyReply) {
    const { serverId, channelId } = request.params
    const [channel] = await fastify.db.select().from(channels).where(and(eq(channels.id, channelId), eq(channels.serverId, serverId))).limit(1)
    if (!channel) reply.status(404).send({ error: request.t('Not found') })
    return channel ? { ...channel, serverId: channel.serverId! } : null
  }

  const isMember = async (serverId: string, userId: string) =>
    (await fastify.db.select({ userId: serverMembers.userId }).from(serverMembers)
      .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1)).length > 0

  /**
   * Whether the one asking ranks above this person (0.9.21), by the rank rule of a kick or a channel's permissions:
   * the Principal above all, nobody above the Principal. Someone no longer a member ranks nowhere.
   */
  async function above(request: FastifyRequest<{ Params: Params }>, serverId: string, userId: string) {
    const target = await getServerAccess(fastify.db, userId, serverId)
    return !target || !!target.adminView || outranksMember(request.serverAccess!, target)
  }
  const belowOnly = (reply: FastifyReply, kind: 'role' | 'user') => reply.status(403).send({
    error: reply.request.t('Forbidden'),
    message: kind === 'role' ? reply.request.t('You can only change roles below your own.') : reply.request.t('You can only change people below you.'),
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/channels/:channelId/access
  // The channel settings view (4.1): private or not, who's listed, its
  // moderators, and who always sees it.
  // ----------------------------------------------------------------
  fastify.get<{ Params: Params }>('/:channelId/access', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)],
    async handler(request, reply) {
      const channel = await channelIn(request, reply)
      if (!channel) return
      const everyone = await everyoneRoleId(fastify.db, channel.serverId)
      const listed = (await overridesOf(fastify.db, overrideSource(channel))).filter((o) => (o.allow & Permissions.VIEW_CHANNEL) !== 0n && o.subjectId !== everyone)
      const roleIds = listed.filter((l) => l.kind === 'role').map((l) => l.subjectId)
      const userIds = listed.filter((l) => l.kind === 'user').map((l) => l.subjectId)
      const roleRows = roleIds.length ? await fastify.db.select({ id: roles.id, name: roles.name, color: roles.color }).from(roles).where(inArray(roles.id, roleIds)) : []
      const userRows = userIds.length ? await fastify.db.select({ id: user.id, name: user.name, image: avatarOf(user) }).from(user).where(inArray(user.id, userIds)) : []
      const moderators = await fastify.db
        .select({ id: user.id, name: user.name, image: avatarOf(user) })
        .from(channelModerators)
        .innerJoin(user, eq(channelModerators.userId, user.id))
        .where(eq(channelModerators.channelId, channel.id))
        .orderBy(user.name)
      // Who always sees it: the Principal, and every role that can manage channels.
      const [server] = await fastify.db
        .select({ ownerId: servers.ownerId, ownerName: user.name, ownerImage: avatarOf(user) })
        .from(servers)
        .innerJoin(user, eq(servers.ownerId, user.id))
        .where(eq(servers.id, channel.serverId))
      const allRoles = await fastify.db.select({ id: roles.id, name: roles.name, permissions: roles.permissions }).from(roles).where(and(eq(roles.serverId, channel.serverId), gt(roles.position, 0)))
      const managers = allRoles.filter((r) => hasPermission(r.permissions, Permissions.MANAGE_CHANNELS))
      return reply.send({
        isPrivate: channel.isPrivate,
        entries: [
          ...roleRows.map((r) => ({ kind: 'role' as const, id: r.id, name: r.name, color: r.color })),
          ...userRows.map((u) => ({ kind: 'user' as const, id: u.id, name: u.name, image: u.image })),
        ],
        moderators,
        always: {
          master: { id: server.ownerId, name: server.ownerName, image: server.ownerImage },
          managerRoles: managers.map((r) => r.name),
        },
      })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/servers/:serverId/channels/:channelId/access  { kind, subjectId }
  // Let a role or a person see this private channel.
  // ----------------------------------------------------------------
  fastify.put<{ Params: Params }>('/:channelId/access', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)],
    async handler(request, reply) {
      const parsed = ChannelAccessSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const channel = await channelIn(request, reply)
      if (!channel) return
      const { kind, subjectId } = parsed.data
      let name: string | null
      if (kind === 'role') {
        const [role] = await fastify.db.select({ name: roles.name, position: roles.position }).from(roles).where(and(eq(roles.id, subjectId), eq(roles.serverId, channel.serverId))).limit(1)
        if (!role || role.position === 0) return reply.status(404).send({ error: request.t('Not found'), message: request.t('No such role here.') })
        if (!outranks(request.serverAccess!, role.position)) return belowOnly(reply, kind)
        name = role.name
      } else {
        if (!(await isMember(channel.serverId, subjectId))) return reply.status(404).send({ error: request.t('Not found'), message: request.t("They're not a member of this server.") })
        if (!(await above(request, channel.serverId, subjectId))) return belowOnly(reply, kind)
        name = (await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, subjectId)))[0]?.name ?? null
      }
      // Let in: View channel allowed (and no longer denied) for them.
      const current = (await overridesOf(fastify.db, overrideSource(channel))).find((o) => o.kind === kind && o.subjectId === subjectId) ?? { allow: 0n, deny: 0n }
      if ((current.allow & Permissions.VIEW_CHANNEL) === 0n) {
        await setOverride(fastify.db, channel.id, { kind, subjectId }, current.allow | Permissions.VIEW_CHANNEL, current.deny & ~Permissions.VIEW_CHANNEL)
        await auditServer(fastify.db, {
          actorId: request.user!.id, serverId: channel.serverId, category: 'moderation', action: 'channel.access-add',
          targetUserId: kind === 'user' ? subjectId : null, details: { channel: channel.name, kind, name },
        })
        await channelVisibilityChanged(fastify, channel.serverId, channel.id)
      }
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId/channels/:channelId/access/:kind/:subjectId
  // ----------------------------------------------------------------
  fastify.delete<{ Params: Params & { kind: string; subjectId: string } }>('/:channelId/access/:kind/:subjectId', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)],
    async handler(request, reply) {
      const channel = await channelIn(request, reply)
      if (!channel) return
      const { kind, subjectId } = request.params
      // No longer let in: their View channel allow goes (the rest of their override stays).
      const current = (await overridesOf(fastify.db, overrideSource(channel))).find((o) => o.kind === kind && o.subjectId === subjectId)
      if (!current || (current.allow & Permissions.VIEW_CHANNEL) === 0n) return reply.status(404).send({ error: request.t('Not found') })
      if (kind === 'role') {
        const [role] = await fastify.db.select({ position: roles.position }).from(roles).where(and(eq(roles.id, subjectId), eq(roles.serverId, channel.serverId))).limit(1)
        if (role && !outranks(request.serverAccess!, role.position)) return belowOnly(reply, kind)
      } else if (!(await above(request, channel.serverId, subjectId))) return belowOnly(reply, 'user')
      await setOverride(fastify.db, channel.id, { kind: kind as 'role' | 'user', subjectId }, current.allow & ~Permissions.VIEW_CHANNEL, current.deny)
      const name = kind === 'role'
        ? (await fastify.db.select({ name: roles.name }).from(roles).where(eq(roles.id, subjectId)))[0]?.name
        : (await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, subjectId)))[0]?.name
      await auditServer(fastify.db, {
        actorId: request.user!.id, serverId: channel.serverId, category: 'moderation', action: 'channel.access-remove',
        targetUserId: kind === 'user' ? subjectId : null, details: { channel: channel.name, kind, name: name ?? null },
      })
      await channelVisibilityChanged(fastify, channel.serverId, channel.id)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // PUT / DELETE /api/servers/:serverId/channels/:channelId/moderators/:userId
  // Channel moderators: members who delete anyone's messages here, and
  // always see the channel. You make moderators only of people below you,
  // and only where you delete and pin messages yourself (0.9.21: Manage
  // channels alone let you make yourself one, and remove one ranked above
  // you). Stepping down yourself is always allowed.
  // ----------------------------------------------------------------
  const setModerator = (add: boolean) => async (request: FastifyRequest<{ Params: Params & { userId: string } }>, reply: FastifyReply) => {
    const channel = await channelIn(request, reply)
    if (!channel) return
    const { userId } = request.params
    if (add && !(await isMember(channel.serverId, userId))) return reply.status(404).send({ error: request.t('Not found'), message: request.t("They're not a member of this server.") })
    if (add) {
      // The Principal too: they already do everything a moderator does
      if (userId === request.user!.id) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can’t make yourself a moderator.') })
      const mine = await getChannelAccess(fastify.db, request.user!.id, channel.id)
      if (!mine || !can(mine, Permissions.MANAGE_MESSAGES) || !can(mine, Permissions.PIN_MESSAGES)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can only make moderators where you can manage and pin messages yourself.') })
      }
    }
    if ((add || userId !== request.user!.id) && !(await above(request, channel.serverId, userId))) return belowOnly(reply, 'user')
    const changed = add
      ? await fastify.db.insert(channelModerators).values({ channelId: channel.id, userId }).onConflictDoNothing().returning()
      : await fastify.db.delete(channelModerators).where(and(eq(channelModerators.channelId, channel.id), eq(channelModerators.userId, userId))).returning()
    if (!add && !changed.length) return reply.status(404).send({ error: request.t('Not found') })
    if (changed.length) {
      const [who] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, userId))
      await auditServer(fastify.db, {
        actorId: request.user!.id, serverId: channel.serverId, category: 'moderation', action: add ? 'channel.moderator-add' : 'channel.moderator-remove',
        targetUserId: userId, details: { channel: channel.name, name: who?.name ?? null },
      })
      await channelVisibilityChanged(fastify, channel.serverId, channel.id)
    }
    return reply.status(204).send()
  }
  fastify.put('/:channelId/moderators/:userId', { preHandler: [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)], handler: setModerator(true) })
  fastify.delete('/:channelId/moderators/:userId', { preHandler: [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)], handler: setModerator(false) })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/channels/:channelId/viewers
  // Who can see this channel (the members panel and the mention picker
  // narrow to them in a private channel). Only for those who see it.
  // ----------------------------------------------------------------
  fastify.get<{ Params: Params }>('/:channelId/viewers', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const access = await getChannelAccess(fastify.db, request.user!.id, request.params.channelId)
      if (!access || access.channel.serverId !== request.params.serverId) return reply.status(404).send({ error: request.t('Not found') })
      return reply.send({ isPrivate: access.channel.isPrivate, userIds: await channelViewers(fastify.db, access.channel.id) })
    },
  })
}

export default channelAccessRoutes
