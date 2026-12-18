import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { count, eq } from 'drizzle-orm'
import { CreateWebhookSchema, Permissions, UpdateWebhookSchema, WEBHOOKS_PER_CHANNEL, WebhookPostSchema, webhookText, issueWords } from '@slandr/shared'
import { channels, servers, user, webhooks } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requirePermission } from '../../middleware/serverAccess.js'
import { auditServer } from '../../lib/audit.js'
import { deleteImage, storeImage } from '../../lib/media.js'
import { announceProfile } from '../../lib/profile.js'
import { allowed, rateLimit, secondsLeft, waitSentence } from '../../lib/rateLimit.js'
import { requireRoom } from '../../lib/storage.js'
import { postPlainMessage } from '../../lib/posting.js'
import { judge } from '../../lib/filters.js'
import { pausedWords, reportCaught } from '../../lib/safety.js'
import { createWebhook, resetWebhookToken, webhookChannel, webhookFromToken, webhookUrl, webhooksOf } from '../../lib/webhooks.js'
import { readUpload } from '../media/index.js'

// ------------------------------------------------------------------
// /api/servers/:serverId/channels/:channelId/webhooks — a channel's
// incoming webhooks (0.8.0), for whoever holds Manage channels.
// ------------------------------------------------------------------
export const channelWebhookRoutes: FastifyPluginAsync = async (fastify) => {
  const manage = [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)]

  /** The channel if it takes webhooks, else a 404 reply. */
  async function channelOf(request: FastifyRequest, reply: FastifyReply) {
    const { serverId, channelId } = request.params as { serverId: string; channelId: string }
    const channel = await webhookChannel(fastify.db, serverId, channelId)
    if (!channel) reply.status(404).send({ error: request.t('Not found'), message: request.t('Only text channels and forums have webhooks.') })
    return channel
  }
  /** One of this channel's webhooks, else a 404 reply. */
  async function webhookOf(request: FastifyRequest, reply: FastifyReply) {
    const channel = await channelOf(request, reply)
    if (!channel) return null
    const { webhookId } = request.params as { webhookId: string }
    const [hook] = /^[0-9a-f-]{36}$/.test(webhookId)
      ? await webhooksOf(fastify.db, channel.id).then((all) => all.filter((w) => w.id === webhookId))
      : []
    if (!hook) reply.status(404).send({ error: request.t('Not found') })
    return hook ? { ...hook, channelName: channel.name } : null
  }
  const shown = (w: Awaited<ReturnType<typeof webhooksOf>>[number], token?: string) => ({ ...w, ...(token && { url: webhookUrl(w.id, token) }) })

  fastify.get('/', { preHandler: manage }, async (request, reply) => {
    const channel = await channelOf(request, reply)
    if (!channel) return
    return reply.send({ webhooks: (await webhooksOf(fastify.db, channel.id)).map((w) => shown(w)), limit: WEBHOOKS_PER_CHANNEL })
  })

  // Make one: its URL comes back here, and again from a reset.
  fastify.post('/', { preHandler: manage }, async (request, reply) => {
    const channel = await channelOf(request, reply)
    if (!channel) return
    const parsed = CreateWebhookSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
    const [{ n }] = await fastify.db.select({ n: count() }).from(webhooks).where(eq(webhooks.channelId, channel.id))
    if (n >= WEBHOOKS_PER_CHANNEL) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('A channel can have {{max}} webhooks. Delete one first.', { max: WEBHOOKS_PER_CHANNEL }) })
    const { serverId } = request.params as { serverId: string }
    const { row, token } = await createWebhook(fastify.db, { channelId: channel.id, serverId, name: parsed.data.name, createdBy: request.user!.id })
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'webhook.create', details: { name: parsed.data.name, channel: channel.name } })
    const [made] = (await webhooksOf(fastify.db, channel.id)).filter((w) => w.id === row.id)
    return reply.status(201).send({ webhook: shown(made, token) })
  })

  // The URL again isn't kept (only the token's hash), so a reset is how to see one later.
  fastify.post('/:webhookId/reset', { preHandler: manage }, async (request, reply) => {
    const hook = await webhookOf(request, reply)
    if (!hook) return
    const reset = await resetWebhookToken(fastify.db, hook.id)
    if (!reset) return reply.status(404).send({ error: request.t('Not found') })
    const { serverId } = request.params as { serverId: string }
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'webhook.reset', details: { name: hook.name, channel: hook.channelName } })
    const [after] = (await webhooksOf(fastify.db, hook.channelId)).filter((w) => w.id === hook.id)
    return reply.send({ webhook: shown(after, reset.token) })
  })

  fastify.patch('/:webhookId', { preHandler: manage }, async (request, reply) => {
    const hook = await webhookOf(request, reply)
    if (!hook) return
    const parsed = UpdateWebhookSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
    if (parsed.data.name !== undefined) {
      await fastify.db.update(user).set({ name: parsed.data.name, updatedAt: new Date() }).where(eq(user.id, hook.userId))
      await announceProfile(fastify, hook.userId)
      // (0.10.0 F9, W11-9: a rename wasn't in the audit log; the name it posts under is what members read)
      if (parsed.data.name !== hook.name) {
        const { serverId } = request.params as { serverId: string }
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'webhook.rename', details: { from: hook.name, to: parsed.data.name, channel: hook.channelName } })
      }
    }
    const [after] = (await webhooksOf(fastify.db, hook.channelId)).filter((w) => w.id === hook.id)
    return reply.send({ webhook: shown(after) })
  })

  fastify.delete('/:webhookId', { preHandler: manage }, async (request, reply) => {
    const hook = await webhookOf(request, reply)
    if (!hook) return
    const { serverId } = request.params as { serverId: string }
    // The trigger (migration 0059) deletes its author user with it.
    await fastify.db.delete(webhooks).where(eq(webhooks.id, hook.id))
    await deleteImage(fastify, hook.image)
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'webhook.delete', details: { name: hook.name, channel: hook.channelName } })
    return reply.status(204).send()
  })

  // Its picture (multipart, "file"), like an avatar.
  fastify.post('/:webhookId/avatar', { preHandler: [...manage, rateLimit('upload'), requireRoom] }, async (request, reply) => {
    const hook = await webhookOf(request, reply)
    if (!hook) return
    const image = await readUpload(request, reply, 'avatar')
    if (!image) return reply
    const url = await storeImage(fastify, 'avatars', hook.userId, image)
    const [before] = await fastify.db.select({ image: user.image }).from(user).where(eq(user.id, hook.userId)).limit(1)
    await fastify.db.update(user).set({ image: url, avatarStyle: 'photo', updatedAt: new Date() }).where(eq(user.id, hook.userId))
    await deleteImage(fastify, before?.image)
    await announceProfile(fastify, hook.userId)
    const { serverId } = request.params as { serverId: string }
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'webhook.picture', details: { name: hook.name, channel: hook.channelName, removed: false } })
    return reply.send({ image: url })
  })
  fastify.delete('/:webhookId/avatar', { preHandler: manage }, async (request, reply) => {
    const hook = await webhookOf(request, reply)
    if (!hook) return
    const [before] = await fastify.db.select({ image: user.image }).from(user).where(eq(user.id, hook.userId)).limit(1)
    await fastify.db.update(user).set({ image: null, avatarStyle: null, updatedAt: new Date() }).where(eq(user.id, hook.userId))
    await deleteImage(fastify, before?.image)
    await announceProfile(fastify, hook.userId)
    const { serverId } = request.params as { serverId: string }
    if (before?.image) await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'webhook.picture', details: { name: hook.name, channel: hook.channelName, removed: true } })
    return reply.status(204).send()
  })
}

