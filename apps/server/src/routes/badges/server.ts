import type { FastifyPluginAsync } from 'fastify'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { BUILTIN_BADGES, Permissions, builtinBadgeLook, builtinBadgeNamed } from '@slandr/shared'
import { serverMembers, servers, user } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requireMember, requirePermission } from '../../middleware/serverAccess.js'
import { entitlement } from '../../lib/entitlements.js'
import { nameRefusal } from '../../lib/safety.js'
import { auditServer } from '../../lib/audit.js'
import { announceBadges, badgesOf } from '../../lib/badges.js'
import { instanceName } from '../../lib/instance.js'
import { badgeRoutes, type BadgeScope } from './core.js'

/**
 * A server's own badges (0.9.19, part nine): Server settings → Badges, at /api/servers/:serverId/badges, made and given
 * by whoever holds Manage roles, to any member (themselves too). As many as the server.badges entitlement allows (the
 * instance's number, 10 unless Instance admin → Badges says otherwise; a module can raise it for one server). Their names
 * pass the server's word filter and can't be a built-in badge's. Seen only inside the server, and gone with the
 * membership (the database's key): leaving, a kick or a ban takes them, and coming back starts with none.
 */
const serverOf = (params: unknown) => (params as { serverId: string }).serverId

export const serverBadgeScope: BadgeScope = {
  serverId: (request) => serverOf(request.params),
  read: [requireAuth, requirePermission(Permissions.MANAGE_ROLES)],
  change: [requireAuth, requirePermission(Permissions.MANAGE_ROLES)],
  async label(fastify, serverId) {
    const [s] = await fastify.db.select({ name: servers.name }).from(servers).where(eq(servers.id, serverId!)).limit(1)
    return s?.name ?? null
  },
  limit: async (fastify, serverId) => (await entitlement(fastify.db, 'server.badges', { serverId: serverId! })).value,
  async nameRefused(fastify, request, serverId, name) {
    const builtin = builtinBadgeNamed(name)
    if (builtin) return { status: 409, body: { error: request.t('Taken'), code: 'BUILTIN_NAME', field: 'name', message: request.t('{{badge}} is one of {{instance}}’s own badges. Pick another name.', { badge: request.t(BUILTIN_BADGES[builtin].name), instance: instanceName() }) } }
    const refused = await nameRefusal(fastify, { serverId: serverId!, userId: request.user!.id, texts: [name], what: 'name', t: request.t })
    return refused ? { status: 403, body: { error: request.t('Forbidden'), code: 'WORD_FILTER', field: 'name', message: refused } } : null
  },
  async descriptionRefused(fastify, request, serverId, description) {
    const refused = await nameRefusal(fastify, { serverId: serverId!, userId: request.user!.id, texts: [description], what: 'description', t: request.t })
    return refused ? { status: 403, body: { error: request.t('Forbidden'), code: 'WORD_FILTER', field: 'description', message: refused } } : null
  },
  // A built-in badge's icon in its own colour (Staff's lanyard in Iris) would pass for it: the icon in another colour is fine
  lookRefused(request, icon, colour) {
    const kind = builtinBadgeLook(icon, colour)
    return kind ? { status: 409, body: { error: request.t('Taken'), code: 'BUILTIN_LOOK', field: 'look', message: request.t('That’s {{badge}}’s look, one of {{instance}}’s own badges. Pick another colour or icon.', { badge: request.t(BUILTIN_BADGES[kind].name), instance: instanceName() }) } } : null
  },
  async mayGive(fastify, request, serverId, people, giving) {
    const members = await fastify.db.select({ id: serverMembers.userId }).from(serverMembers)
      .where(and(eq(serverMembers.serverId, serverId!), inArray(serverMembers.userId, people.map((p) => p.id))))
    const outside = people.filter((p) => !members.some((m) => m.id === p.id))
    return outside.length ? { status: 404, body: { error: request.t('Not found'), message: giving ? request.t('A server’s badges are only for its members.') : request.t('They aren’t a member here.'), userIds: outside.map((p) => p.id) } } : null
  },
  async audit(fastify, entry) {
    await auditServer(fastify.db, { ...entry, serverId: entry.serverId!, category: 'badges' })
  },
  announce: (fastify, serverId, userIds) => announceBadges(fastify, { serverId, ...(userIds && { userIds }) }),
  emails: () => false,
}

const serverBadgeRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/servers/:serverId/badges/members/:userId — a member's badges as their card in this server shows them: the
  // instance's, then this server's (hidden and switched-off ones left out). Any member, or an instance admin looking in.
  // A deactivated member's: 404, as GET /api/users/:userId/badges answers.
  fastify.get('/members/:userId', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId, userId } = request.params as { serverId: string; userId: string }
      const [member] = await fastify.db.select({ id: serverMembers.userId }).from(serverMembers).innerJoin(user, eq(user.id, serverMembers.userId))
        .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId), isNull(user.deactivatedAt))).limit(1)
      if (!member) return reply.status(404).send({ error: request.t('Not found') })
      return reply.send({ badges: await badgesOf(fastify.db, userId, { serverId, t: request.t }) })
    },
  })
  // GET /api/servers/:serverId/badges/members/:userId/all — the same, for whoever holds Manage roles, with the ones the
  // member keeps off their card, marked: what Give a badge… ticks, so a hidden one can still be taken away
  fastify.get('/members/:userId/all', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_ROLES)],
    async handler(request, reply) {
      const { serverId, userId } = request.params as { serverId: string; userId: string }
      const [member] = await fastify.db.select({ id: serverMembers.userId }).from(serverMembers).innerJoin(user, eq(user.id, serverMembers.userId))
        .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId), isNull(user.deactivatedAt))).limit(1)
      if (!member) return reply.status(404).send({ error: request.t('Not found') })
      return reply.send({ badges: (await badgesOf(fastify.db, userId, { serverId, withHidden: true, t: request.t })).filter((b) => b.serverId === serverId) })
    },
  })
  await fastify.register(badgeRoutes(serverBadgeScope))
}

export default serverBadgeRoutes
