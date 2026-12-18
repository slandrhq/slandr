import type { FastifyPluginAsync } from 'fastify'
import { and, asc, count, eq, inArray } from 'drizzle-orm'
import { PushSubscriptionSchema, PushUnsubscribeSchema, issueWords } from '@slandr/shared'
import { pushSubscriptions } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { deliverPush, isPushService, vapidKeys } from '../../lib/push.js'
import { getInstanceSettings } from '../../lib/instance.js'
import { PRODUCT_NAME } from '../../lib/brand.js'

// Devices one account can have push on; the oldest goes past this.
const MAX_DEVICES = 20

// ------------------------------------------------------------------
// /api/push: push notifications on this device (0.7.1). Each device turns
// them on for itself (Account settings → Notifications); which messages
// they're for follows the same settings as everything else.
// ------------------------------------------------------------------
const pushRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // GET /api/push/key: the instance's public VAPID key, for subscribing.
  // ----------------------------------------------------------------
  fastify.get('/key', { preHandler: [requireAuth] }, async (_request, reply) => {
    return reply.send({ publicKey: (await vapidKeys(fastify.db)).publicKey })
  })

  // ----------------------------------------------------------------
  // POST /api/push/subscriptions  { endpoint, keys: { p256dh, auth } }
  // Push on for this device, tied to this session (signing it out stops it).
  // ----------------------------------------------------------------
  fastify.post('/subscriptions', { preHandler: [requireAuth, rateLimit('push')] }, async (request, reply) => {
    const result = PushSubscriptionSchema.safeParse(request.body)
    if (!result.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
    const { endpoint, keys } = result.data
    if (!isPushService(endpoint)) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('This browser\'s push service isn\'t one {{product}} knows.', { product: PRODUCT_NAME }) })
    const me = request.user!.id
    const values = { userId: me, sessionId: request.sessionId!, endpoint, p256dh: keys.p256dh, auth: keys.auth }
    await fastify.db.insert(pushSubscriptions).values(values)
      .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { ...values, createdAt: new Date() } })
    const [{ devices }] = await fastify.db.select({ devices: count() }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, me))
    if (devices > MAX_DEVICES) {
      const oldest = await fastify.db.select({ id: pushSubscriptions.id }).from(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, me)).orderBy(asc(pushSubscriptions.createdAt)).limit(devices - MAX_DEVICES)
      await fastify.db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, oldest.map((o) => o.id)))
    }
    return reply.status(204).send()
  })

  // ----------------------------------------------------------------
  // POST /api/push/subscriptions/check  { endpoint }
  // Whether push is on for this device and session: the browser can keep a
  // subscription the server dropped (signed out elsewhere, new keys).
  // ----------------------------------------------------------------
  fastify.post('/subscriptions/check', { preHandler: [requireAuth] }, async (request, reply) => {
    const result = PushUnsubscribeSchema.safeParse(request.body)
    if (!result.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
    const [row] = await fastify.db.select({ id: pushSubscriptions.id }).from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.endpoint, result.data.endpoint), eq(pushSubscriptions.sessionId, request.sessionId!)))
      .limit(1)
    return reply.send({ on: !!row })
  })

  // ----------------------------------------------------------------
  // DELETE /api/push/subscriptions  { endpoint }: push off for this device.
  // ----------------------------------------------------------------
  fastify.delete('/subscriptions', { preHandler: [requireAuth, rateLimit('push')] }, async (request, reply) => {
    const result = PushUnsubscribeSchema.safeParse(request.body)
    if (!result.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
    await fastify.db.delete(pushSubscriptions)
      .where(and(eq(pushSubscriptions.endpoint, result.data.endpoint), eq(pushSubscriptions.userId, request.user!.id)))
    return reply.status(204).send()
  })

  // ----------------------------------------------------------------
  // POST /api/push/test  { endpoint }
  // A test notification to this device, even while you're here.
  // ----------------------------------------------------------------
  fastify.post('/test', { preHandler: [requireAuth, rateLimit('push')] }, async (request, reply) => {
    const result = PushUnsubscribeSchema.safeParse(request.body)
    if (!result.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
    const [sub] = await fastify.db.select().from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.endpoint, result.data.endpoint), eq(pushSubscriptions.sessionId, request.sessionId!)))
      .limit(1)
    if (!sub) return reply.status(404).send({ error: request.t('Not found'), message: request.t('Push notifications are off on this device.') })
    const { name } = await getInstanceSettings(fastify.db)
    const status = await deliverPush(fastify.db, sub, { title: request.t('Notifications work'), body: request.t('This is how {{instance}} will tell you about messages.', { instance: name }), tag: 'test', url: '/settings/notifications', icon: null }).catch(() => 0)
    if (status === 404 || status === 410) {
      await fastify.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id))
      return reply.status(410).send({ error: request.t('Gone'), message: request.t('This device stopped accepting notifications. Turn them on again.') })
    }
    if (status < 200 || status >= 300) {
      fastify.log.warn({ status }, 'test push failed')
      return reply.status(502).send({ error: request.t('Push failed'), message: request.t("The browser's push service didn't take it. Try again later.") })
    }
    return reply.status(204).send()
  })
}

export default pushRoutes
