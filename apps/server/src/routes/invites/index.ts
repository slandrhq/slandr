import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, desc, eq } from 'drizzle-orm'
import { CreateInviteSchema, InstancePermissions, InviteCodeSchema, Permissions, SetVanitySchema, SocketEvents, VANITY_CHANGE_HOURS, VanitySlugSchema, hasInstanceAccess, serverGroupInvitesOn, type LockValues, type VanityView, issueWords } from '@slandr/shared'
import { channels, hostInviteCounts, invites, serverMembers, servers, user } from '../../db/index.js'
import { requireAuth, requirePerson, requireSignedIn } from '../../middleware/requireAuth.js'
import { deactivatedByAdmin, reactivate } from '../../lib/deactivation.js'
import { requireMember, requirePermission } from '../../middleware/serverAccess.js'
import { actsBy, can, saidAdult, type ServerAccess } from '../../lib/access.js'
import { SAY_ADULT, adultOnlyRefuses } from '../../lib/adultOnly.js'
import { locksFor, refuseLocked } from '../../lib/locks.js'
import {
  addMember, claimInvite, deadInviteMessage, groupInviteSized, groupNeedsUses, heldJoinFor, mayMakeGroupInvite, signUpRefused, generateCode, inviteState, isUniqueViolation, joinViaOf, landingChannel, memberEvents, vanityLapsed, vanityLocked, vanityRefusal,
} from '../../lib/invites.js'
import { memberCountOf, publicJoinLapsed } from '../../lib/publicServers.js'
import { syncDiscordRoles } from '../../lib/discordRoles.js'
import { presenceFields, presenceOf, serverRoom, syncServerRoom } from '../../socket/handlers/presence.js'
import { auditServer } from '../../lib/audit.js'
import { avatarOf } from '../../lib/avatar.js'
import { rateLimit, waitAnswer } from '../../lib/rateLimit.js'
import { entitlement } from '../../lib/entitlements.js'
import { getInstanceSettings, instanceName } from '../../lib/instance.js'
import { joinRefusal, noteJoin, refusalMessage, rejoinRefused, signUpRefusal } from '../../lib/raids.js'
import { outgoing } from '../../lib/outgoing.js'
import { deviceFromJoin, matchWaits } from '../../lib/evasion.js'
import { reportsChanged } from '../../lib/reports.js'
import { unlessRedisFails } from '../../lib/stores.js'
import { listening, tellMemberJoined } from '../../lib/tell.js'
import type { JoinVia } from '../../lib/events.js'
import { hostInviteAllowance, hostInvitesUsed, hostingChanged, hostingOf, inviteMakesHost, isPlainUser, makeHost, tellMine } from '../../lib/hosting.js'

/**
 * An invite that turns out used up once its accept has written something (1.0.1), with the words for that: thrown, so
 * the transaction takes all of it back. A refusal that's returned from the transaction is committed with what came
 * before it.
 */
class UsedUp extends Error {}

/**
 * Tell a server's members someone joined, and subscribe the newcomer's open sockets. Called once the membership is
 * saved. `via` says how, where the route knows (a public server's join button, Discord roles, a bot added); left out,
 * it's read from the invite the membership names. `atSignUp`: the join came with making the account (0.9.19, for the
 * bus's member.joined).
 */
export async function announceJoin(fastify: FastifyInstance, userId: string, serverId: string, { via, atSignUp = false }: { via?: JoinVia; atSignUp?: boolean } = {}) {
  syncServerRoom(fastify.io, userId, serverId, true)
  // A burst of joins is a raid (0.9.12): counted here, where every way in ends up.
  noteJoin(fastify, serverId, userId).catch((err) => fastify.log.error({ err }, 'counting a join failed'))
  // Someone who may belong to an account banned here (0.9.18, part four; matched as addMember let them in): the
  // moderators' Held tab hears of it
  if (await matchWaits(fastify.db, serverId, userId)) reportsChanged(fastify, 'server', serverId)
  const [profile] = await fastify.db
    .select({ id: user.id, name: user.name, image: avatarOf(user), accent: user.accent, bot: user.isBot, demoAt: user.demoAt })
    .from(user)
    .where(eq(user.id, userId))
    .limit(1)
  // (with Redis away, 1.0.1: shown offline until they're next heard of, rather than the join answering 503)
  const presence = presenceFields(await unlessRedisFails(fastify.log, "reading a new member's presence", () => presenceOf(fastify, [userId]), new Map()), userId)
  // A demo account (0.9.19) joins the members list's own group
  const { demoAt, ...shown } = profile ?? { demoAt: null }
  fastify.io.to(serverRoom(serverId)).emit(SocketEvents.MEMBER_JOINED, {
    serverId,
    // Same shape as the members list; newcomers hold only @everyone.
    member: { ...shown, demo: !!demoAt, joinedAt: new Date().toISOString(), ...presence, isOwner: false, role: null, color: null },
  })
  if (profile) outgoing(fastify, serverId, 'member.joined', { member: { id: profile.id, name: profile.name, bot: !!profile.bot } })
  if (profile && listening('member.joined')) {
    const how = via !== undefined ? via : await joinViaOf(fastify.db, userId, serverId).catch(() => null)
    void tellMemberJoined(fastify.db, { userId, serverId, via: how, atSignUp })
  }
}

