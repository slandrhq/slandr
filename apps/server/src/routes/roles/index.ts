import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, count, desc, eq, gte, gt, inArray, sql } from 'drizzle-orm'
import {
  CreateRoleSchema, EVERYONE_ROLE, InstancePermissions, MoveRoleSchema, OwnerTitleSchema, Permissions, SocketEvents, UpdateRoleSchema, canBePicked, hasInstanceAccess,
  issueWords,
} from '@slandr/shared'
import { channels, memberRoles, roles, serverMembers, servers, user } from '../../db/index.js'
import { dropOverridesFor } from '../../lib/overrides.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requireMember, requireOwner, requirePermission } from '../../middleware/serverAccess.js'
import { can, canChangeBits, effectivePermissions, getChannelAccess, getServerAccess, mayGive, membersSeeing, outranks } from '../../lib/access.js'
import { outranksMember } from '../moderation/index.js'
import { serverRoom } from '../../socket/handlers/presence.js'
import { auditServer } from '../../lib/audit.js'
import { avatarOf } from '../../lib/avatar.js'
import { reviewVoiceAccess } from '../../lib/voice.js'
import { locksFor, refuseLockedBits } from '../../lib/locks.js'
import { lockedBits, MAX_ROLES_PER_SERVER, tk } from '@slandr/shared'
import { notify, noticeSubject, rehomeSoon } from '../../lib/reports.js'
import { nameRefusal } from '../../lib/safety.js'
import { instanceName } from '../../lib/instance.js'
import { readOwnerTitle } from '../../lib/ownerTitle.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { forgetSeen } from '../../lib/outgoingSeen.js'

/** "Create invites and Video" for a message about locked bits. */
function lockedNames(bits: bigint) {
  const names = [[Permissions.CREATE_INVITE, tk('Create invites')], [Permissions.VIDEO, tk('Video')], [Permissions.ATTACH_FILES, tk('Attach files')]] as const
  return names.filter(([bit]) => (bits & bit) !== 0n).map(([, n]) => n)
}

type Db = FastifyInstance['db']
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type RoleRow = typeof roles.$inferSelect

const isEveryone = (role: Pick<RoleRow, 'name' | 'position'>) => role.name === EVERYONE_ROLE && role.position === 0

/**
 * Ordering changes (create, move, delete) renumber positions, so they take a
 * row lock on the server first: two at once would hand out the same position.
 */
async function lockServer(tx: Tx, serverId: string) {
  await tx.select({ id: servers.id }).from(servers).where(eq(servers.id, serverId)).for('update')
}

async function findRole(db: Db | Tx, serverId: string, roleId: string) {
  const [role] = await db
    .select()
    .from(roles)
    .where(and(eq(roles.id, roleId), eq(roles.serverId, serverId)))
    .limit(1)
  return role ?? null
}

const outranked = (reply: FastifyReply) =>
  reply.status(403).send({ error: reply.request.t('Forbidden'), message: reply.request.t('You can only manage roles below your own highest role.') })

/**
 * After permissions change, sockets may be subscribed to channels their user
 * can no longer view. Re-check every channel room of this server that the
 * server's sockets are in, and leave the ones that fail. Each channel by its
 * own answer (0.10.0): until then only View channel server-wide was asked,
 * so losing the role a private channel let in kept its messages, typing and
 * threads coming to that person's open tabs.
 */
