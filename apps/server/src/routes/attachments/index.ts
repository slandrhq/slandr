import type { FastifyPluginAsync } from 'fastify'
import { and, count, eq, inArray, isNull } from 'drizzle-orm'
import { AttachmentAltSchema, AttachmentOrderSchema, Permissions, type Permission, issueWords } from '@slandr/shared'
import { attachments, channels, messages } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { LOOKING_ONLY, actsBy, can, getChannelAccess } from '../../lib/access.js'
import { announceFiles } from '../../lib/posting.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { requireRoom } from '../../lib/storage.js'

import { VERIFY_TO_POST, mustVerifyToPost } from '../../lib/verification.js'
import { ACCEPT_TO_POST, mustAcceptAbout } from '../../lib/about.js'
import { edited, limitMessage, nameRefusal, owesRules, pausedWords, postingLimit } from '../../lib/safety.js'
import { isPageRoot } from '../../lib/pages.js'
import { attachmentsFor, describe, isImage, isVideo, processUpload, removeUnsent, reorderFiles, sizeOf, storeUpload, unsent, type Processed } from '../../lib/attachments.js'
import { LaneAbandoned, LaneFull, PictureUnkeepable, VideoUnavailable, VideoUnreadable, unkeepableCode, videoToolsReady } from '../../lib/imageEncode.js'
import { AUDIO_BRANDS, majorBrand, sniffOtherVideo, sniffVideo } from '../../lib/video.js'
import { QueueFull, placeOfAttachment, queueAttachmentVideo } from '../../lib/videoQueue.js'
import { imageScanners, scanImage } from '../../lib/imageScan.js'
import { ImageError } from '../../lib/media.js'
import { limits } from '../../lib/entitlements.js'
import { parseRange } from '../../lib/ranges.js'
import { errorWords } from '../../lib/i18n.js'
import { REFUSED_WORDS } from '../../lib/e2eeSend.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// Unsent uploads one person can have waiting at once.
const MAX_UNSENT = 30

