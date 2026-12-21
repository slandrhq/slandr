import type { FastifyInstance, FastifyPluginAsync } from 'fastify'
import { and, count, desc, eq } from 'drizzle-orm'
import { GifRatings, InstancePermissions, Permissions, type GifRating } from '@slandr/shared'
import { attachments, channels, instanceSettings, savedGifs, serverGifs } from '../../db/index.js'
import { requireAuth, requireInstancePermission } from '../../middleware/requireAuth.js'
import { nameRefusal } from '../../lib/safety.js'
import { requireMember, requirePermission } from '../../middleware/serverAccess.js'
import { can, getChannelAccess } from '../../lib/access.js'
import { ImageError, deleteImage, isMediaKey, processImage, storeImage } from '../../lib/media.js'
import { gifStillShown } from '../../lib/storageRefs.js'
import { readUpload } from '../media/index.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { holdsNul } from '../../lib/longLists.js'
import { requireRoom } from '../../lib/storage.js'
import { auditServer, audit } from '../../lib/audit.js'
import { encryptSecret } from '../../lib/secrets.js'
import { KLIPY_FILTERS, gifRatingOf, isKlipyUrl, klipyBase, klipyKey, klipyKeyPurpose, klipySearch } from '../../lib/klipy.js'
import { serverLimits } from '../emoji/index.js'
import { serverRoom } from '../../socket/handlers/presence.js'
import { SocketEvents } from '@slandr/shared'
import { errorWords } from '../../lib/i18n.js'

const MAX_SAVED = 200
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

async function streamToBuffer(stream: NodeJS.ReadableStream) {
  const chunks: Buffer[] = []
  for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as unknown as Uint8Array))
  return Buffer.concat(chunks)
}

const gifRating = async (fastify: FastifyInstance) =>
  gifRatingOf((await fastify.db.select({ r: instanceSettings.gifRating }).from(instanceSettings).where(eq(instanceSettings.id, 1)).limit(1))[0]?.r)

const mine = (fastify: FastifyInstance, userId: string) => fastify.db
  .select({ id: savedGifs.id, url: savedGifs.url, width: savedGifs.width, height: savedGifs.height, source: savedGifs.source, createdAt: savedGifs.createdAt })
  .from(savedGifs).where(eq(savedGifs.userId, userId)).orderBy(desc(savedGifs.createdAt))

const serverList = (fastify: FastifyInstance, serverId: string) => fastify.db
  .select({ id: serverGifs.id, url: serverGifs.url, width: serverGifs.width, height: serverGifs.height, alt: serverGifs.alt, createdBy: serverGifs.createdBy, createdAt: serverGifs.createdAt })
  .from(serverGifs).where(eq(serverGifs.serverId, serverId)).orderBy(desc(serverGifs.createdAt))

