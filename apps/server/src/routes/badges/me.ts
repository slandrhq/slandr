import type { FastifyPluginAsync } from 'fastify'
import { and, desc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm'
import { BUILTIN_BADGES, HideBadgeSchema, canOpenInstanceAdmin, type BadgeNews, issueWords } from '@slandr/shared'
import { badgeHidden, badgeHolders, badges, serverMembers, servers, user } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { announceBadges, badgelessSql, badgesOf } from '../../lib/badges.js'
import { getInstanceAccess } from '../../lib/instanceAccess.js'
import { instanceName } from '../../lib/instance.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Your own badges (0.9.19, part nine), at /api/users/me/badges: Profile → Your badges (the instance's, and a server's
 * under In a server), keeping one off your card, and the dashboard's line when you were given one (no notification:
 * the line says it the next time you open your dashboard, then it's seen).
 */
const myBadgeRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /?server=<id> — every badge you hold, the hidden ones marked: the instance's, and a server's you're in after them
  fastify.get<{ Querystring: { server?: string } }>('/', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const serverId = request.query.server || null
      if (serverId) {
        const [member] = UUID_RE.test(serverId)
          ? await fastify.db.select({ id: serverMembers.userId }).from(serverMembers).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, me))).limit(1)
          : []
        if (!member) return reply.status(404).send({ error: request.t('Not found') })
      }
      return reply.send({ badges: await badgesOf(fastify.db, me, { serverId, withHidden: true, t: request.t }) })
    },
  })

  // PUT /:badgeId/hidden — { hidden }: keep a badge you hold off your card, or show it again. Staff shows while it's yours.
  fastify.put('/:badgeId/hidden', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const { badgeId } = request.params as { badgeId: string }
      const body = HideBadgeSchema.safeParse(request.body ?? {})
      if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (body.error.issues[0] && issueWords(body.error.issues[0], request.t)) ?? request.t('Say whether to hide it') })
      if (!UUID_RE.test(badgeId)) return reply.status(404).send({ error: request.t('Not found') })
      const [row] = await fastify.db.select({ id: badges.id, serverId: badges.serverId, builtin: badges.builtin }).from(badges).where(eq(badges.id, badgeId)).limit(1)
      if (!row) return reply.status(404).send({ error: request.t('Not found') })
      if (row.builtin === 'staff') {
        const access = await getInstanceAccess(fastify.db, me)
        if (canOpenInstanceAdmin(access)) {
          return reply.status(409).send({ error: request.t('Conflict'), code: 'STAFF_SHOWN', message: access!.isCreator
            ? request.t('Staff shows on your card while you hold the Creator’s place: it tells people who helps run {{instance}}.', { instance: instanceName() })
            : request.t('Staff shows on your card while you hold the {{role}} role: it tells people who helps run {{instance}}.', { role: access!.role?.name ?? '', instance: instanceName() }) })
        }
      }
      // Only a badge that's yours (a server's: while you're in that server)
      const mine = (await badgesOf(fastify.db, me, { serverId: row.serverId, withHidden: true })).some((b) => b.id === row.id)
      if (!mine) return reply.status(404).send({ error: request.t('Not found') })
      if (body.data.hidden) await fastify.db.insert(badgeHidden).values({ userId: me, badgeId: row.id }).onConflictDoNothing()
      else await fastify.db.delete(badgeHidden).where(and(eq(badgeHidden.userId, me), eq(badgeHidden.badgeId, row.id)))
      await announceBadges(fastify, { serverId: row.serverId, userIds: [me] })
      return reply.send({ id: row.id, hidden: body.data.hidden })
    },
  })

  // GET /news — badges given to you that you haven't seen yet (not those you gave yourself), newest first
  fastify.get('/news', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const rows = await fastify.db
        .select({ id: badges.id, name: badges.name, builtin: badges.builtin, serverId: badges.serverId, serverName: servers.name, givenAt: badgeHolders.givenAt })
        .from(badgeHolders).innerJoin(badges, eq(badges.id, badgeHolders.badgeId)).innerJoin(user, eq(user.id, badgeHolders.userId))
        .leftJoin(servers, eq(servers.id, badges.serverId))
        .where(and(
          eq(badgeHolders.userId, me), isNull(badgeHolders.seenAt), eq(badges.enabled, true), sql`not ${badgelessSql()}`,
          or(isNull(badgeHolders.givenBy), ne(badgeHolders.givenBy, me)),
        ))
        .orderBy(desc(badgeHolders.givenAt))
      const news: BadgeNews[] = rows.map((r) => ({
        id: r.id, name: r.builtin ? request.t(BUILTIN_BADGES[r.builtin].name) : r.name, serverId: r.serverId,
        from: r.serverId ? r.serverName ?? request.t('A server') : instanceName(), givenAt: r.givenAt.toISOString(),
      }))
      return reply.send({ news })
    },
  })

  // POST /seen — { ids? }: your dashboard showed them, no longer news. With `ids`, only those badges, so one given while
  // the line was up is still said next time; without, everything waiting
  fastify.post('/seen', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const ids = (request.body as { ids?: unknown } | undefined)?.ids
      if (ids !== undefined && (!Array.isArray(ids) || ids.length > 500 || !ids.every((i) => typeof i === 'string' && UUID_RE.test(i)))) {
        return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('ids is a list of badge ids') })
      }
      const which = Array.isArray(ids) ? (ids.length ? inArray(badgeHolders.badgeId, ids as string[]) : sql`false`) : undefined
      const seen = await fastify.db.update(badgeHolders).set({ seenAt: new Date() })
        .where(and(eq(badgeHolders.userId, request.user!.id), isNull(badgeHolders.seenAt), which)).returning({ id: badgeHolders.badgeId })
      return reply.send({ seen: seen.length })
    },
  })
}

export default myBadgeRoutes