// ------------------------------------------------------------------
// /api/servers/:serverId/invites — creating and managing a server's invites.
// Anyone with CREATE_INVITE (everyone, by default) can make invites and see
// or revoke their own. MANAGE_INVITES sees and revokes everyone's.
// ------------------------------------------------------------------
/**
 * Why someone may not tick "for a group" on a server's invite (0.10.0 k4c, S122), in this order: the instance doesn't let
 * servers make group invites (Access, off by default, and off while server invites make no accounts: serverGroupInvitesOn), they're a bot, they're a demo account, they don't hold Manage
 * server here (K4C-D1: Create invites, which every member holds, would hand each of them the lifted count), or the
 * invite has no max uses (K4C-D2).
 * True once the refusal is sent (a boolean: a reply is thenable, so returning one from here would be awaited away).
 * Sign-up asks the maker again (lib/invites.ts's groupInvite).
 */
async function groupInviteRefused(request: FastifyRequest, reply: FastifyReply, maxUses: number | null | undefined, access: ServerAccess) {
  if (!serverGroupInvitesOn(await getInstanceSettings(request.server.db))) {
    void reply.status(403).send({ error: request.t('Forbidden'), code: 'GROUP_INVITES_OFF', message: request.t('This instance doesn’t let servers make group invites.') })
  } else if (request.user!.bot) {
    void reply.status(403).send({ error: request.t('Forbidden'), code: 'GROUP_INVITE_BOT', message: request.t('A bot can’t make a group invite.') })
  } else if (request.user!.demo) {
    void reply.status(403).send({ error: request.t('Forbidden'), code: 'GROUP_INVITE_DEMO', message: request.t('A demo account can’t make a group invite.') })
  } else if (!mayMakeGroupInvite(access, request.user!)) {
    void reply.status(403).send({ error: request.t('Forbidden'), code: 'GROUP_INVITE_MANAGE_SERVER', message: request.t('Only someone who can manage this server can make a group invite.') })
  } else if (!groupInviteSized(maxUses)) {
    void groupNeedsUses(request, reply)
  } else return false
  return true
}