async function revalidateChannelRooms(fastify: FastifyInstance, serverId: string) {
  const serverChannels = await fastify.db.select({ id: channels.id }).from(channels).where(eq(channels.serverId, serverId))
  const rooms = new Map(serverChannels.map((c) => [`channel:${c.id}`, c.id]))
  const sockets = await fastify.io.in(serverRoom(serverId)).fetchSockets()
  const joined = sockets
    .map((socket) => ({ socket, userId: socket.data.userId as string | undefined, channelIds: [...socket.rooms].flatMap((room) => rooms.get(room) ?? []) }))
    .filter((s) => s.channelIds.length > 0)
  if (!joined.length) return
  // Members in one query; anyone else (an instance Admin looking in) one channel at a time, as a join asks
  const userIds = [...new Set(joined.flatMap((s) => (s.userId ? [s.userId] : [])))]
  const sees = await membersSeeing(fastify.db, serverId, userIds, [...new Set(joined.flatMap((s) => s.channelIds))])
  const members = new Set((await fastify.db.select({ userId: serverMembers.userId }).from(serverMembers)
    .where(and(eq(serverMembers.serverId, serverId), inArray(serverMembers.userId, userIds.length ? userIds : ['']))))
    .map((m) => m.userId))
  const asked = new Map<string, Promise<boolean>>()
  for (const { socket, userId, channelIds } of joined) {
    for (const channelId of channelIds) {
      let keep = false
      if (userId && members.has(userId)) keep = sees.has(`${userId}:${channelId}`)
      else if (userId) {
        const pair = `${userId}:${channelId}`
        if (!asked.has(pair)) asked.set(pair, getChannelAccess(fastify.db, userId, channelId).then((a) => !!a && can(a, Permissions.VIEW_CHANNEL)))
        keep = await asked.get(pair)!
      }
      if (!keep) socket.leave(`channel:${channelId}`)
    }
  }
}

/**
 * One reading of a server's rooms at a time (0.10.0), and at most one more waiting behind it, which every change made
 * while it waits shares: a burst of role changes costs two readings, not one each. The waiting one starts after the
 * one under way, so it reads every change made before it was asked for; whoever asks is answered when it has run.
 */
const revalidations = new Map<string, { done: Promise<void>; waiting: Promise<void> | null }>()
function startRevalidation(fastify: FastifyInstance, serverId: string): Promise<void> {
  const slot: { done: Promise<void>; waiting: Promise<void> | null } = { done: Promise.resolve(), waiting: null }
  slot.done = revalidateChannelRooms(fastify, serverId)
    .catch((err) => fastify.log.error({ err }, 'revalidating channel rooms failed'))
    .finally(() => { if (!slot.waiting && revalidations.get(serverId) === slot) revalidations.delete(serverId) })
  revalidations.set(serverId, slot)
  return slot.done
}
export function revalidateRooms(fastify: FastifyInstance, serverId: string): Promise<void> {
  const slot = revalidations.get(serverId)
  if (!slot) return startRevalidation(fastify, serverId)
  return (slot.waiting ??= slot.done.then(() => startRevalidation(fastify, serverId)))
}

/**
 * Roles updated makes every member's app fetch the server's roles again (0.10.0): told at most once a second for each
 * server from this node, the first at once, and one more at the end of that second for whatever changed meanwhile, so
 * the last change is never missed. A burst of changes (picks, a script giving roles) is two broadcasts a second at most.
 */
const ROLES_TOLD_MS = 1000
const rolesTold = new Map<string, { at: number; waiting: boolean }>()
function tellRolesUpdated(fastify: FastifyInstance, serverId: string) {
  const now = Date.now()
  const told = rolesTold.get(serverId)
  if (told?.waiting) return
  const tell = () => fastify.io.to(serverRoom(serverId)).emit(SocketEvents.ROLES_UPDATED, { serverId })
  if (!told || now - told.at >= ROLES_TOLD_MS) {
    // (what's remembered stays small: servers told more than a second ago are forgotten once there are many)
    if (rolesTold.size > 1000) for (const [id, t] of rolesTold) if (!t.waiting && now - t.at >= ROLES_TOLD_MS) rolesTold.delete(id)
    rolesTold.set(serverId, { at: now, waiting: false })
    tell()
    return
  }
  told.waiting = true
  setTimeout(() => {
    told.waiting = false
    told.at = Date.now()
    tell()
  }, told.at + ROLES_TOLD_MS - now).unref()
}

