import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { randomBytes } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import sharp from 'sharp'
import { Permissions, TOUR_MAX_BYTES, TOUR_MAX_MS, tourLength, type ServerTourSettings } from '@slandr/shared'
import { serverTours, servers, user, type ServerTourRow } from '../../db/index.js'
import { requireAuth, requireNotDemo } from '../../middleware/requireAuth.js'
import { requirePermission } from '../../middleware/serverAccess.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { requireRoom } from '../../lib/storage.js'
import { VideoUnreadable, cleanFilename, videoToolsReady } from '../../lib/imageEncode.js'
import { VideoRefused, sniffVideo } from '../../lib/video.js'
import { QueueFull, TourBusy, dropTourJobs, queueTourVideo, tourPending } from '../../lib/videoQueue.js'
import { deleteImage } from '../../lib/media.js'
import { webPicture } from '../../lib/pictureBytes.js'
import { auditServer } from '../../lib/audit.js'

/** What a picture chosen as a poster is uploaded at most (a frame the browser captured, or a picture of one's own) */
const POSTER_MAX_BYTES = 10 * 1024 * 1024
const POSTER_SIDE = 1280
const MB = TOUR_MAX_BYTES / 1024 / 1024

/** The tour as Server settings shows it, with who added it. */
export async function tourSettings(db: FastifyRequest['server']['db'], serverId: string): Promise<ServerTourSettings | null> {
  const [row] = await db.select({ t: serverTours, by: { id: user.id, name: user.name } }).from(serverTours).leftJoin(user, eq(user.id, serverTours.uploadedBy)).where(eq(serverTours.serverId, serverId)).limit(1)
  if (!row) return null
  const t = row.t
  return {
    url: t.videoUrl, posterUrl: t.posterUrl, durationMs: t.durationMs, width: t.width, height: t.height,
    contentType: t.contentType, bytes: t.bytes, codec: t.codec, fileName: t.fileName, posterAtMs: t.posterAtMs,
    uploadedBy: row.by?.id ? { id: row.by.id, name: row.by.name } : null, createdAt: t.createdAt.toISOString(),
  }
}

/** Its files, gone with it or when another replaces it. */
const removeFiles = async (fastify: { log: FastifyRequest['log'] }, t: Pick<ServerTourRow, 'videoUrl' | 'posterUrl'> | undefined) => {
  if (!t) return
  await deleteImage(fastify, t.videoUrl)
  await deleteImage(fastify, t.posterUrl)
}

const refuse = (reply: FastifyReply, status: number, code: string, message: string, more: Record<string, unknown> = {}) =>
  reply.status(status).send({ error: status === 413 ? reply.request.t('Too large') : status === 415 ? reply.request.t('Unsupported media type') : status === 429 ? reply.request.t('Too many requests') : status === 503 ? reply.request.t('Busy') : reply.request.t('Refused'), code, message, ...more })

const refusedHevc = (reply: FastifyReply) => refuse(reply, 415, 'NOT_VIDEO', reply.request.t('That MP4 is H.265 (HEVC), which plays only in Safari and Edge: most visitors would see nothing. Export it as H.264 instead (often “Most compatible”), then add it again.'), { codec: 'hevc' })
const refusedLong = (reply: FastifyReply, durationMs: number) => refuse(reply, 422, 'TOO_LONG', reply.request.t('It’s {{length}} long. A tour video is at most {{most}} minutes: trim it, or cut a shorter one. Nothing was kept.', { length: tourLength(durationMs), most: TOUR_MAX_MS / 60_000 }), { durationMs, maxMs: TOUR_MAX_MS })

