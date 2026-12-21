import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import {
  AdminDeactivateSchema, CreateDemoAccountSchema, CreateInstanceRoleSchema, INSTANCE_ADMIN_PERMISSIONS, InstancePermissions, LOCK_KEYS, MarkDemoServerSchema, ONE_SERVER_LOCKS, ReorderInstanceRolesSchema, ServerCallLimitsSchema, SetLockSchema, SocketEvents, UpdateAccountSchema,
  UndoTakeHostSchema, UpdateDemoAccountSchema, UpdateInstanceRoleSchema, hasInstanceAccess, hasInstancePermission, runsTheInstance, serverLimit, type InstanceAccess, type InstancePermission, type LockKey,
  KeepBanSchema, issueWords, seesAdultAnswer, seesPrivateDetails, unknownInstanceBits,
  tk,
} from '@slandr/shared'
import { adminViews, auditLog, banMatches, botTokens, channels, hostGrants, instanceBans, instanceRoles, keptBans, serverMembers, servers, user } from '../../db/index.js'
import { confirmedRecently, requireInstanceAdmin, requireInstancePermission } from '../../middleware/requireAuth.js'
import {
  builtinRoleId, canChangeInstanceBits, canEditRole, canGrantRole, canManageAccount, getInstanceAccess, hasPassword, passwordHeld, passwordNeeded,
} from '../../lib/instanceAccess.js'
import { audit, auditServer } from '../../lib/audit.js'
import { deleteServer } from '../../lib/servers.js'
import { getInstanceSettings } from '../../lib/instance.js'
import { deactivate, reactivateRows, reactivated } from '../../lib/deactivation.js'
import { flagsBeforeGoing, tellAccountCreated, tellAccountGone } from '../../lib/tell.js'
import { banFromInstance, endKeptBan, flaggedList, keptBansOf, liftInstanceBan } from '../../lib/evasion.js'
import { instanceReviewList, keepInstanceBan, keepKeptBan } from '../../lib/banReview.js'
import { reportsChanged } from '../../lib/reports.js'
import { deleteImage } from '../../lib/media.js'
import { filesOfAccount, removeAccountFiles } from '../../lib/accountFiles.js'
import { releaseMessages } from '../../lib/accountDeletion.js'
import { announceProfile } from '../../lib/profile.js'
import { createResetLink } from '../../lib/resetLinks.js'
import { composeEmail, sendEmail } from '../../lib/mailer.js'
import { serverRoom, syncServerRoom, userRoom } from '../../socket/handlers/presence.js'
import { adminViewNeeds } from '../../lib/access.js'
import { endAdminView, endStaleAdminViews } from '../../lib/adminViews.js'
import { avatarOf } from '../../lib/avatar.js'
import { syncAdminsRoom } from '../../socket/index.js'
import { turnOffTwoFactor } from '../../lib/twoFactor.js'
import { isBot, makeToken } from '../../lib/bots.js'
import { instanceBadgeRows } from '../../lib/badges.js'
import { countedMembersSql, notDemo, createDemoAccount, endDemo, isDemo, isNoEmail, makeDemo, revokeDemoTokens } from '../../lib/demo.js'
import { beforeDeleting } from '../../lib/deletions.js'
import { authEvents } from '../../lib/authEvents.js'
import { announceCapacity, biggestCallNow, callLimitsOf, instanceUsage, serverUsage } from '../../lib/voice.js'
import { callPeopleSize, channelPeopleCeiling, mostTalkingByServer, talkingCeiling, talkingSizeInfo } from '../../lib/talk.js'
import { clearLock, instanceLocks, lockContext, ownLocks, setLock } from '../../lib/locks.js'
import { onlyInstanceHandler } from '../../lib/reports.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { closeOpenRequests, hostLines, hostingChanged, hostingOf, hostsBelow, recordGrant } from '../../lib/hosting.js'
import { languageOf, tFor } from '../../lib/i18n.js'
import { memberServerView } from '../../lib/serverView.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type UserParams = { userId: string }

// A role's permission that is no permission (0.10.0 F9, S67)
const UNKNOWN_PERMISSION = tk('That permission doesn’t exist here.')
// A demo account (0.9.19) holds no rank and can't run anything
const DEMO_NO_RANK = tk('A demo account holds no rank. Turn it back into an ordinary account first.')

// How long a look into a server lasts without exiting (6.3).
const ADMIN_VIEW_HOURS = 2
type RoleParams = { roleId: string }

// ------------------------------------------------------------------
// Instance admin: roles (the ranks accounts hold) and users (6.1).
// The rank rule: you manage only accounts whose role is below yours and
// hand out only roles below yours; Add admins also lets you give your own
// role, Remove admins take it away. Nobody manages the Creator or
// themselves here. Every change is audited.
// ------------------------------------------------------------------
// Why the instance's ban can't be ended by whoever asks (0.10.0 F9)
const BAN_ABOVE_YOU = tk('Only for bans made by someone whose role is below yours.')