export const serverInviteRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/invites
  // ----------------------------------------------------------------
  fastify.post('/', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      // Invites locked to nobody say so with the lock's own sentence, before the permission they withhold (0.9.21: a
      // withheld bit is no one's now, the Principal's included, so it would otherwise be a bare 403)
      const nobodyLock = (await locksFor(fastify.db, serverId)).invites
      if ((nobodyLock?.value as LockValues['invites'] | undefined)?.who === 'nobody') return refuseLocked(request, reply, nobodyLock, 'invites')
      if (!can(request.serverAccess!, Permissions.CREATE_INVITE)) return reply.status(403).send({ error: request.t('Forbidden') })

      const result = CreateInviteSchema.safeParse(request.body ?? {})
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }
      const { maxUses, expiresInHours, channelId, grantsHost, forGroup } = result.data
      // A group invite (0.10.0 k4c, S122; lib/invites.ts's groupInvite): only while the instance lets servers make them
      // (Access), only for someone holding Manage server here (K4C-D1), never a bot, and with max uses (K4C-D2)
      if (forGroup && (await groupInviteRefused(request, reply, maxUses, request.serverAccess!))) return reply
      // Settings locked by an instance Admin (0.9.0): nobody, or not for that long.
      const inviteLock = (await locksFor(fastify.db, serverId)).invites
      const rule = inviteLock?.value as LockValues['invites'] | undefined
      if (rule?.who === 'nobody') return refuseLocked(request, reply, inviteLock, 'invites')
      if (rule?.maxHours && (!expiresInHours || expiresInHours > rule.maxHours)) return refuseLocked(request, reply, inviteLock, 'inviteLength', { length: rule.maxHours === 168 ? request.t('7 days') : rule.maxHours === 24 ? request.t('1 day') : request.t('{{count}} hours', { count: rule.maxHours, defaultValue_one: '{{count}} hour' }) })
      // Only people with Make host invites decide who can host servers; and (0.9.20) a Host while Hosts invite Hosts is
      // on, one person an invite, up to their number this month
      const unlimitedHost = hasInstanceAccess(request.user!.instance, InstancePermissions.HOST_INVITES)
      let counted = false
      if (grantsHost && !unlimitedHost) {
        const allowance = await hostInviteAllowance(fastify.db, request.user!.id, request.user!.instance)
        if (!allowance.allowed) {
          return reply.status(403).send({
            error: request.t('Forbidden'), code: allowance.why === 'none-left' ? 'NO_HOST_INVITES_LEFT' : allowance.why === 'generation' ? 'ONE_GENERATION' : 'HOST_INVITES_OFF',
            message: allowance.why === 'none-left' ? request.t('You’ve made your {{count}} host invites this month.', { count: allowance.perMonth, defaultValue_one: 'You’ve made your {{count}} host invite this month.' }) : allowance.why === 'generation' ? request.t('A Host made by another Host’s invite can’t make host invites here.') : request.t('Only Admins can make invites that let people host servers.'),
          })
        }
        if (maxUses !== 1) return reply.status(400).send({ error: request.t('Bad request'), code: 'ONE_PERSON', message: request.t('A host invite is for one person.') })
        counted = true
      }

      // The landing channel has to belong to this server.
      if (channelId) {
        const [channel] = await fastify.db
          .select({ id: channels.id })
          .from(channels)
          .where(and(eq(channels.id, channelId), eq(channels.serverId, serverId)))
          .limit(1)
        if (!channel) {
          return reply.status(400).send({ error: request.t('That channel is not in this server') })
        }
      }

      const expiresAt = expiresInHours ? new Date(Date.now() + expiresInHours * 3_600_000) : null

      // A code collision is astronomically unlikely, but retry rather than 500.
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const invite = await fastify.db.transaction(async (tx) => {
            // A Host's host invite counts in their month as it's made (0.9.20): counted under a lock on their row, so
            // two at once can't both take the last one
            if (counted) {
              await tx.select({ id: user.id }).from(user).where(eq(user.id, request.user!.id)).for('update')
              const again = await hostInviteAllowance(tx, request.user!.id, request.user!.instance)
              if (!again.allowed) return null
            }
            const [made] = await tx
              .insert(invites)
              .values({
                code: generateCode(),
                serverId,
                createdById: request.user!.id,
                channelId: channelId ?? null,
                maxUses: maxUses ?? null,
                expiresAt,
                grantsHost: grantsHost ?? false,
                forGroup: forGroup ?? false,
              })
              .returning()
            if (counted) {
              await tx.insert(hostInviteCounts).values({ userId: request.user!.id, inviteId: made.id })
              const used = await hostInvitesUsed(tx, request.user!.id)
              await auditServer(tx, { actorId: request.user!.id, serverId, category: 'hosting', action: 'hosting.invite', details: { code: made.code, nth: used, of: (await hostingOf(tx)).settings.invite.perMonth } })
            }
            // A group invite lifts the instance's count of sign-ups from one address (0.10.0 k4c5, S122 read N2): the
            // server's log and the instance's say who made one, and how big, so an Admin who let servers can see them
            if (made.forGroup) await auditServer(tx, { actorId: request.user!.id, serverId, category: 'access', action: 'invite.create', details: { code: made.code, forGroup: true, maxUses: made.maxUses } })
            return made
          })
          if (!invite) return reply.status(403).send({ error: request.t('Forbidden'), code: 'NO_HOST_INVITES_LEFT', message: request.t('You’ve made your host invites this month.') })
          if (counted) tellMine(fastify, request.user!.id)
          return reply.status(201).send({ invite })
        } catch (err) {
          if (!isUniqueViolation(err)) throw err
        }
      }
      return reply.status(500).send({ error: request.t('Could not create an invite, try again') })
    },
  })

  // ----------------------------------------------------------------
  // /api/servers/:serverId/invites/vanity — the server's own link
  // (0.9.2), /i/<word>, for whoever holds Manage server. It's an invite
  // whose code is the word: never expiring, never used up, made in the
  // Principal's name so it doesn't go when whoever set it does.
  // ----------------------------------------------------------------
  const manageServer = [requireAuth, requirePermission(Permissions.MANAGE_SERVER)]
  async function vanityOf(serverId: string): Promise<VanityView> {
    const [own] = await fastify.db.select({ code: invites.code, uses: invites.useCount }).from(invites).where(and(eq(invites.serverId, serverId), eq(invites.vanity, true))).limit(1)
    const [srv] = await fastify.db.select({ at: servers.vanityChangedAt }).from(servers).where(eq(servers.id, serverId)).limit(1)
    const next = srv?.at ? srv.at.getTime() + VANITY_CHANGE_HOURS * 3600_000 : 0
    return {
      slug: own?.code ?? null, uses: own?.uses ?? 0,
      changeableAt: next > Date.now() ? new Date(next).toISOString() : null,
      allowed: (await entitlement(fastify.db, 'server.vanityInvite', { serverId })).value && !(await vanityLocked(fastify.db, serverId)),
    }
  }
  /** Why a word can't be this server's, or null: 'invalid', 'reserved', or 'taken' by another invite. */
  async function wordRefusal(serverId: string, slug: string) {
    const refusal = vanityRefusal(slug)
    if (refusal) return refusal
    const [other] = await fastify.db.select({ serverId: invites.serverId, vanity: invites.vanity }).from(invites).where(eq(invites.code, slug)).limit(1)
    return other && !(other.vanity && other.serverId === serverId) ? 'taken' as const : null
  }

  fastify.get('/vanity', { preHandler: manageServer }, async (request, reply) => {
    return reply.send({ vanity: await vanityOf((request.params as { serverId: string }).serverId) })
  })

  // While typing: is this word free? Says no more than saving would.
  fastify.get('/vanity/check', { preHandler: [...manageServer, rateLimit('vanityCheck')] }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const parsed = VanitySlugSchema.safeParse((request.query as { slug?: string }).slug ?? '')
    if (!parsed.success) return reply.send({ available: false, reason: 'invalid' })
    const reason = await wordRefusal(serverId, parsed.data)
    return reply.send({ available: !reason, ...(reason && { reason }) })
  })

  fastify.put('/vanity', { preHandler: manageServer }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const parsed = SetVanitySchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Use 3 to 32 letters, numbers or hyphens.') })
    const slug = parsed.data.slug
    const before = await vanityOf(serverId)
    const locked = await vanityLocked(fastify.db, serverId)
    if (locked) return refuseLocked(request, reply, locked, 'neverExpires')
    if (!before.allowed) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('This server can’t have a link of its own right now.'), code: 'NOT_ENTITLED' })
    if (before.slug === slug) return reply.send({ vanity: before })
    if (before.changeableAt) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('A server’s link can change once a day. Try again tomorrow.'), code: 'TOO_SOON', changeableAt: before.changeableAt })
    const reason = await wordRefusal(serverId, slug)
    if (reason) return reply.status(409).send({ error: request.t('Conflict'), code: reason.toUpperCase(), message: reason === 'taken' ? request.t('Another server here uses “{{slug}}”.', { slug }) : request.t('“{{slug}}” can’t be used as a link.', { slug }) })
    try {
      await fastify.db.transaction(async (tx) => {
        const [srv] = await tx.select({ ownerId: servers.ownerId }).from(servers).where(eq(servers.id, serverId)).limit(1)
        // Changing frees the old word at once.
        await tx.delete(invites).where(and(eq(invites.serverId, serverId), eq(invites.vanity, true)))
        await tx.insert(invites).values({ code: slug, serverId, createdById: srv.ownerId, vanity: true })
        await tx.update(servers).set({ vanityChangedAt: new Date() }).where(eq(servers.id, serverId))
      })
    } catch (err) {
      if (isUniqueViolation(err)) return reply.status(409).send({ error: request.t('Conflict'), code: 'TAKEN', message: request.t('Another server here uses “{{slug}}”.', { slug }) })
      throw err
    }
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'access', action: 'invite.vanity', details: { slug, ...(before.slug && { was: before.slug }) } })
    return reply.send({ vanity: await vanityOf(serverId) })
  })

  // Removing it frees the word; it doesn't reset the once-a-day wait.
  fastify.delete('/vanity', { preHandler: manageServer }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const [gone] = await fastify.db.delete(invites).where(and(eq(invites.serverId, serverId), eq(invites.vanity, true))).returning({ code: invites.code })
    if (gone) await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'access', action: 'invite.vanity.remove', details: { slug: gone.code } })
    return reply.status(204).send()
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/invites
  // Everyone's invites with MANAGE_INVITES, otherwise just your own.
  // ----------------------------------------------------------------
  fastify.get('/', {
    preHandler: [requireAuth, rateLimit('inviteList'), requireMember],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const seeAll = can(request.serverAccess!, Permissions.MANAGE_INVITES)

      const rows = await fastify.db
        .select({
          id: invites.id,
          code: invites.code,
          maxUses: invites.maxUses,
          useCount: invites.useCount,
          expiresAt: invites.expiresAt,
          createdAt: invites.createdAt,
          grantsHost: invites.grantsHost,
          forGroup: invites.forGroup,
          creator: { id: user.id, name: user.name },
          channel: { id: channels.id, name: channels.name },
        })
        .from(invites)
        .innerJoin(user, eq(invites.createdById, user.id))
        .leftJoin(channels, eq(invites.channelId, channels.id))
        .where(
          // The server's own link has its own card (0.9.2), not a row here.
          seeAll
            ? and(eq(invites.serverId, serverId), eq(invites.vanity, false), eq(invites.publicJoin, false))
            : and(eq(invites.serverId, serverId), eq(invites.vanity, false), eq(invites.publicJoin, false), eq(invites.createdById, request.user!.id))
        )
        .orderBy(desc(invites.createdAt))

      return reply.send({
        invites: rows.map((row) => {
          const { expired, usedUp } = inviteState(row)
          return { ...row, channel: row.channel?.id ? row.channel : null, expired, usedUp }
        }),
      })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId/invites/:inviteId
  // Revoke. Your own invite, or anyone's with MANAGE_INVITES.
  // ----------------------------------------------------------------
  fastify.delete('/:inviteId', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId, inviteId } = request.params as { serverId: string; inviteId: string }

      const [invite] = await fastify.db
        .select({ createdById: invites.createdById, code: invites.code, useCount: invites.useCount, grantsHost: invites.grantsHost })
        .from(invites)
        .where(and(eq(invites.id, inviteId), eq(invites.serverId, serverId), eq(invites.vanity, false), eq(invites.publicJoin, false)))
        .limit(1)

      if (!invite) {
        return reply.status(404).send({ error: request.t('Not found') })
      }
      // Your own as a member; an instance Admin looking in revokes none, one made while they were a member included.
      const own = invite.createdById === request.user!.id && actsBy(request.serverAccess!, Permissions.MANAGE_INVITES)
      if (!own && !can(request.serverAccess!, Permissions.MANAGE_INVITES)) {
        return reply.status(403).send({ error: request.t('Forbidden') })
      }

      // A Host's host invite revoked before anyone used it is given back (0.9.20): its count goes with it
      if (invite.useCount === 0) await fastify.db.delete(hostInviteCounts).where(eq(hostInviteCounts.inviteId, inviteId))
      await fastify.db.delete(invites).where(eq(invites.id, inviteId))
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'access', action: 'invite.revoke', details: { code: invite.code } })
      if (invite.useCount === 0 && invite.grantsHost) tellMine(fastify, invite.createdById)
      return reply.status(204).send()
    },
  })
}

