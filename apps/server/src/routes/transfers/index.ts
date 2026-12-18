import { routePassword, sendTooManyPasswords } from '../../lib/passwordChecks.js'
import type { FastifyInstance, FastifyPluginAsync } from 'fastify'
import { and, desc, eq, gt, inArray, isNull, lte, sql } from 'drizzle-orm'
import { Permissions, RequestTransferSchema, SocketEvents, TRANSFER_EXPIRY_DAYS, phraseMatches, issueWords, inEnglish, type Translate } from '@slandr/shared'
import { memberRoles, ownershipTransfers, roles, serverMembers, servers, user } from '../../db/index.js'
import { requireAuth, requireNotDemo } from '../../middleware/requireAuth.js'
import { requireMember, requireOwner } from '../../middleware/serverAccess.js'
import { isUniqueViolation } from '../../lib/invites.js'
import { noSlotMessage, serverAllowance } from '../../lib/ownership.js'
import { serverRoom, userRoom } from '../../socket/handlers/presence.js'
import { auditServer } from '../../lib/audit.js'
import { avatarOf } from '../../lib/avatar.js'
import { rolesChanged } from '../roles/index.js'
import { rehomeSoon } from '../../lib/reports.js'
import { memberServerView } from '../../lib/serverView.js'

type Db = FastifyInstance['db']
type Transfer = typeof ownershipTransfers.$inferSelect

/** Requests nobody answered in time stop counting as pending. */
async function expireStale(db: Db, serverId?: string) {
  await db
    .update(ownershipTransfers)
    .set({ status: 'expired', resolvedAt: new Date() })
    .where(and(
      eq(ownershipTransfers.status, 'pending'),
      lte(ownershipTransfers.expiresAt, new Date()),
      serverId ? eq(ownershipTransfers.serverId, serverId) : undefined,
    ))
}

/**
 * The role the outgoing Principal keeps, as the client sees it (0.9.21): 'role' with its name as it is now (or as it
 * was chosen); 'none' when they chose none; 'gone' when the role they chose was deleted before the request was accepted
 * (so they have none), with its name as chosen.
 */
async function keptOf(db: Db, transfer: Transfer) {
  if (transfer.keepNone) return { kind: 'none' as const, role: null }
  if (!transfer.keepRoleId) return { kind: 'gone' as const, role: transfer.keepRoleName ? { id: null, name: transfer.keepRoleName, color: null } : null }
  const [role] = await db.select({ id: roles.id, name: roles.name, color: roles.color, permissions: roles.permissions }).from(roles).where(eq(roles.id, transfer.keepRoleId)).limit(1)
  // `administrator`: the role holds Administrator, so the recipient knows what the old Principal keeps (the role may
  // change while the request waits)
  return role
    ? { kind: 'role' as const, role: { id: role.id, name: role.name, color: role.color, administrator: (BigInt(role.permissions) & Permissions.ADMINISTRATOR) !== 0n } }
    : { kind: 'gone' as const, role: { id: null, name: transfer.keepRoleName ?? '', color: null } }
}

/** A transfer as the client sees it: who, which server, what state, and the role the outgoing Principal keeps. */
async function describe(db: Db, transfer: Transfer, t: Translate = inEnglish) {
  const people = await db
    .select({ id: user.id, name: user.name, image: avatarOf(user) })
    .from(user)
    .where(sql`${user.id} in (${transfer.fromUserId}, ${transfer.toUserId})`)
  // Its owner's title (0.9.20) too: the request and its outcome say "Principal" in the server's own words
  const [server] = await db.select({ id: servers.id, name: servers.name, ownerTitle: servers.ownerTitle }).from(servers).where(eq(servers.id, transfer.serverId)).limit(1)
  const person = (id: string) => people.find((p) => p.id === id) ?? { id, name: t('Deleted User'), image: null }
  return {
    id: transfer.id,
    server: server ?? { id: transfer.serverId, name: '', ownerTitle: null },
    from: person(transfer.fromUserId),
    to: person(transfer.toUserId),
    status: transfer.status,
    keep: await keptOf(db, transfer),
    expiresAt: transfer.expiresAt,
    createdAt: transfer.createdAt,
  }
}

/**
 * The role a request keeps for its outgoing Principal (0.9.21): the one chosen (a role of this server's other than
 * @everyone), none, or by default the role marked Provost, else the highest role, else none. Null: not one of its roles.
 */
