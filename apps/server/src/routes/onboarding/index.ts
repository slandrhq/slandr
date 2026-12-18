import type { FastifyPluginAsync } from 'fastify'
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { AcceptRulesSchema, Permissions, PickRolesSchema, SocketEvents, UpdateOnboardingSchema, canBePicked, type LockValues, type Onboarding, type OnboardingMe, issueWords } from '@slandr/shared'
import { channels, memberRoles, roles, serverMembers, servers, user } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requireMember, requireMembership } from '../../middleware/serverAccess.js'
import { can, visibleChannelsSql, type ServerAccess } from '../../lib/access.js'
import { auditServer } from '../../lib/audit.js'
import { locksFor, refuseLocked } from '../../lib/locks.js'
import { mustAcceptRules } from '../../lib/safety.js'
import { serverRoom, userRoom } from '../../socket/handlers/presence.js'
import { rolesChanged } from '../roles/index.js'
import { rateLimit } from '../../lib/rateLimit.js'

type Params = { serverId: string }

const managesServer = (a: ServerAccess) => a.isOwner || can(a, Permissions.MANAGE_SERVER)

// ------------------------------------------------------------------
// Server onboarding (0.7.3), mounted at /api/servers/:serverId: the welcome,
// rules, roles people pick and channels to start in (4.11, 4.12), shown as
// steps on joining (3.52) and as Welcome and rules (3.54).
// ------------------------------------------------------------------
const onboardingRoutes: FastifyPluginAsync = async (fastify) => {
  async function describe(serverId: string, access: ServerAccess, userId: string): Promise<Onboarding> {
    const [s] = await fastify.db.select().from(servers).where(eq(servers.id, serverId)).limit(1)
    const pickable = await fastify.db.select({ id: roles.id, name: roles.name, color: roles.color })
      .from(roles).where(and(eq(roles.serverId, serverId), eq(roles.pickable, true))).orderBy(desc(roles.position))
    const ids = s.startChannelIds ?? []
    const visible = ids.length
      ? await fastify.db.select({ id: channels.id, name: channels.name, topic: channels.topic }).from(channels)
        .where(and(inArray(channels.id, ids), visibleChannelsSql(access, userId, serverId)))
      : []
    return {
      enabled: s.onboardingEnabled, welcome: s.welcome, rules: s.rules, rulesRequired: s.rulesRequired, rulesVersion: s.rulesVersion,
      rulesNewsAt: s.rulesNewsAt?.toISOString() ?? null, rulesChangeNote: s.rulesChangeNote, question: s.pickQuestion,
      roles: pickable,
      channels: ids.map((id) => visible.find((c) => c.id === id)).filter((c) => !!c),
      startChannelIds: managesServer(access) ? ids : [],
    }
  }

  async function me(serverId: string, access: ServerAccess, userId: string): Promise<OnboardingMe> {
    const [row] = await fastify.db
      .select({ onboardedAt: serverMembers.onboardedAt, accepted: serverMembers.rulesAcceptedVersion, seenAt: serverMembers.rulesSeenAt,
        rulesRequired: servers.rulesRequired, rules: servers.rules, rulesVersion: servers.rulesVersion })
      .from(serverMembers).innerJoin(servers, eq(servers.id, serverMembers.serverId))
      .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1)
    const picked = await fastify.db.select({ id: memberRoles.roleId }).from(memberRoles).innerJoin(roles, eq(roles.id, memberRoles.roleId))
      .where(and(eq(memberRoles.serverId, serverId), eq(memberRoles.userId, userId), eq(roles.pickable, true)))
    return {
      // An instance Admin looking in isn't a member: nothing to show them.
      onboardedAt: row ? row.onboardedAt?.toISOString() ?? null : new Date(0).toISOString(),
      rulesAcceptedVersion: row?.accepted ?? null,
      rulesSeenAt: row?.seenAt?.toISOString() ?? null,
      pickedRoleIds: picked.map((p) => p.id),
      mustAccept: !!row && mustAcceptRules(row, row.accepted, access),
    }
  }

  const tellMe = async (serverId: string, access: ServerAccess, userId: string) =>
    fastify.io.to(userRoom(userId)).emit(SocketEvents.SERVER_ONBOARDING, { serverId, me: await me(serverId, access, userId) })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/onboarding: any member.
  // ----------------------------------------------------------------
  fastify.get<{ Params: Params }>('/onboarding', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId } = request.params
      const access = request.serverAccess!
      return reply.send({ onboarding: await describe(serverId, access, request.user!.id), me: await me(serverId, access, request.user!.id) })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/servers/:serverId/onboarding (4.11, 4.12): the Principal and
  // Manage server. Turning it on skips members already here; turning on
  // "New members accept the rules" doesn't ask members already here.
  // ----------------------------------------------------------------
  fastify.put<{ Params: Params }>('/onboarding', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId } = request.params
      const access = request.serverAccess!
      if (!managesServer(access) || access.adminView) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Onboarding needs Manage server.') })
      const parsed = UpdateOnboardingSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const { letEveryoneKnow: tell, acceptAgain, changeNote, startChannelIds, question, enabled, ...rest } = parsed.data
      // Settings locked by an instance Admin (0.9.0)
      const onboardingLock = (await locksFor(fastify.db, serverId)).onboarding
      if (onboardingLock) {
        if (enabled === false) return refuseLocked(request, reply, onboardingLock, 'onboarding')
        if ((onboardingLock.value as LockValues['onboarding']).rulesRequired && rest.rulesRequired === false) return refuseLocked(request, reply, onboardingLock, 'rules')
      }
      const fields = { ...rest, ...(enabled !== undefined && { onboardingEnabled: enabled }) }
      const [before] = await fastify.db.select().from(servers).where(eq(servers.id, serverId)).limit(1)
      const rules = fields.rules ?? before.rules
      const required = fields.rulesRequired ?? before.rulesRequired
      if (acceptAgain && (!required || !rules.trim())) {
        return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Asking everyone to accept again needs rules, and "New members accept the rules" on.') })
      }
      if (startChannelIds) {
        const found = startChannelIds.length
          ? await fastify.db.select({ id: channels.id }).from(channels).where(and(eq(channels.serverId, serverId), inArray(channels.id, startChannelIds), eq(channels.type, 'text')))
          : []
        if (found.length !== new Set(startChannelIds).size) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Channels to start in must be text channels in this server.') })
      }
      const now = new Date()
      const letKnow = tell || acceptAgain
      const [updated] = await fastify.db.transaction(async (tx) => {
        // On: those already here don't get the steps. Required: those already here aren't asked.
        if (enabled && !before.onboardingEnabled) {
          await tx.update(serverMembers).set({ onboardedAt: now }).where(and(eq(serverMembers.serverId, serverId), isNull(serverMembers.onboardedAt)))
        }
        if (fields.rulesRequired && !before.rulesRequired) {
          await tx.update(serverMembers).set({ rulesAcceptedVersion: before.rulesVersion }).where(and(eq(serverMembers.serverId, serverId), isNull(serverMembers.rulesAcceptedVersion)))
        }
        const saved = await tx.update(servers).set({
          ...fields,
          ...(question !== undefined && { pickQuestion: question }),
          ...(startChannelIds && { startChannelIds: [...new Set(startChannelIds)] }),
          ...(letKnow && { rulesNewsAt: now, rulesChangeNote: changeNote || null }),
          ...(acceptAgain && { rulesVersion: sql`${servers.rulesVersion} + 1` }),
          updatedAt: now,
        }).where(eq(servers.id, serverId)).returning()
        // Whoever saved it has read and accepted it, and needs no steps.
        await tx.update(serverMembers).set({ rulesAcceptedVersion: saved[0].rulesVersion, rulesSeenAt: now, onboardedAt: sql`coalesce(${serverMembers.onboardedAt}, ${now})` })
          .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, request.user!.id)))
        return saved
      })
      const changed = Object.entries({ ...fields, ...(question !== undefined && { question }), ...(startChannelIds && { startChannelIds }) })
        .filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(k === 'question' ? before.pickQuestion : (before as Record<string, unknown>)[k]))
        .map(([k]) => k)
      if (changed.length || letKnow) {
        await auditServer(fastify.db, {
          actorId: request.user!.id, serverId, category: 'servers', action: 'server.onboarding',
          details: { changed, ...(letKnow && { letEveryoneKnow: true }), ...(acceptAgain && { acceptAgain: true }), ...(letKnow && changeNote && { changeNote }) },
        })
      }
      // Everyone here fetches it again (their own standing included).
      fastify.io.to(serverRoom(serverId)).emit(SocketEvents.SERVER_ONBOARDING, { serverId })
      return reply.send({ onboarding: await describe(serverId, access, request.user!.id), me: await me(serverId, access, request.user!.id), version: updated.rulesVersion })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/onboarding/accept  { version }
  // Accepting the rules: the version you read.
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params }>('/onboarding/accept', {
    preHandler: [requireAuth, requireMembership],
    async handler(request, reply) {
      const { serverId } = request.params
      const parsed = AcceptRulesSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const [s] = await fastify.db.select({ version: servers.rulesVersion }).from(servers).where(eq(servers.id, serverId)).limit(1)
      if (parsed.data.version !== s.version) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('The rules changed while you were reading. Have a look at the new version.') })
      const done = await fastify.db.update(serverMembers).set({ rulesAcceptedVersion: s.version, rulesSeenAt: new Date() })
        .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, request.user!.id))).returning({ userId: serverMembers.userId })
      if (!done.length) return reply.status(404).send({ error: request.t('Not found') })
      await tellMe(serverId, request.serverAccess!, request.user!.id)
      return reply.send({ me: await me(serverId, request.serverAccess!, request.user!.id) })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/onboarding/done: the steps are finished
  // (or closed); POST …/seen: Welcome and rules was read.
  // ----------------------------------------------------------------
  for (const [path, set] of [['done', () => ({ onboardedAt: new Date() })], ['seen', () => ({ rulesSeenAt: new Date() })]] as const) {
    fastify.post<{ Params: Params }>(`/onboarding/${path}`, {
      preHandler: [requireAuth, requireMembership],
      async handler(request, reply) {
        const { serverId } = request.params
        await fastify.db.update(serverMembers).set(set()).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, request.user!.id)))
        await tellMe(serverId, request.serverAccess!, request.user!.id)
        return reply.send({ me: await me(serverId, request.serverAccess!, request.user!.id) })
      },
    })
  }

  // ----------------------------------------------------------------
  // PUT /api/servers/:serverId/onboarding/roles  { roleIds }
  // The roles you pick for yourself: the pickable ones you hold become
  // exactly these. Other roles are untouched.
  // ----------------------------------------------------------------
  fastify.put<{ Params: Params }>('/onboarding/roles', {
    preHandler: [requireAuth, rateLimit('rolePick'), requireMember],
    async handler(request, reply) {
      const { serverId } = request.params
      const userId = request.user!.id
      if (request.serverAccess!.adminView) return reply.status(403).send({ error: request.t('Forbidden') })
      const parsed = PickRolesSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const pickable = await fastify.db.select({ id: roles.id, name: roles.name, permissions: roles.permissions })
        .from(roles).where(and(eq(roles.serverId, serverId), eq(roles.pickable, true)))
      const wanted = new Set(parsed.data.roleIds)
      if ([...wanted].some((id) => !pickable.some((r) => r.id === id))) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('You can only pick roles marked pickable.') })
      const held = new Set((await fastify.db.select({ id: memberRoles.roleId }).from(memberRoles)
        .where(and(eq(memberRoles.serverId, serverId), eq(memberRoles.userId, userId)))).map((r) => r.id))
      // A role that gained power after being marked is never handed out.
      const add = pickable.filter((r) => wanted.has(r.id) && !held.has(r.id) && canBePicked(r.permissions))
      const drop = pickable.filter((r) => !wanted.has(r.id) && held.has(r.id))
      if (add.length) await fastify.db.insert(memberRoles).values(add.map((r) => ({ userId, serverId, roleId: r.id }))).onConflictDoNothing()
      if (drop.length) await fastify.db.delete(memberRoles).where(and(eq(memberRoles.userId, userId), inArray(memberRoles.roleId, drop.map((r) => r.id))))
      if (add.length || drop.length) {
        // As any change of roles (0.10.0): everyone hears, who handles reports is checked (0.9.18), and the rooms and calls
        // of channels a dropped role let them into are left, since a pickable role is often what opens a channel
        await rolesChanged(fastify, serverId, true)
        const [who] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1)
        for (const r of add) await auditServer(fastify.db, { actorId: userId, serverId, category: 'roles', action: 'role.pick', targetUserId: userId, details: { role: r.name, name: who?.name } })
        for (const r of drop) await auditServer(fastify.db, { actorId: userId, serverId, category: 'roles', action: 'role.drop', targetUserId: userId, details: { role: r.name, name: who?.name } })
      }
      return reply.send({ me: await me(serverId, request.serverAccess!, userId) })
    },
  })
}

export default onboardingRoutes

