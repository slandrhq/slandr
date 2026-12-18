import type { FastifyPluginAsync } from 'fastify'
import { and, eq, isNull, like } from 'drizzle-orm'
import { InstancePermissions, Permissions, SocketEvents, matchPreviewLink, previewLinksOf, type Permission } from '@slandr/shared'
import { instanceSettings, linkPreviews, messages } from '../../db/index.js'
import { requireAuth, requireInstancePermission } from '../../middleware/requireAuth.js'
import { LOOKING_ONLY, actsBy, can, getChannelAccess } from '../../lib/access.js'
import { mayFetchPreview, rateLimit } from '../../lib/rateLimit.js'
import { getInstanceSettings } from '../../lib/instance.js'
import { isLooseThumbnail, isThumbnailName, previewFor } from '../../lib/linkPreviews.js'
import { channelRoom } from '../../lib/channelEvents.js'
import { lockValueOf, locksFor } from '../../lib/locks.js'
import { audit } from '../../lib/audit.js'
import { encryptSecret } from '../../lib/secrets.js'
import { previewStandIn } from '../../lib/previewFetch.js'
import { forgetTwitchTokens, twitchApp, twitchRefused, twitchSecretPurpose, twitchToken } from '../../lib/twitch.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// A Twitch app's client id and secret, as dev.twitch.tv shows them
const TWITCH_CREDENTIAL = /^[A-Za-z0-9]{20,64}$/