const instanceAdminRoutes: FastifyPluginAsync = async (fastify) => {
  // Their open tabs refetch what they may do, and join or leave the Admins'
  // room (reset-request badges). A look into a server whose permission they
  // no longer hold ends here too, before the tabs are told: what they
  // refetch no longer lists it.
  const accessChanged = (userId?: string) => {
    endStaleAdminViews(fastify, userId)
      .catch((err) => fastify.log.error({ err }, 'ending admin views failed'))
      .then(() => (userId ? fastify.io.to(userRoom(userId)) : fastify.io).emit(SocketEvents.INSTANCE_ACCESS_CHANGED, {}))
    syncAdminsRoom(fastify, userId).catch((err) => fastify.log.error({ err }, 'moving sockets between admin rooms failed'))
  }

  const actorOf = (request: FastifyRequest) => request.user!.instance

  /** The account being managed, if the rank rule allows it; otherwise the reply is sent and this is null. */
  async function manageable(request: FastifyRequest<{ Params: UserParams }>, reply: FastifyReply, permission: InstancePermission, opts?: { removingOwnLevel?: boolean }) {
    const { userId } = request.params
    if (!hasInstanceAccess(actorOf(request), permission)) {
      reply.status(403).send({ error: request.t('Forbidden') })
      return null
    }
    if (userId === request.user!.id) {
      reply.status(400).send({ error: request.t('Bad request'), message: request.t('Not for your own account.') })
      return null
    }
    const target = await getInstanceAccess(fastify.db, userId)
    if (!target) {
      reply.status(404).send({ error: request.t('Not found') })
      return null
    }
    if (!canManageAccount(actorOf(request), target, opts)) {
      reply.status(403).send({
        error: request.t('Forbidden'),
        message: target.isCreator ? request.t('Nobody can change the Creator here.') : request.t('You can only manage people whose role is below yours.'),
      })
      return null
    }
    const [row] = await fastify.db.select().from(user).where(eq(user.id, userId)).limit(1)
    return { target, account: row }
  }

  /**
   * Who may end the instance's ban (0.10.0 F9, F9-D5; decided 2026-11-05: lifting it, Restore, Not them, and a
   * deleted account's kept ban): the rank rule on the ban's maker, as a server's ban asks. The Creator, its maker, or anyone
   * when the maker's account is gone; else a role above the maker's (a Creator-made ban only the Creator ends). Null when
   * they may, else the reason. `makers` keeps each maker's lookup for a list.
   */
  async function banRefusal(db: Parameters<typeof getInstanceAccess>[0], request: FastifyRequest, bannedById: string | null, makers?: Map<string, Promise<InstanceAccess | null>>) {
    const actor = actorOf(request)
    if (actor.isCreator || !bannedById || bannedById === request.user!.id) return null
    // The lookup itself is kept, before any await, so a list's rows (run at once) share one per maker (F9b read, SHOULD 1)
    let pending = makers?.get(bannedById)
    if (!pending) {
      pending = getInstanceAccess(db, bannedById)
      makers?.set(bannedById, pending)
    }
    const maker = await pending
    return !maker || canManageAccount(actor, maker) ? null : BAN_ABOVE_YOU
  }
  const refuseBan = (request: FastifyRequest, reply: FastifyReply, why: string) =>
    reply.status(403).send({ error: request.t('Forbidden'), code: 'BAN_ABOVE_YOU', message: request.t(why) })

  /**
   * The instance's ban of an account, ended if whoever asks may (banRefusal), in one transaction with the ban's row held
   * (so it can't be made again by someone else between the check and the lift): what it kept and its flags go with it.
   * `refused` the reason when they may not; `lifted` false when there was no ban. `also` runs in the same transaction,
   * after the lift, unless refused (Restore's reactivation, 0.10.0 F9b: a failure there leaves the ban); its result is `done`.
   */
  const liftChecked = <T = undefined>(request: FastifyRequest, userId: string, also?: (tx: Parameters<Parameters<typeof fastify.db.transaction>[0]>[0]) => Promise<T>) =>
    fastify.db.transaction(async (tx): Promise<{ lifted: boolean; refused?: string; done?: T }> => {
      const [ban] = await tx.select({ bannedById: instanceBans.bannedById }).from(instanceBans).where(eq(instanceBans.userId, userId)).for('update')
      if (ban) {
        const why = await banRefusal(tx, request, ban.bannedById)
        if (why) return { lifted: false, refused: why }
      }
      const lifted = ban ? await liftInstanceBan(tx, userId) : false
      return { lifted, done: also ? await also(tx) : undefined }
    })

  // ================================================================
  // Roles
  // ================================================================

  // ----------------------------------------------------------------
  // GET /api/instance/roles
  // Every instance role, highest first, with how many hold it.
  // ----------------------------------------------------------------
  fastify.get('/roles', {
    preHandler: [requireInstanceAdmin],
    async handler(_request, reply) {
      const rows = await fastify.db.select().from(instanceRoles).orderBy(desc(instanceRoles.position))
      const holders = await fastify.db
        .select({ roleId: user.instanceRoleId, n: count() })
        .from(user)
        // Demo accounts (0.9.19) hold no rank, and are left out of the instance's counts
        .where(and(eq(user.role, 'member'), notDemo(user)))
        .groupBy(user.instanceRoleId)
      const counts = new Map(holders.map((h) => [h.roleId, h.n]))
      const userRoleId = rows.find((r) => r.builtin === 'user')?.id
      return reply.send({
        roles: rows.map((r) => ({
          id: r.id, name: r.name, permissions: r.permissions, position: r.position, builtin: r.builtin,
          // Accounts without a role count as Users.
          memberCount: (counts.get(r.id) ?? 0) + (r.id === userRoleId ? counts.get(null) ?? 0 : 0),
        })),
      })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/roles  { name, permissions }
  // A new role, placed just below your own. Only permissions you hold.
  // ----------------------------------------------------------------
  fastify.post('/roles', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ROLES)],
    async handler(request, reply) {
      const parsed = CreateInstanceRoleSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const actor = actorOf(request)
      const { name, permissions } = parsed.data
      // No bit that is no permission (0.10.0 F9, S67): the Creator could store bit 23 and Candr's 24–30
      if (unknownInstanceBits(0, permissions)) return reply.status(400).send({ error: request.t('Bad request'), code: 'UNKNOWN_PERMISSION', message: request.t(UNKNOWN_PERMISSION) })
      if (!canChangeInstanceBits(actor, 0, permissions)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t("You can only give a role permissions you have yourself.") })
      }
      // A role that runs the instance (0.9.18, part five): Confirm it's you first, as for giving one an admin permission
      if (runsTheInstance(permissions)) {
        await confirmedRecently(request, reply)
        if (reply.sent) return reply
      }
      const role = await fastify.db.transaction(async (tx) => {
        // Just below yours: everything from there up moves up one. The
        // Creator's new roles go on top.
        const [top] = await tx.select({ position: instanceRoles.position }).from(instanceRoles).orderBy(desc(instanceRoles.position)).limit(1)
        const at = actor.isCreator ? (top?.position ?? 0) + 1 : actor.rank!
        if (!actor.isCreator) {
          const above = await tx.select({ id: instanceRoles.id, position: instanceRoles.position }).from(instanceRoles).where(gte(instanceRoles.position, at))
          for (const r of above) await tx.update(instanceRoles).set({ position: r.position + 1 }).where(eq(instanceRoles.id, r.id))
        }
        const [created] = await tx.insert(instanceRoles).values({ name, permissions, position: at }).returning()
        await audit(tx, { actorId: request.user!.id, category: 'roles', action: 'instance-role.create', details: { role: name, permissions } })
        return created
      })
      accessChanged()
      return reply.status(201).send({ role: { ...role, memberCount: 0 } })
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/instance/roles/:roleId  { name?, permissions? }
  // Only roles below yours, and only permissions you hold.
  // ----------------------------------------------------------------
  fastify.patch<{ Params: RoleParams }>('/roles/:roleId', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ROLES)],
    async handler(request, reply) {
      const parsed = UpdateInstanceRoleSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const actor = actorOf(request)
      const [role] = await fastify.db.select().from(instanceRoles).where(eq(instanceRoles.id, request.params.roleId)).limit(1)
      if (!role) return reply.status(404).send({ error: request.t('Not found') })
      if (!canEditRole(actor, role.position)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can only edit roles below yours.') })
      }
      const { name, permissions } = parsed.data
      // (one already on the role, which only the Creator could have stored, may stay: the page sends the whole value back)
      if (permissions !== undefined && unknownInstanceBits(role.permissions, permissions)) {
        return reply.status(400).send({ error: request.t('Bad request'), code: 'UNKNOWN_PERMISSION', message: request.t(UNKNOWN_PERMISSION) })
      }
      if (permissions !== undefined && !canChangeInstanceBits(actor, role.permissions, permissions)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can only switch permissions you have yourself.') })
      }
      // An admin permission it didn't have (0.9.18, part five): a borrowed session could hand one to a role below its own
      // and that role to an account it controls, a way in that outlasts the session. Confirm it's you first.
      if (permissions !== undefined && (permissions & ~role.permissions & INSTANCE_ADMIN_PERMISSIONS) !== 0) {
        await confirmedRecently(request, reply)
        if (reply.sent) return reply
      }
      const [updated] = await fastify.db
        .update(instanceRoles)
        .set({ ...(name !== undefined && { name }), ...(permissions !== undefined && { permissions }) })
        .where(eq(instanceRoles.id, role.id))
        .returning()
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'roles', action: 'instance-role.update',
        details: { role: updated.name, ...(name !== undefined && name !== role.name && { renamedFrom: role.name }), ...(permissions !== undefined && { before: role.permissions, after: permissions }) },
      })
      accessChanged()
      return reply.send({ role: updated })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/instance/roles/order  { roleIds }
  // Reorder the roles below yours (highest first). The User role stays at
  // the bottom.
  // ----------------------------------------------------------------
  fastify.put('/roles/order', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ROLES)],
    async handler(request, reply) {
      const parsed = ReorderInstanceRolesSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const actor = actorOf(request)
      const below = await fastify.db
        .select()
        .from(instanceRoles)
        .where(actor.isCreator ? undefined : lt(instanceRoles.position, actor.rank!))
        .orderBy(desc(instanceRoles.position))
      const movable = below.filter((r) => r.builtin !== 'user')
      const ids = parsed.data.roleIds
      if (ids.length !== movable.length || new Set(ids).size !== ids.length || !ids.every((id) => movable.some((r) => r.id === id))) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t('List every role below yours (except User) exactly once.') })
      }
      // The same positions, handed out in the new order.
      const positions = movable.map((r) => r.position)
      await fastify.db.transaction(async (tx) => {
        for (const [i, id] of ids.entries()) await tx.update(instanceRoles).set({ position: positions[i] }).where(eq(instanceRoles.id, id))
        await audit(tx, { actorId: request.user!.id, category: 'roles', action: 'instance-role.reorder', details: { order: ids.map((id) => movable.find((r) => r.id === id)!.name) } })
      })
      accessChanged()
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/roles/:roleId
  // Only below yours; the seeded roles stay. Its holders become Users.
  // ----------------------------------------------------------------
  fastify.delete<{ Params: RoleParams }>('/roles/:roleId', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ROLES)],
    async handler(request, reply) {
      const [role] = await fastify.db.select().from(instanceRoles).where(eq(instanceRoles.id, request.params.roleId)).limit(1)
      if (!role) return reply.status(404).send({ error: request.t('Not found') })
      if (role.builtin) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('{{name}} is built in and can\'t be deleted.', { name: role.name }) })
      if (!canEditRole(actorOf(request), role.position)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can only delete roles below yours.') })
      }
      const userRoleId = await builtinRoleId(fastify.db, 'user')
      const holders = await fastify.db.select({ id: user.id }).from(user).where(eq(user.instanceRoleId, role.id))
      await fastify.db.transaction(async (tx) => {
        await tx.update(user).set({ instanceRoleId: userRoleId }).where(eq(user.instanceRoleId, role.id))
        await tx.delete(instanceRoles).where(eq(instanceRoles.id, role.id))
        await audit(tx, { actorId: request.user!.id, category: 'roles', action: 'instance-role.delete', details: { role: role.name, holders: holders.length } })
      })
      for (const h of holders) accessChanged(h.id)
      return reply.status(204).send()
    },
  })

  // ================================================================
  // Audit log (6.6)
  // ================================================================

  // ----------------------------------------------------------------
  // GET /api/instance/audit?category=&q=&before=&limit=
  // Newest first, 50 at a time (`before`: the last entry's createdAt).
  // `q` matches who did it, whom it was done to, and the server.
  // ----------------------------------------------------------------
  const actor = alias(user, 'actor')
  const target = alias(user, 'target')
  fastify.get<{ Querystring: { category?: string; q?: string; before?: string; limit?: string } }>('/audit', {
    preHandler: [requireInstancePermission(InstancePermissions.VIEW_AUDIT_LOG)],
    async handler(request, reply) {
      const { category, q, before } = request.query
      const limit = Math.min(Math.max(Number(request.query.limit) || 50, 1), 100)
      const conditions = []
      if (category && ['roles', 'moderation', 'servers', 'access', 'badges', 'hosting'].includes(category)) conditions.push(eq(auditLog.category, category))
      if (before && !Number.isNaN(Date.parse(before))) conditions.push(lt(auditLog.createdAt, new Date(before)))
      // A report about the reader being closed or passed on (0.9.18) would tell them they were reported: left out, unless
      // they're the only one who handles reports (the Creator, with nobody else)
      if (!(await onlyInstanceHandler(fastify, request.user!.id))) {
        conditions.push(sql`not (${auditLog.action} in ('report.resolve', 'report.pass-up') and ${auditLog.targetUserId} is not distinct from ${request.user!.id})`)
      }
      const term = q?.trim()
      if (term) {
        const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
        conditions.push(or(
          ilike(actor.name, like), ilike(target.name, like), ilike(servers.name, like),
          sql`${auditLog.details}->>'server' ilike ${like}`, sql`${auditLog.details}->>'name' ilike ${like}`,
          // A badge by its name as it was (0.9.19)
          sql`${auditLog.details}->>'badge' ilike ${like}`,
        ))
      }
      const rows = await fastify.db
        .select({
          id: auditLog.id, createdAt: auditLog.createdAt, category: auditLog.category, action: auditLog.action, details: auditLog.details,
          actorId: actor.id, actorName: actor.name, actorImage: avatarOf(actor),
          targetId: target.id, targetName: target.name,
          serverId: servers.id, serverName: servers.name,
        })
        .from(auditLog)
        .leftJoin(actor, eq(auditLog.actorId, actor.id))
        .leftJoin(target, eq(auditLog.targetUserId, target.id))
        .leftJoin(servers, eq(auditLog.serverId, servers.id))
        .where(conditions.length ? and(...conditions) : undefined)
        .orderBy(desc(auditLog.createdAt))
        .limit(limit)
      return reply.send({
        entries: rows.map((r) => ({
          id: r.id, createdAt: r.createdAt, category: r.category, action: r.action, details: r.details,
          actor: r.actorId ? { id: r.actorId, name: r.actorName, image: r.actorImage } : null,
          // The name they had, once their account is gone.
          actorName: r.actorName ?? (r.details as { actorName?: string }).actorName ?? null,
          target: r.targetId ? { id: r.targetId, name: r.targetName } : null,
          // Deleted servers keep the name they had in details.
          server: r.serverId ? { id: r.serverId, name: r.serverName } : (r.details as { server?: string }).server ? { id: null, name: (r.details as { server: string }).server } : null,
        })),
        more: rows.length === limit,
      })
    },
  })

  // ================================================================
  // Servers (6.2) and looking into them (6.3)
  // ================================================================

  // ----------------------------------------------------------------
  // GET /api/instance/servers
  // Every server: owner, member count, created; and whether you're in it
  // or looking into it.
  // ----------------------------------------------------------------
  fastify.get('/servers', {
    preHandler: [requireInstancePermission(InstancePermissions.VIEW_SERVERS)],
    async handler(request, reply) {
      const owner = alias(user, 'owner')
      const rows = await fastify.db
        .select({
          id: servers.id, name: servers.name, iconUrl: servers.iconUrl, iconColor: servers.iconColor, iconLabel: servers.iconLabel, iconStyle: servers.iconStyle, createdAt: servers.createdAt, public: servers.public,
          ownerId: owner.id, ownerName: owner.name, ownerImage: avatarOf(owner),
          // Demo accounts (0.9.19) left out, as in every count
          memberCount: countedMembersSql(servers.id),
          member: sql<boolean>`exists (select 1 from ${serverMembers} where ${serverMembers.serverId} = ${servers.id} and ${serverMembers.userId} = ${request.user!.id})`,
          viewing: sql<string | null>`(select ${adminViews.mode} from ${adminViews} where ${adminViews.serverId} = ${servers.id} and ${adminViews.userId} = ${request.user!.id} and ${adminViews.expiresAt} > now())`,
          // A demo server (0.9.19): when it was marked, its help channel, and how many demo accounts it holds
          demoAt: servers.demoAt, demoHelpChannelId: servers.demoHelpChannelId,
          demoAccounts: sql<number>`(select count(*)::int from server_members dm join "user" du on du.id = dm.user_id where dm.server_id = "servers"."id" and du.demo_at is not null)`,
          // Posting paused by an instance Admin (0.9.21): the list tags it, so a pause meant to end isn't forgotten
          postingPaused: sql<boolean>`exists (select 1 from setting_locks pl where pl.server_id = "servers"."id" and pl.key = 'posting')`,
          // Call capacity (0.9.0): this server's own limits (null: the instance's default)
          callPeople: servers.callPeopleLimit, callCameras: servers.callCamerasLimit, callScreens: servers.callScreensLimit,
          cameraQuality: servers.cameraQualityLimit, screenQuality: servers.screenQualityLimit, voiceQuality: servers.voiceQualityLimit,
        })
        .from(servers)
        .innerJoin(owner, eq(servers.ownerId, owner.id))
        .orderBy(asc(servers.createdAt))
      return reply.send({
        servers: rows.map(({ ownerId, ownerName, ownerImage, callPeople, callCameras, callScreens, cameraQuality, screenQuality, voiceQuality, ...s }) => ({
          ...s, owner: { id: ownerId, name: ownerName, image: ownerImage },
          callLimits: { people: callPeople, cameras: callCameras, screens: callScreens, cameraQuality, screenQuality, voiceQuality },
        })),
      })
    },
  })

  // ----------------------------------------------------------------
  // Demo servers (0.9.19): a server that shows what Slandr does with written conversations (the showcase's tour), marked
  // here by whoever holds Public servers and by nobody in the server itself (no server settings route takes the field).
  // GET    /api/instance/servers/:serverId/demo  → { demoAt, helpChannelId, demoAccounts, channels } for Mark…'s dialog
  // POST   /api/instance/servers/:serverId/demo  { helpChannelId? } — mark it (again, to change the help channel)
  // DELETE /api/instance/servers/:serverId/demo  — turn it off; its demo accounts stay as they are
  // Audited (server.demo, server.demo-off); its members' open tabs get the row (server:updated).
  // ----------------------------------------------------------------
  const demoGuard = [requireInstancePermission(InstancePermissions.PUBLIC_SERVERS)]
  const demoState = async (serverId: string) => {
    const [s] = await fastify.db.select({ name: servers.name, demoAt: servers.demoAt, helpChannelId: servers.demoHelpChannelId }).from(servers).where(eq(servers.id, serverId)).limit(1)
    if (!s) return null
    const [held] = await fastify.db.select({ n: count() }).from(serverMembers).innerJoin(user, eq(user.id, serverMembers.userId)).where(and(eq(serverMembers.serverId, serverId), sql`${user.demoAt} is not null`))
    // The channels a help channel may be: where people write (text channels and forums) and everyone can read, in the
    // list's order. A private one isn't offered (nor named to whoever marks it); one that turns private later leaves the
    // demo accounts' cards with their generic words, as for anyone who can't see it
    const list = await fastify.db.select({ id: channels.id, name: channels.name, type: channels.type }).from(channels)
      .where(and(eq(channels.serverId, serverId), or(eq(channels.type, 'text'), eq(channels.type, 'forum')), eq(channels.isPrivate, false))).orderBy(asc(channels.position), asc(channels.createdAt))
    return { name: s.name, demoAt: s.demoAt?.toISOString() ?? null, helpChannelId: s.helpChannelId, demoAccounts: held?.n ?? 0, channels: list }
  }
  const demoChanged = (serverId: string, updated: typeof servers.$inferSelect) => {
    fastify.io.to(serverRoom(serverId)).emit(SocketEvents.SERVER_UPDATED, { server: memberServerView(updated) })
  }
  fastify.get<{ Params: { serverId: string } }>('/servers/:serverId/demo', {
    preHandler: demoGuard,
    async handler(request, reply) {
      const state = UUID_RE.test(request.params.serverId) ? await demoState(request.params.serverId) : null
      if (!state) return reply.status(404).send({ error: request.t('Not found') })
      const { name: _, ...rest } = state
      return reply.send(rest)
    },
  })
  fastify.post<{ Params: { serverId: string } }>('/servers/:serverId/demo', {
    preHandler: demoGuard,
    async handler(request, reply) {
      const { serverId } = request.params
      const parsed = MarkDemoServerSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('The help channel is a channel’s id, or none.') })
      const state = UUID_RE.test(serverId) ? await demoState(serverId) : null
      if (!state) return reply.status(404).send({ error: request.t('Not found') })
      const helpChannelId = parsed.data.helpChannelId ?? null
      const help = helpChannelId ? state.channels.find((c) => c.id === helpChannelId) : null
      if (helpChannelId && !help) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('The help channel is one of its text channels or forums that everyone can see.') })
      const [updated] = await fastify.db.update(servers)
        .set({ demoAt: state.demoAt ? new Date(state.demoAt) : new Date(), demoHelpChannelId: helpChannelId, updatedAt: new Date() })
        .where(eq(servers.id, serverId)).returning()
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.demo', details: { helpChannel: help ? help.name : null, again: !!state.demoAt, demoAccounts: state.demoAccounts } })
      demoChanged(serverId, updated)
      const { name: _, ...rest } = (await demoState(serverId))!
      return reply.send(rest)
    },
  })
  fastify.delete<{ Params: { serverId: string } }>('/servers/:serverId/demo', {
    preHandler: demoGuard,
    async handler(request, reply) {
      const { serverId } = request.params
      const state = UUID_RE.test(serverId) ? await demoState(serverId) : null
      if (!state) return reply.status(404).send({ error: request.t('Not found') })
      if (state.demoAt) {
        const [updated] = await fastify.db.update(servers).set({ demoAt: null, demoHelpChannelId: null, updatedAt: new Date() }).where(eq(servers.id, serverId)).returning()
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.demo-off', details: { demoAccounts: state.demoAccounts } })
        demoChanged(serverId, updated)
      }
      const { name: _, ...rest } = (await demoState(serverId))!
      return reply.send(rest)
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/instance/servers/:serverId/call-limits  { people?, cameras?, screens?, cameraQuality?, screenQuality?, voiceQuality? }
  // Call capacity (0.9.0): this server's own limits on people in calls at
  // once, cameras on at once and screen shares at once, and its own video
  // and voice quality; null takes the instance's default. Its members are told
  // what's left; audited. A quality change reaches calls at their next join.
  // ----------------------------------------------------------------
  fastify.put<{ Params: { serverId: string } }>('/servers/:serverId/call-limits', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      const parsed = ServerCallLimitsSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const { serverId } = request.params
      const changes: Partial<{ callPeopleLimit: number | null; callCamerasLimit: number | null; callScreensLimit: number | null; cameraQualityLimit: string | null; screenQualityLimit: string | null; voiceQualityLimit: string | null }> = {}
      if (parsed.data.people !== undefined) changes.callPeopleLimit = parsed.data.people
      if (parsed.data.cameras !== undefined) changes.callCamerasLimit = parsed.data.cameras
      if (parsed.data.screens !== undefined) changes.callScreensLimit = parsed.data.screens
      if (parsed.data.cameraQuality !== undefined) changes.cameraQualityLimit = parsed.data.cameraQuality
      if (parsed.data.screenQuality !== undefined) changes.screenQualityLimit = parsed.data.screenQuality
      if (parsed.data.voiceQuality !== undefined) changes.voiceQualityLimit = parsed.data.voiceQuality
      const [updated] = await fastify.db
        .update(servers)
        .set({ ...changes, updatedAt: new Date() })
        .where(eq(servers.id, serverId))
        .returning({
          name: servers.name, people: servers.callPeopleLimit, cameras: servers.callCamerasLimit, screens: servers.callScreensLimit,
          cameraQuality: servers.cameraQualityLimit, screenQuality: servers.screenQualityLimit, voiceQuality: servers.voiceQualityLimit,
        })
      if (!updated) return reply.status(404).send({ error: request.t('Not found') })
      const { name, ...callLimits } = updated
      await audit(fastify.db, { actorId: request.user!.id, category: 'servers', action: 'instance.server-call-limits', details: { server: name, ...callLimits } })
      await announceCapacity(fastify, serverId)
      return reply.send({ callLimits })
    },
  })

  // ----------------------------------------------------------------
  // Settings locked by an instance Admin (0.9.0).
  // GET /api/instance/locks?serverId=  — the instance's defaults, and the
  //   server's own (when asked for one)
  // PUT /api/instance/locks { serverId?, key, value, reason? } — set one
  //   (serverId null: for every server)
  // DELETE /api/instance/locks/:key?serverId= — remove one
  // ----------------------------------------------------------------
  fastify.get<{ Querystring: { serverId?: string } }>('/locks', {
    preHandler: [requireInstancePermission(InstancePermissions.LOCK_SETTINGS)],
    async handler(request, reply) {
      const serverId = request.query.serverId
      if (serverId && !UUID_RE.test(serverId)) return reply.status(404).send({ error: request.t('Not found') })
      return reply.send({ instance: await instanceLocks(fastify.db), server: serverId ? await ownLocks(fastify.db, serverId) : null, context: serverId ? await lockContext(fastify.db, serverId) : null })
    },
  })

  fastify.put('/locks', {
    preHandler: [requireInstancePermission(InstancePermissions.LOCK_SETTINGS)],
    async handler(request, reply) {
      const parsed = SetLockSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const serverId = parsed.data.serverId ?? null
      if (serverId) {
        const [server] = await fastify.db.select({ id: servers.id }).from(servers).where(eq(servers.id, serverId)).limit(1)
        if (!server) return reply.status(404).send({ error: request.t('Not found') })
      }
      // Pausing posting (0.9.21) is for one server at a time, never every server's default; and every member reads why
      if (!serverId && ONE_SERVER_LOCKS.includes(parsed.data.key)) return reply.status(400).send({ error: request.t('Bad request'), code: 'ONE_SERVER', message: request.t('Posting is paused one server at a time, from its own Lock settings.') })
      if (parsed.data.key === 'posting' && !parsed.data.reason) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Say why: everyone in the server reads it.') })
      const result = await setLock(fastify, { id: request.user!.id, name: request.user!.name }, serverId, parsed.data.key, parsed.data.value, parsed.data.reason ?? null)
      if ('error' in result) return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error })
      return reply.send({ instance: await instanceLocks(fastify.db), server: serverId ? await ownLocks(fastify.db, serverId) : null, context: serverId ? await lockContext(fastify.db, serverId) : null })
    },
  })

  fastify.delete<{ Params: { key: string }; Querystring: { serverId?: string } }>('/locks/:key', {
    preHandler: [requireInstancePermission(InstancePermissions.LOCK_SETTINGS)],
    async handler(request, reply) {
      const key = request.params.key as LockKey
      if (!LOCK_KEYS.includes(key)) return reply.status(404).send({ error: request.t('Not found') })
      // A server's id that can't be one is no server, never every server's lock (1.0.1)
      if (request.query.serverId !== undefined && !UUID_RE.test(request.query.serverId)) return reply.status(404).send({ error: request.t('Not found') })
      const serverId = request.query.serverId || null
      if (!(await clearLock(fastify, { id: request.user!.id, name: request.user!.name }, serverId, key))) return reply.status(404).send({ error: request.t('Not found') })
      return reply.send({ instance: await instanceLocks(fastify.db), server: serverId ? await ownLocks(fastify.db, serverId) : null, context: serverId ? await lockContext(fastify.db, serverId) : null })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/instance/voice — what calls use right now (0.9.0): the whole
  // instance against its limits, and each server with anyone in a call (or
  // limits of its own) against its own.
  // ----------------------------------------------------------------
  fastify.get('/voice', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(_request, reply) {
      const settings = await getInstanceSettings(fastify.db)
      const all = await instanceUsage(fastify)
      const rows = await fastify.db
        .select({ id: servers.id, name: servers.name, people: servers.callPeopleLimit, cameras: servers.callCamerasLimit, screens: servers.callScreensLimit })
        .from(servers).orderBy(asc(servers.name))
      const list = []
      // People talking at once (0.9.18, part seven): the most in any one channel of each server, against the number that holds there
      const talking = await mostTalkingByServer(fastify)
      for (const row of rows) {
        const used = await serverUsage(fastify, row.id)
        const own = row.people !== null || row.cameras !== null || row.screens !== null
        if (!own && !used.people && !used.cameras && !used.screens) continue
        const limits = (await callLimitsOf(fastify.db, row.id)).server
        const most = talking.get(row.id)
        list.push({
          id: row.id, name: row.name, own,
          people: { used: used.people, limit: limits.people }, cameras: { used: used.cameras, limit: limits.cameras }, screens: { used: used.screens, limit: limits.screens },
          talking: most ? { used: most.used, limit: most.limit, channelName: most.channelName } : null,
        })
      }
      const most = [...talking.values()].sort((a, b) => b.used - a.used)[0]
      list.sort((a, b) => b.people.used - a.people.used || a.name.localeCompare(b.name))
      return reply.send({
        instance: {
          people: { used: all.people, limit: settings.callPeople }, cameras: { used: all.cameras, limit: settings.callCameras }, screens: { used: all.screens, limit: settings.callScreens },
          talking: most ? { used: most.used, limit: most.limit, channelName: most.channelName } : null,
        },
        servers: list,
        // What the load test carried on a machine this size, and the proposal from it; the ceiling now (the Admin's, or that proposal)
        talkingSize: await talkingSizeInfo(fastify.db),
        callTalking: await talkingCeiling(fastify.db),
        // People in one call (0.9.18, slice 7b): the ceiling now, what it's worked out from, and the biggest call now
        channelPeopleSize: await callPeopleSize(fastify.db),
        callChannelPeople: await channelPeopleCeiling(fastify.db),
        // Whether each is an Admin's own number, or the machine's proposal (null: "Use this machine's proposal" goes back to it)
        own: { callTalking: settings.callTalking !== null, callChannelPeople: settings.callChannelPeople !== null },
        biggestCall: await biggestCallNow(fastify),
      })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/servers/:serverId/view  { mode: 'view' | 'moderate' }
  // Look into a server you aren't in: read-only, or as a moderator (what
  // you post is marked). Lasts until you exit, or two hours. Audited.
  // ----------------------------------------------------------------
  fastify.post<{ Params: { serverId: string }; Body: { mode?: string } }>('/servers/:serverId/view', {
    preHandler: [requireInstanceAdmin],
    async handler(request, reply) {
      const mode = request.body?.mode === 'moderate' ? 'moderate' : 'view'
      if (!hasInstanceAccess(actorOf(request), adminViewNeeds(mode))) return reply.status(403).send({ error: request.t('Forbidden') })
      const { serverId } = request.params
      const [server] = await fastify.db.select().from(servers).where(eq(servers.id, serverId)).limit(1)
      if (!server) return reply.status(404).send({ error: request.t('Not found') })
      const [membership] = await fastify.db
        .select({ userId: serverMembers.userId })
        .from(serverMembers)
        .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, request.user!.id)))
        .limit(1)
      if (membership) return reply.status(409).send({ error: request.t('Conflict'), message: request.t("You're a member of this server; open it as usual.") })
      const expiresAt = new Date(Date.now() + ADMIN_VIEW_HOURS * 3_600_000)
      await fastify.db
        .insert(adminViews)
        .values({ userId: request.user!.id, serverId, mode, expiresAt })
        .onConflictDoUpdate({ target: [adminViews.userId, adminViews.serverId], set: { mode, startedAt: new Date(), expiresAt } })
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.admin-view', details: { mode } })
      // Live like a member's (0.7.0): the members panel, presence, new posts.
      syncServerRoom(fastify.io, request.user!.id, serverId, true)
      return reply.send({ server: { ...server, adminView: mode } })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/servers/:serverId/view
  // Exit the admin view: your open tabs stop getting its channels.
  // ----------------------------------------------------------------
  fastify.delete<{ Params: { serverId: string } }>('/servers/:serverId/view', {
    preHandler: [requireInstanceAdmin],
    async handler(request, reply) {
      await endAdminView(fastify, request.user!.id, request.params.serverId)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/servers/:serverId
  // Delete any server (Delete servers). Audited as done by an Admin.
  // ----------------------------------------------------------------
  fastify.delete<{ Params: { serverId: string } }>('/servers/:serverId', {
    preHandler: [requireInstancePermission(InstancePermissions.DELETE_SERVERS)],
    async handler(request, reply) {
      if (!(await deleteServer(fastify, request.params.serverId, request.user!.id, { byAdmin: true }))) {
        return reply.status(404).send({ error: request.t('Not found') })
      }
      return reply.status(204).send()
    },
  })

  // ================================================================
  // Users
  // ================================================================

  // Everyone on the instance (or one person): rank, slots, what they own, deactivation.
  async function describeUsers(asker: InstanceAccess, only?: string) {
    // Emails and the abuse flags to those who act on accounts by them, the 18-or-older answer to them and Manage safety
    // (0.10.0 F9, S68, F9-D4): any other role that opens Instance admin sees names, ranks and statuses
    const sees = seesPrivateDetails(asker), seesAdult = seesAdultAnswer(asker)
    const rows = await fastify.db
      .select({
        id: user.id, name: user.name, email: user.email, image: avatarOf(user), hasPhoto: sql<boolean>`${user.image} is not null`, role: user.role, bot: user.isBot,
        demoAt: user.demoAt,
        serverSlots: user.serverSlots, deactivatedAt: user.deactivatedAt, deactivatedBy: user.deactivatedBy, createdAt: user.createdAt,
        emailVerified: user.emailVerified, twoFactorEnabled: user.twoFactorEnabled, adult: user.adult,
        hasPassword: passwordHeld(user.id),
        // The record of the front page they accepted (1.0.0): the version, when (0.9.19 on), and the revision (1.0.0 on)
        aboutAcceptedVersion: user.aboutAcceptedVersion, aboutAcceptedAt: user.aboutAcceptedAt, aboutAcceptedRevision: user.aboutAcceptedRevision,
        // Ban evasion (0.9.18, part four): deactivated for abuse, and flagged (on a device of an account that was)
        forAbuse: sql<boolean>`exists (select 1 from ${instanceBans} where ${instanceBans.userId} = ${user.id})`,
        flagged: sql<boolean>`exists (select 1 from ${banMatches} where ${banMatches.userId} = ${user.id} and ${banMatches.serverId} is null and ${banMatches.status} = 'waiting')`,
        roleId: instanceRoles.id, roleName: instanceRoles.name, rolePosition: instanceRoles.position, permissions: instanceRoles.permissions,
      })
      .from(user)
      .leftJoin(instanceRoles, eq(user.instanceRoleId, instanceRoles.id))
      // Webhook authors (0.8.0) belong to their channel, not to the Users page.
      .where(and(eq(user.isWebhook, false), only ? eq(user.id, only) : undefined))
      .orderBy(asc(user.createdAt))
    // What each person owns, oldest first: the names, and (0.9.13) what the Users page's list of them shows.
    // For one person (a member card's Instance section) only theirs are read and counted.
    const owned = await fastify.db
      .select({
        ownerId: servers.ownerId, id: servers.id, name: servers.name,
        iconUrl: servers.iconUrl, iconColor: servers.iconColor, iconLabel: servers.iconLabel, iconStyle: servers.iconStyle,
        memberCount: countedMembersSql(servers.id),
      })
      .from(servers)
      .where(only ? eq(servers.ownerId, only) : undefined)
      .orderBy(asc(servers.createdAt))
    const [userRole] = await fastify.db.select().from(instanceRoles).where(eq(instanceRoles.builtin, 'user')).limit(1)
    const { defaultServerSlots } = await getInstanceSettings(fastify.db)
    // The instance's badges in each row (0.9.19, part nine): ids in the card's order, a hidden one marked
    const badgesOfRow = await instanceBadgeRows(fastify.db, only)
    // How each Host was made (0.9.20): the line under the rank, and how many Hosts their invites made
    const hostLine = await hostLines(fastify.db, only)
    return {
      defaultServerSlots,
      users: rows.map((r) => {
        const isCreator = r.role === 'creator'
        const role = isCreator ? null : r.roleId
          ? { id: r.roleId, name: r.roleName!, position: r.rolePosition! }
          : userRole ? { id: userRole.id, name: userRole.name, position: userRole.position } : null
        const permissions = isCreator ? 0 : r.roleId ? r.permissions ?? 0 : userRole?.permissions ?? 0
        const mine = owned.filter((s) => s.ownerId === r.id)
        // No email (0.9.19): a bot's or a demo account's made-up address is never shown as one
        const noEmail = isNoEmail(r.email)
        return {
          id: r.id, name: r.name, email: noEmail || !sees ? null : r.email, noEmail, ...(!noEmail && !sees && { emailHidden: true }), image: r.image, hasPhoto: r.hasPhoto,
          isCreator, role, permissions,
          serverSlots: r.serverSlots,
          serverLimit: serverLimit({ isCreator, permissions }, r.serverSlots, defaultServerSlots),
          owns: mine.map((s) => s.name),
          ownedServers: mine.map(({ ownerId: _ownerId, ...s }) => s),
          deactivatedAt: r.deactivatedAt, createdAt: r.createdAt,
          // An Admin deactivated them (only an Admin brings them back)
          deactivatedByAdmin: !!r.deactivatedAt && !!r.deactivatedBy && r.deactivatedBy !== r.id,
          emailVerified: r.emailVerified,
          twoFactorEnabled: r.twoFactorEnabled,
          // An account with no password can't be given a role that runs the instance (0.9.13)
          hasPassword: r.hasPassword,
          // Their answer to "are you 18 or older?" (0.9.12): true, false, or null when they haven't been asked
          ...(seesAdult && { adult: r.adult }),
          // Deactivated for abuse (0.9.18, part four), and flagged: signed in on a device of an account that was
          ...(sees && { forAbuse: r.forAbuse, flagged: r.flagged }),
          // A bot (0.8.0), and a demo account (0.9.19): since when, else null
          bot: r.bot,
          demo: !!r.demoAt,
          demoAt: r.demoAt,
          badges: badgesOfRow({ id: r.id, isCreator, permissions, hasPassword: r.hasPassword, createdAt: r.createdAt, bot: r.bot, demo: !!r.demoAt }),
          // How they became a Host, and how many Hosts they made (0.9.20); null without a record
          hosting: hostLine.get(r.id) ?? null,
          // The front page they accepted (1.0.0, the Users page's line): its version (null: none yet), when (null before
          // 0.9.19, and for the accounts the system makes) and the record's revision (null before 1.0.0)
          accepted: { version: r.aboutAcceptedVersion, at: r.aboutAcceptedAt, revision: r.aboutAcceptedRevision },
        }
      }),
    }
  }

  // ----------------------------------------------------------------
  // GET /api/instance/users
  // Everyone on the instance: rank, slots, what they own, deactivation.
  // ----------------------------------------------------------------
  fastify.get('/users', {
    preHandler: [requireInstanceAdmin],
    async handler(request, reply) {
      return reply.send(await describeUsers(request.user!.instance))
    },
  })

  // ----------------------------------------------------------------
  // GET /api/instance/users/:userId
  // One person, as the list has them: for a profile card's Admin
  // section (3.5).
  // ----------------------------------------------------------------
  fastify.get<{ Params: UserParams }>('/users/:userId', {
    preHandler: [requireInstanceAdmin],
    async handler(request, reply) {
      const { defaultServerSlots, users } = await describeUsers(request.user!.instance, request.params.userId)
      if (!users[0]) return reply.status(404).send({ error: request.t('Not found') })
      return reply.send({ defaultServerSlots, user: users[0] })
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/instance/users/:userId  { roleId?, serverSlots? }
  // Change someone's role (the rank rule) or server slots (null: back to
  // the instance default).
  // ----------------------------------------------------------------
  fastify.patch<{ Params: UserParams }>('/users/:userId', {
    preHandler: [requireInstanceAdmin],
    async handler(request, reply) {
      const parsed = UpdateAccountSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const { roleId, serverSlots, madeHosts } = parsed.data
      const actor = actorOf(request)
      // A bot (0.8.0) holds the User role and no servers; its roles are in each server.
      if (await isBot(fastify.db, request.params.userId)) return reply.status(400).send({ error: request.t('Bad request'), message: request.t("A bot's rank can't be changed; give it roles in a server instead.") })
      // A demo account (0.9.19) holds no rank: turned back into an ordinary account first
      if (await isDemo(fastify.db, request.params.userId)) return reply.status(400).send({ error: request.t('Bad request'), code: 'DEMO', message: request.t(DEMO_NO_RANK) })

      let newRole: typeof instanceRoles.$inferSelect | undefined
      if (roleId) {
        ;[newRole] = await fastify.db.select().from(instanceRoles).where(eq(instanceRoles.id, roleId)).limit(1)
        if (!newRole) return reply.status(404).send({ error: request.t('Not found'), message: request.t('No such role.') })
      }
      // Taking your own level away from someone needs Remove admins.
      const current = await getInstanceAccess(fastify.db, request.params.userId)
      const removingOwnLevel = !!newRole && !!current && !actor.isCreator && current.rank === actor.rank && newRole.position < actor.rank!
      const found = await manageable(request, reply, InstancePermissions.MANAGE_USERS, { removingOwnLevel })
      if (!found) return
      if (newRole && !canGrantRole(actor, newRole.position)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t("You can't give out that role.") })
      }
      // A role that runs the instance needs a password to hold (0.9.13): Confirm it's you means a password then
      if (newRole && newRole.id !== found.target.role?.id && runsTheInstance(newRole.permissions) && !(await hasPassword(fastify.db, found.account.id))) {
        return reply.status(400).send({ error: request.t('Bad request'), code: 'PASSWORD_NEEDED', message: passwordNeeded(request.t, found.account.name, newRole.name) })
      }
      // Giving someone a role that runs the instance (0.9.18, part five): Confirm it's you first
      if (newRole && newRole.id !== found.target.role?.id && runsTheInstance(newRole.permissions)) {
        await confirmedRecently(request, reply)
        if (reply.sent) return reply
      }

      const changes: Partial<typeof user.$inferInsert> = { updatedAt: new Date() }
      if (newRole) changes.instanceRoleId = newRole.id
      if (serverSlots !== undefined) changes.serverSlots = serverSlots
      // Hosting (0.9.20): becoming a Host here is written down as by this Admin; losing Host (a rank that can't own
      // servers) ends it, and the Hosts their invites made keep it (the default) or become Users too, each listed:
      // whom it reaches is hostsBelow's, the same list the dialog showed (one generation only: their own Hosts; off:
      // everyone below)
      const hostId = await builtinRoleId(fastify.db, 'host')
      const changing = !!newRole && newRole.id !== found.target.role?.id
      const becomesHost = changing && newRole!.id === hostId && found.target.role?.id !== hostId
      const losesHost = changing && found.target.role?.id === hostId && !hasInstancePermission(newRole!.permissions, InstancePermissions.OWN_SERVERS)
      const { settings: hosting } = await hostingOf(fastify.db)
      const reach = losesHost ? await hostsBelow(fastify.db, found.account.id, !hosting.invite.oneGeneration) : { people: [], cut: false }
      const below = reach.people
      const take = losesHost ? crypto.randomUUID() : null
      const [userRole] = await fastify.db.select({ id: instanceRoles.id, name: instanceRoles.name }).from(instanceRoles).where(eq(instanceRoles.builtin, 'user')).limit(1)
      const userRoleId = losesHost && madeHosts === 'demote' && below.length ? userRole?.id ?? null : null
      // Leaving the User role for anything but Host (a Moderator, an Admin…): an open request to host closes, saying so
      const leavesUsers = changing && newRole!.id !== hostId && (!found.target.role || found.target.role.id === userRole?.id)
      const demoted: typeof below = []
      let closedRequest = false
      await fastify.db.transaction(async (tx) => {
        await tx.update(user).set(changes).where(eq(user.id, found.account.id))
        if (newRole && newRole.id !== found.target.role?.id) {
          await audit(tx, {
            actorId: request.user!.id, category: 'roles', action: 'user.role', targetUserId: found.account.id,
            details: { name: found.account.name, from: found.target.role?.name ?? null, to: newRole.name },
          })
        }
        if (leavesUsers) closedRequest = await closeOpenRequests(tx, [found.account.id], 'not-a-user')
        if (becomesHost) {
          closedRequest = await recordGrant(tx, { userId: found.account.id, how: 'admin', byId: request.user!.id })
          await audit(tx, { actorId: request.user!.id, category: 'hosting', action: 'hosting.grant', targetUserId: found.account.id, details: { name: found.account.name, how: 'admin', from: found.target.role?.name ?? null } })
        }
        if (losesHost) {
          const now = new Date()
          // The take's record: when, by whom, the role they had and the one they were given (Undo puts back exactly that)
          const ended = { endedAt: now, endedById: request.user!.id, endedTake: take, endedChain: false, endedFromRoleId: hostId, endedToRoleId: newRole!.id }
          const [had] = await tx.update(hostGrants).set(ended).where(and(eq(hostGrants.userId, found.account.id), isNull(hostGrants.endedAt))).returning({ userId: hostGrants.userId })
          // A Host with no record in force (made some way the records missed): one is written for the take, so Undo works
          if (!had) await tx.insert(hostGrants).values({ userId: found.account.id, how: 'admin', ...ended }).onConflictDoUpdate({ target: hostGrants.userId, set: ended })
          for (const d of userRoleId ? below : []) {
            const [moved] = await tx.update(user).set({ instanceRoleId: userRoleId, updatedAt: now }).where(and(eq(user.id, d.id), eq(user.instanceRoleId, hostId!))).returning({ id: user.id })
            if (!moved) continue
            demoted.push(d)
            await tx.update(hostGrants).set({ ...ended, endedChain: true, endedToRoleId: userRoleId }).where(and(eq(hostGrants.userId, d.id), isNull(hostGrants.endedAt)))
            // Each one demoted has their own Roles entry, beside the take's one Hosting entry
            await audit(tx, { actorId: request.user!.id, category: 'roles', action: 'user.role', targetUserId: d.id, details: { name: d.name, from: found.target.role?.name ?? 'Host', to: userRole?.name ?? 'User', take: found.account.name } })
          }
          await audit(tx, {
            actorId: request.user!.id, category: 'hosting', action: 'hosting.take', targetUserId: found.account.id,
            details: { name: found.account.name, from: found.target.role?.name ?? null, to: newRole!.name, below: below.map((b) => b.name), choice: below.length ? (userRoleId ? 'demote' : 'keep') : null, ...(reach.cut && { cut: true }) },
          })
        }
        if (serverSlots !== undefined && serverSlots !== found.account.serverSlots) {
          await audit(tx, {
            actorId: request.user!.id, category: 'roles', action: 'user.slots', targetUserId: found.account.id,
            details: { name: found.account.name, from: found.account.serverSlots, to: serverSlots },
          })
        }
      })
      accessChanged(found.account.id)
      for (const d of demoted) accessChanged(d.id)
      if (closedRequest) hostingChanged(fastify)
      // Host taken away from someone whose invites made Hosts: who kept it and who didn't, and the take, for Undo
      if (losesHost && below.length) return reply.send({ take, kept: below.filter((b) => !demoted.includes(b)), demoted, cut: reach.cut })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/users/:userId/hosting/undo-take  { take }
  // Undo taking Host away (0.9.20, the toast's Undo): back to the role written down with the take (a roleId sent must
  // be that one: Undo can't give anything else), only while they still hold the role the take gave them; how they
  // became a Host kept, and the Hosts below them who became Users with them back to Host. Each change has its Roles
  // entry, as the take's had. Only the take's own Admin, within ten minutes.
  // ----------------------------------------------------------------
  fastify.post<{ Params: UserParams }>('/users/:userId/hosting/undo-take', {
    preHandler: [requireInstanceAdmin],
    async handler(request, reply) {
      const parsed = UndoTakeHostSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const found = await manageable(request, reply, InstancePermissions.MANAGE_USERS)
      if (!found) return
      const gone = () => reply.status(409).send({ error: request.t('Conflict'), code: 'UNDO_GONE', message: request.t('That can’t be undone any more.') })
      const since = new Date(Date.now() - 10 * 60_000)
      const taken = await fastify.db.select({ userId: hostGrants.userId, chain: hostGrants.endedChain, from: hostGrants.endedFromRoleId, to: hostGrants.endedToRoleId, name: user.name })
        .from(hostGrants).innerJoin(user, eq(user.id, hostGrants.userId))
        .where(and(eq(hostGrants.endedTake, parsed.data.take), eq(hostGrants.endedById, request.user!.id), gte(hostGrants.endedAt, since)))
      const theirs = taken.find((t) => t.userId === found.account.id && !t.chain)
      if (!theirs?.from || !theirs.to) return gone()
      if (parsed.data.roleId && parsed.data.roleId !== theirs.from) {
        return reply.status(400).send({ error: request.t('Bad request'), code: 'NOT_THAT_ROLE', message: request.t('Undo puts back the role they had before, nothing else.') })
      }
      const [role] = await fastify.db.select().from(instanceRoles).where(eq(instanceRoles.id, theirs.from)).limit(1)
      if (!role || !canGrantRole(actorOf(request), role.position)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t("You can't give out that role.") })
      if (found.target.role?.id !== theirs.to) {
        return reply.status(409).send({ error: request.t('Conflict'), code: 'RANK_CHANGED', message: request.t('{{name}}’s rank has changed since, so Undo can’t put it back.', { name: found.account.name }) })
      }
      const [toRole] = await fastify.db.select({ name: instanceRoles.name }).from(instanceRoles).where(eq(instanceRoles.id, theirs.to)).limit(1)
      // The roles the Hosts below were given (the User role), by their own names for the Roles entries
      const chainTo = [...new Set(taken.filter((t) => t.chain && t.to).map((t) => t.to!))]
      const roleNames = new Map((chainTo.length ? await fastify.db.select({ id: instanceRoles.id, name: instanceRoles.name }).from(instanceRoles).where(inArray(instanceRoles.id, chainTo)) : []).map((r) => [r.id, r.name]))
      const back: string[] = []
      const undone = await fastify.db.transaction(async (tx) => {
        const now = new Date()
        const [moved] = await tx.update(user).set({ instanceRoleId: role.id, updatedAt: now })
          .where(and(eq(user.id, found.account.id), eq(user.instanceRoleId, theirs.to!))).returning({ id: user.id })
        if (!moved) return false
        await audit(tx, { actorId: request.user!.id, category: 'roles', action: 'user.role', targetUserId: found.account.id, details: { name: found.account.name, from: toRole?.name ?? null, to: role.name, undo: true } })
        const restore = { endedAt: null, endedById: null, endedTake: null, endedChain: false, endedFromRoleId: null, endedToRoleId: null }
        await tx.update(hostGrants).set(restore).where(eq(hostGrants.userId, found.account.id))
        back.push(found.account.id)
        for (const t of taken) {
          if (!t.chain || !t.from || !t.to) continue
          // Back to Host only while they still hold the User role the take gave them
          const [again] = await tx.update(user).set({ instanceRoleId: t.from, updatedAt: now })
            .where(and(eq(user.id, t.userId), eq(user.instanceRoleId, t.to))).returning({ id: user.id })
          if (!again) continue
          await tx.update(hostGrants).set(restore).where(eq(hostGrants.userId, t.userId))
          await audit(tx, { actorId: request.user!.id, category: 'roles', action: 'user.role', targetUserId: t.userId, details: { name: t.name, from: roleNames.get(t.to) ?? null, to: role.name, undo: true } })
          back.push(t.userId)
        }
        await audit(tx, { actorId: request.user!.id, category: 'hosting', action: 'hosting.take-undone', targetUserId: found.account.id, details: { name: found.account.name, to: role.name, restored: back.length - 1 } })
        return true
      })
      if (!undone) return reply.status(409).send({ error: request.t('Conflict'), code: 'RANK_CHANGED', message: request.t('{{name}}’s rank has changed since, so Undo can’t put it back.', { name: found.account.name }) })
      for (const id of back) accessChanged(id)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/users/:userId/make-creator
  // The Creator hands the instance on to someone holding the top role;
  // the Creator takes that role instead.
  // ----------------------------------------------------------------
  fastify.post<{ Params: UserParams }>('/users/:userId/make-creator', {
    preHandler: [requireInstanceAdmin],
    async handler(request, reply) {
      if (!request.user!.instance.isCreator) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Only the Creator can hand it on.') })
      const target = await getInstanceAccess(fastify.db, request.params.userId)
      if (!target || request.params.userId === request.user!.id) return reply.status(404).send({ error: request.t('Not found') })
      const [top] = await fastify.db.select().from(instanceRoles).orderBy(desc(instanceRoles.position)).limit(1)
      if (!top || target.role?.id !== top.id) {
        return reply.status(400).send({ error: request.t('Bad request'), message: top ? request.t('Only someone with the {{role}} role can become the Creator.', { role: top.name }) : request.t('Only someone with the top role can become the Creator.') })
      }
      const [account] = await fastify.db.select({ name: user.name, deactivatedAt: user.deactivatedAt, demoAt: user.demoAt }).from(user).where(eq(user.id, request.params.userId))
      if (account.deactivatedAt) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Their account is deactivated.') })
      if (account.demoAt) return reply.status(400).send({ error: request.t('Bad request'), code: 'DEMO', message: request.t(DEMO_NO_RANK) })
      if (!(await hasPassword(fastify.db, request.params.userId))) {
        return reply.status(400).send({ error: request.t('Bad request'), code: 'PASSWORD_NEEDED', message: passwordNeeded(request.t, account.name, null) })
      }
      // Handing the whole instance on (0.9.18, part five): Confirm it's you first
      await confirmedRecently(request, reply)
      if (reply.sent) return reply
      await fastify.db.transaction(async (tx) => {
        await tx.update(user).set({ role: 'creator', instanceRoleId: null, updatedAt: new Date() }).where(eq(user.id, request.params.userId))
        await tx.update(user).set({ role: 'member', instanceRoleId: top.id, updatedAt: new Date() }).where(eq(user.id, request.user!.id))
        await audit(tx, {
          actorId: request.user!.id, category: 'roles', action: 'instance.creator', targetUserId: request.params.userId,
          details: { name: account.name, formerCreatorRole: top.name },
        })
      })
      accessChanged(request.params.userId)
      accessChanged(request.user!.id)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/users/:userId/avatar
  // ----------------------------------------------------------------
  fastify.delete<{ Params: UserParams }>('/users/:userId/avatar', {
    preHandler: [requireInstanceAdmin],
    async handler(request, reply) {
      const found = await manageable(request, reply, InstancePermissions.REMOVE_AVATARS)
      if (!found) return
      if (!found.account.image) return reply.status(404).send({ error: request.t('Not found'), message: request.t('They have no avatar.') })
      await fastify.db.update(user).set({ image: null, updatedAt: new Date() }).where(eq(user.id, found.account.id))
      await deleteImage(fastify, found.account.image)
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'moderation', action: 'user.avatar-removed', targetUserId: found.account.id,
        details: { name: found.account.name },
      })
      await announceProfile(fastify, found.account.id)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/users/:userId/deactivate
  // Deactivate someone's account (6.1): as if they had, but only an Admin
  // brings it back. Not a Principal who still owns servers. Audited.
  // ----------------------------------------------------------------
  fastify.post<{ Params: UserParams }>('/users/:userId/deactivate', {
    preHandler: [requireInstanceAdmin],
    async handler(request, reply) {
      const found = await manageable(request, reply, InstancePermissions.MANAGE_USERS)
      if (!found) return
      if (found.account.deactivatedAt) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Their account is already deactivated.') })
      // Like deactivating yourself: a Principal hands off their servers first.
      const owned = await fastify.db.select({ id: servers.id, name: servers.name }).from(servers).where(eq(servers.ownerId, found.account.id))
      if (owned.length > 0) {
        return reply.status(409).send({ error: request.t('Conflict'), message: request.t('They own {{servers}}. The server needs a new Principal, or to be deleted, first.', { servers: owned.map((s) => s.name).join(', ') }), ownedServers: owned })
      }
      const parsed = AdminDeactivateSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const { forAbuse, reason } = parsed.data
      // For abuse (0.9.18, part four): what would let them sign up again is kept first, while their sessions (devices)
      // are still there; deactivating signs them out everywhere
      const flaggedOthers = forAbuse ? await banFromInstance(fastify.db, { userId: found.account.id, byId: request.user!.id, reason }) : false
      await deactivate(fastify, found.account.id, request.user!.id)
      if (flaggedOthers) reportsChanged(fastify, 'instance', null)
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'access', action: 'user.deactivate', targetUserId: found.account.id,
        details: { name: found.account.name, ...(forAbuse && { forAbuse: true, reason }) },
      })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/users/:userId/restore
  // Bring a deactivated account back: servers, roles and all.
  // ----------------------------------------------------------------
  fastify.post<{ Params: UserParams }>('/users/:userId/restore', {
    preHandler: [requireInstanceAdmin],
    async handler(request, reply) {
      const found = await manageable(request, reply, InstancePermissions.MANAGE_USERS)
      if (!found) return
      if (!found.account.deactivatedAt) return reply.status(409).send({ error: request.t('Conflict'), message: request.t("Their account isn't deactivated.") })
      // Deactivated for abuse (0.9.18, part four): the instance's ban is lifted, what it kept goes, and so do the flags it
      // raised. First, and only by someone who may lift it (0.10.0 F9): refused, nothing is restored. The account's rows
      // in the same transaction, the ban's row held across both (F9b); the live rooms told after it commits
      const ban = await liftChecked(request, found.account.id, (tx) => reactivateRows(tx, found.account.id))
      if (ban.refused) return refuseBan(request, reply, ban.refused)
      await reactivated(fastify, found.account.id, ban.done ?? [])
      if (ban.lifted) reportsChanged(fastify, 'instance', null)
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'access', action: 'user.restore', targetUserId: found.account.id,
        details: { name: found.account.name },
      })
      return reply.status(204).send()
    },
  })

  // ================================================================
  // Demo accounts (0.9.19), for whoever holds Manage users: the showcase's cast, made with no email and no password,
  // posting with a token. The rank rule applies (manageable); every change is audited in Access.
  // POST   /api/instance/demo-accounts               { name, bio? }  a new one, with its token (shown once)
  // POST   /api/instance/demo-accounts/:userId/token                 a new token; the ones before stop working
  //   (the two POSTs above ask Confirm it's you, as a bot and a bot's token do: a token is a way to post as the account
  //   that outlasts the session; a fresh sign-in with a password counts, so the seed tool signs in, then calls them)
  // DELETE /api/instance/demo-accounts/:userId/token                 its tokens stop working (the seed tool, when it's
  //   done); taking a way in away asks no Confirm it's you
  // PATCH  /api/instance/demo-accounts/:userId        { name?, bio? }
  // DELETE /api/instance/demo-accounts/:userId                       gone for good; its messages stay, from "Deleted User"
  // POST   /api/instance/users/:userId/demo                          make an account with no email a demo account
  // DELETE /api/instance/users/:userId/demo                          turn it back into an ordinary account
  // ================================================================

  /** A demo account the rank rule lets you manage; otherwise the reply is sent and this is null. */
  async function manageableDemo(request: FastifyRequest<{ Params: UserParams }>, reply: FastifyReply) {
    const found = await manageable(request, reply, InstancePermissions.MANAGE_USERS)
    if (!found) return null
    if (!found.account.demoAt) {
      reply.status(409).send({ error: request.t('Conflict'), code: 'NOT_DEMO', message: request.t('That isn’t a demo account.') })
      return null
    }
    return found
  }

  fastify.post('/demo-accounts', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_USERS), confirmedRecently, rateLimit('createServer')],
    async handler(request, reply) {
      const parsed = CreateDemoAccountSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const made = await createDemoAccount(fastify.db, { name: parsed.data.name.trim(), bio: parsed.data.bio?.trim() || null })
      const { token, row } = await makeToken(fastify.db, made.id)
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'user.demo-made', targetUserId: made.id, details: { name: made.name } })
      void tellAccountCreated(fastify.db, { userId: made.id, via: 'admin', invite: null, from: null })
      return reply.status(201).send({
        user: { id: made.id, name: made.name, bio: made.bio, createdAt: made.createdAt, demo: true },
        token, tokenId: row.id, prefix: row.prefix,
      })
    },
  })

  fastify.post<{ Params: UserParams }>('/demo-accounts/:userId/token', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_USERS), confirmedRecently],
    async handler(request, reply) {
      const found = await manageableDemo(request, reply)
      if (!found) return
      await revokeDemoTokens(fastify, found.account.id)
      const { token, row } = await makeToken(fastify.db, found.account.id)
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'access', action: 'user.demo-token', targetUserId: found.account.id,
        details: { name: found.account.name, prefix: row.prefix },
      })
      return reply.status(201).send({ token, tokenId: row.id, prefix: row.prefix, createdAt: row.createdAt })
    },
  })

  // The seed tool's tokens stop working when it's done (0.9.19, part six): every token the account holds, revoked
  fastify.delete<{ Params: UserParams }>('/demo-accounts/:userId/token', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_USERS)],
    async handler(request, reply) {
      const found = await manageableDemo(request, reply)
      if (!found) return
      const [held] = await fastify.db.select({ n: count() }).from(botTokens).where(and(eq(botTokens.botId, found.account.id), isNull(botTokens.revokedAt)))
      await revokeDemoTokens(fastify, found.account.id)
      if (held?.n) {
        await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'user.demo-token-off', targetUserId: found.account.id, details: { name: found.account.name } })
      }
      return reply.status(204).send()
    },
  })

  fastify.patch<{ Params: UserParams }>('/demo-accounts/:userId', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_USERS)],
    async handler(request, reply) {
      const parsed = UpdateDemoAccountSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const found = await manageableDemo(request, reply)
      if (!found) return
      const changes: Partial<typeof user.$inferInsert> = { updatedAt: new Date() }
      if (parsed.data.name !== undefined) changes.name = parsed.data.name.trim()
      if (parsed.data.bio !== undefined) changes.bio = parsed.data.bio?.trim() || null
      const [updated] = await fastify.db.update(user).set(changes).where(eq(user.id, found.account.id)).returning({ id: user.id, name: user.name, bio: user.bio })
      if (updated.name !== found.account.name || updated.bio !== found.account.bio) {
        await audit(fastify.db, {
          actorId: request.user!.id, category: 'access', action: 'user.demo-edit', targetUserId: found.account.id,
          details: { name: updated.name, ...(updated.name !== found.account.name && { renamedFrom: found.account.name }) },
        })
      }
      await announceProfile(fastify, found.account.id)
      return reply.send({ user: { ...updated, demo: true } })
    },
  })

  fastify.delete<{ Params: UserParams }>('/demo-accounts/:userId', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_USERS)],
    async handler(request, reply) {
      const found = await manageableDemo(request, reply)
      if (!found) return
      const { id, name } = found.account
      const owned = await fastify.db.select({ id: servers.id, name: servers.name }).from(servers).where(eq(servers.ownerId, id))
      if (owned.length > 0) {
        return reply.status(409).send({ error: request.t('Conflict'), message: request.t('It owns {{servers}}. The server needs a new Principal, or to be deleted, first.', { servers: owned.map((o) => o.name).join(', ') }), ownedServers: owned })
      }
      await beforeDeleting({ kind: 'account', ids: [id], actorId: request.user!.id, reason: 'deleted' })
      const flags = await flagsBeforeGoing(fastify.db, id)
      const memberships = await fastify.db.select({ serverId: serverMembers.serverId }).from(serverMembers).where(eq(serverMembers.userId, id))
      // Its files go with it (0.9.19): its picture, banner and server profiles' pictures, read before its rows go
      const files = await filesOfAccount(fastify.db, id)
      // (its messages let go of a batch at a time first: lib/accountDeletion.ts)
      await releaseMessages(fastify.db, id)
      await fastify.db.transaction(async (tx) => {
        await audit(tx, { actorId: request.user!.id, category: 'access', action: 'user.demo-deleted', targetUserId: null, details: { name } })
        await tx.delete(user).where(eq(user.id, id))
      })
      await removeAccountFiles(fastify.db, fastify.log, files)
      for (const socket of await fastify.io.in(userRoom(id)).fetchSockets()) socket.disconnect(true)
      for (const { serverId } of memberships) fastify.io.to(`server:${serverId}`).emit(SocketEvents.MEMBER_LEFT, { serverId, userId: id })
      authEvents.emit('accountDeleted', { userId: id })
      void tellAccountGone(fastify.db, id, 'deleted', flags)
      return reply.status(204).send()
    },
  })

  fastify.post<{ Params: UserParams }>('/users/:userId/demo', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_USERS)],
    async handler(request, reply) {
      const found = await manageable(request, reply, InstancePermissions.MANAGE_USERS)
      if (!found) return
      const { account } = found
      if (account.demoAt) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('It’s a demo account already.') })
      if (account.isBot || account.isWebhook) return reply.status(400).send({ error: request.t('Bad request'), code: 'BOT', message: request.t('A bot can’t be a demo account.') })
      // Only an account made with no email, so a real person's account never becomes a puppet by a slip
      if (!isNoEmail(account.email)) return reply.status(400).send({ error: request.t('Bad request'), code: 'HAS_EMAIL', message: request.t('Only an account with no email can be a demo account.') })
      const owned = await fastify.db.select({ id: servers.id, name: servers.name }).from(servers).where(eq(servers.ownerId, account.id))
      if (owned.length > 0) {
        return reply.status(409).send({ error: request.t('Conflict'), message: request.t('They own {{servers}}. The server needs a new Principal, or to be deleted, first.', { servers: owned.map((o) => o.name).join(', ') }), ownedServers: owned })
      }
      // Nor bots (0.9.19): their tokens would outlast it, and come back with it turned back
      const [bot] = await fastify.db.select({ id: user.id }).from(user).where(and(eq(user.botOwnerId, account.id), eq(user.isBot, true))).limit(1)
      if (bot) return reply.status(409).send({ error: request.t('Conflict'), code: 'OWNS_BOTS', message: request.t('They own bots. Their bots need deleting first.') })
      // It holds no rank: back to User (and its server slots to the default)
      const userRoleId = await builtinRoleId(fastify.db, 'user')
      await fastify.db.update(user).set({ instanceRoleId: userRoleId, serverSlots: null }).where(eq(user.id, account.id))
      await makeDemo(fastify, account.id)
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'access', action: 'user.demo', targetUserId: account.id,
        details: { name: account.name, ...(found.target.role && found.target.role.id !== userRoleId && { from: found.target.role.name }) },
      })
      accessChanged(account.id)
      await announceProfile(fastify, account.id)
      return reply.status(204).send()
    },
  })

  fastify.delete<{ Params: UserParams }>('/users/:userId/demo', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_USERS)],
    async handler(request, reply) {
      const found = await manageableDemo(request, reply)
      if (!found) return
      await endDemo(fastify, found.account.id)
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'user.demo-off', targetUserId: found.account.id, details: { name: found.account.name } })
      await announceProfile(fastify, found.account.id)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // Ban evasion across the instance (0.9.18, part four), for whoever holds Manage users:
  // GET  /api/instance/flagged               accounts signed in on a device of one deactivated for abuse
  // POST /api/instance/flagged/:id/dismiss   not the same person: the flag goes, and isn't raised again for that account
  // Deactivating one is the usual Deactivate account.
  // ----------------------------------------------------------------
  fastify.get('/flagged', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_USERS)],
    async handler(request, reply) {
      // `kept`: accounts deactivated for abuse and since deleted, whose instance ban is kept until an Admin removes it.
      // `review` (0.9.21): the instance's bans of accounts deactivated for abuse that are up for review (a deleted
      // account's are in `kept`, with their review). Each says whether whoever asks may end its ban (0.10.0 F9: Not them,
      // Lift the ban, Remove), on the ban's maker; each maker's access read once
      const makers = new Map<string, Promise<InstanceAccess | null>>()
      const changeOf = async (by: { id: string } | null) => {
        const why = await banRefusal(fastify.db, request, by?.id ?? null, makers)
        return why ? { canChange: false, cantChange: request.t(why) } : { canChange: true }
      }
      const withChange = <T extends { bannedBy: { id: string } | null }>(rows: T[]) => Promise.all(rows.map(async (r) => ({ ...r, ...(await changeOf(r.bannedBy)) })))
      const [flagged, kept, review] = [await flaggedList(fastify.db), await keptBansOf(fastify.db, null), await instanceReviewList(fastify.db)]
      return reply.send({
        flagged: await Promise.all(flagged.map(async (f) => ({ ...f, ...(await changeOf(f.ban.bannedBy)) }))),
        kept: await withChange(kept), review: await withChange(review),
      })
    },
  })

  // ----------------------------------------------------------------
  // The instance's bans for abuse reviewed every year (0.9.21, lib/banReview.ts), for whoever holds Manage users:
  // POST   /api/instance/bans/:userId/keep       { reason }  kept for another twelve months, the reason written on it
  // POST   /api/instance/kept-bans/:keptId/keep  { reason }  the same, a deleted account's
  // DELETE /api/instance/bans/:userId                       lift the ban: what it keeps and its flags go; the account
  //                                                         stays deactivated (restoring it is still Users' Restore)
  // Lifting a deleted account's is DELETE /api/instance/kept-bans/:keptId, as before. 409 for one not up for review.
  // ----------------------------------------------------------------
  fastify.post<{ Params: { userId: string } }>('/bans/:userId/keep', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_USERS)],
    async handler(request, reply) {
      const parsed = KeepBanSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const kept = await keepInstanceBan(fastify.db, request.params.userId, request.user!.id, parsed.data.reason)
      if (!kept) {
        const [exists] = await fastify.db.select({ userId: instanceBans.userId }).from(instanceBans).where(eq(instanceBans.userId, request.params.userId)).limit(1)
        return exists ? reply.status(409).send({ error: request.t('Conflict'), message: request.t('That ban isn’t up for review.') }) : reply.status(404).send({ error: request.t('Not found') })
      }
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'instance.ban-kept', targetUserId: request.params.userId, details: { name: kept.name, reason: parsed.data.reason } })
      reportsChanged(fastify, 'instance', null)
      return reply.send({ reviewDueAt: kept.reviewDueAt.toISOString() })
    },
  })

  fastify.post<{ Params: { keptId: string } }>('/kept-bans/:keptId/keep', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_USERS)],
    async handler(request, reply) {
      const parsed = KeepBanSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      if (!/^[0-9a-f-]{36}$/i.test(request.params.keptId)) return reply.status(404).send({ error: request.t('Not found') })
      const kept = await keepKeptBan(fastify.db, request.params.keptId, null, request.user!.id, parsed.data.reason)
      if (!kept) {
        const [exists] = await fastify.db.select({ id: keptBans.id }).from(keptBans).where(and(eq(keptBans.id, request.params.keptId), isNull(keptBans.serverId))).limit(1)
        return exists ? reply.status(409).send({ error: request.t('Conflict'), message: request.t('That ban isn’t up for review.') }) : reply.status(404).send({ error: request.t('Not found') })
      }
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'instance.ban-kept', details: { name: kept.name, deleted: true, reason: parsed.data.reason } })
      reportsChanged(fastify, 'instance', null)
      return reply.send({ reviewDueAt: kept.reviewDueAt.toISOString() })
    },
  })

  fastify.delete<{ Params: UserParams }>('/bans/:userId', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_USERS)],
    async handler(request, reply) {
      // Only for an account ranked below you, as Restore asks (0.10.0 F9, F9-D5: any Manage users holder lifted any)
      if (!(await manageable(request, reply, InstancePermissions.MANAGE_USERS))) return reply
      const [who] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, request.params.userId)).limit(1)
      // …and made by someone they may end the ban of (0.10.0 F9, decided 2026-11-05)
      const { lifted, refused } = await liftChecked(request, request.params.userId)
      if (refused) return refuseBan(request, reply, refused)
      if (!lifted) return reply.status(404).send({ error: request.t('Not found'), message: request.t('That ban isn’t there any more.') })
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'instance.ban-lifted', targetUserId: request.params.userId, details: { name: who?.name } })
      reportsChanged(fastify, 'instance', null)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/instance/kept-bans/:keptId
  // Remove the instance's ban of a deleted account (deactivated for abuse before it was deleted): its email and sign-in
  // accounts can make an account again, and its flags go. Audited.
  // ----------------------------------------------------------------
  fastify.delete<{ Params: { keptId: string } }>('/kept-bans/:keptId', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_USERS)],
    async handler(request, reply) {
      if (!/^[0-9a-f-]{36}$/i.test(request.params.keptId)) return reply.status(404).send({ error: request.t('Not found') })
      // The instance rank rule, on the ban's maker, as a server's kept ban asks (0.10.0 F9, F9-D5: any Manage users
      // holder lifted any): the Creator, its maker, or someone whose role is above the maker's. A maker since deleted
      // is below everyone.
      const [k] = await fastify.db.select({ bannedById: keptBans.bannedById }).from(keptBans).where(and(eq(keptBans.id, request.params.keptId), isNull(keptBans.serverId))).limit(1)
      if (!k) return reply.status(404).send({ error: request.t('Not found'), message: request.t('That isn’t kept any more.') })
      const why = await banRefusal(fastify.db, request, k.bannedById)
      if (why) return refuseBan(request, reply, why)
      const ended = await endKeptBan(fastify.db, request.params.keptId, null)
      if (!ended) return reply.status(404).send({ error: request.t('Not found'), message: request.t('That isn’t kept any more.') })
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'user.kept-ban-removed', details: { name: ended.name } })
      reportsChanged(fastify, 'instance', null)
      return reply.status(204).send()
    },
  })

  fastify.post<{ Params: { matchId: string } }>('/flagged/:matchId/dismiss', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_USERS)],
    async handler(request, reply) {
      if (!/^[0-9a-f-]{36}$/i.test(request.params.matchId)) return reply.status(404).send({ error: request.t('Not found') })
      // Not them ends the ban for that account (0.10.0 F9, decided 2026-11-05): only by someone who may end it,
      // on its maker, with the instance ban's row held so it isn't made again by someone else between the check and the answer
      const answer = await fastify.db.transaction(async (tx) => {
        const open = and(eq(banMatches.id, request.params.matchId), isNull(banMatches.serverId), eq(banMatches.status, 'waiting'))
        const [m] = await tx.select({ bannedUserId: banMatches.bannedUserId, keptBanId: banMatches.keptBanId }).from(banMatches).where(open).limit(1)
        if (!m) return { row: null }
        const [ban] = m.bannedUserId
          ? await tx.select({ bannedById: instanceBans.bannedById }).from(instanceBans).where(eq(instanceBans.userId, m.bannedUserId)).for('update')
          : await tx.select({ bannedById: keptBans.bannedById }).from(keptBans).where(eq(keptBans.id, m.keptBanId!)).limit(1)
        if (!ban) return { row: null }
        const why = await banRefusal(tx, request, ban.bannedById)
        if (why) return { row: null, refused: why }
        const [row] = await tx.update(banMatches).set({ status: 'let-in', handledById: request.user!.id, handledAt: new Date() }).where(open).returning({ userId: banMatches.userId })
        return { row: row ?? null }
      })
      if (answer.refused) return refuseBan(request, reply, answer.refused)
      const row = answer.row
      if (!row) return reply.status(404).send({ error: request.t('Not found'), message: request.t('Someone answered this already.') })
      // The log names the account, never whose it may be
      const [who] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, row.userId)).limit(1)
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'user.flag-dismissed', targetUserId: row.userId, details: { name: who?.name } })
      reportsChanged(fastify, 'instance', null)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/users/:userId/reset-password  { method: 'email' | 'link' }
  // A one-time link (an hour): emailed to them, or returned to hand over.
  // Never for the Creator or yourself.
  // ----------------------------------------------------------------
  fastify.post<{ Params: UserParams; Body: { method?: string } }>('/users/:userId/reset-password', {
    preHandler: [requireInstanceAdmin],
    async handler(request, reply) {
      const found = await manageable(request, reply, InstancePermissions.RESET_PASSWORDS)
      if (!found) return
      // A demo account (0.9.19) is never signed in to: once it's turned back into an ordinary account, a link gives it a password
      if (found.account.demoAt) return reply.status(400).send({ error: request.t('Bad request'), code: 'DEMO', message: request.t('A demo account can’t be signed in to. Turn it back into an ordinary account first.') })
      // A reset link is a way into their account (0.9.18, part five): a borrowed session could make one for an account
      // the borrower then holds. Confirm it's you first, for every account
      await confirmedRecently(request, reply)
      if (reply.sent) return reply
      const method = request.body?.method === 'email' ? 'email' : 'link'
      const url = await createResetLink(found.account.id)
      if (method === 'email') {
        const settings = await getInstanceSettings(fastify.db)
        if (!settings.emailEnabled) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Email is off. Copy a link instead.') })
        try {
          // In their language (0.9.20), not the Admin's
          const language = languageOf(found.account)
          const t = tFor(language)
          await sendEmail(fastify.db, {
            to: found.account.email,
            subject: t('Reset your password on {{instance}}', { instance: settings.name }),
            ...composeEmail({
              instanceName: settings.name,
              language,
              heading: t('Reset your password'),
              paragraphs: [t('Hi {{name}}, an Admin of {{instance}} sent you a link to choose a new password.', { name: found.account.name, instance: settings.name })],
              action: { label: t('Choose a new password'), url },
              footnote: t("The link works once, for an hour. Using it signs you out everywhere else. If you didn't expect this, ask the instance's Admins."),
            }),
          })
        } catch {
          return reply.status(502).send({ error: request.t('Bad gateway'), message: request.t("The email couldn't be sent. Copy a link instead.") })
        }
      }
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'access', action: 'user.password-reset', targetUserId: found.account.id,
        details: { name: found.account.name, method },
      })
      return reply.send(method === 'email' ? { sentTo: found.account.email } : { url })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/users/:userId/two-factor/disable
  // Someone lost their phone and their backup codes (6.11): an Admin who
  // may reset their password turns 2FA off, so their password alone signs
  // them in again. They hear about it by email (when email works), and
  // it's audited. Never for the Creator or yourself.
  // ----------------------------------------------------------------
  fastify.post<{ Params: UserParams }>('/users/:userId/two-factor/disable', {
    preHandler: [requireInstanceAdmin],
    async handler(request, reply) {
      const found = await manageable(request, reply, InstancePermissions.RESET_PASSWORDS)
      if (!found) return
      if (!found.account.twoFactorEnabled) return reply.status(409).send({ error: request.t('Conflict'), message: request.t("Their 2FA is already off.") })
      // With a reset link, a way past their code (0.9.18, part five): Confirm it's you first
      await confirmedRecently(request, reply)
      if (reply.sent) return reply
      await turnOffTwoFactor(found.account.id)
      await audit(fastify.db, {
        actorId: request.user!.id, category: 'access', action: 'user.two-factor-off', targetUserId: found.account.id,
        details: { name: found.account.name },
      })
      const settings = await getInstanceSettings(fastify.db)
      if (settings.emailEnabled) {
        const language = languageOf(found.account)
        const t = tFor(language)
        await sendEmail(fastify.db, {
          to: found.account.email,
          subject: t('Your two-factor authentication on {{instance}} was turned off', { instance: settings.name }),
          ...composeEmail({
            instanceName: settings.name,
            language,
            heading: t('Two-factor authentication turned off'),
            paragraphs: [
              t('Hi {{name}}, an Admin of {{instance}} turned off two-factor authentication on your account, so your password alone signs you in now. You can turn it on again from Security in your account settings.', { name: found.account.name, instance: settings.name }),
              t("If you didn't ask for this, change your password and contact the instance's Admins right away."),
            ],
          }),
        }).catch((err) => fastify.log.warn({ err }, 'The 2FA-off email could not be sent'))
      }
      return reply.status(204).send()
    },
  })
}

export default instanceAdminRoutes