// ------------------------------------------------------------------
// GIFs (0.7.7): your own (uploaded or saved from a message), each server's
// collection, and Klipy search when the instance has a key.
// ------------------------------------------------------------------
const gifRoutes: FastifyPluginAsync = async (fastify) => {
  // ---------------------------------------------------------------- yours
  fastify.get('/gifs/mine', { preHandler: [requireAuth] }, async (request, reply) => reply.send({ gifs: await mine(fastify, request.user!.id) }))

  fastify.post('/gifs/mine', {
    preHandler: [requireAuth, rateLimit('upload'), requireRoom],
    async handler(request, reply) {
      const me = request.user!.id
      const [{ n }] = await fastify.db.select({ n: count() }).from(savedGifs).where(eq(savedGifs.userId, me))
      if (n >= MAX_SAVED) return reply.status(409).send({ error: request.t('Full'), message: request.t('You have {{max}} GIFs. Remove one to keep another.', { max: MAX_SAVED }) })
      const image = await readUpload(request, reply, 'gif')
      if (!image) return reply
      const url = await storeImage(fastify, 'gifs', me, image)
      await fastify.db.insert(savedGifs).values({ userId: me, url, width: image.width, height: image.height })
      return reply.status(201).send({ gifs: await mine(fastify, me) })
    },
  })

  // POST /api/gifs/mine/save  { url } (a GIF stored here) or { attachmentId } (a GIF in a message)
  fastify.post('/gifs/mine/save', {
    preHandler: [requireAuth, rateLimit('upload'), requireRoom],
    async handler(request, reply) {
      const me = request.user!.id
      const body = (request.body ?? {}) as { url?: unknown; attachmentId?: unknown }
      if (typeof body.url === 'string' && isKlipyUrl(body.url)) return reply.status(400).send({ error: request.t('Not allowed'), message: request.t('Klipy’s GIFs can’t be kept here, by Klipy’s terms. Find it again with Search.') })
      const [{ n }] = await fastify.db.select({ n: count() }).from(savedGifs).where(eq(savedGifs.userId, me))
      if (n >= MAX_SAVED) return reply.status(409).send({ error: request.t('Full'), message: request.t('You have {{max}} GIFs. Remove one to keep another.', { max: MAX_SAVED }) })
      let key: string | null, source: string
      if (typeof body.url === 'string') {
        const path = body.url.replace(/^https?:\/\/[^/]+/, '')
        const k = path.startsWith('/media/') ? path.slice('/media/'.length) : ''
        if (!isMediaKey(k) || !k.startsWith('gifs/')) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('That isn’t a GIF that can be saved.') })
        key = k; source = path
      } else if (typeof body.attachmentId === 'string' && UUID.test(body.attachmentId)) {
        const [a] = await fastify.db.select({ key: attachments.storageKey, type: attachments.contentType, channelId: attachments.channelId, messageId: attachments.messageId })
          .from(attachments).where(eq(attachments.id, body.attachmentId)).limit(1)
        const access = a?.messageId ? await getChannelAccess(fastify.db, me, a.channelId) : null
        if (!a || !access || !can(access, Permissions.VIEW_CHANNEL) || !can(access, Permissions.READ_HISTORY)) return reply.status(404).send({ error: request.t('Not found') })
        if (!['image/gif', 'image/webp'].includes(a.type)) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Only GIFs can be saved.') })
        // Removed to make room (0.9.18): nothing left to keep
        if (!a.key) return reply.status(410).send({ error: request.t('Gone'), message: request.t('That file was removed to make room.') })
        key = a.key; source = `attachment:${body.attachmentId}`
      } else return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Say which GIF.') })
      const [already] = await fastify.db.select({ id: savedGifs.id }).from(savedGifs).where(and(eq(savedGifs.userId, me), eq(savedGifs.source, source))).limit(1)
      if (already) return reply.send({ gifs: await mine(fastify, me) })
      try {
        const image = await processImage(await streamToBuffer(await fastify.storage.get(key)), 'gif')
        const url = await storeImage(fastify, 'gifs', me, image)
        await fastify.db.insert(savedGifs).values({ userId: me, url, width: image.width, height: image.height, source })
      } catch (err) {
        return reply.status(400).send({ error: request.t('Bad image'), message: err instanceof ImageError ? errorWords(err, request.t) : request.t('That GIF couldn’t be saved.') })
      }
      return reply.status(201).send({ gifs: await mine(fastify, me) })
    },
  })

  fastify.delete('/gifs/mine/:gifId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { gifId } = request.params as { gifId: string }
      if (!UUID.test(gifId)) return reply.status(404).send({ error: request.t('Not found') })
      const [gone] = await fastify.db.delete(savedGifs).where(and(eq(savedGifs.id, gifId), eq(savedGifs.userId, request.user!.id))).returning({ url: savedGifs.url })
      if (!gone) return reply.status(404).send({ error: request.t('Not found') })
      // Its file stays while a message still shows it (or another row names it); the orphan sweep takes it later
      if (!(await gifStillShown(fastify.db, gone.url))) await deleteImage(fastify, gone.url)
      return reply.status(204).send()
    },
  })

  // ---------------------------------------------------------------- a server's
  fastify.get('/servers/:serverId/gifs', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      return reply.send({ gifs: await serverList(fastify, serverId), limit: (await serverLimits(fastify, serverId)).gifs })
    },
  })
  fastify.post('/servers/:serverId/gifs', {
    preHandler: [requireAuth, rateLimit('upload'), requirePermission(Permissions.MANAGE_EMOJI), requireRoom],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const [{ n }] = await fastify.db.select({ n: count() }).from(serverGifs).where(eq(serverGifs.serverId, serverId))
      const { gifs: limit } = await serverLimits(fastify, serverId)
      if (n >= limit) return reply.status(409).send({ error: request.t('Full'), message: request.t('This server has {{count}} of {{count}} GIFs. Remove one to add another.', { count: limit, defaultValue_one: 'This server has {{count}} of {{count}} GIF. Remove it to add another.' }) })
      const image = await readUpload(request, reply, 'gif')
      if (!image) return reply
      // A NUL in the form's name: refused as a body's is (app.ts, which sees no form)
      if (holdsNul(image.name)) return reply.status(400).send({ error: request.t('Validation failed') })
      const alt = (image.name ?? '').trim().slice(0, 100)
      const refused = await nameRefusal(fastify, { serverId, userId: request.user!.id, texts: [alt], what: 'name', t: request.t })
      if (refused) return reply.status(403).send({ error: request.t('Forbidden'), message: refused, code: 'WORD_FILTER' })
      const url = await storeImage(fastify, 'gifs', serverId, image)
      await fastify.db.insert(serverGifs).values({ serverId, url, width: image.width, height: image.height, alt, createdBy: request.user!.id })
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'gif.add', details: { alt } })
      fastify.io.to(serverRoom(serverId)).emit(SocketEvents.EMOJI_CHANGED, { serverId, gifs: true })
      return reply.status(201).send({ gifs: await serverList(fastify, serverId) })
    },
  })
  fastify.delete('/servers/:serverId/gifs/:gifId', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_EMOJI)],
    async handler(request, reply) {
      const { serverId, gifId } = request.params as { serverId: string; gifId: string }
      if (!UUID.test(gifId)) return reply.status(404).send({ error: request.t('Not found') })
      const [gone] = await fastify.db.delete(serverGifs).where(and(eq(serverGifs.id, gifId), eq(serverGifs.serverId, serverId))).returning({ url: serverGifs.url, alt: serverGifs.alt })
      if (!gone) return reply.status(404).send({ error: request.t('Not found') })
      // Its file stays while a message still shows it (or another row names it); the orphan sweep takes it later
      if (!(await gifStillShown(fastify.db, gone.url))) await deleteImage(fastify, gone.url)
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'gif.remove', details: { alt: gone.alt } })
      fastify.io.to(serverRoom(serverId)).emit(SocketEvents.EMOJI_CHANGED, { serverId, gifs: true })
      return reply.status(204).send()
    },
  })

  // ---------------------------------------------------------------- Klipy
  // GET /api/gifs/search?q=&page=&channelId= — through this server, nothing about you sent. Klipy's content filter is
  // the Admin's GIF ratings (0.9.14); in a channel marked 18 and over that you can open (so you've said you're 18 or
  // older), R. The server decides: nothing the client sends sets the level, and the channel only ever loosens it to R.
  fastify.get('/gifs/search', {
    preHandler: [requireAuth, rateLimit('search')],
    async handler(request, reply) {
      const key = await klipyKey(fastify)
      if (!key) return reply.status(404).send({ error: request.t('Not found'), message: request.t('GIF search isn’t set up here.') })
      const { q = '', page = '1', channelId } = request.query as { q?: string; page?: string; channelId?: string }
      let rating = await gifRating(fastify)
      if (typeof channelId === 'string' && UUID.test(channelId)) {
        const access = await getChannelAccess(fastify.db, request.user!.id, channelId)
        const [c] = access && can(access, Permissions.VIEW_CHANNEL)
          ? await fastify.db.select({ ageRestricted: channels.ageRestricted }).from(channels).where(eq(channels.id, channelId)).limit(1) : []
        if (c?.ageRestricted) rating = 'r'
      }
      try {
        return reply.send(await klipySearch(await klipyBase(fastify), key, String(q).slice(0, 100), KLIPY_FILTERS[rating], Math.max(1, Math.min(20, Number(page) || 1))))
      } catch (err) {
        request.log.warn({ err }, 'klipy search failed')
        return reply.status(502).send({ error: request.t('Unavailable'), message: request.t('Klipy didn’t answer. Try again in a moment.') })
      }
    },
  })

  // PUT /api/instance/klipy  { key } — null turns search off. The key is checked with Klipy first.
  fastify.put('/instance/klipy', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      const key = (request.body as { key?: unknown } | undefined)?.key
      if (key !== null && (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,200}$/.test(key.trim()))) {
        return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Paste the key from klipy.com, or turn search off.') })
      }
      if (key) {
        try { await klipySearch(await klipyBase(fastify), key.trim(), 'hello', KLIPY_FILTERS[await gifRating(fastify)]) }
        catch { return reply.status(400).send({ error: request.t('Refused'), message: request.t('Klipy refused that key. Check it was copied whole.') }) }
      }
      await fastify.db.update(instanceSettings).set({ klipyKey: key ? encryptSecret(key.trim(), klipyKeyPurpose) : null, updatedAt: new Date() }).where(eq(instanceSettings.id, 1))
      await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: key ? 'instance.klipy.on' : 'instance.klipy.off' })
      return reply.send({ gifSearch: !!key })
    },
  })

  // GET /api/instance/klipy — search on or off and the GIF ratings (0.9.14), for the Admins who set them
  fastify.get('/instance/klipy', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(_request, reply) {
      return reply.send({ gifSearch: !!(await klipyKey(fastify)), rating: await gifRating(fastify) })
    },
  })

  // PUT /api/instance/klipy/rating  { rating } — g, pg, pg-13 or r (0.9.14): how far Klipy's search may go, in the
  // audit log as the key is
  fastify.put('/instance/klipy/rating', {
    preHandler: [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)],
    async handler(request, reply) {
      const rating = (request.body as { rating?: unknown } | undefined)?.rating
      if (!GifRatings.includes(rating as GifRating)) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Choose G, PG, PG-13 or R.') })
      const before = await gifRating(fastify)
      if (rating !== before) {
        await fastify.db.update(instanceSettings).set({ gifRating: rating as GifRating, updatedAt: new Date() }).where(eq(instanceSettings.id, 1))
        await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'instance.klipy.rating', details: { rating, before } })
      }
      return reply.send({ rating })
    },
  })
}

export default gifRoutes
