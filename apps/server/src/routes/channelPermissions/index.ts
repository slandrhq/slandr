import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { CHANNEL_PERMISSIONS, EVERYONE_ROLE, Permissions, SetOverrideSchema, type ChannelOverride, issueWords } from '@slandr/shared'
import { channels, memberRoles, roles, serverMembers, servers, user } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requirePermission } from '../../middleware/serverAccess.js'
import { effectivePermissions, type ServerAccess } from '../../lib/access.js'
import { auditServer } from '../../lib/audit.js'
import { avatarOf } from '../../lib/avatar.js'
import { channelVisibilityChanged } from '../../lib/channelEvents.js'
import { overrideSource, overridesOf, setOverride, sync } from '../../lib/overrides.js'

type Params = { serverId: string; channelId: string }
type Kind = 'role' | 'user'

// ------------------------------------------------------------------
// A channel's (or category's) permissions (4.15, 4.16; 0.7.5), for those
// who manage channels: per role and per person, each permission denied,
// inherited or allowed on top of what their roles give them server-wide.
// You change only roles and people below you, and only permissions you
// hold. Mounted at /api/servers/:serverId/channels.
// ------------------------------------------------------------------
const channelPermissionRoutes: FastifyPluginAsync = async (fastify) => {
  const db = fastify.db

  async function channelIn(serverId: string, channelId: string, reply: FastifyReply) {
    const [c] = await db.select().from(channels).where(and(eq(channels.id, channelId), eq(channels.serverId, serverId))).limit(1)
    if (!c) reply.status(404).send({ error: reply.request.t('Not found') })
    return c ?? null
  }

  /** Where someone ranks in the server: the Principal above all, otherwise their highest role. */
  async function rankOf(serverId: string, userId: string) {
    const [s] = await db.select({ ownerId: servers.ownerId }).from(servers).where(eq(servers.id, serverId)).limit(1)
    if (s?.ownerId === userId) return Infinity
    const [top] = await db.select({ position: roles.position }).from(memberRoles).innerJoin(roles, eq(roles.id, memberRoles.roleId))
      .where(and(eq(memberRoles.userId, userId), eq(memberRoles.serverId, serverId))).orderBy(desc(roles.position)).limit(1)
    return top?.position ?? 0
  }
  const below = (access: ServerAccess, position: number) => access.isOwner || position < access.rank

  async function describe(serverId: string, channel: typeof channels.$inferSelect, access: ServerAccess) {
    const rows = await overridesOf(db, overrideSource(channel))
    const allRoles = await db.select({ id: roles.id, name: roles.name, color: roles.color, position: roles.position }).from(roles)
      .where(eq(roles.serverId, serverId)).orderBy(desc(roles.position))
    const everyone = allRoles.find((r) => r.name === EVERYONE_ROLE && r.position === 0)
    const userIds = rows.filter((r) => r.kind === 'user').map((r) => r.subjectId)
    const people = userIds.length ? await db.select({ id: user.id, name: user.name, image: avatarOf(user) }).from(user).where(inArray(user.id, userIds)) : []
    const subjects: ChannelOverride[] = []
    for (const r of allRoles) {
      const o = rows.find((x) => x.kind === 'role' && x.subjectId === r.id)
      // @everyone always shows; other roles once they have an override.
      if (!o && r.id !== everyone?.id) continue
      subjects.push({ kind: 'role', id: r.id, name: r.name, color: r.color, position: r.position, allow: String(o?.allow ?? 0n), deny: String(o?.deny ?? 0n), editable: below(access, r.position) })
    }
    for (const p of people) {
      const o = rows.find((x) => x.kind === 'user' && x.subjectId === p.id)!
      subjects.push({ kind: 'user', id: p.id, name: p.name, image: p.image, allow: String(o.allow), deny: String(o.deny), editable: below(access, await rankOf(serverId, p.id)) })
    }
    const [parent] = channel.parentId ? await db.select({ id: channels.id, name: channels.name }).from(channels).where(eq(channels.id, channel.parentId)).limit(1) : []
    return {
      channel: { id: channel.id, name: channel.name, type: channel.type, isPrivate: channel.isPrivate },
      // Following its category's permissions, which are the ones shown
      parent: parent ?? null,
      synced: !!parent && channel.permissionsSynced,
      // The permissions that mean something here, and the ones you hold
      available: String(CHANNEL_PERMISSIONS[channel.type]),
      mine: String(effectivePermissions(access)),
      subjects,
      roles: allRoles.map((r) => ({ id: r.id, name: r.name, color: r.color, position: r.position, editable: below(access, r.position) })),
    }
  }

  // GET /:channelId/permissions
  fastify.get<{ Params: Params }>('/:channelId/permissions', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)],
    async handler(request, reply) {
      const { serverId, channelId } = request.params
      const channel = await channelIn(serverId, channelId, reply)
      if (!channel) return
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await describe(serverId, channel, request.serverAccess!))
    },
  })

  // PUT /:channelId/permissions/:kind/:subjectId  { allow, deny }
  fastify.put<{ Params: Params & { kind: string; subjectId: string } }>('/:channelId/permissions/:kind/:subjectId', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)],
    async handler(request, reply) {
      const { serverId, channelId, subjectId } = request.params
      const kind = request.params.kind as Kind
      if (kind !== 'role' && kind !== 'user') return reply.status(404).send({ error: request.t('Not found') })
      const body = SetOverrideSchema.safeParse(request.body ?? {})
      if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (body.error.issues[0] && issueWords(body.error.issues[0], request.t)) })
      const channel = await channelIn(serverId, channelId, reply)
      if (!channel) return
      const access = request.serverAccess!
      const { allow, deny } = body.data
      if (((allow | deny) & ~CHANNEL_PERMISSIONS[channel.type]) !== 0n) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Some of those permissions don’t apply to this kind of channel.') })
      }
      // Who it's for: a role or a member of this server, below you.
      let name: string
      if (kind === 'role') {
        const [role] = await db.select({ name: roles.name, position: roles.position }).from(roles).where(and(eq(roles.id, subjectId), eq(roles.serverId, serverId))).limit(1)
        if (!role) return reply.status(404).send({ error: request.t('Not found'), message: request.t('No such role here.') })
        if (!below(access, role.position)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can only change roles below your own.') })
        name = role.name
      } else {
        const [member] = await db.select({ name: user.name }).from(serverMembers).innerJoin(user, eq(user.id, serverMembers.userId))
          .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, subjectId))).limit(1)
        if (!member) return reply.status(404).send({ error: request.t('Not found'), message: request.t("They're not a member of this server.") })
        if (!below(access, await rankOf(serverId, subjectId))) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can only change people below you.') })
        name = member.name
      }
      // Only permissions you hold yourself.
      const before = (await overridesOf(db, overrideSource(channel))).find((o) => o.kind === kind && o.subjectId === subjectId) ?? { allow: 0n, deny: 0n }
      const changed = (before.allow ^ allow) | (before.deny ^ deny)
      if ((changed & ~effectivePermissions(access)) !== 0n) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can only allow or deny permissions you have yourself.') })
      }
      await db.transaction(async (tx) => {
        await setOverride(tx, channel.id, { kind, subjectId }, allow, deny)
        await auditServer(tx, {
          actorId: request.user!.id, serverId, category: 'roles', action: 'channel.permissions', targetUserId: kind === 'user' ? subjectId : null,
          details: { channel: channel.name, kind, name, category: channel.type === 'category' },
        })
      })
      await afterChange(serverId, channel.id)
      const [fresh] = await db.select().from(channels).where(eq(channels.id, channel.id))
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await describe(serverId, fresh, access))
    },
  })

  // POST /:channelId/permissions/sync — follow its category's permissions again
  fastify.post<{ Params: Params }>('/:channelId/permissions/sync', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)],
    async handler(request, reply) {
      const { serverId, channelId } = request.params
      const channel = await channelIn(serverId, channelId, reply)
      if (!channel) return
      if (!channel.parentId) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('It isn’t in a category.') })
      await db.transaction(async (tx) => {
        await sync(tx, channel.id)
        await auditServer(tx, { actorId: request.user!.id, serverId, category: 'roles', action: 'channel.sync', details: { channel: channel.name } })
      })
      await afterChange(serverId, channel.id)
      const [fresh] = await db.select().from(channels).where(eq(channels.id, channel.id))
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await describe(serverId, fresh, request.serverAccess!))
    },
  })

  /** Who sees it may have changed: for a category, its synced channels too. */
  async function afterChange(serverId: string, channelId: string) {
    const synced = await db.select({ id: channels.id }).from(channels).where(and(eq(channels.parentId, channelId), eq(channels.permissionsSynced, true)))
    for (const id of [channelId, ...synced.map((c) => c.id)]) await channelVisibilityChanged(fastify, serverId, id)
  }
}

export default channelPermissionRoutes
