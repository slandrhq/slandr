import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, eq } from 'drizzle-orm'
import { BannerDesignSchema, HexColorSchema, InstancePermissions, Permissions, SocketEvents, issueWords } from '@slandr/shared'
import { judgeForInstance } from '../../lib/filters.js'
import { instanceName } from '../../lib/instance.js'
import { instanceSettings, serverMembers, servers, user } from '../../db/index.js'
import { locksFor, refuseLocked } from '../../lib/locks.js'
import { requireAuth, requireInstancePermission, requireNotDemo } from '../../middleware/requireAuth.js'
import { requireMembership, requirePermission } from '../../middleware/serverAccess.js'
import { can, getServerAccess } from '../../lib/access.js'
import { announceServerProfile } from '../profiles/index.js'
import { ImageError, MAX_UPLOAD_BYTES, deleteImage, isMediaKey, isVideoKey, mediaType, parseCrop, processImage, processPreview, storeImage, storePreview, tooLarge, uploadLimit, type ImageKind } from '../../lib/media.js'
import { serverRoom } from '../../socket/handlers/presence.js'
import { announceProfile } from '../../lib/profile.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { requireRoom } from '../../lib/storage.js'
import { isSoundKey, soundMime } from '../../lib/sounds.js'
import { refreshCard } from '../../lib/serverCard.js'
import { audit, auditServer } from '../../lib/audit.js'
import { parseRange } from '../../lib/ranges.js'
import { errorWords } from '../../lib/i18n.js'
import { memberServerView } from '../../lib/serverView.js'

/**
 * The one file in a multipart upload (and its "crop" field, from the crop
 * dialog), re-encoded for its kind; or null after replying with what's wrong.
 */
/**
 * An uploaded image from a multipart form, made into what its kind keeps; the reply is sent and null returned when it
 * can't be. `fields`: how many text fields the form may carry beside the file (two: a crop and a name; a badge's picture,
 * 0.9.19, three: its name, description and crop), each returned in `fields`.
 */
export async function readUpload(request: FastifyRequest, reply: FastifyReply, kind: ImageKind | 'preview' = 'avatar', { fields = 2 }: { fields?: number } = {}) {
  let file
  // A preview image for shared links (0.9.18) is a still 1.91 : 1 JPEG, up to 8 MB uploaded
  const limit = kind === 'preview' ? 8 << 20 : uploadLimit(kind)
  try {
    file = await request.file({ limits: { fileSize: limit, files: 1, fields } })
  } catch {
    reply.status(400).send({ error: request.t('Send the image as multipart form data') })
    return null
  }
  if (!file) {
    reply.status(400).send({ error: request.t('No file') })
    return null
  }
  const data = await file.toBuffer().catch(() => null)
  if (!data || file.file.truncated) {
    reply.status(413).send({ error: request.t('Too large'), message: `${request.t('That image is too large.')} ${kind === 'preview' ? request.t('Preview images can be up to 8 MB.') : tooLarge(kind, request.t)}` })
    return null
  }
  const field = (name: string) => (file.fields[name] as { value?: unknown } | undefined)?.value
  const texts: Record<string, string> = {}
  for (const [name, part] of Object.entries(file.fields)) {
    const value = (part as { value?: unknown } | undefined)?.value
    if (typeof value === 'string') texts[name] = value
  }
  const crop = parseCrop(field('crop'))
  try {
    // The form's other text field (an emoji's name, 0.7.7) rides along.
    return Object.assign(kind === 'preview' ? await processPreview(data, crop) : await processImage(data, kind, crop), { name: typeof field('name') === 'string' ? field('name') as string : null, fields: texts })
  } catch (err) {
    reply.status(400).send({ error: request.t('Bad image'), message: err instanceof ImageError ? errorWords(err, request.t) : request.t('Could not read that image') })
    return null
  }
}

/**
 * Every /media/ answer's own headers (0.10.0, S71 and S105). A file's address changes with each upload, but a removed one
 * (an avatar replaced, an emoji or sound deleted, a picture taken down) must stop being served: a browser that showed it
 * keeps it a day (max-age), a cache in between (a CDN, Cloudflare's edge) 10 minutes (s-maxage), and nginx's own cache 10
 * minutes whatever this says (nginx.conf). Opened on its own, nothing here can run as a page (a sandbox with nothing
 * allowed), and only this site's own pages may load it (CORP), as attachments already are.
 */