/** A download name for Content-Disposition: plain ASCII fallback, and the real name encoded. */
function disposition(kind: 'inline' | 'attachment', name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

/**
 * Files in messages (3.18, 3.19). Upload first, for a channel you can post
 * files in; then send the message with the attachments' ids. A file is
 * served only to people who can read its message (its uploader, until then).
 * A page's pictures and files (0.9.6) are uploaded by the pages routes and
 * served here, to whoever can see the page's channel.
 */
const attachmentRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // POST /api/attachments?channelId=  (multipart, field "file")
  // ----------------------------------------------------------------
  fastify.post<{ Querystring: { channelId?: string; encrypted?: string } }>('/', {
    preHandler: [requireAuth, rateLimit('attach'), requireRoom],
    async handler(request, reply) {
      const me = request.user!.id
      const channelId = request.query.channelId ?? ''
      if (!UUID.test(channelId)) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Which channel is it for?') })
      const access = await getChannelAccess(fastify.db, me, channelId)
      if (!access || !can(access, Permissions.VIEW_CHANNEL)) return reply.status(404).send({ error: request.t('Not found') })
      // Direct messages take files; in a server it's a permission.
      // Somewhere to send it: the channel, or (0.9.11) a thread in it
      if (!can(access, (Permissions.SEND_MESSAGES | Permissions.SEND_IN_THREADS) as Permission) || (!access.dm && !can(access, Permissions.ATTACH_FILES))) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Your roles here don\u2019t include Attach files.') })
      }
      if (await mustVerifyToPost(fastify.db, me, access.channel.serverId)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(VERIFY_TO_POST), code: 'EMAIL_UNVERIFIED' })
      if (await mustAcceptAbout(fastify.db, me)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(ACCEPT_TO_POST), code: 'ABOUT_NOT_ACCEPTED' })
      if (access.channel.serverId && !access.dm && await owesRules(fastify, access.channel.serverId, me, access)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Accept this server’s rules to post here.'), code: 'RULES_NOT_ACCEPTED' })
      // A file sealed on the sender's device (0.9.2 to 0.10.2) isn't taken anywhere (1.0.0), and an encrypted conversation
      // takes no plain one until someone in it continues without encryption.
      if (request.query.encrypted === '1') return reply.status(409).send({ error: request.t('Conflict'), message: request.t(REFUSED_WORDS.ENCRYPTION_UNAVAILABLE.send), code: 'ENCRYPTION_UNAVAILABLE' })
      const [{ encryption }] = access.dm ? await fastify.db.select({ encryption: channels.encryption }).from(channels).where(eq(channels.id, channelId)).limit(1) : [{ encryption: 'off' }]
      if (encryption === 'on') return reply.status(409).send({ error: request.t('Conflict'), message: request.t(REFUSED_WORDS.ENCRYPTED_ONLY.send), code: 'ENCRYPTED_ONLY' })
      const [{ n }] = await fastify.db.select({ n: count() }).from(attachments).where(and(eq(attachments.uploaderId, me), unsent))
      if (n >= MAX_UNSENT) return reply.status(429).send({ error: request.t('Too many requests'), message: request.t('Send or remove the files you have waiting first.') })

      // The instance's limit, unless a module grants the server more (lib/entitlements.ts).
      const { 'server.attachmentMb': attachmentLimitMb } = await limits(fastify.db, ['server.attachmentMb'], { serverId: access.channel.serverId ?? undefined })
      const limit = attachmentLimitMb * 1024 * 1024
      let file
      try {
        file = await request.file({ limits: { fileSize: limit, files: 1, fields: 0 } })
      } catch {
        return reply.status(400).send({ error: request.t('Send the file as multipart form data') })
      }
      if (!file) return reply.status(400).send({ error: request.t('No file') })
      const data = await file.toBuffer().catch(() => null)
      if (!data || file.file.truncated) {
        return reply.status(413).send({ error: request.t('Too large'), message: request.t('Files can be up to {{attachmentLimitMb}} MB here.', { attachmentLimitMb }), limitMb: attachmentLimitMb })
      }
      if (data.length === 0) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('That file is empty.') })
      // The request given up (the person went away, or took the file off before it was ready): a PNG waiting for its
      // lossless encode (0.9.18) leaves the queue, and nothing is stored
      const gone = new AbortController()
      // What it stored, once stored (0.9.18, part five): given up before the answer went out, nothing points at it, so it
      // goes now rather than at the daily sweep
      let stored: string | null = null
      reply.raw.on('close', () => {
        if (reply.raw.writableFinished) return
        gone.abort()
        if (stored) removeUnsent(fastify.db, stored, fastify.log).catch((err) => fastify.log.warn({ err }, 'could not take back an abandoned upload'))
      })
      // Gone already, before the listener was there to hear it
      if (reply.raw.destroyed) gone.abort()
      // A video (0.9.19, part twelve): accepted at once, waiting its turn for ffmpeg (lib/videoQueue.ts). Its message can
      // be sent now; it shows "Preparing video…" until it's ready
      const kind = sniffVideo(data)
      const other = kind ? null : sniffOtherVideo(data)
      if (kind || other) {
        if (!(await videoToolsReady())) return reply.status(503).send({ error: request.t('Service unavailable'), code: 'VIDEO_UNAVAILABLE', message: errorWords(new VideoUnavailable('tools', AUDIO_BRANDS.has(majorBrand(data) ?? '')), request.t) })
        if (gone.signal.aborted) return reply.status(400).send({ error: request.t('Cancelled') })
        let queued
        try {
          queued = await queueAttachmentVideo(fastify, { data, kind, other, filename: file.filename, channelId, uploaderId: me, maxBytes: limit })
        } catch (err) {
          if (err instanceof QueueFull) {
            return err.why === 'person'
              ? reply.status(429).send({ error: request.t('Too many requests'), code: 'VIDEOS_PREPARING', message: errorWords(err, request.t) })
              : reply.status(503).send({ error: request.t('Service unavailable'), code: 'VIDEO_UNAVAILABLE', message: errorWords(err, request.t) })
          }
          if (err instanceof VideoUnreadable) return reply.status(422).send({ error: request.t('Unprocessable'), code: 'VIDEO_UNREADABLE', message: errorWords(err, request.t) })
          throw err
        }
        if (gone.signal.aborted) {
          await removeUnsent(fastify.db, queued.attachment.id, fastify.log)
          return reply.status(400).send({ error: request.t('Cancelled') })
        }
        stored = queued.attachment.id
        return reply.status(201).send({ attachment: describe(queued.attachment), queue: queued.place })
      }
      let processed: Processed
      try {
        processed = await processUpload(data, file.filename, file.mimetype, { owner: me, signal: gone.signal, maxBytes: limit })
      } catch (err) {
        if (err instanceof LaneFull) {
          return reply.status(429).send(err.what === 'videos'
            ? { error: request.t('Too many requests'), code: 'VIDEOS_PREPARING', message: request.t('Videos are still getting ready: try again in a moment.') }
            : { error: request.t('Too many requests'), code: 'PICTURES_PREPARING', message: request.t('Pictures are still being prepared: try again in a moment.') })
        }
        if (err instanceof LaneAbandoned) return reply.status(400).send({ error: request.t('Cancelled') })
        // A video that can't be copied without its metadata now is refused, never kept as it came (0.9.19)
        if (err instanceof VideoUnavailable) return reply.status(503).send({ error: request.t('Service unavailable'), code: 'VIDEO_UNAVAILABLE', message: errorWords(err, request.t) })
        if (err instanceof VideoUnreadable) return reply.status(422).send({ error: request.t('Unprocessable'), code: 'VIDEO_UNREADABLE', message: errorWords(err, request.t) })
        // A raw, or a HEIC or DNG that doesn't parse: its metadata can't be taken out (0.9.19, part eleven)
        if (err instanceof PictureUnkeepable) return reply.status(422).send({ error: request.t('Unprocessable'), code: unkeepableCode(err), message: errorWords(err, request.t) })
        return reply.status(400).send({ error: request.t('Validation failed'), message: err instanceof ImageError ? errorWords(err, request.t) : request.t('Could not read that image.') })
      }
      // A video's copy waits in its work folder until it's stored: taken away on every way out before then (0.9.18)
      try {
        if (gone.signal.aborted) return reply.status(400).send({ error: request.t('Cancelled') })
        // What's kept is the limit's business too: a PNG kept lossless (0.9.18) can come out larger than it went in
        if (sizeOf(processed) > limit) {
          return reply.status(413).send({ error: request.t('Too large'), message: processed.durationMs !== undefined ? request.t('Its copy would be {{size}} MB: over the {{max}} MB limit here.', { size: Math.ceil(sizeOf(processed) / 1024 / 1024), max: attachmentLimitMb }) : request.t('Kept as it is, without losing a pixel, this picture would be {{size}} MB: over the {{max}} MB limit here.', { size: Math.ceil(sizeOf(processed) / 1024 / 1024), max: attachmentLimitMb }), limitMb: attachmentLimitMb })
        }
        // An image scanner, where a module added one (0.9.12; none ships): shown each picture for a server channel before it
        // can be posted, and a video's cover frame (0.9.18), only that: the rest of a video isn't shown to it
        let scanHold = false
        const video = processed.durationMs !== undefined
        if (access.channel.serverId && processed.width !== null && imageScanners().length) {
          const shown = video && processed.preview
            ? { data: processed.preview, contentType: 'image/webp', width: null, height: null, videoCover: true }
            : { data: processed.data, contentType: processed.contentType, width: processed.width, height: processed.height }
          const verdict = await scanImage({ ...shown, uploaderId: me, channelId, serverId: access.channel.serverId }, fastify.log)
          if (verdict === 'refuse') return reply.status(422).send({ error: request.t('Refused'), code: 'IMAGE_REFUSED', message: video ? request.t('This video wasn’t accepted here.') : request.t('This picture wasn’t accepted here.') })
          scanHold = verdict === 'hold'
        }
        const row = await storeUpload(fastify.db, channelId, me, processed)
        // Given up while it was being stored (a large file takes a moment to write): taken back at once
        if (gone.signal.aborted) {
          await removeUnsent(fastify.db, row.id, fastify.log)
          return reply.status(400).send({ error: request.t('Cancelled') })
        }
        stored = row.id
        if (scanHold) await fastify.db.update(attachments).set({ scanHold: true }).where(eq(attachments.id, row.id))
        // A PNG that waited too long for a lossless encode was kept lossy (0.9.18): the tray says so
        return reply.status(201).send({ attachment: describe(row), ...(processed.lossy && { lossy: true }) })
      } finally {
        await processed.release?.()
      }
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/attachments/:id — remove your upload before it's sent
  // ----------------------------------------------------------------
  fastify.delete<{ Params: { id: string } }>('/:id', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      if (!UUID.test(request.params.id)) return reply.status(404).send({ error: request.t('Not found') })
      const [row] = await fastify.db.select({ id: attachments.id }).from(attachments)
        .where(and(eq(attachments.id, request.params.id), eq(attachments.uploaderId, request.user!.id), unsent)).limit(1)
      if (!row) return reply.status(404).send({ error: request.t('Not found') })
      await removeUnsent(fastify.db, row.id, fastify.log)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/attachments/:id  { altText }
  // A picture's alt text (0.9.18), by its sender: in the tray before it's
  // sent, or later through Edit. '' takes it away. Everyone looking at its
  // message hears of the change (message:files).
  // ----------------------------------------------------------------
  fastify.patch<{ Params: { id: string } }>('/:id', {
    preHandler: [requireAuth, rateLimit('altText')],
    async handler(request, reply) {
      const me = request.user!.id
      const body = AttachmentAltSchema.safeParse(request.body ?? {})
      if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), message: body.error.issues[0] && issueWords(body.error.issues[0], request.t), issues: body.error.flatten((i) => issueWords(i, request.t)) })
      if (!UUID.test(request.params.id)) return reply.status(404).send({ error: request.t('Not found') })
      const [row] = await fastify.db
        .select({ a: attachments, authorId: messages.authorId, messageDeleted: messages.deletedAt })
        .from(attachments)
        .leftJoin(messages, eq(attachments.messageId, messages.id))
        .where(and(eq(attachments.id, request.params.id), eq(attachments.uploaderId, me)))
        .limit(1)
      // Someone else's file looks like no file at all
      if (!row || row.a.pageId || row.messageDeleted || (row.a.messageId && row.authorId !== me)) return reply.status(404).send({ error: request.t('Not found') })
      // Only a picture has alt text; a sealed file's words would be readable here, so it has none
      if (!isImage(row.a) || row.a.encrypted) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Only a picture has alt text.') })
      if (row.a.messageId) {
        const access = await getChannelAccess(fastify.db, me, row.a.channelId)
        if (!access || !can(access, Permissions.VIEW_CHANNEL)) return reply.status(404).send({ error: request.t('Not found') })
        // What an instance Admin wrote here earlier, a read-only look leaves as it is (as an edit does)
        if (!actsBy(access, Permissions.SEND_MESSAGES) && !actsBy(access, Permissions.SEND_IN_THREADS)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(LOOKING_ONLY) })
        // Posting paused by an instance Admin (0.9.21): a posted picture's words wait too, as an edit does; an Admin looking in can
        const paused = access.channel.serverId && !access.adminView ? await pausedWords(fastify, access.channel.serverId, request.t) : null
        if (paused) return reply.status(403).send({ error: request.t('Forbidden'), code: 'PAUSED', message: paused })
      }
      // Read by the filters, like the words beside it (0.9.12)
      const [ch] = await fastify.db.select({ serverId: channels.serverId }).from(channels).where(eq(channels.id, row.a.channelId)).limit(1)
      if (ch?.serverId && body.data.altText) {
        const refused = await nameRefusal(fastify, { serverId: ch.serverId, channelId: row.a.channelId, userId: me, texts: [body.data.altText], what: 'altText', t: request.t })
        if (refused) return reply.status(403).send({ error: request.t('Forbidden'), message: refused, code: 'WORD_FILTER' })
      }
      const [updated] = await fastify.db.update(attachments).set({ altText: body.data.altText || null }).where(eq(attachments.id, row.a.id)).returning()
      if (updated.messageId) await announceFiles(fastify, updated.messageId)
      return reply.send({ attachment: describe(updated) })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/attachments/order  { messageId, attachmentIds }
  // A posted message's pictures, videos and files in a new order (0.10.2), by
  // its author alone, as an edit is (moderators included: nobody rearranges
  // anyone else's). Every one of its files, once. Not an encrypted
  // conversation's. Everyone looking at it hears the new order
  // (message:files), and a forum's list reads its post again (its cover). No
  // "(edited)" mark, no outgoing webhook, no audit line: its words are as
  // they were, and it's one's own message.
  // ----------------------------------------------------------------
  fastify.put('/order', {
    // (each new order reaches everyone looking at the message: counted with edits)
    preHandler: [requireAuth, rateLimit('edit')],
    async handler(request, reply) {
      const me = request.user!.id
      const body = AttachmentOrderSchema.safeParse(request.body ?? {})
      if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), message: body.error.issues[0] && issueWords(body.error.issues[0], request.t), issues: body.error.flatten((i) => issueWords(i, request.t)) })
      const { messageId, attachmentIds } = body.data
      const [message] = await fastify.db
        .select({ channelId: messages.channelId, authorId: messages.authorId, e2eeEpoch: messages.e2eeEpoch, encryption: channels.encryption, channelName: channels.name })
        .from(messages).innerJoin(channels, eq(channels.id, messages.channelId))
        .where(and(eq(messages.id, messageId), isNull(messages.deletedAt))).limit(1)
      if (!message) return reply.status(404).send({ error: request.t('Not found') })
      const access = await getChannelAccess(fastify.db, me, message.channelId)
      if (!access || !can(access, Permissions.VIEW_CHANNEL)) return reply.status(404).send({ error: request.t('Not found') })
      // A page's discussion root isn't a message to edit (0.7.4)
      if (await isPageRoot(fastify.db, messageId)) return reply.status(404).send({ error: request.t('Not found') })
      if (message.authorId !== me) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can only edit your own messages.') })
      // What an instance Admin wrote here earlier, a read-only look leaves as it is (as an edit does)
      if (!actsBy(access, Permissions.SEND_MESSAGES) && !actsBy(access, Permissions.SEND_IN_THREADS)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(LOOKING_ONLY) })
      if (await mustAcceptAbout(fastify.db, me)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(ACCEPT_TO_POST), code: 'ABOUT_NOT_ACCEPTED' })
      // An encrypted conversation's files (sealed, or beside sealed ones) keep the order they were sent in, as their alt text does
      const sealed = message.e2eeEpoch !== null || message.encryption !== 'off'
        || (await fastify.db.select({ id: attachments.id }).from(attachments).where(and(eq(attachments.messageId, messageId), eq(attachments.encrypted, true))).limit(1)).length > 0
      if (sealed) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('An encrypted conversation’s files keep the order they were sent in.'), code: 'ENCRYPTED' })
      // Paused posting, a timeout, the server's rules and slow mode's edits, as an edit (a server's message only)
      const limit = await postingLimit(fastify, { userId: me, access, kind: 'edit', t: request.t, messageId })
      if (limit) return reply.status(403).send({ error: request.t('Forbidden'), message: limitMessage(limit, message.channelName ?? '', request.t), code: limit.code, limit })
      const result = await reorderFiles(fastify.db, messageId, attachmentIds)
      if (result === 'gone') return reply.status(404).send({ error: request.t('Not found') })
      if (result === 'mismatch') return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Name each of the message’s files once, in their new order.'), code: 'NOT_ITS_FILES' })
      if (result === 'done') {
        // One of the message's edits in slow mode's wait (0.10.0), as a change everyone in the channel sees
        await edited(fastify, access, me, messageId)
        await announceFiles(fastify, messageId)
      }
      return reply.send({ attachments: (await attachmentsFor(fastify.db, [messageId])).get(messageId) ?? [] })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/attachments/:id — one of your own uploads as it is now, with its place in the queue while a video waits
  // its turn (0.9.19, part twelve): the tray asks again after a reconnect, where a socket event may have been missed
  // ----------------------------------------------------------------
  fastify.get<{ Params: { id: string } }>('/:id', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      if (!UUID.test(request.params.id)) return reply.status(404).send({ error: request.t('Not found') })
      const [row] = await fastify.db.select().from(attachments).where(and(eq(attachments.id, request.params.id), eq(attachments.uploaderId, request.user!.id))).limit(1)
      if (!row) return reply.status(404).send({ error: request.t('Not found') })
      const queue = row.state === 'preparing' ? await placeOfAttachment(fastify.db, row.id) : null
      return reply.send({ attachment: describe(row), ...(queue && { queue }) })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/attachments/messages { messageIds } — these messages' files as they are now, for the ones you can read
  // (0.9.19, part twelve's second read): after a reconnect, a page asks about every message it has loaded whose video
  // was still being prepared, since a message:files may have been missed meanwhile. Answers as message:files would.
  // ----------------------------------------------------------------
  fastify.post<{ Body: { messageIds?: unknown } }>('/messages', {
    preHandler: [requireAuth, rateLimit('filesAgain')],
    async handler(request, reply) {
      const me = request.user!.id
      const ids = request.body?.messageIds
      if (!Array.isArray(ids) || ids.length > 100 || !ids.every((id) => typeof id === 'string' && UUID.test(id))) {
        return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Up to 100 message ids.') })
      }
      if (!ids.length) return reply.send({ messages: [] })
      const rows = await fastify.db.select({ id: messages.id, channelId: messages.channelId, parentId: messages.parentId, sensitive: messages.sensitive })
        .from(messages).where(and(inArray(messages.id, ids as string[]), isNull(messages.deletedAt)))
      const readable = new Map<string, boolean>()
      for (const channelId of new Set(rows.map((r) => r.channelId))) {
        const access = await getChannelAccess(fastify.db, me, channelId)
        readable.set(channelId, !!access && can(access, Permissions.VIEW_CHANNEL) && can(access, Permissions.READ_HISTORY))
      }
      const mine = rows.filter((r) => readable.get(r.channelId))
      const files = await attachmentsFor(fastify.db, mine.map((r) => r.id))
      return reply.send({ messages: mine.map((r) => ({ id: r.id, channelId: r.channelId, parentId: r.parentId, attachments: files.get(r.id) ?? [], sensitive: r.sensitive })) })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/attachments/:id/:name[?preview=1]
  // ----------------------------------------------------------------
  fastify.get<{ Params: { id: string; name: string }; Querystring: { preview?: string } }>('/:id/:name', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      if (!UUID.test(request.params.id)) return reply.status(404).send({ error: request.t('Not found') })
      const [row] = await fastify.db
        .select({ a: attachments, messageDeleted: messages.deletedAt })
        .from(attachments)
        .leftJoin(messages, eq(attachments.messageId, messages.id))
        .where(eq(attachments.id, request.params.id))
        .limit(1)
      if (!row) return reply.status(404).send({ error: request.t('Not found') })
      const a = row.a
      // On a page (0.9.6): whoever can see its channel. Unsent: only its uploader. Sent: whoever can read the message.
      if (a.pageId) {
        const access = await getChannelAccess(fastify.db, me, a.channelId)
        if (!access || !can(access, Permissions.VIEW_CHANNEL)) return reply.status(404).send({ error: request.t('Not found') })
      } else if (!a.messageId) {
        if (a.uploaderId !== me) return reply.status(404).send({ error: request.t('Not found') })
      } else {
        if (row.messageDeleted) return reply.status(404).send({ error: request.t('Not found') })
        const access = await getChannelAccess(fastify.db, me, a.channelId)
        if (!access || !can(access, Permissions.VIEW_CHANNEL) || !can(access, Permissions.READ_HISTORY)) return reply.status(404).send({ error: request.t('Not found') })
      }
      // A video waiting its turn (0.9.19, part twelve): nothing to fetch yet; one that couldn't be prepared: nothing kept
      if (a.state === 'preparing') return reply.status(409).send({ error: request.t('Conflict'), code: 'VIDEO_PREPARING', message: request.t('This video is still being prepared.') })
      if (a.state === 'failed') return reply.status(410).send({ error: request.t('Gone'), code: 'VIDEO_FAILED', message: request.t('This video couldn’t be prepared.') })
      // Removed to make room (0.9.18): its message keeps its name and size, the file is gone for good
      if (a.removedAt || !a.storageKey) return reply.status(410).send({ error: request.t('Gone'), code: 'REMOVED_FOR_ROOM', message: request.t('This file was removed to make room.') })
      const image = isImage(a), video = isVideo(a)
      // A video's ?preview=1 is its cover, a picture
      const cover = (image || video) && !!request.query.preview && !!a.previewKey
      const key = cover ? a.previewKey! : a.storageKey
      // Images are shown, and an MP4 or WebM the server copied plays in the page (0.9.18), each with its own exact type;
      // everything else only ever downloads, as bytes, so nothing uploaded can run as a page of this site.
      const type = cover || image ? 'image/webp' : video ? a.contentType : 'application/octet-stream'
      reply
        .header('Content-Type', type)
        .header('Content-Disposition', disposition(cover || image || video ? 'inline' : 'attachment', a.filename))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "default-src 'none'; sandbox")
        .header('Cross-Origin-Resource-Policy', 'same-origin')
        .header('Cache-Control', 'private, max-age=86400')
      // A video in ranges (0.9.18), so skipping ahead doesn't wait for the whole file: one range a request
      if (video && !cover) {
        reply.header('Accept-Ranges', 'bytes')
        const range = parseRange(request.headers.range, a.bytes)
        if (range === 'bad') return reply.status(416).header('Content-Range', `bytes */${a.bytes}`).send()
        if (range) {
          let part
          try { part = await fastify.storage.getRange(a.storageKey, range.start, range.end) } catch { return reply.status(404).send({ error: request.t('Not found') }) }
          return reply.status(206).header('Content-Range', `bytes ${range.start}-${range.end}/${a.bytes}`).header('Content-Length', String(range.end - range.start + 1)).send(part)
        }
        reply.header('Content-Length', String(a.bytes))
      }
      let stream
      try {
        stream = await fastify.storage.get(key)
      } catch {
        return reply.status(404).send({ error: request.t('Not found') })
      }
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (a stored file, sent with its own Content-Type, nosniff and a sandbox CSP set above)
      return reply.send(stream)
    },
  })
}

export default attachmentRoutes
