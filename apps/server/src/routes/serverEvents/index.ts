import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, count, eq, gt, sql } from 'drizzle-orm'
import { CreateEventSchema, EVENTS_PER_SERVER, Permissions, UpdateEventSchema, issueWords } from '@slandr/shared'
import { channels, serverEventInterest, serverEvents } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requireMember, requireMembership } from '../../middleware/serverAccess.js'
import { can, visibleChannelsSql } from '../../lib/access.js'
import { nameRefusal, pausedWords } from '../../lib/safety.js'
import { auditServer } from '../../lib/audit.js'
import { canEditEvent, describeEvents, eventsChanged, interestChanged, listEvents } from '../../lib/serverEvents.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Params = { serverId: string }

// ------------------------------------------------------------------
// Scheduled events (0.9.11). Mounted at /api/servers/:serverId/events.
//   GET    /                 coming up, happening, or ended within a day
//   GET    /?include=past    the ended ones too (Manage events)
//   POST   /                 make one (Create events)
//   GET    /:eventId         one, with a few of the people interested
//   PATCH  /:eventId         change it (your own with Create events; anyone's with Manage events)
//   DELETE /:eventId         cancel it (the same)
//   PUT    /:eventId/interest { interested }
// ------------------------------------------------------------------
const serverEventRoutes: FastifyPluginAsync = async (fastify) => {
  const member = [requireAuth, requireMember]

  /** Where an event is: a stage or a voice channel of this server that its maker can see, matching its kind. Its words if not. */
  async function placeProblem(request: FastifyRequest, e: { kind: string; channelId?: string | null }): Promise<string | null> {
    if (e.kind === 'place') return null
    const { serverId } = request.params as Params
    const [channel] = e.channelId
      ? await fastify.db.select({ type: channels.type }).from(channels).where(and(eq(channels.id, e.channelId), visibleChannelsSql(request.serverAccess!, request.user!.id, serverId))).limit(1)
      : []
    if (!channel) return request.t('No such channel here.')
    return channel.type === e.kind ? null : e.kind === 'stage' ? request.t('That isn’t a stage.') : request.t('That isn’t a voice channel.')
  }
  async function eventOf(request: FastifyRequest, reply: FastifyReply) {
    const { serverId, eventId } = request.params as Params & { eventId: string }
    const [row] = UUID.test(eventId) ? await fastify.db.select().from(serverEvents).where(and(eq(serverEvents.id, eventId), eq(serverEvents.serverId, serverId))).limit(1) : []
    const [seen] = row ? await describeEvents(fastify, serverId, request.user!.id, request.serverAccess!, [row], true) : []
    if (!row || !seen) { reply.status(404).send({ error: request.t('Not found') }); return null }
    return { row, seen }
  }

  // ?include=past (0.9.19): ended ones too, for whoever holds Manage events (the seed tool, which moves its own on)
  fastify.get<{ Params: Params; Querystring: { include?: string } }>('/', { preHandler: member }, async (request, reply) => {
    const { serverId } = request.params
    const past = request.query.include === 'past'
    if (past && !can(request.serverAccess!, Permissions.MANAGE_EVENTS)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Ended events are listed for Manage events.') })
    return reply.send({ events: await listEvents(fastify, serverId, request.user!.id, request.serverAccess!, { past }), canCreate: can(request.serverAccess!, Permissions.CREATE_EVENTS) })
  })

  fastify.post<{ Params: Params }>('/', { preHandler: member }, async (request, reply) => {
    const { serverId } = request.params
    if (!can(request.serverAccess!, Permissions.CREATE_EVENTS)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Your roles here don’t include Create events.') })
    // Posting paused by an instance Admin (0.9.21): no new events either, but from an Admin looking in
    const paused = request.serverAccess!.adminView ? null : await pausedWords(fastify, serverId, request.t)
    if (paused) return reply.status(403).send({ error: request.t('Forbidden'), code: 'PAUSED', message: paused })
    const body = CreateEventSchema.safeParse(request.body ?? {})
    if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: body.error.flatten((i) => issueWords(i, request.t)), message: (body.error.issues[0] && issueWords(body.error.issues[0], request.t)) })
    const e = body.data
    if (new Date(e.endsAt ?? e.startsAt).getTime() < Date.now() - 60_000) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('That time has passed.') })
    const problem = await placeProblem(request, e)
    if (problem) return reply.status(400).send({ error: request.t('Bad request'), message: problem })
    const refused = await nameRefusal(fastify, { serverId, userId: request.user!.id, texts: [e.name, e.description, e.place], what: 'event', t: request.t })
    if (refused) return reply.status(403).send({ error: request.t('Forbidden'), message: refused, code: 'WORD_FILTER' })
    const [{ n }] = await fastify.db.select({ n: count() }).from(serverEvents).where(and(eq(serverEvents.serverId, serverId), gt(serverEvents.startsAt, sql`now()`)))
    if (n >= EVENTS_PER_SERVER) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('A server keeps {{max}} events coming up at most.', { max: EVENTS_PER_SERVER }) })
    const [row] = await fastify.db.insert(serverEvents).values({
      serverId, createdBy: request.user!.id, name: e.name, description: e.description, startsAt: new Date(e.startsAt), endsAt: e.endsAt ? new Date(e.endsAt) : null,
      kind: e.kind, channelId: e.kind === 'place' ? null : e.channelId!, place: e.kind === 'place' ? e.place! : null,
    }).returning()
    // Whoever makes it is interested in it.
    await fastify.db.insert(serverEventInterest).values({ eventId: row.id, userId: request.user!.id })
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'event.create', details: { event: row.name } })
    eventsChanged(fastify, serverId)
    return reply.status(201).send({ event: (await describeEvents(fastify, serverId, request.user!.id, request.serverAccess!, [row], true))[0] })
  })

  fastify.get<{ Params: Params & { eventId: string } }>('/:eventId', { preHandler: member }, async (request, reply) => {
    const found = await eventOf(request, reply)
    return found && reply.send({ event: found.seen })
  })

  fastify.patch<{ Params: Params & { eventId: string } }>('/:eventId', { preHandler: member }, async (request, reply) => {
    const found = await eventOf(request, reply)
    if (!found) return
    const { serverId } = request.params
    if (!canEditEvent(request.serverAccess!, found.row, request.user!.id)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Changing an event that isn’t yours takes Manage events.') })
    const paused = request.serverAccess!.adminView ? null : await pausedWords(fastify, serverId, request.t)
    if (paused) return reply.status(403).send({ error: request.t('Forbidden'), code: 'PAUSED', message: paused })
    const body = UpdateEventSchema.safeParse(request.body ?? {})
    if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: body.error.flatten((i) => issueWords(i, request.t)) })
    const next = { kind: found.row.kind, channelId: found.row.channelId, place: found.row.place, startsAt: found.row.startsAt.toISOString(), endsAt: found.row.endsAt?.toISOString() ?? null, ...body.data }
    if (next.kind === 'place' && !next.place) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Say where it is.') })
    if (next.endsAt && new Date(next.endsAt) <= new Date(next.startsAt)) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('It ends before it starts.') })
    const problem = await placeProblem(request, next)
    if (problem) return reply.status(400).send({ error: request.t('Bad request'), message: problem })
    if (body.data.name !== undefined || body.data.description !== undefined || body.data.place !== undefined) {
      const refused = await nameRefusal(fastify, { serverId, userId: request.user!.id, texts: [body.data.name, body.data.description, body.data.place], what: 'event', t: request.t })
      if (refused) return reply.status(403).send({ error: request.t('Forbidden'), message: refused, code: 'WORD_FILTER' })
    }
    const moved = new Date(next.startsAt).getTime() !== found.row.startsAt.getTime()
    const [row] = await fastify.db.update(serverEvents).set({
      ...(body.data.name !== undefined && { name: body.data.name }), ...(body.data.description !== undefined && { description: body.data.description }),
      startsAt: new Date(next.startsAt), endsAt: next.endsAt ? new Date(next.endsAt) : null, kind: next.kind,
      channelId: next.kind === 'place' ? null : next.channelId, place: next.kind === 'place' ? next.place : null,
      // Moved to a later time: its people are told again when that comes
      ...(moved && new Date(next.startsAt).getTime() > Date.now() && { notifiedAt: null }),
    }).where(eq(serverEvents.id, found.row.id)).returning()
    eventsChanged(fastify, serverId)
    return reply.send({ event: (await describeEvents(fastify, serverId, request.user!.id, request.serverAccess!, [row], true))[0] })
  })

  fastify.delete<{ Params: Params & { eventId: string } }>('/:eventId', { preHandler: member }, async (request, reply) => {
    const found = await eventOf(request, reply)
    if (!found) return
    const { serverId } = request.params
    if (!canEditEvent(request.serverAccess!, found.row, request.user!.id)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Cancelling an event that isn’t yours takes Manage events.') })
    await fastify.db.delete(serverEvents).where(eq(serverEvents.id, found.row.id))
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'event.cancel', targetUserId: found.row.createdBy ?? undefined, details: { event: found.row.name } })
    eventsChanged(fastify, serverId)
    return reply.status(204).send()
  })

  // A member's own: an instance Admin looking in isn't coming, isn't counted and isn't told when it starts.
  fastify.put<{ Params: Params & { eventId: string } }>('/:eventId/interest', { preHandler: [requireAuth, requireMembership] }, async (request, reply) => {
    const found = await eventOf(request, reply)
    if (!found) return
    const interested = (request.body as { interested?: unknown } | null)?.interested
    if (typeof interested !== 'boolean') return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('interested must be true or false') })
    if (interested) await fastify.db.insert(serverEventInterest).values({ eventId: found.row.id, userId: request.user!.id }).onConflictDoNothing()
    else await fastify.db.delete(serverEventInterest).where(and(eq(serverEventInterest.eventId, found.row.id), eq(serverEventInterest.userId, request.user!.id)))
    const [event] = await describeEvents(fastify, request.params.serverId, request.user!.id, request.serverAccess!, [found.row], true)
    await interestChanged(fastify, found.row, event.interested)
    return reply.send({ event })
  })
}

export default serverEventRoutes