// ------------------------------------------------------------------
// /api/servers/:serverId/tour — a public server's tour video (0.9.19), set in Server settings → Overview's Search and
// sharing by Manage server and saved as soon as it's ready, like the banner. Up to 2 minutes and 100 MB, MP4 or WebM
// (recognised by its first bytes, then ffprobe), copied by the video lane without its metadata (nothing re-encoded),
// with a poster frame. H.265 is refused: it plays only in Safari and Edge. Shown on its page under Join ("See inside
// first"), with a "Tour · m:ss" mark on its cards, while it's public.
//   GET    → { tour, pending }              POST (multipart "file") → 202 { tour, pending } (0.9.19, part twelve: it
//   waits its turn for ffmpeg, `pending` says where it stands; the tour before it shows until it's ready)
//   POST /poster (multipart "file", field "atMs": the frame's time) → { tour }      DELETE → 204
//   DELETE /upload → 204: Cancel while it's sent or waits its turn (leaving the page doesn't stop it; this does), or
//   dismiss one that failed
// ------------------------------------------------------------------
export const serverTourRoutes: FastifyPluginAsync = async (fastify) => {
  const manage = [requireAuth, requirePermission(Permissions.MANAGE_SERVER)]
  // The upload getting ready for each server, which Cancel stops (and a newer upload replaces)
  const inFlight = new Map<string, AbortController>()
  // Search and sharing is a public server's (as its preview image is): one that isn't has no page to show a tour on
  const mustBePublic = async (request: FastifyRequest, reply: FastifyReply) => {
    const { serverId } = request.params as { serverId: string }
    const [s] = await fastify.db.select({ public: servers.public }).from(servers).where(eq(servers.id, serverId)).limit(1)
    if (!s?.public) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('A tour video is for public servers: this one has no page of its own yet.') })
  }

  fastify.get('/', { preHandler: manage }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    return reply.send({ tour: await tourSettings(fastify.db, serverId), pending: await tourPending(fastify.db, serverId) })
  })

  fastify.post('/', { preHandler: [requireAuth, requireNotDemo, rateLimit('upload'), requirePermission(Permissions.MANAGE_SERVER), mustBePublic, requireRoom] }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const me = request.user!.id
    // One at a time for a server: a second while the first goes up or is got ready is refused, never the first stopped.
    // Registered before anything is awaited, so Cancel (DELETE /upload) reaches it at any point from here
    if (inFlight.has(serverId)) return reply.status(409).send({ error: request.t('Conflict'), code: 'TOUR_BUSY', message: request.t('A tour video is already being got ready for this server. Wait for it, or cancel it first.') })
    const ctrl = new AbortController()
    inFlight.set(serverId, ctrl)
    try {
      return await addTour(request, reply, serverId, me, ctrl.signal)
    } finally {
      if (inFlight.get(serverId) === ctrl) inFlight.delete(serverId)
    }
  })
  const cancelled = (reply: FastifyReply) => reply.status(400).send({ error: reply.request.t('Cancelled'), code: 'CANCELLED', message: reply.request.t('Cancelled: nothing was kept.') })
  async function addTour(request: FastifyRequest, reply: FastifyReply, serverId: string, me: string, signal: AbortSignal) {
    let file
    try {
      file = await request.file({ limits: { fileSize: TOUR_MAX_BYTES, files: 1, fields: 0 } })
    } catch {
      return reply.status(400).send({ error: request.t('Send the video as multipart form data') })
    }
    if (!file) return reply.status(400).send({ error: request.t('No file') })
    const data = await file.toBuffer().catch(() => null)
    if (!data || file.file.truncated) return refuse(reply, 413, 'TOO_LARGE', request.t('A tour video can be up to {{size}} MB: that one is larger. Trim it, or export it at a lower quality.', { size: MB }), { limitMb: MB })
    if (!data.length) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('That file is empty.') })
    const name = file.filename ? cleanFilename(file.filename) : null
    // A kind it can't play, by its first bytes: a QuickTime .mov, an MKV, an AVI, a picture…
    const kind = sniffVideo(data)
    const ext = name?.match(/\.([A-Za-z0-9]{1,5})$/)?.[1]?.toLowerCase()
    if (!kind) {
      // (each kind of file its own whole sentence, 0.9.20)
      const said = ext === 'mov'
        ? request.t('That’s a QuickTime .mov, which browsers can’t all play. Export it as MP4 (H.264 with AAC sound) or WebM, then add it again. Most phones and editors have “MP4” under Export or Share.')
        : ext ? request.t('That’s a .{{ext}} file, which isn’t a video browsers play. Export it as MP4 (H.264 with AAC sound) or WebM, then add it again. Most phones and editors have “MP4” under Export or Share.', { ext })
          : request.t('That’s not a video browsers play. Export it as MP4 (H.264 with AAC sound) or WebM, then add it again. Most phones and editors have “MP4” under Export or Share.')
      return refuse(reply, 415, 'NOT_VIDEO', said)
    }
    if (!(await videoToolsReady())) return refuse(reply, 503, 'NO_VIDEO_TOOLS', request.t('This server can’t get videos ready: ffmpeg isn’t installed where Slandr runs. Ask whoever runs it.'))
    if (signal.aborted) return cancelled(reply)
    // Accepted at once (0.9.19, part twelve): it waits its turn for ffmpeg, and Search and sharing says so until it's
    // ready; leaving the page doesn't stop it, Cancel does. H.265 and a clip over 2 minutes are refused now, as soon as
    // ffprobe has read them; the copy itself waits for the queue (lib/videoQueue.ts)
    try {
      await queueTourVideo(fastify, { data, kind, serverId, ownerId: me, fileName: name })
    } catch (err) {
      if (err instanceof VideoRefused && err.why !== 'codec') return err.why === 'hevc' ? refusedHevc(reply) : refusedLong(reply, err.durationMs)
      if (err instanceof VideoUnreadable || err instanceof VideoRefused) return refuse(reply, 422, 'VIDEO_FAILED', request.t('Slandr couldn’t get it ready: the file may be damaged, or its picture or sound isn’t a kind browsers play. Export it again as MP4 (H.264 with AAC sound) or WebM.'))
      if (err instanceof TourBusy) return reply.status(409).send({ error: request.t('Conflict'), code: 'TOUR_BUSY', message: request.t('A tour video is already waiting its turn for this server. Wait for it, or cancel it first.') })
      if (err instanceof QueueFull) {
        return err.why === 'person'
          ? refuse(reply, 429, 'VIDEOS_PREPARING', request.t('Your other videos are still waiting their turn: try again in a moment.'))
          : refuse(reply, 503, 'VIDEO_BUSY', request.t('Slandr has too many videos waiting their turn right now. Try again in a few minutes; the upload starts over.'))
      }
      // The server deleted while it was sent (its job can't be written): nothing kept
      const [still] = await fastify.db.select({ id: servers.id }).from(servers).where(eq(servers.id, serverId)).limit(1)
      if (!still) return reply.status(404).send({ error: request.t('Not found') })
      throw err
    }
    // Cancelled while it was taken in: it goes again
    if (signal.aborted) {
      await dropTourJobs(fastify.db, serverId)
      return cancelled(reply)
    }
    return reply.status(202).send({ tour: await tourSettings(fastify.db, serverId), pending: await tourPending(fastify.db, serverId) })
  }

  // Its poster: a frame the browser took from the video (Choose its poster…), or a picture of one's own
  fastify.post('/poster', { preHandler: [requireAuth, requireNotDemo, rateLimit('upload'), requirePermission(Permissions.MANAGE_SERVER), requireRoom] }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const [tour] = await fastify.db.select().from(serverTours).where(eq(serverTours.serverId, serverId)).limit(1)
    if (!tour) return reply.status(404).send({ error: request.t('Not found'), message: request.t('Add a tour video first.') })
    // A new video on its way would take this poster's place: choose it once that one is ready
    const pending = await tourPending(fastify.db, serverId)
    if (inFlight.has(serverId) || (pending && pending.state !== 'failed')) return reply.status(409).send({ error: request.t('Conflict'), code: 'TOUR_BUSY', message: request.t('A new tour video is being got ready: choose its poster once it’s ready.') })
    let file
    try {
      file = await request.file({ limits: { fileSize: POSTER_MAX_BYTES, files: 1, fields: 1 } })
    } catch {
      return reply.status(400).send({ error: request.t('Send the picture as multipart form data') })
    }
    if (!file) return reply.status(400).send({ error: request.t('No file') })
    const data = await file.toBuffer().catch(() => null)
    if (!data || file.file.truncated) return reply.status(413).send({ error: request.t('Too large'), message: request.t('A poster can be up to 10 MB.') })
    const at = Number((file.fields.atMs as { value?: unknown } | undefined)?.value)
    const atMs = Number.isInteger(at) && at >= 0 && at <= tour.durationMs ? at : null
    let poster: Buffer
    try {
      // Only a JPEG, PNG, GIF or WebP by its first bytes reaches sharp (0.9.21, lib/pictureBytes.ts)
      if (!webPicture(data)) throw new Error('not a picture')
      const meta = await sharp(data, { pages: 1, limitInputPixels: 64_000_000 }).metadata()
      if (!meta.format || !['jpeg', 'png', 'webp', 'gif'].includes(meta.format)) throw new Error('not a picture')
      poster = await sharp(data, { pages: 1, limitInputPixels: 64_000_000 }).rotate().resize({ width: POSTER_SIDE, height: POSTER_SIDE, fit: 'inside', withoutEnlargement: true }).webp({ quality: 85, effort: 4 }).toBuffer()
    } catch {
      return reply.status(400).send({ error: request.t('Bad image'), message: request.t('That file is not a picture. Try a JPG, PNG or WebP.') })
    }
    const key = `tours/${serverId}/${randomBytes(16).toString('hex')}.webp`
    await fastify.storage.put(key, poster, 'image/webp')
    // Only for the video it was chosen for: replaced or removed meanwhile, the picture goes and nothing changes
    const [updated] = await fastify.db.update(serverTours).set({ posterUrl: `/media/${key}`, posterAtMs: atMs })
      .where(and(eq(serverTours.serverId, serverId), eq(serverTours.videoUrl, tour.videoUrl))).returning({ id: serverTours.serverId })
    if (!updated) {
      await fastify.storage.remove(key).catch(() => {})
      return reply.status(409).send({ error: request.t('Conflict'), code: 'TOUR_CHANGED', message: request.t('The tour video changed while its poster was saved. Choose its poster again.') })
    }
    await deleteImage(fastify, tour.posterUrl)
    return reply.send({ tour: await tourSettings(fastify.db, serverId) })
  })

  fastify.delete('/upload', { preHandler: manage }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    inFlight.get(serverId)?.abort()
    // Waiting its turn or being prepared (0.9.19, part twelve): stopped, its original deleted; a failed one is dismissed
    await dropTourJobs(fastify.db, serverId, { failed: true })
    return reply.status(204).send()
  })

  fastify.delete('/', { preHandler: manage }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    // A replacement still waiting its turn goes with it (0.9.19, part twelve): Remove leaves no tour at all
    await dropTourJobs(fastify.db, serverId, { failed: true })
    const [gone] = await fastify.db.delete(serverTours).where(eq(serverTours.serverId, serverId)).returning()
    if (gone) {
      await removeFiles(fastify, gone)
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.tour-removed', details: { length: tourLength(gone.durationMs) } })
    }
    return reply.status(204).send()
  })
}