// ------------------------------------------------------------------
// POST /api/webhooks/:id/:token — what a program calls. No sign-in: the
// token is the key, and it only ever posts to its one channel.
// ------------------------------------------------------------------
export const webhookRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post('/:id/:token', async (request, reply) => {
    const { id, token } = request.params as { id: string; token: string }
    // Per webhook, before the token is checked, so guessing is slow too.
    if (!(await allowed(fastify, 'webhook', `wh:${id}`))) {
      // (Retry-After the time left in the window, as every limit says it, 0.10.0 F9a; it was always 60; its words from the
      // same seconds since the seams batch)
      const wait = await secondsLeft(fastify, 'webhook', `wh:${id}`)
      return reply.status(429).header('Retry-After', String(wait)).send({ error: request.t('Too many requests'), message: `${request.t('This webhook is posting too fast.')} ${waitSentence(wait, request.t)}` })
    }
    const hook = await webhookFromToken(fastify.db, id, token)
    if (!hook) return reply.status(404).send({ error: request.t('Not found'), message: request.t('No webhook by that URL. It may have been reset or deleted.') })
    if (hook.deactivatedAt) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('This webhook is deactivated.') })
    const parsed = WebhookPostSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
    const content = webhookText(parsed.data)
    // A webhook follows the filters and the link rules like a person does (0.9.12). Nothing of its can wait for a
    // moderator, so a holding filter refuses it; what a filter lets through and reports is reported once posted.
    const [place] = await fastify.db.select({ serverId: channels.serverId, rules: servers.safetyRules }).from(channels).innerJoin(servers, eq(servers.id, channels.serverId)).where(eq(channels.id, hook.channelId)).limit(1)
    // Posting paused by an instance Admin (0.9.21): a webhook waits like everyone in the server
    const paused = place?.serverId ? await pausedWords(fastify, place.serverId, request.t) : null
    if (paused) return reply.status(403).send({ error: request.t('Forbidden'), code: 'PAUSED', message: paused })
    const verdict = place?.serverId ? await judge(fastify, { serverId: place.serverId, channelId: hook.channelId, userId: hook.userId, texts: [content, parsed.data.thread_name], rules: place.rules }) : null
    const caught = verdict && place?.serverId ? { verdict, serverId: place.serverId, channelId: hook.channelId, userId: hook.userId, content } : null
    if (caught && verdict!.action !== 'report') {
      if (verdict!.report) await reportCaught(fastify, caught)
      return reply.status(403).send({ error: request.t('Forbidden'), code: verdict!.by === 'links' ? 'LINK_RULE' : 'WORD_FILTER', message: verdict!.by === 'links' ? request.t('This server’s link rules refused the message.') : request.t('A filter of this server refused the message.') })
    }
    const message = await postPlainMessage(fastify, { channelId: hook.channelId, authorId: hook.userId, content, title: parsed.data.thread_name })
    if (!message) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('That channel no longer takes messages.') })
    if (message === 'gallery') return reply.status(409).send({ error: request.t('Conflict'), code: 'PICTURE_NEEDED', message: request.t('That channel is a gallery: each post starts with a picture, and a webhook sends none.') })
    if (caught) await reportCaught(fastify, { ...caught, messageId: message.id, letThrough: true })
    return reply.status(201).send({ id: message.id, channelId: hook.channelId, createdAt: message.createdAt })
  })
}
