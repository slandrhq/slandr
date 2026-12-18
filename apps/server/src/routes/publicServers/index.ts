import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { errorWords } from '../../lib/i18n.js'
import { InstancePermissions, Permissions, PublicActionSchema, PublicDecisionSchema, PublicMarkSchema, hasInstanceAccess, type InstanceAccess, issueWords } from '@slandr/shared'
import { eq } from 'drizzle-orm'
import { servers } from '../../db/index.js'
import { requireAuth, requireInstancePermission, requirePerson, requireSignedIn } from '../../middleware/requireAuth.js'
import { requirePermission } from '../../middleware/serverAccess.js'
import { adminPublicList, changePublic, forgetPublicServers, decidePublic, joinPublicServer, listPublicServers, publicServerCard, publicState, PublicRefused } from '../../lib/publicServers.js'
import { announceJoin } from '../invites/index.js'
import { audit } from '../../lib/audit.js'
import { rateLimit, waitAnswer } from '../../lib/rateLimit.js'
import { deactivatedByAdmin, reactivate } from '../../lib/deactivation.js'
import { syncDiscordRoles } from '../../lib/discordRoles.js'
import { deviceFromJoin } from '../../lib/evasion.js'

const refused = (request: FastifyRequest, reply: FastifyReply, err: unknown) => {
  if (err instanceof PublicRefused) {
    if ('wait' in err) return waitAnswer(reply, (err as { wait: number }).wait)
    const words = errorWords(err, request.t)
    return reply.status(err.status).send({ error: words, message: words, ...('banned' in err && { banned: (err as { banned: unknown }).banned }), ...('code' in err && { code: (err as { code: string }).code }) })
  }
  throw err
}
const UUID = /^[0-9a-f-]{36}$/

// ------------------------------------------------------------------
// /api/public-servers — Find a server (0.9.10): the servers anyone on the
// instance can join without an invite; signed out too, for the front page.
// ------------------------------------------------------------------
export const publicServerRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/', { preHandler: [rateLimit('invitePreview')] }, async (request, reply) => {
    const q = (request.query as { q?: unknown })?.q
    return reply.send({ servers: await listPublicServers(fastify.db, { userId: request.user?.id ?? null, q: typeof q === 'string' ? q : '' }) })
  })

  // One server's page: its card, by its id or its own word, signed in or out.
  // (The param isn't called serverId: every serverId param is held to a UUID before any route.)
  fastify.get('/:key', { preHandler: [rateLimit('invitePreview')] }, async (request, reply) => {
    const { key } = request.params as { key: string }
    const card = /^[A-Za-z0-9-]{1,64}$/.test(key) ? await publicServerCard(fastify.db, key, request.user?.id ?? null) : null
    if (!card) return reply.status(404).send({ error: request.t('Not found'), message: request.t('That server isn’t public.') })
    return reply.send({ server: card })
  })

  // Join one. A deactivated account can, which brings it back, as an invite does.
  fastify.post('/:serverId/join', { preHandler: [requireSignedIn, requirePerson, rateLimit('inviteAccept')] }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    if (!UUID.test(serverId)) return reply.status(404).send({ error: request.t('Not found') })
    const userId = request.user!.id
    if (request.user!.deactivatedAt && await deactivatedByAdmin(fastify, userId)) {
      return reply.status(403).send({ error: request.t('Deactivated by an Admin'), message: request.t('An Admin deactivated your account. Only an Admin can bring it back.'), code: 'DEACTIVATED_BY_ADMIN' })
    }
    // This device's mark, if the join brought it (0.9.18, part four): kept first, so the join is matched with it
    await deviceFromJoin(fastify, request)
    try {
      const joined = await joinPublicServer(fastify, userId, serverId)
      if (request.user!.deactivatedAt) await reactivate(fastify, userId)
      if (!joined.alreadyMember) {
        await announceJoin(fastify, userId, serverId, { via: 'public' })
        syncDiscordRoles(fastify.db, fastify.auth.api, userId, [serverId]).catch((err) => fastify.log.error({ err }, 'looking at Discord roles after a join failed'))
      }
      return reply.send(joined)
    } catch (err) { return refused(request, reply, err) }
  })
}

// ------------------------------------------------------------------
// /api/servers/:serverId/public — the Principal's side (Manage server)
// ------------------------------------------------------------------
export const serverPublicRoutes: FastifyPluginAsync = async (fastify) => {
  const manage = [requireAuth, requirePermission(Permissions.MANAGE_SERVER)]
  // The Principal who holds Public servers decides for their own server (0.9.18, part five: the Principal only; someone else
  // with Manage server there asks, as anyone does)
  const decides = (instance: InstanceAccess | null | undefined, isOwner: boolean | undefined) => !!isOwner && hasInstanceAccess(instance, InstancePermissions.PUBLIC_SERVERS)
  fastify.get('/', { preHandler: manage }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    return reply.send({ public: await publicState(fastify.db, serverId, decides(request.user!.instance, request.serverAccess?.isOwner)) })
  })
  fastify.put('/', { preHandler: manage }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const parsed = PublicActionSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)) })
    try {
      if (parsed.data.action) await changePublic(fastify, serverId, request.user!.id, parsed.data.action, decides(request.user!.instance, request.serverAccess?.isOwner))
      if (parsed.data.showMemberCount !== undefined) await fastify.db.update(servers).set({ showMemberCount: parsed.data.showMemberCount }).where(eq(servers.id, serverId))
      return reply.send({ public: await publicState(fastify.db, serverId, decides(request.user!.instance, request.serverAccess?.isOwner)) })
    } catch (err) { return refused(request, reply, err) }
  })
}

// ------------------------------------------------------------------
// /api/instance/public-servers — the Admin's side (Public servers)
// ------------------------------------------------------------------
export const adminPublicServerRoutes: FastifyPluginAsync = async (fastify) => {
  const guard = [requireInstancePermission(InstancePermissions.PUBLIC_SERVERS)]
  fastify.get('/', { preHandler: guard }, async (_request, reply) => reply.send(await adminPublicList(fastify.db)))
  for (const decision of ['approve', 'decline', 'remove'] as const) {
    fastify.post(`/:serverId/${decision}`, { preHandler: guard }, async (request, reply) => {
      const { serverId } = request.params as { serverId: string }
      if (!UUID.test(serverId)) return reply.status(404).send({ error: request.t('Not found') })
      const parsed = PublicDecisionSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('A reason is up to 500 characters.') })
      try {
        await decidePublic(fastify, serverId, request.user!.id, decision, parsed.data.note?.trim() || null)
        return reply.send(await adminPublicList(fastify.db))
      } catch (err) { return refused(request, reply, err) }
    })
  }
  // Age-restricted: off the signed-out front page.
  fastify.put('/:serverId', { preHandler: guard }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const parsed = PublicMarkSchema.safeParse(request.body ?? {})
    if (!UUID.test(serverId) || !parsed.success) return reply.status(400).send({ error: request.t('Validation failed') })
    const [s] = await fastify.db.update(servers).set({ ageRestricted: parsed.data.ageRestricted }).where(eq(servers.id, serverId)).returning({ name: servers.name })
    if (!s) return reply.status(404).send({ error: request.t('Not found') })
    await audit(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.public.age-restricted', details: { server: s.name, on: parsed.data.ageRestricted } })
    // Whether visitors get a front page may have changed with it (0.9.19: the only listed server, now age-restricted): the open tabs hear it
    forgetPublicServers()
    return reply.send(await adminPublicList(fastify.db))
  })
}