/** Link previews (3.21): only for the two lists' sites (0.9.15), only while the instance has them on. */
const linkPreviewRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // GET /api/link-previews?url=&messageId= — a link's preview, or 404. Only a link in a message the asker reads
  // (0.10.0, S26): the message there, not deleted, its previews not taken away, in a channel they see with Read message
  // history (a conversation: one of its people), and the link one of the message's own previewed links. Anything
  // else, the same 404, so nothing tells a message that isn't yours from one that doesn't exist.
  // ----------------------------------------------------------------
  fastify.get<{ Querystring: { url?: string; messageId?: string } }>('/link-previews', {
    preHandler: [requireAuth, rateLimit('linkPreview')],
    async handler(request, reply) {
      const settings = await getInstanceSettings(fastify.db)
      if (!settings.linkPreviews) return reply.status(404).send({ error: request.t('Not found'), message: request.t('Link previews are off here.') })
      const none = () => reply.status(404).send({ error: request.t('Not found'), code: 'NO_PREVIEW' })
      const { url, messageId } = request.query
      const match = typeof url === 'string' && url.length <= 2000 ? matchPreviewLink(url) : null
      if (!match || typeof messageId !== 'string' || !UUID.test(messageId)) return none()
      const [message] = await fastify.db.select({ channelId: messages.channelId, content: messages.content, e2eeEpoch: messages.e2eeEpoch, previewsHidden: messages.previewsHidden })
        .from(messages).where(and(eq(messages.id, messageId), isNull(messages.deletedAt))).limit(1)
      if (!message || message.previewsHidden || message.e2eeEpoch !== null) return none()
      const access = await getChannelAccess(fastify.db, request.user!.id, message.channelId)
      if (!access || !can(access, Permissions.VIEW_CHANNEL) || !can(access, Permissions.READ_HISTORY)) return none()
      // The message's own links, as the app picks them (the looser list's only while it's on)
      if (!previewLinksOf(message.content, settings.loosePreviews).includes(match.canonical)) return none()
      // Settings locked by an instance Admin (0.9.0): a server with previews locked off
      if (access.channel.serverId && lockValueOf(await locksFor(fastify.db, access.channel.serverId), 'files')?.linkPreviews === false) {
        return reply.status(404).send({ error: request.t('Not found'), message: request.t('Link previews are off in that server.') })
      }
      // Twitch only with the Admin's Twitch app
      if (match.provider === 'twitch' && !(await twitchApp(fastify))) return none()
      const preview = await previewFor(fastify, match, () => mayFetchPreview(fastify, request.user!))
      if (!preview) return none()
      // A Twitch channel goes live and offline: kept no longer than the server keeps it (ten minutes)
      return reply.header('Cache-Control', `private, max-age=${match.provider === 'twitch' ? 600 : 3600}`).send({ preview })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/link-previews/<hash>.webp?v= — a preview's thumbnail, ours. The
  // looser list's (loose-<hash>.webp) only while that list is on (0.9.15).
  // ----------------------------------------------------------------
  fastify.get<{ Params: { name: string } }>('/link-previews/:name', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      if (!isThumbnailName(request.params.name)) return reply.status(404).send({ error: request.t('Not found') })
      if (isLooseThumbnail(request.params.name) && !(await getInstanceSettings(fastify.db)).loosePreviews) return reply.status(404).send({ error: request.t('Not found') })
      try {
        const stream = await fastify.storage.get(`previews/${request.params.name}`)
        return reply
          .header('Content-Type', 'image/webp')
          .header('Cache-Control', 'private, max-age=604800')
          .header('X-Content-Type-Options', 'nosniff')
          .send(stream)
      } catch {
        return reply.status(404).send({ error: request.t('Not found') })
      }
    },
  })

  // ----------------------------------------------------------------
  // GET /api/instance/twitch — whether Twitch previews are set up (0.9.15),
  // and whether Twitch has refused the saved pair since. Never the client id
  // or the secret.
  // ----------------------------------------------------------------
  fastify.get('/instance/twitch', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(_request, reply) {
      const app = await twitchApp(fastify)
      return reply.send({ twitch: !!app, refused: !!app && twitchRefused(app) })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/instance/twitch  { clientId, clientSecret } — or { clientId: null }
  // to turn Twitch previews off. Twitch is asked for a token with them first;
  // only a pair it accepts is kept, the secret sealed.
  // ----------------------------------------------------------------
  fastify.put('/instance/twitch', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      const body = (request.body ?? {}) as { clientId?: unknown; clientSecret?: unknown }
      const off = body.clientId === null
      const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : ''
      const secret = typeof body.clientSecret === 'string' ? body.clientSecret.trim() : ''
      if (!off && (!TWITCH_CREDENTIAL.test(clientId) || !TWITCH_CREDENTIAL.test(secret))) {
        return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Paste the Client ID and a Client Secret from your app at dev.twitch.tv.') })
      }
      if (!off) {
        try { await twitchToken({ clientId, secret }, { standIn: await previewStandIn(fastify) }, { checking: true }) }
        catch { return reply.status(400).send({ error: request.t('Refused'), message: request.t('Twitch refused those. Check both were copied whole, and that the secret is the newest one.') }) }
      }
      await fastify.db.update(instanceSettings)
        .set({ twitchClientId: off ? null : clientId, twitchClientSecret: off ? null : encryptSecret(secret, twitchSecretPurpose), updatedAt: new Date() })
        .where(eq(instanceSettings.id, 1))
      forgetTwitchTokens()
      // Twitch links tried without an app are asked again now, not in an hour
      await fastify.db.delete(linkPreviews).where(and(eq(linkPreviews.ok, false), like(linkPreviews.url, 'https://www.twitch.tv/%')))
      await fastify.db.delete(linkPreviews).where(and(eq(linkPreviews.ok, false), like(linkPreviews.url, 'https://clips.twitch.tv/%')))
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: off ? 'instance.twitch.off' : 'instance.twitch.on' })
      return reply.send({ twitch: !off, refused: false })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/messages/:messageId/previews — its sender takes them away
  // ----------------------------------------------------------------
  fastify.delete<{ Params: { messageId: string } }>('/messages/:messageId/previews', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      if (!UUID.test(request.params.messageId)) return reply.status(404).send({ error: request.t('Not found') })
      // What an instance Admin sent somewhere earlier, a read-only look into that server leaves as it is.
      const [own] = await fastify.db.select({ channelId: messages.channelId }).from(messages)
        .where(and(eq(messages.id, request.params.messageId), eq(messages.authorId, request.user!.id), isNull(messages.deletedAt))).limit(1)
      const access = own && await getChannelAccess(fastify.db, request.user!.id, own.channelId)
      if (access && !actsBy(access, (Permissions.SEND_MESSAGES | Permissions.SEND_IN_THREADS) as Permission)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(LOOKING_ONLY) })
      const [message] = await fastify.db
        .update(messages)
        .set({ previewsHidden: true })
        .where(and(eq(messages.id, request.params.messageId), eq(messages.authorId, request.user!.id), isNull(messages.deletedAt)))
        .returning({ id: messages.id, channelId: messages.channelId, parentId: messages.parentId })
      if (!message) return reply.status(404).send({ error: request.t('Not found') })
      fastify.io.to(channelRoom(message.channelId)).emit(SocketEvents.MESSAGE_PREVIEWS_HIDDEN, message)
      return reply.status(204).send()
    },
  })
}

export default linkPreviewRoutes