/** Tell the server's members, and drop channel subscriptions that lost access. */
export async function rolesChanged(fastify: FastifyInstance, serverId: string, permissionsChanged: boolean) {
  forgetSeen()
  tellRolesUpdated(fastify, serverId)
  if (permissionsChanged) {
    // Who handles reports may have changed (a role given or taken, its permissions, the role deleted; Discord's roles,
    // a bot's): reports about whoever is now the only moderator go to the Admins (0.9.18)
    rehomeSoon([serverId])
    await revalidateRooms(fastify, serverId)
    // Calls too: out if they can't join any more; Speak as it now is.
    await reviewVoiceAccess(fastify, serverId).catch((err) => fastify.log.error({ err }, 'reviewing voice access failed'))
  }
}

// ------------------------------------------------------------------
// /api/servers/:serverId/roles — a server's roles and who holds them.
//
// Positions: @everyone is always 0, the other roles count up from 1, highest
// first in lists. The owner (the Principal) is not a role and outranks them all.
// Everything that changes roles follows the rank rule: only roles below your
// own highest role, and only permission bits you hold yourself.
// ------------------------------------------------------------------
const roleRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/roles
  // Any member: every role, highest first, with how many hold it, plus what
  // you yourself can do (so the client can lock what you can't change).
  // ----------------------------------------------------------------
  fastify.get('/', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const access = request.serverAccess!

      const rows = await fastify.db
        .select({
          id: roles.id,
          name: roles.name,
          color: roles.color,
          permissions: roles.permissions,
          position: roles.position,
          pickable: roles.pickable,
          mentionable: roles.mentionable,
          // Which of the roles the server was seeded with it is (0.9.21: 'provost', 'proctor'; null for any other)
          seeded: roles.seeded,
          memberCount: count(memberRoles.userId),
        })
        .from(roles)
        .leftJoin(memberRoles, eq(memberRoles.roleId, roles.id))
        .where(eq(roles.serverId, serverId))
        .groupBy(roles.id)
        .orderBy(desc(roles.position))

      return reply.send({
        roles: rows.map((r) => ({ ...r, isEveryone: isEveryone(r) })),
        me: {
          isOwner: access.isOwner,
          permissions: effectivePermissions(access),
          // Infinity doesn't survive JSON; null means "outranks every role".
          rank: access.isOwner ? null : access.rank,
        },
      })
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/servers/:serverId/roles/owner  { title }
  // What the server calls its owner (0.9.20): the Principal alone, on their own
  // entry. A role name's rules (OwnerTitleSchema), the server's word filter,
  // and no instance rank's name; null, empty or "Principal" is the default.
  // Everyone in the server hears it (server:updated), and it's audited.
  // ----------------------------------------------------------------
  fastify.patch('/owner', {
    preHandler: [requireAuth, requireOwner, rateLimit('ownerTitle')],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const t = request.t
      const result = OwnerTitleSchema.safeParse(request.body ?? {})
      if (!result.success) {
        // The schema's own words (phrases for the catalog), or, for a body without a title, what it takes
        const issue = result.error.issues[0]
        const own = issue && (issue.code === 'custom' || issue.code === 'too_big')
        return reply.status(400).send({ error: request.t('Validation failed'), message: own ? issueWords(issue, t) : t('Send a title, or null for the default.') })
      }
      const read = await readOwnerTitle(fastify.db, result.data.title)
      if (read.imitates) {
        return reply.status(409).send({ error: request.t('Taken'), code: 'INSTANCE_RANK', message: t('“{{title}}” reads as {{rank}}, one of {{instance}}’s own ranks. Pick another title.', { title: read.title, rank: read.imitates, instance: instanceName() }) })
      }
      if (read.title) {
        const refused = await nameRefusal(fastify, { serverId, userId: request.user!.id, texts: [read.title], what: 'title', t: request.t })
        if (refused) return reply.status(403).send({ error: request.t('Forbidden'), code: 'WORD_FILTER', message: refused })
      }
      const [before] = await fastify.db.select({ ownerTitle: servers.ownerTitle }).from(servers).where(eq(servers.id, serverId)).limit(1)
      if (before && before.ownerTitle !== read.title) {
        await fastify.db.update(servers).set({ ownerTitle: read.title, updatedAt: new Date() }).where(eq(servers.id, serverId))
        fastify.io.to(serverRoom(serverId)).emit(SocketEvents.SERVER_UPDATED, { server: { id: serverId, ownerTitle: read.title } })
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'roles', action: 'server.owner-title', details: { from: before.ownerTitle, to: read.title } })
      }
      return reply.send({ ownerTitle: read.title })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId/roles/owner
  // An instance Admin puts the owner's title back to the default (0.9.20, decided after its second read):
  // one holding Lock server settings (the Admin's say over a server's settings), or one looking in to moderate. Never
  // a title of their own, and never the Principal (who changes it with PATCH). Audited as an Admin's reset, and the
  // Principal is told in a notice, in their language.
  // ----------------------------------------------------------------
  fastify.delete('/owner', {
    preHandler: [requireAuth, rateLimit('ownerTitle')],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const t = request.t
      const me = request.user!
      const [server] = await fastify.db.select({ name: servers.name, ownerId: servers.ownerId, ownerTitle: servers.ownerTitle }).from(servers).where(eq(servers.id, serverId)).limit(1)
      if (!server) return reply.status(404).send({ error: request.t('Not found') })
      const access = await getServerAccess(fastify.db, me.id, serverId)
      const may = server.ownerId !== me.id && (hasInstanceAccess(me.instance, InstancePermissions.LOCK_SETTINGS) || access?.adminView === 'moderate')
      if (!may) {
        // (someone who can't see the server isn't told it exists)
        if (!access) return reply.status(404).send({ error: request.t('Not found') })
        return reply.status(403).send({ error: request.t('Forbidden'), message: t('Only an instance Admin can reset the owner’s title.') })
      }
      if (server.ownerTitle !== null) {
        await fastify.db.update(servers).set({ ownerTitle: null, updatedAt: new Date() }).where(eq(servers.id, serverId))
        fastify.io.to(serverRoom(serverId)).emit(SocketEvents.SERVER_UPDATED, { server: { id: serverId, ownerTitle: null } })
        await auditServer(fastify.db, { actorId: me.id, serverId, category: 'roles', action: 'server.owner-title-reset', details: { from: server.ownerTitle, byAdmin: true } })
        // In the owner's language (their account's, else the instance's: notify's)
        await notify(fastify, server.ownerId, (t) => t('An instance Admin set the owner’s title of {{server}} back to Principal (it was “{{title}}”). You can choose another in Server settings → Roles.', { server: server.name, title: server.ownerTitle }), 'settings-locked', noticeSubject.server(serverId, 'owner-title'))
      }
      return reply.send({ ownerTitle: null })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/roles
  // A new role goes in just above @everyone, the lowest spot, so it's below
  // whoever made it.
  // ----------------------------------------------------------------
  fastify.post('/', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_ROLES)],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const access = request.serverAccess!

      const result = CreateRoleSchema.safeParse(request.body ?? {})
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }
      const { name, color, permissions = 0n } = result.data

      // With only @everyone (rank 0) the new role, at 1, would outrank you.
      if (!access.isOwner && access.rank < 1) return outranked(reply)
      // Settings locked by an instance Admin (0.9.0): some bits no role may hold.
      const held = permissions & lockedBits(await locksFor(fastify.db, serverId))
      if (held) return refuseLockedBits(request, reply, lockedNames(held))
      if (!canChangeBits(access, 0n, permissions)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t("You can only give permissions you have yourself.") })
      }

      const role = await fastify.db.transaction(async (tx) => {
        await lockServer(tx, serverId)
        // Making or deleting a role writes every role's place again, and a channel or category may name each (1.0.1):
        // counted under the lock, so two at once can't pass it. A server that has more already keeps them
        // (@everyone counts, as it does in an import)
        const [{ n }] = await tx.select({ n: count() }).from(roles).where(eq(roles.serverId, serverId))
        if (n >= MAX_ROLES_PER_SERVER) return null
        await tx
          .update(roles)
          .set({ position: sql`${roles.position} + 1` })
          .where(and(eq(roles.serverId, serverId), gte(roles.position, 1)))
        const [created] = await tx
          .insert(roles)
          .values({ serverId, name, color: color ?? null, permissions, position: 1 })
          .returning()
        return created
      })
      if (!role) return reply.status(409).send({ error: request.t('Conflict'), code: 'TOO_MANY_ROLES', message: request.t('A server has at most {{max}} roles. Delete one first.', { max: MAX_ROLES_PER_SERVER }) })

      await rolesChanged(fastify, serverId, false)
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'roles', action: 'role.create', details: { role: role.name } })
      return reply.status(201).send({ role: { ...role, memberCount: 0, isEveryone: false } })
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/servers/:serverId/roles/:roleId
  // Name, color, permissions. @everyone only takes permissions.
  // ----------------------------------------------------------------
  fastify.patch('/:roleId', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_ROLES)],
    async handler(request, reply) {
      const { serverId, roleId } = request.params as { serverId: string; roleId: string }
      const access = request.serverAccess!

      const result = UpdateRoleSchema.safeParse(request.body ?? {})
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }
      const changes = result.data

      const role = await findRole(fastify.db, serverId, roleId)
      if (!role) return reply.status(404).send({ error: request.t('Not found') })
      if (!outranks(access, role.position)) return outranked(reply)
      if (isEveryone(role) && (changes.name !== undefined || changes.color !== undefined)) {
        return reply.status(400).send({ error: request.t('@everyone can only have its permissions changed') })
      }
      // Settings locked by an instance Admin (0.9.0): some bits no role may hold.
      const held = changes.permissions !== undefined ? changes.permissions & ~role.permissions & lockedBits(await locksFor(fastify.db, serverId)) : 0n
      if (held) return refuseLockedBits(request, reply, lockedNames(held))
      if (changes.permissions !== undefined && !canChangeBits(access, role.permissions, changes.permissions)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t("You can only change permissions you have yourself.") })
      }
      // Roles people pick (0.7.3): never @everyone, never one that moderates or manages.
      const permissions = changes.permissions ?? role.permissions
      if (changes.pickable && (isEveryone(role) || !canBePicked(permissions))) {
        return reply.status(400).send({ error: request.t('Validation failed'), message: isEveryone(role) ? request.t('Everyone holds @everyone already.') : request.t('A role with moderation or management permissions can’t be picked.') })
      }
      // Marking it pickable gives it to whoever picks it, so it asks what giving it does (0.9.21): its permissions are yours
      if (changes.pickable && !role.pickable && !mayGive(access, permissions)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can only let people pick roles whose permissions you have yourself.') })
      }
      // @everyone is mentioned as @everyone, with its own permission (0.7.5).
      if (changes.mentionable && isEveryone(role)) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Use @everyone to mention everyone.') })
      // Giving a pickable role one of those unmarks it.
      if (role.pickable && changes.pickable === undefined && !canBePicked(permissions)) changes.pickable = false

      const [updated] = await fastify.db.update(roles).set(changes).where(eq(roles.id, roleId)).returning()
      await rolesChanged(fastify, serverId, changes.permissions !== undefined && changes.permissions !== role.permissions)
      if (changes.name !== undefined && changes.name !== role.name) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'roles', action: 'role.rename', details: { from: role.name, to: updated.name } })
      }
      if (changes.permissions !== undefined && changes.permissions !== role.permissions) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'roles', action: 'role.permissions', details: { role: updated.name, before: role.permissions, after: updated.permissions } })
      }
      if (updated.mentionable !== role.mentionable) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'roles', action: updated.mentionable ? 'role.mentionable' : 'role.unmentionable', details: { role: updated.name } })
      }
      if (updated.pickable !== role.pickable) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'roles', action: updated.pickable ? 'role.pickable' : 'role.unpickable', details: { role: updated.name } })
      }
      return reply.send({ role: { ...updated, isEveryone: isEveryone(updated) } })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/roles/:roleId/move  { direction }
  // Swap with the role just above or below. Never below @everyone, and never
  // up to or past your own highest role.
  // ----------------------------------------------------------------
  fastify.post('/:roleId/move', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_ROLES)],
    async handler(request, reply) {
      const { serverId, roleId } = request.params as { serverId: string; roleId: string }
      const access = request.serverAccess!

      const result = MoveRoleSchema.safeParse(request.body ?? {})
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }
      const step = result.data.direction === 'up' ? 1 : -1

      const outcome = await fastify.db.transaction(async (tx) => {
        await lockServer(tx, serverId)
        const role = await findRole(tx, serverId, roleId)
        if (!role) return { status: 404 as const, error: request.t('Not found') }
        if (isEveryone(role)) return { status: 400 as const, error: request.t('@everyone is always the lowest role') }
        const target = role.position + step
        if (!outranks(access, role.position) || !outranks(access, target)) return { status: 403 as const, error: request.t('Forbidden') }

        const [neighbor] = await tx
          .select({ id: roles.id })
          .from(roles)
          .where(and(eq(roles.serverId, serverId), eq(roles.position, target), gt(roles.position, 0)))
          .limit(1)
        if (!neighbor) return { status: 400 as const, error: step > 0 ? request.t('Already the highest role') : request.t('Already the lowest role') }

        await tx.update(roles).set({ position: role.position }).where(eq(roles.id, neighbor.id))
        await tx.update(roles).set({ position: target }).where(eq(roles.id, role.id))
        // In the audit log (0.10.0 F9, W11-9): a role's place decides who may act on whom
        await auditServer(tx, { actorId: request.user!.id, serverId, category: 'roles', action: 'role.move', details: { role: role.name, direction: result.data.direction } })
        return { status: 200 as const, position: target }
      })

      if (outcome.status !== 200) {
        return outcome.status === 403 ? outranked(reply) : reply.status(outcome.status).send({ error: outcome.error })
      }
      // Rank changed, not permissions.
      await rolesChanged(fastify, serverId, false)
      return reply.send({ position: outcome.position })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId/roles/:roleId
  // Not @everyone. Roles above it move down one, keeping positions 1..n.
  // ----------------------------------------------------------------
  fastify.delete('/:roleId', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_ROLES)],
    async handler(request, reply) {
      const { serverId, roleId } = request.params as { serverId: string; roleId: string }
      const access = request.serverAccess!

      const [named] = await fastify.db.select({ name: roles.name }).from(roles).where(eq(roles.id, roleId)).limit(1)
      const outcome = await fastify.db.transaction(async (tx) => {
        await lockServer(tx, serverId)
        const role = await findRole(tx, serverId, roleId)
        if (!role) return 404 as const
        if (isEveryone(role)) return 400 as const
        if (!outranks(access, role.position)) return 403 as const
        await tx.delete(roles).where(eq(roles.id, roleId))
        // Its channel permissions go with it (0.7.5).
        await dropOverridesFor(tx, serverId, 'role', [roleId])
        await tx
          .update(roles)
          .set({ position: sql`${roles.position} - 1` })
          .where(and(eq(roles.serverId, serverId), gt(roles.position, role.position)))
        return 204 as const
      })

      if (outcome === 404) return reply.status(404).send({ error: request.t('Not found') })
      if (outcome === 400) return reply.status(400).send({ error: request.t("@everyone can't be deleted") })
      if (outcome === 403) return outranked(reply)
      await rolesChanged(fastify, serverId, true)
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'roles', action: 'role.delete', details: { role: named?.name } })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/roles/:roleId/members
  // Any member: who holds the role.
  // ----------------------------------------------------------------
  fastify.get('/:roleId/members', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId, roleId } = request.params as { serverId: string; roleId: string }
      if (!(await findRole(fastify.db, serverId, roleId))) return reply.status(404).send({ error: request.t('Not found') })

      const members = await fastify.db
        .select({ id: user.id, name: user.name, image: avatarOf(user) })
        .from(memberRoles)
        .innerJoin(user, eq(memberRoles.userId, user.id))
        .where(eq(memberRoles.roleId, roleId))
        .orderBy(user.name)
      return reply.send({ members })
    },
  })

  // ----------------------------------------------------------------
  // PUT / DELETE /api/servers/:serverId/roles/:roleId/members/:userId
  // Give someone a role, or take it away. Everyone always holds @everyone.
  // ----------------------------------------------------------------
  const setMembership = (give: boolean) => async (request: FastifyRequest, reply: FastifyReply) => {
    const { serverId, roleId, userId } = request.params as { serverId: string; roleId: string; userId: string }
    const access = request.serverAccess!

    const role = await findRole(fastify.db, serverId, roleId)
    if (!role) return reply.status(404).send({ error: request.t('Not found') })
    if (isEveryone(role)) return reply.status(400).send({ error: request.t('Everyone holds @everyone') })
    if (!outranks(access, role.position)) return outranked(reply)
    // Only a role whose permissions you hold yourself (0.9.21): a new role starts at the bottom, so its place alone
    // let anyone with Manage roles give themselves Administrator
    if (give && !mayGive(access, role.permissions)) {
      return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can only give roles whose permissions you have yourself.') })
    }

    const [member] = await fastify.db
      .select({ userId: serverMembers.userId })
      .from(serverMembers)
      .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId)))
      .limit(1)
    if (!member) return reply.status(404).send({ error: request.t('Not a member of this server') })
    // And only to or from someone ranked below you, as with a kick or a nickname (0.9.21); yourself too, which gives
    // nothing the check above didn't allow and takes only from you
    const target = userId === request.user!.id ? null : await getServerAccess(fastify.db, userId, serverId)
    if (target && !outranksMember(access, target)) {
      return reply.status(403).send({
        error: request.t('Forbidden'),
        message: give ? request.t('You can only give roles to people whose highest role is below yours.') : request.t('You can only take roles from people whose highest role is below yours.'),
      })
    }

    const changed = give
      ? await fastify.db.insert(memberRoles).values({ userId, serverId, roleId }).onConflictDoNothing().returning({ userId: memberRoles.userId })
      : await fastify.db.delete(memberRoles).where(and(eq(memberRoles.roleId, roleId), eq(memberRoles.userId, userId))).returning({ userId: memberRoles.userId })
    // Only when it changed (0.10.0): giving a role someone holds, or taking one they don't, told everyone too
    if (changed.length > 0) await rolesChanged(fastify, serverId, true)
    if (changed.length > 0) {
      const [who] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1)
      await auditServer(fastify.db, {
        actorId: request.user!.id, serverId, category: 'roles', action: give ? 'role.grant' : 'role.revoke', targetUserId: userId,
        details: { role: role.name, name: who?.name },
      })
    }
    return reply.status(204).send()
  }
  fastify.put('/:roleId/members/:userId', {
    preHandler: [requireAuth, rateLimit('roleGrant'), requirePermission(Permissions.MANAGE_ROLES)],
    handler: setMembership(true),
  })
  fastify.delete('/:roleId/members/:userId', {
    preHandler: [requireAuth, rateLimit('roleGrant'), requirePermission(Permissions.MANAGE_ROLES)],
    handler: setMembership(false),
  })
}

export default roleRoutes