const MEDIA_HEADERS = {
  'Cache-Control': 'public, max-age=86400, s-maxage=600',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'same-origin',
} as const

// ------------------------------------------------------------------
// Uploaded images: avatars and server icons (5.3), and /media/* serving them.
// ------------------------------------------------------------------
const mediaRoutes: FastifyPluginAsync = async (fastify) => {
  const announce = (userId: string) => announceProfile(fastify, userId)

  // ----------------------------------------------------------------
  // GET /media/<kind>/<owner>/<name>.webp
  // Public like any image on a page; names are unguessable.
  // ----------------------------------------------------------------
  fastify.get('/media/*', async (request, reply) => {
    const key = (request.params as { '*': string })['*']
    // A soundboard sound (0.9.11) is served as the kind of audio it was found to be; everything else here is a WebP.
    const sound = isSoundKey(key)
    if (!sound && !isMediaKey(key)) return reply.status(404).send({ error: request.t('Not found') })
    // A tour video (0.9.19) in byte ranges, so its player can skip ahead and read only what it shows: one range a request
    if (isVideoKey(key)) {
      const file = await fastify.storage.stat(key).catch(() => null)
      if (!file) return reply.status(404).send({ error: request.t('Not found') })
      reply.header('Content-Type', mediaType(key)).headers(MEDIA_HEADERS).header('Accept-Ranges', 'bytes')
      // Its name changes with every upload, so the file behind an address never does: an If-Range always matches
      const range = parseRange(request.headers.range, file.bytes)
      if (range === 'bad') return reply.status(416).header('Content-Range', `bytes */${file.bytes}`).send()
      try {
        if (range) {
          const part = await fastify.storage.getRange(key, range.start, range.end)
          return reply.status(206).header('Content-Range', `bytes ${range.start}-${range.end}/${file.bytes}`).header('Content-Length', String(range.end - range.start + 1)).send(part)
        }
        const whole = await fastify.storage.get(key)
        return reply.header('Content-Length', String(file.bytes)).send(whole)
      } catch {
        return reply.status(404).send({ error: request.t('Not found') })
      }
    }
    try {
      const stream = await fastify.storage.get(key)
      return reply
        .header('Content-Type', sound ? soundMime(key) : mediaType(key))
        .headers(MEDIA_HEADERS)
        .send(stream)
    } catch {
      return reply.status(404).send({ error: request.t('Not found') })
    }
  })

  // ----------------------------------------------------------------
  // POST /api/users/me/avatar  (multipart, field "file")
  // ----------------------------------------------------------------
  fastify.post('/api/users/me/avatar', {
    preHandler: [requireAuth, requireNotDemo, rateLimit('upload'), requireRoom],
    async handler(request, reply) {
      const image = await readUpload(request, reply, 'avatar')
      if (!image) return reply
      const userId = request.user!.id
      const url = await storeImage(fastify, 'avatars', userId, image)
      const [before] = await fastify.db.select({ image: user.image }).from(user).where(eq(user.id, userId)).limit(1)
      await fastify.db.update(user).set({ image: url, updatedAt: new Date() }).where(eq(user.id, userId))
      await deleteImage(fastify, before?.image)
      await announce(userId)
      return reply.send({ image: url })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/users/me/avatar — back to your initial.
  // ----------------------------------------------------------------
  fastify.delete('/api/users/me/avatar', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const userId = request.user!.id
      const [before] = await fastify.db.select({ image: user.image }).from(user).where(eq(user.id, userId)).limit(1)
      await fastify.db.update(user).set({ image: null, updatedAt: new Date() }).where(eq(user.id, userId))
      await deleteImage(fastify, before?.image)
      await announce(userId)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/icon  (multipart, field "file")
  // ----------------------------------------------------------------
  fastify.post('/api/servers/:serverId/icon', {
    preHandler: [requireAuth, rateLimit('upload'), requirePermission(Permissions.MANAGE_SERVER), requireRoom],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      // Settings locked by an instance Admin (0.9.0)
      const iconLock = (await locksFor(fastify.db, serverId)).icon
      if (iconLock) return refuseLocked(request, reply, iconLock, 'icon')
      const image = await readUpload(request, reply, 'icon')
      if (!image) return reply
      const url = await storeImage(fastify, 'icons', serverId, image)
      const [before] = await fastify.db.select({ iconUrl: servers.iconUrl }).from(servers).where(eq(servers.id, serverId)).limit(1)
      // A new image is one they want to show.
      const [updated] = await fastify.db.update(servers).set({ iconUrl: url, iconStyle: 'upload', updatedAt: new Date() }).where(eq(servers.id, serverId)).returning()
      await deleteImage(fastify, before?.iconUrl)
      fastify.io.to(serverRoom(serverId)).emit(SocketEvents.SERVER_UPDATED, { server: memberServerView(updated) })
      void refreshCard(fastify.db, serverId, fastify.log)
      // A server's pictures are in the audit log (0.10.0 F9, W11-9): what every member and its page shows
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.icon', details: {} })
      return reply.send({ server: updated })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/banner  (multipart: file, crop)   DELETE: removed
  // A server's banner (0.9.18): one 3 : 1 crop, saved as it's picked, like the icon. On its page, its cards, as its
  // preview (its card is drawn again over it), and at the top of its channel list when that's on. Manage server, and
  // an instance Admin's lock on the icon covers it too. A GIF moves in the app and stands still on pages and in links.
  // ----------------------------------------------------------------
  const setBanner = async (serverId: string, url: string | null, actorId: string) => {
    const [before] = await fastify.db.select({ bannerUrl: servers.bannerUrl }).from(servers).where(eq(servers.id, serverId)).limit(1)
    const [updated] = await fastify.db.update(servers).set({ bannerUrl: url, updatedAt: new Date() }).where(eq(servers.id, serverId)).returning()
    await deleteImage(fastify, before?.bannerUrl)
    fastify.io.to(serverRoom(serverId)).emit(SocketEvents.SERVER_UPDATED, { server: memberServerView(updated) })
    void refreshCard(fastify.db, serverId, fastify.log)
    if (url || before?.bannerUrl) await auditServer(fastify.db, { actorId, serverId, category: 'servers', action: 'server.banner', details: { removed: !url } })
    return updated
  }
  fastify.post('/api/servers/:serverId/banner', {
    preHandler: [requireAuth, rateLimit('upload'), requirePermission(Permissions.MANAGE_SERVER), requireRoom],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const iconLock = (await locksFor(fastify.db, serverId)).icon
      if (iconLock) return refuseLocked(request, reply, iconLock, 'iconAndBanner')
      const image = await readUpload(request, reply, 'serverBanner')
      if (!image) return reply
      const url = await storeImage(fastify, 'banners', serverId, image)
      return reply.send({ server: await setBanner(serverId, url, request.user!.id) })
    },
  })
  fastify.delete('/api/servers/:serverId/banner', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_SERVER)],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const iconLock = (await locksFor(fastify.db, serverId)).icon
      if (iconLock) return refuseLocked(request, reply, iconLock, 'iconAndBanner')
      return reply.send({ server: await setBanner(serverId, null, request.user!.id) })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/search-image  (multipart: file, crop)   DELETE: back to its card
  // A public server's own preview image for shared links (0.9.18): 1.91 : 1, kept as a 1200 × 630 JPEG. Manage server.
  // ----------------------------------------------------------------
  const setServerPreview = async (serverId: string, url: string | null, actorId: string) => {
    const [before] = await fastify.db.select({ searchImage: servers.searchImage }).from(servers).where(eq(servers.id, serverId)).limit(1)
    const [updated] = await fastify.db.update(servers).set({ searchImage: url, updatedAt: new Date() }).where(eq(servers.id, serverId)).returning()
    await deleteImage(fastify, before?.searchImage)
    fastify.io.to(serverRoom(serverId)).emit(SocketEvents.SERVER_UPDATED, { server: memberServerView(updated) })
    if (url || before?.searchImage) await auditServer(fastify.db, { actorId, serverId, category: 'servers', action: 'server.search-image', details: { removed: !url } })
    return updated
  }
  const mustBePublic = async (request: FastifyRequest, reply: FastifyReply) => {
    const { serverId } = request.params as { serverId: string }
    const [s] = await fastify.db.select({ public: servers.public }).from(servers).where(eq(servers.id, serverId)).limit(1)
    if (!s?.public) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('Search and sharing is only for public servers: this one has no page of its own yet.') })
  }
  fastify.post('/api/servers/:serverId/search-image', {
    preHandler: [requireAuth, rateLimit('upload'), requirePermission(Permissions.MANAGE_SERVER), mustBePublic, requireRoom],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const image = await readUpload(request, reply, 'preview')
      if (!image) return reply
      const url = await storePreview(fastify, serverId, image)
      return reply.send({ server: await setServerPreview(serverId, url, request.user!.id) })
    },
  })
  fastify.delete('/api/servers/:serverId/search-image', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_SERVER)],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      return reply.send({ server: await setServerPreview(serverId, null, request.user!.id) })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/instance/search/image  (multipart: file, crop)   DELETE: back to Slandr's icon
  // The front page's preview image for shared links (0.9.18), with Edit the front page. The page's Save sends it.
  // ----------------------------------------------------------------
  const setInstancePreview = async (actorId: string, url: string | null) => {
    const [before] = await fastify.db.select({ searchImage: instanceSettings.searchImage }).from(instanceSettings).where(eq(instanceSettings.id, 1)).limit(1)
    await fastify.db.update(instanceSettings).set({ searchImage: url, updatedAt: new Date() }).where(eq(instanceSettings.id, 1))
    await deleteImage(fastify, before?.searchImage)
    await audit(fastify.db, { actorId, category: 'access', action: 'front.search', details: { image: url ? 'changed' : 'removed' } })
    return url
  }
  fastify.post('/api/instance/search/image', {
    preHandler: [requireInstancePermission(InstancePermissions.EDIT_ABOUT), rateLimit('upload'), requireRoom],
    async handler(request, reply) {
      const image = await readUpload(request, reply, 'preview')
      if (!image) return reply
      const url = await storePreview(fastify, 'instance', image)
      return reply.send({ image: await setInstancePreview(request.user!.id, url) })
    },
  })
  fastify.delete('/api/instance/search/image', {
    preHandler: [requireInstancePermission(InstancePermissions.EDIT_ABOUT)],
    async handler(request, reply) {
      return reply.send({ image: await setInstancePreview(request.user!.id, null) })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/users/me/banner  (multipart: file, crop)   DELETE: removed
  // PUT /api/users/me/banner-color  { color }
  // A banner across the top of your profile card (0.7.7): a wide image, or
  // without one, a color.
  // ----------------------------------------------------------------
  fastify.post('/api/users/me/banner', {
    preHandler: [requireAuth, requireNotDemo, rateLimit('upload'), requireRoom],
    async handler(request, reply) {
      const image = await readUpload(request, reply, 'banner')
      if (!image) return reply
      const userId = request.user!.id
      const url = await storeImage(fastify, 'banners', userId, image)
      const [before] = await fastify.db.select({ banner: user.banner }).from(user).where(eq(user.id, userId)).limit(1)
      await fastify.db.update(user).set({ banner: url, updatedAt: new Date() }).where(eq(user.id, userId))
      await deleteImage(fastify, before?.banner)
      await announce(userId)
      return reply.send({ banner: url })
    },
  })
  fastify.delete('/api/users/me/banner', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const userId = request.user!.id
      const [before] = await fastify.db.select({ banner: user.banner }).from(user).where(eq(user.id, userId)).limit(1)
      await fastify.db.update(user).set({ banner: null, updatedAt: new Date() }).where(eq(user.id, userId))
      await deleteImage(fastify, before?.banner)
      await announce(userId)
      return reply.status(204).send()
    },
  })
  fastify.put('/api/users/me/banner-color', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const color = (request.body as { color?: unknown } | undefined)?.color
      if (color !== null && !(typeof color === 'string' && HexColorSchema.safeParse(color).success)) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('A color like #2f6f5e, or null.') })
      const userId = request.user!.id
      await fastify.db.update(user).set({ bannerColor: color ? color.toLowerCase() : null, updatedAt: new Date() }).where(eq(user.id, userId))
      await announce(userId)
      return reply.send({ bannerColor: color ? color.toLowerCase() : null })
    },
  })
  // ----------------------------------------------------------------
  // PUT /api/users/me/banner-design  { design: BannerDesign | null }
  // A banner made in the app (0.9.21): a colour, a gradient or a pattern, with a line of text the instance's filters read
  // (an account belongs to no server). Kept beside an uploaded banner, which wins; null removes it.
  // ----------------------------------------------------------------
  fastify.put('/api/users/me/banner-design', {
    preHandler: [requireAuth, requireNotDemo],
    async handler(request, reply) {
      const raw = (request.body as { design?: unknown } | undefined)?.design
      const parsed = raw === null ? null : BannerDesignSchema.safeParse(raw)
      if (parsed && !parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: parsed.error.issues[0] ? issueWords(parsed.error.issues[0], request.t) : request.t('Check the banner.') })
      const design = parsed ? parsed.data : null
      const caught = design?.text ? await judgeForInstance(fastify.db, [design.text]) : null
      if (caught && caught.action !== 'report') return reply.status(403).send({ error: request.t('Forbidden'), code: 'WORD_FILTER', message: request.t('This banner’s text can’t be used: {{instance}} doesn’t allow a word in it.', { instance: instanceName() }) })
      const userId = request.user!.id
      await fastify.db.update(user).set({ bannerDesign: design, updatedAt: new Date() }).where(eq(user.id, userId))
      await announce(userId)
      return reply.send({ bannerDesign: design })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/profiles/me/avatar|banner  (multipart)   DELETE: back to the account's
  // Your avatar and banner in one server (0.7.7), with Change nickname.
  // ----------------------------------------------------------------
  for (const which of ['avatar', 'banner'] as const) {
    const column = which === 'avatar' ? serverMembers.avatar : serverMembers.banner
    const mayChange = async (request: FastifyRequest, reply: FastifyReply) => {
      const { serverId } = request.params as { serverId: string }
      const access = await getServerAccess(fastify.db, request.user!.id, serverId)
      if (!access || access.adminView) return reply.status(404).send({ error: request.t('Not found') })
      if (!can(access, Permissions.CHANGE_NICKNAME)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('This server’s roles don’t let you change your profile here.') })
    }
    const current = async (serverId: string, userId: string) =>
      (await fastify.db.select({ url: column }).from(serverMembers).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1))[0]?.url
    fastify.post(`/api/servers/:serverId/profiles/me/${which}`, {
      preHandler: [requireAuth, requireNotDemo, rateLimit('upload'), mayChange, requireRoom],
      async handler(request, reply) {
        const { serverId } = request.params as { serverId: string }
        const image = await readUpload(request, reply, which)
        if (!image) return reply
        const me = request.user!.id
        const url = await storeImage(fastify, which === 'avatar' ? 'avatars' : 'banners', me, image)
        const before = await current(serverId, me)
        await fastify.db.update(serverMembers).set(which === 'avatar' ? { avatar: url } : { banner: url }).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, me)))
        await deleteImage(fastify, before)
        return reply.send({ profile: await announceServerProfile(fastify, serverId, me) })
      },
    })
    fastify.delete(`/api/servers/:serverId/profiles/me/${which}`, {
      preHandler: [requireAuth, requireMembership],
      async handler(request, reply) {
        const { serverId } = request.params as { serverId: string }
        const me = request.user!.id
        const before = await current(serverId, me)
        await fastify.db.update(serverMembers).set(which === 'avatar' ? { avatar: null } : { banner: null }).where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, me)))
        await deleteImage(fastify, before)
        return reply.send({ profile: await announceServerProfile(fastify, serverId, me) })
      },
    })
  }
}

// One file per request, at most 10 MB (each route asks for less), and a crop.
export const multipartLimits = { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 2 }
export default mediaRoutes