// ------------------------------------------------------------------
// /api/invites/:code — what someone holding an invite link sees and does.
// ------------------------------------------------------------------
export const inviteRoutes: FastifyPluginAsync = async (fastify) => {
  // Signing up with a server invite joins the server inside Better Auth's
  // after-hook (lib/auth.ts), which can't reach Socket.IO itself.
  const onSignUpJoin = ({ userId, serverId }: { userId: string; serverId: string }) => {
    announceJoin(fastify, userId, serverId, { atSignUp: true }).catch((err) => fastify.log.error({ err }, 'announcing a sign-up join failed'))
  }
  memberEvents.on('joined', onSignUpJoin)
  fastify.addHook('onClose', async () => { memberEvents.off('joined', onSignUpJoin) })

  // ----------------------------------------------------------------
  // GET /api/invites/:code
  // Public preview (no sign-in needed) for the Accept an invite screen.
  // kind 'server': server name, icon, member count and who sent it.
  // kind 'instance': an account on this instance, no server.
  // Unknown codes are 404; known but dead ones are 410 with the reason.
  // ----------------------------------------------------------------
  fastify.get('/:code', { preHandler: rateLimit('invitePreview') }, async (request, reply) => {
    // Codes and words are lowercase; a link typed with capitals still works.
    const code = (request.params as { code: string }).code.toLowerCase()
    if (!InviteCodeSchema.safeParse(code).success) {
      return reply.status(404).send({ error: request.t('Invite not found') })
    }

    const [row] = await fastify.db
      .select({
        code: invites.code,
        vanity: invites.vanity,
        publicJoin: invites.publicJoin,
        serverId: invites.serverId,
        maxUses: invites.maxUses,
        useCount: invites.useCount,
        expiresAt: invites.expiresAt,
        grantsHost: invites.grantsHost,
        id: invites.id,
        createdById: invites.createdById,
        reachesUsers: invites.reachesUsers,
        signUps: invites.signUps,
        server: { name: servers.name, iconUrl: servers.iconUrl, iconColor: servers.iconColor, iconLabel: servers.iconLabel, iconStyle: servers.iconStyle },
        ageRestricted: servers.ageRestricted,
        inviter: { name: user.name },
      })
      .from(invites)
      .leftJoin(servers, eq(invites.serverId, servers.id))
      .innerJoin(user, eq(invites.createdById, user.id))
      .where(eq(invites.code, code))
      .limit(1)

    if (!row || (await vanityLapsed(fastify.db, row)) || (await publicJoinLapsed(fastify.db, row))) {
      return reply.status(404).send({ error: request.t('Invite not found') })
    }
    if (!inviteState(row).usable) {
      return reply.status(410).send({ error: deadInviteMessage(row, request.t) })
    }

    // A host invite opened by someone signed in (0.9.20): whether it makes them a Host (a User, and its maker still may)
    const hostForYou = request.user && row.grantsHost
      ? { hostForYou: !!(await inviteMakesHost(fastify.db, row, true)) && await isPlainUser(fastify.db, request.user.id) }
      : {}

    // An instance invite: an account on this instance, no server.
    if (!row.serverId) {
      return reply.send({
        kind: 'instance',
        invite: { code: row.code, expiresAt: row.expiresAt, grantsHost: row.grantsHost, ...hostForYou },
        instance: { name: instanceName() },
        inviter: row.inviter,
        server: null,
        alreadyMember: false,
      })
    }

    // Demo accounts (0.9.19) left out, as in every count
    const members = await memberCountOf(fastify.db, row.serverId)

    let alreadyMember = false
    let banned: { reason: string | null; expiresAt: string | null } | null = null
    let lockedDown = false
    let tooNewUntil: string | null = null
    let newAccountsPaused = false
    // To someone signed out (0.10.0): Access says this invite makes no account (server invites don't, or it has made
    // as many as it may), so only signing in joins with it
    let noNewAccounts = false
    if (request.user) {
      const [membership] = await fastify.db
        .select({ userId: serverMembers.userId })
        .from(serverMembers)
        .where(and(eq(serverMembers.serverId, row.serverId), eq(serverMembers.userId, request.user.id)))
        .limit(1)
      alreadyMember = !!membership
      // Only you learn that you're banned (3.7), the reason, and when a ban with a length ends (0.9.12).
      // An account too new for a server that asks for older ones is told when it can join.
      if (!alreadyMember) {
        const refusal = await joinRefusal(fastify.db, row.serverId, request.user.id)
        if (refusal?.kind === 'banned') banned = { reason: refusal.reason, expiresAt: refusal.expiresAt }
        if (refusal?.kind === 'too-new') tooNewUntil = refusal.until
        lockedDown = refusal?.kind === 'locked'
      }
    } else {
      // Signed out: a lockdown turns everyone away; the account-age gate only turns away accounts made now, so
      // someone who has an account can still sign in from here.
      const refusal = await signUpRefusal(fastify.db, row.serverId)
      lockedDown = refusal === 'locked'
      newAccountsPaused = refusal === 'too-new'
      noNewAccounts = !!(await signUpRefused(fastify.db, row, await getInstanceSettings(fastify.db)))
    }

    // An 18+ server signed out (0.10.0, S73, fix round 1): its name only, by any invite (its vanity word is its public
    // page's address): no icon, member count or inviter until the visitor signs in
    // (and, fix round 2, to someone signed in who hasn't said they're 18 or older; fix round 4: not to a member, who sees
    // the server already)
    const nameOnly = !!row.ageRestricted && (!request.user || (!alreadyMember && !(await saidAdult(fastify.db, request.user.id))))
    return reply.send({
      kind: 'server',
      invite: { code: row.code, expiresAt: row.expiresAt, grantsHost: row.grantsHost, ...hostForYou },
      server: nameOnly ? { name: row.server!.name, iconUrl: null, iconColor: null, iconLabel: null, iconStyle: null, memberCount: null } : { ...row.server!, memberCount: members },
      inviter: nameOnly ? null : row.inviter,
      alreadyMember,
      banned,
      // Locked down (4.10): not taking new members right now.
      lockedDown,
      // Too new an account (0.9.12): when this one may join
      tooNewUntil,
      // To someone signed out, while the server asks for older accounts: signing up through this invite is paused
      newAccountsPaused,
      noNewAccounts,
    })
  })

  // ----------------------------------------------------------------
  // POST /api/invites/:code/accept
  // Join the server as a member with @everyone. Using up one of the invite's
  // uses is a single conditional UPDATE, so concurrent accepts can't go past
  // maxUses or sneak in after expiry. Accepting a server you're already in
  // doesn't use anything up, which is also how someone who just signed up
  // with this invite (and so already joined) finds their landing channel;
  // nor do the other tabs of someone accepting in several at once (1.0.1):
  // the membership is written first, and only the tab that wrote it takes
  // a use.
  // Instance invites are for signing up only: 409.
  // ----------------------------------------------------------------
  fastify.post('/:code/accept', {
    // A deactivated account can accept too: that brings it back (1.5).
    preHandler: [requireSignedIn, requirePerson, rateLimit('inviteAccept')],
    async handler(request, reply) {
      const code = (request.params as { code: string }).code.toLowerCase()
      if (!InviteCodeSchema.safeParse(code).success) {
        return reply.status(404).send({ error: request.t('Invite not found') })
      }
      const userId = request.user!.id
      // An Admin's deactivation isn't undone by an invite: only an Admin can.
      if (request.user!.deactivatedAt && await deactivatedByAdmin(fastify, userId)) {
        return reply.status(403).send({ error: request.t('Deactivated by an Admin'), message: request.t('An Admin deactivated your account. Only an Admin can bring it back.'), code: 'DEACTIVATED_BY_ADMIN' })
      }
      // This device's mark, if the join brought it (0.9.18, part four): kept first, so the join is matched with it
      await deviceFromJoin(fastify, request)

      // What the join asks of the server and the person, read before the transaction (0.10.0 F9a fix round 1, as
      // lib/publicServers and routes/discordRoles do): asked on fastify.db inside it, each accept held one connection and
      // waited for a second, so ten at once (the pool's size) held every connection and the API answered nobody again.
      // Nothing here locks those rows, so the transaction would have read them no more freshly. The answers are the
      // invite's read here: one whose code is another invite's by the time the transaction reads it (a vanity link moved
      // to another server in between) is answered as no invite, so one server's answers never let someone into another
      const [ahead] = await fastify.db.select({ id: invites.id, vanity: invites.vanity, publicJoin: invites.publicJoin, serverId: invites.serverId }).from(invites).where(eq(invites.code, code)).limit(1)
      const lapsed = !!ahead && ((await vanityLapsed(fastify.db, ahead)) || (await publicJoinLapsed(fastify.db, ahead)))
      const notAdult = !!ahead?.serverId && (await adultOnlyRefuses(fastify.db, ahead.serverId, userId))

      const outcome = await fastify.db.transaction(async (tx) => {
        const [invite] = await tx.select().from(invites).where(eq(invites.code, code)).limit(1)
        if (!invite || !ahead || invite.id !== ahead.id || lapsed) return { status: 404 as const, error: request.t('Invite not found') }
        const serverId = invite.serverId
        // A host invite also makes a User who already has an account a Host (0.9.20), using it up as a sign-up would
        // (Only one made since 0.9.20: one made before makes only a new account a Host)
        const hostBy = invite.grantsHost && (await isPlainUser(tx, userId)) ? await inviteMakesHost(tx, invite, true) : null
        const becomeHost = async () => !!(await makeHost(tx, {
          userId, how: 'invite', byId: invite.createdById, byHostInvite: hostBy!.byHostInvite, inviteCode: invite.code, actorId: userId,
          ...(serverId && { details: { server: (await tx.select({ name: servers.name }).from(servers).where(eq(servers.id, serverId)).limit(1))[0]?.name ?? null } }),
        }))
        const usedUp = { status: 410 as const, error: deadInviteMessage(invite, request.t) }
        const claim = async () => { if (!(await claimInvite(tx, invite.id))) throw new UsedUp(deadInviteMessage(invite, request.t)) }
        // (a use only for the tab that made them a Host, 1.0.1; their others, waiting for it, find they are one)
        const hostWithUse = async () => { if (await becomeHost()) await claim() }
        if (!serverId) {
          if (hostBy) {
            if (!inviteState(invite).usable) return usedUp
            await hostWithUse()
            return { status: 200 as const, serverId: null, channelId: null, alreadyMember: false, host: true }
          }
          return { status: 409 as const, error: request.t('This invite is for creating an account, and you already have one.') }
        }

        const isMember = async () => (await tx
          .select({ userId: serverMembers.userId })
          .from(serverMembers)
          .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId)))
          .limit(1)).length > 0
        const asMember = async () => {
          if (hostBy) {
            if (!inviteState(invite).usable) return usedUp
            await hostWithUse()
          }
          return { status: 200 as const, serverId, channelId: await landingChannel(tx, invite), alreadyMember: true, ...(hostBy && { host: true }) }
        }
        if (await isMember()) return asMember()
        // Joining this server again and again (0.10.0): each join is told to everyone in it
        const wait = await rejoinRefused(fastify, serverId, userId)
        if (wait) return { status: 429 as const, error: '', wait }
        // A ban blocks every invite to that server until it's lifted or ends; a lockdown (4.10) and the
        // account-age gate (0.9.12) turn newcomers away for a while.
        const refusal = await joinRefusal(tx, serverId, userId)
        if (refusal?.kind === 'banned') return { status: 403 as const, error: refusalMessage(refusal, request.t), banned: { reason: refusal.reason, expiresAt: refusal.expiresAt } }
        if (refusal?.kind === 'locked') return { status: 423 as const, error: refusalMessage(refusal, request.t) }
        if (refusal?.kind === 'too-new') return { status: 423 as const, error: refusalMessage(refusal, request.t), code: 'ACCOUNT_TOO_NEW', until: refusal.until }

        // The place this account's own sign-up took through this invite (fix round 5): its alone, used up or expired
        // since; no second use is taken, and joining clears it
        if (await heldJoinFor(tx, userId, invite.id)) {
          if (notAdult) return { status: 403 as const, error: request.t(SAY_ADULT), code: 'SAY_ADULT', until: null }
          const joined = await addMember(tx, userId, serverId, invite.code)
          return { status: 200 as const, serverId, channelId: await landingChannel(tx, invite), alreadyMember: !joined }
        }
        // An 18+ server (fix rounds 3 and 4): not before the account has said it's 18 or older; asked of a live invite
        // only, so a dead one answers 410 whatever server it's for (a member already landed above)
        // (one used up that another tab of theirs has just joined with, by the place held for them: they're in)
        if (!inviteState(invite).usable) return (await isMember()) ? asMember() : usedUp
        if (notAdult) return { status: 403 as const, error: request.t(SAY_ADULT), code: 'SAY_ADULT', until: null }
        // The membership first, then the use (1.0.1): another tab's accept waits here, and then finds them a member
        if (!(await addMember(tx, userId, serverId, invite.code))) return asMember()
        await claim()
        const host = hostBy ? await becomeHost() : false
        return { status: 200 as const, serverId, channelId: await landingChannel(tx, invite), alreadyMember: false, ...(host && { host: true }) }
      }).catch((err: unknown) => {
        if (err instanceof UsedUp) return { status: 410 as const, error: err.message }
        throw err
      })

      if (outcome.status === 429) return waitAnswer(reply, outcome.wait)
      if (outcome.status !== 200) {
        return reply.status(outcome.status).send({ error: outcome.error, ...('banned' in outcome && { banned: outcome.banned }), ...('code' in outcome && { code: outcome.code, until: outcome.until }) })
      }
      // Opening an invite reactivates the whole account: every server, role
      // and DM, not only this server.
      if (request.user!.deactivatedAt) await reactivate(fastify, userId)
      // A Host now (0.9.20): their tabs refetch what they may do, and an open request of theirs closed with it
      if ('host' in outcome && outcome.host) { tellMine(fastify, userId); hostingChanged(fastify) }
      if (!outcome.serverId) return reply.send({ serverId: null, channelId: null, alreadyMember: false, host: true })
      if (!outcome.alreadyMember) {
        await announceJoin(fastify, userId, outcome.serverId)
        // A server moved from Discord (0.9.10): the roles that follow them, in the background.
        syncDiscordRoles(fastify.db, fastify.auth.api, userId, [outcome.serverId]).catch((err) => fastify.log.error({ err }, 'looking at Discord roles after a join failed'))
      }
      return reply.send({ serverId: outcome.serverId, channelId: outcome.channelId, alreadyMember: outcome.alreadyMember, ...('host' in outcome && outcome.host && { host: true }) })
    },
  })
}
