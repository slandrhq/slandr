import type { FastifyPluginAsync } from 'fastify'
import { eq, inArray } from 'drizzle-orm'
import { INSTANCE_BADGE_LIMIT, InstancePermissions, seesPrivateDetails } from '@slandr/shared'
import { instanceRoles, user } from '../../db/index.js'
import { requireInstanceAdmin, requireInstancePermission } from '../../middleware/requireAuth.js'
import { accessFrom, canManageAccount, passwordHeld } from '../../lib/instanceAccess.js'
import { audit } from '../../lib/audit.js'
import { announceBadges } from '../../lib/badges.js'
import { instanceName } from '../../lib/instance.js'
import { badgeRoutes, badgeSettingsRoute, type BadgeScope } from './core.js'

/**
 * The instance's badges (0.9.19, part nine): Instance admin → Badges, at /api/instance/badges. Any instance admin reads
 * them; Manage users makes, changes and gives them (no permission of their own: bit 23 stays free). Giving and taking
 * follow the rank rule of the Users page's other actions (people below you), and you may give yourself one. Seen
 * everywhere on the instance; told to the people given and the servers they're in.
 */
export const instanceBadgeScope: BadgeScope = {
  serverId: () => null,
  read: [requireInstanceAdmin],
  change: [requireInstancePermission(InstancePermissions.MANAGE_USERS)],
  label: async () => instanceName(),
  limit: async () => INSTANCE_BADGE_LIMIT,
  async mayGive(fastify, request, _serverId, people, giving) {
    const actor = request.user!.instance
    const others = people.map((p) => p.id).filter((id) => id !== request.user!.id)
    if (!others.length) return null
    const rows = await fastify.db
      .select({ id: user.id, name: user.name, role: user.role, roleId: instanceRoles.id, roleName: instanceRoles.name, rolePosition: instanceRoles.position, permissions: instanceRoles.permissions, hasPassword: passwordHeld(user.id) })
      .from(user).leftJoin(instanceRoles, eq(instanceRoles.id, user.instanceRoleId)).where(inArray(user.id, others))
    const [fallback] = await fastify.db.select({ id: instanceRoles.id, name: instanceRoles.name, position: instanceRoles.position, permissions: instanceRoles.permissions })
      .from(instanceRoles).where(eq(instanceRoles.builtin, 'user')).limit(1)
    const above = rows.filter((r) => !canManageAccount(actor, accessFrom(r, r.roleId ? null : fallback ?? null)))
    if (!above.length) return null
    return {
      status: 403,
      body: {
        error: request.t('Forbidden'), userIds: above.map((r) => r.id),
        message: above.some((r) => r.role === 'creator') && !actor.isCreator ? request.t('Nobody but the Creator gives the Creator a badge or takes one away.')
          : giving
            ? request.t('You can only give badges to yourself and people whose role is below yours ({{people}}).', { people: `${above.map((r) => r.name).slice(0, 3).join(', ')}${above.length > 3 ? '…' : ''}` })
            : request.t('You can only take badges from yourself and people whose role is below yours ({{people}}).', { people: `${above.map((r) => r.name).slice(0, 3).join(', ')}${above.length > 3 ? '…' : ''}` }),
      },
    }
  },
  async audit(fastify, entry) {
    await audit(fastify.db, { ...entry, serverId: null, category: 'badges' })
  },
  announce: (fastify, _serverId, userIds) => announceBadges(fastify, { serverId: null, ...(userIds && { userIds }) }),
  // (to the Creator, Manage users, Reset passwords and Handle reports; any other role that opens Instance admin sees names)
  emails: (request) => !!request.user && seesPrivateDetails(request.user.instance),
}

const instanceBadgeRoutes: FastifyPluginAsync = async (fastify) => {
  await fastify.register(badgeSettingsRoute(instanceBadgeScope))
  await fastify.register(badgeRoutes(instanceBadgeScope))
}

export default instanceBadgeRoutes