async function keepFor(db: Db, serverId: string, chosen: string | undefined) {
  if (chosen === 'none') return { keepRoleId: null, keepRoleName: null, keepNone: true }
  const [role] = chosen
    ? await db.select({ id: roles.id, name: roles.name }).from(roles).where(and(eq(roles.serverId, serverId), eq(roles.id, chosen), gt(roles.position, 0))).limit(1)
    : await db.select({ id: roles.id, name: roles.name }).from(roles).where(and(eq(roles.serverId, serverId), gt(roles.position, 0)))
      .orderBy(sql`${roles.seeded} is not distinct from 'provost' desc`, desc(roles.position)).limit(1)
  if (!role) return chosen ? null : { keepRoleId: null, keepRoleName: null, keepNone: true }
  return { keepRoleId: role.id, keepRoleName: role.name, keepNone: false }
}

/** Both people see the change live. */
async function notify(fastify: FastifyInstance, transfer: Transfer) {
  const payload = { serverId: transfer.serverId, transfer: await describe(fastify.db, transfer) }
  fastify.io.to([userRoom(transfer.fromUserId), userRoom(transfer.toUserId)]).emit(SocketEvents.TRANSFER_UPDATED, payload)
}

async function pendingFor(db: Db, serverId: string) {
  const [row] = await db
    .select()
    .from(ownershipTransfers)
    .where(and(eq(ownershipTransfers.serverId, serverId), eq(ownershipTransfers.status, 'pending'), gt(ownershipTransfers.expiresAt, new Date())))
    .limit(1)
  return row ?? null
}

