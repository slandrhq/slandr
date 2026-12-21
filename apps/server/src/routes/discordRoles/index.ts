import type { FastifyPluginAsync } from 'fastify'
import { and, eq } from 'drizzle-orm'
import { servers, serverMembers, type DiscordRolesLook } from '../../db/index.js'
import { requireAuth, requirePerson, requireSignedIn } from '../../middleware/requireAuth.js'
import { requireMember } from '../../middleware/serverAccess.js'
import { CommunitiesRefused, discordAccount, discordRoleEvents, discordRolesView, findCommunities, inItOnDiscord, syncDiscordRoles } from '../../lib/discordRoles.js'
import { addMember, landingChannel } from '../../lib/invites.js'
import { announceJoin } from '../invites/index.js'
import { joinRefusal, refusalMessage, rejoinRefused } from '../../lib/raids.js'
import { rateLimit, waitAnswer } from '../../lib/rateLimit.js'
import { rolesChanged } from '../roles/index.js'
import { deviceFromJoin } from '../../lib/evasion.js'
import { deactivatedByAdmin, reactivate } from '../../lib/deactivation.js'
import { errorWords } from '../../lib/i18n.js'
import { SAY_ADULT, adultOnlyRefuses } from '../../lib/adultOnly.js'

// ------------------------------------------------------------------
// Roles that follow people from Discord (0.9.10): Security's look at it,
// Check my Discord roles again, and a server's welcome page's band.
// ------------------------------------------------------------------
export const discordRoleRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/users/me/discord-roles', { preHandler: [requireSignedIn] }, async (request, reply) => {
    return reply.send(await discordRolesView(fastify.db, request.user!.id))
  })
  // Check again: Discord is asked about each imported server this person is in, now.
  fastify.post('/users/me/discord-roles', { preHandler: [requireSignedIn, requirePerson, rateLimit('discordRoles')] }, async (request, reply) => {
    const userId = request.user!.id
    const linked = await discordAccount(fastify.db, userId)
    if (!linked) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Connect Discord to this account first.'), code: 'NOT_CONNECTED' })
    const outcomes = await syncDiscordRoles(fastify.db, fastify.auth.api, userId)
    return reply.send({ ...(await discordRolesView(fastify.db, userId)), granted: outcomes.flatMap((o) => (o.granted.length ? [{ serverId: o.serverId, name: o.name, roles: o.look?.roles ?? [] }] : [])) })
  })
  // The welcome page's band: whether this server came from Discord, and what the last look found for you.
  fastify.get<{ Params: { serverId: string } }>('/servers/:serverId/discord-roles', { preHandler: [requireAuth, requireMember] }, async (request, reply) => {
    const { serverId } = request.params
    const [s] = await fastify.db.select({ guild: servers.discordGuildId }).from(servers).where(eq(servers.id, serverId)).limit(1)
    if (!s?.guild) return reply.send({ imported: false, connected: false, hasScope: false, look: null })
    const [me] = await fastify.db.select({ look: serverMembers.discordRoles }).from(serverMembers).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, request.user!.id))).limit(1)
    const linked = await discordAccount(fastify.db, request.user!.id)
    return reply.send({ imported: true, connected: !!linked, hasScope: !!linked?.hasScope, look: (me?.look ?? null) as DiscordRolesLook | null })
  })
  // Find my communities from Discord: the servers here that came from Discord servers this person is in.
  // Discord's list is asked for now and compared, never kept.
  fastify.post('/users/me/discord-communities', { preHandler: [requireSignedIn, requirePerson, rateLimit('discordRoles')] }, async (request, reply) => {
    try {
      return reply.send(await findCommunities(fastify.db, fastify.auth.api, request.user!.id))
    } catch (err) {
      if (err instanceof CommunitiesRefused) return reply.status(err.code === 'DISCORD' ? 502 : 409).send({ error: request.t('Refused'), message: errorWords(err, request.t), code: err.code })
      throw err
    }
  })
  // Join one of them, public or not: they're in it on Discord, which is asked once more right now.
  fastify.post<{ Params: { serverId: string } }>('/users/me/discord-communities/:serverId/join', { preHandler: [requireSignedIn, requirePerson, rateLimit('inviteAccept')] }, async (request, reply) => {
    const userId = request.user!.id, { serverId } = request.params
    // An Admin's deactivation isn't undone by a join (0.10.0 F9, S58): refused before Discord is asked, as an invite's and
    // a public server's are; a deactivation of one's own is, after the join, below
    if (request.user!.deactivatedAt && await deactivatedByAdmin(fastify, userId)) {
      return reply.status(403).send({ error: request.t('Deactivated by an Admin'), message: request.t('An Admin deactivated your account. Only an Admin can bring it back.'), code: 'DEACTIVATED_BY_ADMIN' })
    }
    if (!(await inItOnDiscord(fastify.db, fastify.auth.api, userId, serverId))) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Discord doesn’t say you’re in that server.') })
    // An 18+ server (fix round 3): not before the account has said it's 18 or older
    const [already] = await fastify.db.select({ userId: serverMembers.userId }).from(serverMembers).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1)
    if (!already && (await adultOnlyRefuses(fastify.db, serverId, userId))) return reply.status(403).send({ error: request.t(SAY_ADULT), message: request.t(SAY_ADULT), code: 'SAY_ADULT' })
    // This device's mark, if the join brought it (0.9.18, part four): kept first, so the join is matched with it
    await deviceFromJoin(fastify, request)
    const outcome = await fastify.db.transaction(async (tx) => {
      const [existing] = await tx.select({ userId: serverMembers.userId }).from(serverMembers).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1)
      if (existing) return { channelId: await landingChannel(tx, { serverId, channelId: null }), alreadyMember: true }
      const wait = await rejoinRefused(fastify, serverId, userId)
      if (wait) return { wait }
      const refusal = await joinRefusal(tx, serverId, userId)
      if (refusal?.kind === 'banned') return { banned: { reason: refusal.reason, expiresAt: refusal.expiresAt } }
      if (refusal) return { refused: refusalMessage(refusal, request.t) }
      // (false when another tab of theirs joined at the same moment, 1.0.1: announced once, by that one)
      const joined = await addMember(tx, userId, serverId)
      return { channelId: await landingChannel(tx, { serverId, channelId: null }), alreadyMember: !joined }
    })
    if ('wait' in outcome && outcome.wait) return waitAnswer(reply, outcome.wait)
    if ('banned' in outcome) return reply.status(403).send({ error: request.t("You're banned from this server."), banned: outcome.banned })
    if ('refused' in outcome) return reply.status(423).send({ error: outcome.refused })
    // Joining brings a deactivated account back, the whole of it, as an invite does (an Admin's was refused above)
    if (request.user!.deactivatedAt) await reactivate(fastify, userId)
    if (!outcome.alreadyMember) {
      await announceJoin(fastify, userId, serverId, { via: 'discord' })
      syncDiscordRoles(fastify.db, fastify.auth.api, userId, [serverId]).catch((err) => fastify.log.error({ err }, 'looking at Discord roles after a join failed'))
    }
    return reply.send({ serverId, channelId: outcome.channelId, alreadyMember: outcome.alreadyMember })
  })
  // What was granted reaches the server's members list as any role change does.
  const onGranted = ({ serverId }: { userId: string; serverId: string; roleIds: string[] }) => {
    rolesChanged(fastify, serverId, true).catch((err) => fastify.log.error({ err }, 'announcing Discord roles failed'))
  }
  discordRoleEvents.on('granted', onGranted)
  fastify.addHook('onClose', async () => { discordRoleEvents.off('granted', onGranted) })
}
