import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, count, eq, sql } from 'drizzle-orm'
import { CreateOutgoingWebhookSchema, OUTGOING_WEBHOOKS_PER_SERVER, Permissions, UpdateOutgoingWebhookSchema, issueWords } from '@slandr/shared'
import { outgoingWebhooks } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requirePermission } from '../../middleware/serverAccess.js'
import { auditServer } from '../../lib/audit.js'
import { ANSWERLESS, NAME_TOO_SLOW, answerGone, checkTarget, deliveriesOf, forgetOutgoing, forgetStanding, newSecret, outgoingOf, sendTest, storeSecret, tickedChannels, unseenTicks } from '../../lib/outgoing.js'
import { allowed, limitKeyOf, rateLimit, tooMany } from '../../lib/rateLimit.js'

// ------------------------------------------------------------------
// /api/servers/:serverId/outgoing-webhooks — the addresses a server calls
// when something happens in it (0.9.2), for whoever holds Manage server.
// ------------------------------------------------------------------
export const outgoingWebhookRoutes: FastifyPluginAsync = async (fastify) => {
  const manage = [requireAuth, requirePermission(Permissions.MANAGE_SERVER)]
  type Params = { serverId: string; webhookId?: string }

  /** One of this server's webhooks, else a 404 reply. */
  async function hookOf(request: FastifyRequest, reply: FastifyReply) {
    const { serverId, webhookId } = request.params as Params
    const [hook] = webhookId && /^[0-9a-f-]{36}$/.test(webhookId)
      ? await fastify.db.select().from(outgoingWebhooks).where(and(eq(outgoingWebhooks.id, webhookId), eq(outgoingWebhooks.serverId, serverId))).limit(1)
      : []
    if (!hook) reply.status(404).send({ error: request.t('Not found') })
    return hook ?? null
  }
  const view = async (request: FastifyRequest, id: string) =>
    (await outgoingOf(fastify, (request.params as Params).serverId, request.user!.id, request.t)).find((w) => w.id === id)!
  /** An address a webhook may have, said now rather than at the first call. */
  async function refusedUrl(url: string, reply: FastifyReply) {
    const target = await checkTarget(url)
    if (target.ok) return false
    const t = reply.request.t
    reply.status(400).send({ error: t('Validation failed'), message: target.error.startsWith('Refused') // i18n-english: checkTarget's own word, compared
      ? t('That address can’t be called: it must be HTTPS and out on the internet, not this machine or a private network.')
      : target.error === NAME_TOO_SLOW ? t('That address’s name took too long to look up. Try again in a moment.') : t('That address can’t be found. Check the name.') })
    return true
  }
  /** Each new address is looked up (1.0.0, review B S2): a person may give webhooks only so many. True when refused. */
  async function tooManyAddresses(request: FastifyRequest, reply: FastifyReply) {
    const who = limitKeyOf(request.user!)
    if (await allowed(fastify, 'webhookAddress', who)) return false
    await tooMany(fastify, reply, 'webhookAddress', who)
    return true
  }
  /**
   * Only someone who can see every channel a webhook ticks may give it an address, change its channels, reset its
   * secret or turn it on (1.0.0, review B B1; fix round 3, as decided): a manager kept out of #staff could point a
   * webhook that ticks it at their own address. True when refused.
   */
  async function seesTooLittle(request: FastifyRequest, reply: FastifyReply, hook: { channelIds: string[]; serverId: string }) {
    if (!(await unseenTicks(fastify.db, hook, request.user!.id)).length) return false
    reply.status(403).send({ error: request.t('Forbidden'), message: request.t('This webhook sends messages from channels you can’t see, so only someone who can see them can change its address, channels or secret, or turn it back on.') })
    return true
  }

  fastify.get('/', { preHandler: manage }, async (request, reply) => {
    const { serverId } = request.params as Params
    return reply.send({ webhooks: await outgoingOf(fastify, serverId, request.user!.id, request.t), limit: OUTGOING_WEBHOOKS_PER_SERVER })
  })

  // Make one: its secret comes back here, and again only from a reset.
  fastify.post('/', { preHandler: manage }, async (request, reply) => {
    const { serverId } = request.params as Params
    const parsed = CreateOutgoingWebhookSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
    const [{ n }] = await fastify.db.select({ n: count() }).from(outgoingWebhooks).where(eq(outgoingWebhooks.serverId, serverId))
    if (n >= OUTGOING_WEBHOOKS_PER_SERVER) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('A server can have {{max}} webhooks. Delete one first.', { max: OUTGOING_WEBHOOKS_PER_SERVER }) })
    if (await tooManyAddresses(request, reply)) return
    if (await refusedUrl(parsed.data.url, reply)) return
    const ticked = await tickedChannels(fastify.db, serverId, request.user!.id, parsed.data.channelIds)
    if (!ticked) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Pick channels of this server that you can see.') })
    const secret = newSecret()
    const [row] = await fastify.db.insert(outgoingWebhooks)
      // (created_by is the person who answers for it, 1.0.0: lib/outgoing.ts)
      .values({ serverId, name: parsed.data.name, url: parsed.data.url, secret: storeSecret(secret), events: parsed.data.events, ...ticked, createdBy: request.user!.id })
      .returning({ id: outgoingWebhooks.id })
    forgetOutgoing(serverId)
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'outgoing_webhook.create', details: { name: parsed.data.name, url: parsed.data.url, privateChannels: ticked.privateIds.length } })
    return reply.status(201).send({ webhook: await view(request, row.id), secret })
  })

  fastify.patch('/:webhookId', { preHandler: manage }, async (request, reply) => {
    const hook = await hookOf(request, reply)
    if (!hook) return
    const parsed = UpdateOutgoingWebhookSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
    const { name, url, events, channelIds, enabled } = parsed.data
    const moved = url !== undefined && url !== hook.url
    // Who answers for it (lib/outgoing.ts) is whoever chose its address. One whose person is gone comes back on only
    // with an address given in the same request (read 2 S3); and on one whose person is gone, an address given, the
    // same one included, is chosen again: the giver answers for it, and **Turn back on** then works (fix round 4, read 3
    // N3: the app's form sends the address when it's typed again).
    const gone = (url !== undefined || enabled === true) && (await answerGone(fastify.db, hook))
    const answers = moved || (url !== undefined && gone)
    // Each of these needs the saver to see every channel it ticks (fix round 3, as decided): an address, its
    // channels in any form (the same ones included), and turning it on. Renaming or turning it off doesn't.
    if ((answers || channelIds !== undefined || enabled === true) && (await seesTooLittle(request, reply, hook))) return
    if (enabled === true && gone && url === undefined) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Nobody answers for it: whoever gave it its address is gone from this server. To turn it back on, give it an address yourself.') })
    if (answers && ((await tooManyAddresses(request, reply)) || (await refusedUrl(url!, reply)))) return
    const ticked = channelIds === undefined ? undefined : await tickedChannels(fastify.db, hook.serverId, request.user!.id, channelIds)
    if (ticked === null) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Pick channels of this server that you can see.') })
    // Written only if the webhook is still as it was read and checked above: its address, who answers for it and its
    // channels (fix round 4, read 3 B2: a save checked against the row before someone else's change, then written after
    // it, put the old address back with the new person answering). The address changes only when it's given (B2):
    // otherwise it's written as read, which the condition makes no change (and a save of nothing else still has a set).
    const [saved] = await fastify.db.update(outgoingWebhooks).set({
      url: answers ? url! : hook.url, ...(name !== undefined && { name }), ...(events !== undefined && { events }), ...ticked,
      ...(answers && { createdBy: request.user!.id }),
      // (someone answers for it again: off now only because it was turned off, and **Turn back on** works)
      ...(answers && hook.disabledReason === ANSWERLESS && { disabledReason: null }),
      // Turning it back on starts it with a clean slate.
      ...(enabled !== undefined && { enabled, disabledReason: null, disabledAt: null, ...(enabled && { failingSince: null }) }),
    }).where(and(eq(outgoingWebhooks.id, hook.id), eq(outgoingWebhooks.url, hook.url),
      sql`${outgoingWebhooks.createdBy} is not distinct from ${hook.createdBy}`,
      sql`array_to_string(${outgoingWebhooks.channelIds}, ',') = ${hook.channelIds.join(',')}`))
      .returning({ id: outgoingWebhooks.id })
    if (!saved) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Someone else changed this webhook while you were saving it. It has been reloaded: check it and save again.') })
    forgetOutgoing(hook.serverId)
    // A new address starts over: as one that hasn't answered yet (fix round 2)
    if (answers) await forgetStanding(fastify, hook.id)
    await auditServer(fastify.db, { actorId: request.user!.id, serverId: hook.serverId, category: 'servers', action: 'outgoing_webhook.update',
      details: { name: name ?? hook.name, ...(answers && { url }), ...(enabled !== undefined && { enabled }), ...(ticked && { privateChannels: ticked.privateIds.length }), ...(answers && { answers: request.user!.id }) } })
    return reply.send({ webhook: await view(request, hook.id) })
  })

  // A new secret: calls signed with the old one stop verifying at once.
  fastify.post('/:webhookId/secret', { preHandler: manage }, async (request, reply) => {
    const hook = await hookOf(request, reply)
    if (!hook || (await seesTooLittle(request, reply, hook))) return
    const secret = newSecret()
    await fastify.db.update(outgoingWebhooks).set({ secret: storeSecret(secret) }).where(eq(outgoingWebhooks.id, hook.id))
    forgetOutgoing(hook.serverId)
    await auditServer(fastify.db, { actorId: request.user!.id, serverId: hook.serverId, category: 'servers', action: 'outgoing_webhook.secret', details: { name: hook.name } })
    return reply.send({ webhook: await view(request, hook.id), secret })
  })

  // One `ping`, sent now; works while the webhook is off too, to try a fix.
  fastify.post('/:webhookId/test', { preHandler: [...manage, rateLimit('webhookTest')] }, async (request, reply) => {
    const hook = await hookOf(request, reply)
    if (!hook) return
    const { ok, status, error, ms } = await sendTest(fastify, hook)
    return reply.send({ ok, status, error, ms })
  })

  fastify.get('/:webhookId/deliveries', { preHandler: manage }, async (request, reply) => {
    const hook = await hookOf(request, reply)
    if (!hook) return
    return reply.send({ deliveries: await deliveriesOf(fastify.db, hook.id, request.user!.id, request.t) })
  })

  fastify.delete('/:webhookId', { preHandler: manage }, async (request, reply) => {
    const hook = await hookOf(request, reply)
    if (!hook) return
    await fastify.db.delete(outgoingWebhooks).where(eq(outgoingWebhooks.id, hook.id))
    forgetOutgoing(hook.serverId)
    await forgetStanding(fastify, hook.id)
    await auditServer(fastify.db, { actorId: request.user!.id, serverId: hook.serverId, category: 'servers', action: 'outgoing_webhook.delete', details: { name: hook.name } })
    return reply.status(204).send()
  })
}