// ------------------------------------------------------------------
// /api/servers/:serverId/transfer — handing a server to a new Principal (4.4).
// The owner asks (typing "I relinquish the server unto <name>" and their
// password); the recipient accepts or declines within 7 days; the owner can
// cancel until then. Accepting needs a free server slot, and the old Principal
// keeps the role they chose (0.9.21: the Provost by default, any role, or none).
// ------------------------------------------------------------------
export const serverTransferRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/transfer
  // The pending request, if you're one of the two people in it.
  // ----------------------------------------------------------------
  fastify.get('/', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const me = request.user!.id
      const pending = await pendingFor(fastify.db, serverId)
      const mine = pending && (pending.fromUserId === me || pending.toUserId === me)
      return reply.send({ transfer: mine ? await describe(fastify.db, pending, request.t) : null })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/transfer/candidates
  // Owner: every other member, and whether they could take the server.
  // ----------------------------------------------------------------
  fastify.get('/candidates', {
    preHandler: [requireAuth, requireOwner],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const me = request.user!.id
      const members = await fastify.db
        .select({ id: user.id, name: user.name, image: avatarOf(user), joinedAt: serverMembers.joinedAt })
        .from(serverMembers)
        .innerJoin(user, eq(serverMembers.userId, user.id))
        .where(and(eq(serverMembers.serverId, serverId), isNull(user.deactivatedAt)))
        .orderBy(user.name)

      const candidates = []
      for (const m of members) {
        if (m.id === me) continue
        const { role, limit, owned, free } = await serverAllowance(fastify.db, m.id)
        candidates.push({
          ...m,
          instanceRole: role,
          limit,
          owned,
          eligible: free,
          reason: limit === null ? request.t('No server limit') : free ? request.t('{{owned}} of {{limit}} server slots used', { owned, limit }) : limit === 0 ? request.t("{{role}}s can't own servers", { role }) : request.t('No free server slot. {{owned}} of {{limit}} used', { owned, limit }),
        })
      }
      return reply.send({ candidates })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/transfer  { toUserId, phrase, password, keepRoleId? }
  // ----------------------------------------------------------------
  fastify.post('/', {
    preHandler: [requireAuth, requireOwner],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const me = request.user!.id
      const result = RequestTransferSchema.safeParse(request.body)
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }
      const { toUserId, phrase, password, keepRoleId } = result.data

      if (toUserId === me) return reply.status(400).send({ error: request.t("You're already the Principal") })
      const [recipient] = await fastify.db
        .select({ id: user.id, name: user.name, isBot: user.isBot })
        .from(serverMembers)
        .innerJoin(user, eq(serverMembers.userId, user.id))
        .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, toUserId)))
        .limit(1)
      if (!recipient) return reply.status(404).send({ error: request.t('They are not a member of this server') })
      if (recipient.isBot) return reply.status(400).send({ error: request.t("A bot can't own a server") })

      if (!phraseMatches(phrase, recipient.name)) {
        return reply.status(400).send({ error: request.t('Type the sentence exactly as shown') })
      }
      // Counted per account with every other password asked of someone signed in (0.10.0, lib/passwordChecks.ts)
      const checked = await routePassword(fastify, me, password)
      if (!checked.ok && !checked.wrong) return sendTooManyPasswords(request, reply, checked.retryAfter)
      if (!checked.ok) return reply.status(403).send({ error: request.t("That password isn't right") })
      const allowance = await serverAllowance(fastify.db, toUserId)
      if (!allowance.free) {
        return reply.status(403).send({ error: allowance.limit === 0 ? request.t("{{name}} can't take the server. Users can't own servers.", { name: recipient.name }) : request.t("{{name}} can't take the server. They have no free server slot ({{owned}} of {{limit}} used).", { name: recipient.name, owned: allowance.owned, limit: allowance.limit }) })
      }

      const keep = await keepFor(fastify.db, serverId, keepRoleId)
      if (!keep) return reply.status(400).send({ error: request.t("That role isn't one of this server's") })

      await expireStale(fastify.db, serverId)
      try {
        const [transfer] = await fastify.db
          .insert(ownershipTransfers)
          .values({ serverId, fromUserId: me, toUserId, expiresAt: new Date(Date.now() + TRANSFER_EXPIRY_DAYS * 86_400_000), ...keep })
          .returning()
        await notify(fastify, transfer)
        // Offered, cancelled and declined are in the audit log too (0.10.0 F9, W11-9; only the accept was)
        await auditServer(fastify.db, { actorId: me, serverId, category: 'servers', action: 'server.transfer-offer', targetUserId: toUserId, details: { to: recipient.name } })
        return reply.status(201).send({ transfer: await describe(fastify.db, transfer, request.t) })
      } catch (err) {
        if (isUniqueViolation(err)) return reply.status(409).send({ error: request.t('There is already a pending transfer. Cancel it first.') })
        throw err
      }
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId/transfer — the owner cancels.
  // ----------------------------------------------------------------
  fastify.delete('/', {
    preHandler: [requireAuth, requireOwner],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const [cancelled] = await fastify.db
        .update(ownershipTransfers)
        .set({ status: 'cancelled', resolvedAt: new Date() })
        .where(and(eq(ownershipTransfers.serverId, serverId), eq(ownershipTransfers.status, 'pending')))
        .returning()
      if (!cancelled) return reply.status(404).send({ error: request.t('No pending transfer') })
      await notify(fastify, cancelled)
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.transfer-cancel', targetUserId: cancelled.toUserId, details: { to: await nameOf(fastify, cancelled.toUserId) } })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/transfer/decline — the recipient says no.
  // ----------------------------------------------------------------
  fastify.post('/decline', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const [declined] = await fastify.db
        .update(ownershipTransfers)
        .set({ status: 'declined', resolvedAt: new Date() })
        .where(and(
          eq(ownershipTransfers.serverId, serverId),
          eq(ownershipTransfers.status, 'pending'),
          eq(ownershipTransfers.toUserId, request.user!.id),
        ))
        .returning()
      if (!declined) return reply.status(404).send({ error: request.t('No pending transfer for you') })
      await notify(fastify, declined)
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.transfer-decline', targetUserId: declined.fromUserId, details: { from: await nameOf(fastify, declined.fromUserId) } })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/transfer/accept — the recipient takes over.
  // Everything is re-checked under a lock on the server row: still pending
  // and in time, the owner hasn't changed, you're still a member, and you
  // have a free slot.
  // ----------------------------------------------------------------
  fastify.post('/accept', {
    // A demo account (0.9.19) owns no server
    preHandler: [requireAuth, requireNotDemo],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const me = request.user!.id

      const outcome = await fastify.db.transaction(async (tx) => {
        // (no such server reads as no transfer for you, 0.10.0 F9a, S116: "Not found" told a real server's id from a
        // made-up one)
        const [server] = await tx.select().from(servers).where(eq(servers.id, serverId)).for('update')
        if (!server) return { status: 404 as const, error: request.t('No pending transfer for you') }
        const [transfer] = await tx
          .select()
          .from(ownershipTransfers)
          .where(and(eq(ownershipTransfers.serverId, serverId), eq(ownershipTransfers.status, 'pending'), eq(ownershipTransfers.toUserId, me)))
          .for('update')
        if (!transfer) return { status: 404 as const, error: request.t('No pending transfer for you') }

        const close = (status: string) =>
          tx.update(ownershipTransfers).set({ status, resolvedAt: new Date() }).where(eq(ownershipTransfers.id, transfer.id)).returning()
        if (transfer.expiresAt <= new Date()) {
          const [expired] = await close('expired')
          return { status: 410 as const, error: request.t('This request has expired'), transfer: expired }
        }
        if (server.ownerId !== transfer.fromUserId) {
          const [cancelled] = await close('cancelled')
          return { status: 409 as const, error: request.t('The server changed hands in the meantime'), transfer: cancelled }
        }
        const [membership] = await tx
          .select({ userId: serverMembers.userId })
          .from(serverMembers)
          .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, me)))
          .limit(1)
        if (!membership) return { status: 409 as const, error: request.t("You're no longer a member of this server") }
        const allowance = await serverAllowance(tx, me, { lock: true })
        if (!allowance.free) return { status: 403 as const, error: noSlotMessage(allowance.limit, allowance.owned, request.t) }

        const [updated] = await tx.update(servers).set({ ownerId: me, updatedAt: new Date() }).where(eq(servers.id, serverId)).returning()

        // The old Principal keeps the role they chose when asking (0.9.21): the
        // Provost by default, any role, or none. A role deleted meanwhile (its
        // id set to null) gives none, and the notice says so. Held for share,
        // so it can't be deleted between here and the grant.
        // "None: step back entirely, keeping only what Members have": every other role they held there goes, so they end
        // with exactly the kept role, or none (named in the audit entry)
        let keptRole: { id: string; name: string } | null = null
        if (transfer.keepRoleId) {
          const [kept] = await tx.select({ id: roles.id, name: roles.name }).from(roles)
            .where(and(eq(roles.id, transfer.keepRoleId), eq(roles.serverId, serverId))).for('share')
          if (kept) keptRole = kept
        }
        const held = await tx.select({ id: roles.id, name: roles.name }).from(memberRoles).innerJoin(roles, eq(roles.id, memberRoles.roleId))
          .where(and(eq(memberRoles.userId, transfer.fromUserId), eq(memberRoles.serverId, serverId), gt(roles.position, 0)))
        const removed = held.filter((r) => r.id !== keptRole?.id)
        if (removed.length) {
          await tx.delete(memberRoles).where(and(eq(memberRoles.userId, transfer.fromUserId), eq(memberRoles.serverId, serverId), inArray(memberRoles.roleId, removed.map((r) => r.id))))
        }
        if (keptRole) await tx.insert(memberRoles).values({ userId: transfer.fromUserId, serverId, roleId: keptRole.id }).onConflictDoNothing()
        const [accepted] = await close('accepted')
        return { status: 200 as const, server: updated, transfer: accepted, kept: keptRole?.name ?? null, removed: removed.map((r) => r.name) }
      })

      if (outcome.transfer) await notify(fastify, outcome.transfer)
      if (outcome.status !== 200) return reply.status(outcome.status).send({ error: outcome.error })
      // Everyone's view of the server and its ranks changed.
      fastify.io.to(serverRoom(serverId)).emit(SocketEvents.SERVER_UPDATED, { server: memberServerView(outcome.server) })
      // The old Principal's roles changed (round 3: the ones that went with the transfer): the members hear it, and the
      // channel subscriptions and calls that lost access are dropped (rolesChanged, as any change of roles does)
      await rolesChanged(fastify, serverId, true)
      // A new Principal (0.9.18): reports about whoever is now the only moderator go to the Admins
      rehomeSoon([serverId])
      await auditServer(fastify.db, {
        actorId: me, serverId, category: 'servers', action: 'server.transfer', targetUserId: outcome.transfer.fromUserId,
        // kept (0.9.21): the role the old Principal kept, by its name as it was given, or null for none; removed: the
        // other roles they held there, which went with the transfer
        details: { from: (await nameOf(fastify, outcome.transfer.fromUserId)), to: request.user!.name, kept: outcome.kept, removed: outcome.removed },
      })
      return reply.send({ server: outcome.server })
    },
  })
}

// ------------------------------------------------------------------
// GET /api/users/me/transfers — requests waiting for your answer, on any
// server (so the app can show them wherever you are).
// ------------------------------------------------------------------
const nameOf = async (fastify: Parameters<FastifyPluginAsync>[0], userId: string) =>
  (await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1))[0]?.name ?? null

export const incomingTransferRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/me/transfers', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      await expireStale(fastify.db)
      const rows = await fastify.db
        .select()
        .from(ownershipTransfers)
        .where(and(eq(ownershipTransfers.toUserId, request.user!.id), eq(ownershipTransfers.status, 'pending')))
      return reply.send({ transfers: await Promise.all(rows.map((one) => describe(fastify.db, one, request.t))) })
    },
  })
}
