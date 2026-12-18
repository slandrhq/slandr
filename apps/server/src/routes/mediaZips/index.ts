import type { FastifyPluginAsync } from 'fastify'
import { asc, count, eq } from 'drizzle-orm'
import { EmojiNameSchema, Permissions, SOUND_MAX_BYTES, SOUND_NAME_MAX, SocketEvents, SoundNameSchema, tk, type MediaZipKind, type Translate, type MediaZipResult } from '@slandr/shared'
import { serverEmoji, serverGifs, serverSounds, servers } from '../../db/index.js'
import { auditServer } from '../../lib/audit.js'
import { limits } from '../../lib/entitlements.js'
import { ImageError, processImage, storeImage, uploadLimit } from '../../lib/media.js'
import { NotAZip, eachZipFile, otherArchive, removeZip, safeFileName, sendZip, takeZip } from '../../lib/mediaZips.js'
import { nameCaught } from '../../lib/safety.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { requireRoom } from '../../lib/storage.js'
import { SoundError, soundInfo, storeSound } from '../../lib/sounds.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requirePermission } from '../../middleware/serverAccess.js'
import { serverRoom } from '../../socket/handlers/presence.js'
import { errorWords } from '../../lib/i18n.js'

type Params = { serverId: string }
const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`
const stem = (file: string) => file.replace(/\.[A-Za-z0-9]{1,5}$/, '')
const keyOf = (url: string) => (url.startsWith('/media/') ? url.slice('/media/'.length) : null)
const NOUN: Record<MediaZipKind, [one: string, many: string]> = { emoji: ['emoji', 'emoji'], gifs: ['GIF', 'GIFs'], sounds: ['sound', 'sounds'] }
/** Each kind's whole sentence (0.9.20): none to download (the server full of them: a count, fullWords) */
const ZIP_WORDS: Record<MediaZipKind, { none: string }> = {
  emoji: { none: tk('This server has no emoji to download.') },
  gifs: { none: tk('This server has no GIFs to download.') },
  sounds: { none: tk('This server has no sounds to download.') },
}

/** The server full of a kind, counted (0.9.20; English's own "all 1 GIFs" made a singular) */
const fullWords = (t: Translate, kind: MediaZipKind, count: number) => (kind === 'emoji'
  ? t('This server has all {{count}} emoji it can keep. Remove some to add more.', { count, defaultValue_one: 'This server has {{count}} emoji, all it can keep. Remove it to add another.' })
  : kind === 'gifs'
    ? t('This server has all {{count}} GIFs it can keep. Remove some to add more.', { count, defaultValue_one: 'This server has {{count}} GIF, all it can keep. Remove it to add another.' })
    : t('This server has all {{count}} sounds it can keep. Remove some to add more.', { count, defaultValue_one: 'This server has {{count}} sound, all it can keep. Remove it to add another.' }))

// ------------------------------------------------------------------
// Many at once (0.9.12). Mounted at /api/servers/:serverId.
//   POST /emoji/zip, /gifs/zip, /sounds/zip   (multipart: one zip, up to 100 MB)
//   GET  /emoji/zip, /gifs/zip, /sounds/zip   everything the server has, as one zip
// Manage emoji, GIFs and sounds, as for one at a time. Each file in a zip
// goes through what a single upload goes through (the same checks, the
// same re-encoding, the same limits), and its name comes from the file's.
// The answer says how many were added and, file by file, what wasn't and why.
// A zip downloaded here uploads again as it is, here or on another server.
// ------------------------------------------------------------------
const mediaZipRoutes: FastifyPluginAsync = async (fastify) => {
  const manage = [requireAuth, rateLimit('upload'), requirePermission(Permissions.MANAGE_EMOJI)]
  const db = fastify.db
  const limitOf = async (serverId: string, kind: MediaZipKind) => (await limits(db, [`server.${kind}` as const], { serverId }))[`server.${kind}` as const]
  const table = { emoji: serverEmoji, gifs: serverGifs, sounds: serverSounds } as const
  const countOf = async (serverId: string, kind: MediaZipKind) => (await db.select({ n: count() }).from(table[kind]).where(eq(table[kind].serverId, serverId)))[0].n

  const upload = (kind: MediaZipKind) => fastify.post<{ Params: Params }>(`/${kind}/zip`, { preHandler: [...manage, requireRoom] }, async (request, reply) => {
    const { serverId } = request.params
    const me = request.user!.id
    const limit = await limitOf(serverId, kind)
    let have = await countOf(serverId, kind)
    if (have >= limit) return reply.status(409).send({ error: request.t('Full'), message: fullWords(request.t, kind, limit) })
    const zip = await takeZip(request, reply)
    if (!zip) return reply
    const skipped: MediaZipResult['skipped'] = []
    const skip = (file: string, why: string) => { skipped.push({ file: file.slice(0, 120), why }) }
    let added = 0
    // What's here already, so the same zip sent twice adds nothing twice (emoji by name; sounds by name and size).
    const names = new Set(kind === 'emoji' ? (await db.select({ name: serverEmoji.name }).from(serverEmoji).where(eq(serverEmoji.serverId, serverId))).map((e) => e.name) : [])
    const sounds = new Set(kind === 'sounds' ? (await db.select({ name: serverSounds.name, bytes: serverSounds.bytes }).from(serverSounds).where(eq(serverSounds.serverId, serverId))).map((s) => `${s.name}\n${s.bytes}`) : [])
    const maxFile = kind === 'emoji' ? uploadLimit('emoji') : kind === 'gifs' ? uploadLimit('gif') : SOUND_MAX_BYTES
    // What was added, in the audit log and to the server's members: once, whether the zip ended or was stopped
    let toldOf = 0
    const told = async () => {
      if (!added || toldOf === added) return
      toldOf = added
      await auditServer(db, { actorId: me, serverId, category: 'servers', action: `${kind === 'gifs' ? 'gif' : kind === 'sounds' ? 'sound' : 'emoji'}.add-zip`, details: { count: added, file: zip.name.slice(0, 120) } }) // i18n-english: an audit action's code
      fastify.io.to(serverRoom(serverId)).emit(SocketEvents.EMOJI_CHANGED, { serverId, ...(kind === 'gifs' && { gifs: true }), ...(kind === 'sounds' && { sounds: true }) })
    }
    try {
      const { notTried } = await eachZipFile(zip.file, maxFile, async (file, data) => {
        if (have >= limit) return 'stop'
        if (data === 'too-large') return skip(file, request.t('It’s over {{size}}.', { size: mb(maxFile) }))
        if (kind === 'emoji') {
          // "Wood Glue!.png" is :wood_glue:
          const name = EmojiNameSchema.safeParse(stem(file).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32))
          if (!name.success) return skip(file, request.t('Its name doesn’t make an emoji’s: letters, numbers and _, 2 to 32 of them.'))
          if (names.has(name.data)) return skip(file, request.t(':{{data}}: is already here.', { data: name.data }))
          if (await nameCaught(fastify, { serverId, userId: me, texts: [name.data.replace(/_/g, ' ')] })) return skip(file, request.t('A filter here doesn’t allow its name.'))
          let image
          try { image = await processImage(data, 'emoji') } catch (err) { if (err instanceof ImageError) return skip(file, errorWords(err, request.t)); throw err }
          await db.insert(serverEmoji).values({ serverId, name: name.data, url: await storeImage(fastify, 'emoji', serverId, image), animated: image.animated, createdBy: me })
          names.add(name.data)
        } else if (kind === 'gifs') {
          let image
          try { image = await processImage(data, 'gif') } catch (err) { if (err instanceof ImageError) return skip(file, errorWords(err, request.t)); throw err }
          // What it's called in the picker: the file's name, without the number a download here puts in front
          const alt = stem(file).replace(/^\d{1,4}[-_ ]+/, '').replace(/[-_]+/g, ' ').trim().slice(0, 100)
          if (await nameCaught(fastify, { serverId, userId: me, texts: [alt] })) return skip(file, request.t('A filter here doesn’t allow its name.'))
          await db.insert(serverGifs).values({ serverId, url: await storeImage(fastify, 'gifs', serverId, image), width: image.width, height: image.height, alt, createdBy: me })
        } else {
          // "door_bell.ogg" is Door bell's file; a hyphen stays, so "Ta-da" comes back as it left
          const name = SoundNameSchema.safeParse(stem(file).replace(/_+/g, ' ').trim().slice(0, SOUND_NAME_MAX))
          if (!name.success) return skip(file, request.t('It has no name to go on its button.'))
          let info
          try { info = soundInfo(data) } catch (err) { if (err instanceof SoundError) return skip(file, errorWords(err, request.t)); throw err }
          // The same name and the same clean file's size: one already here (0.10.0: what's kept is the clean file)
          if (sounds.has(`${name.data}\n${info.bytes.length}`)) return skip(file, request.t('“{{data}}” is already here.', { data: name.data }))
          if (await nameCaught(fastify, { serverId, userId: me, texts: [name.data] })) return skip(file, request.t('A filter here doesn’t allow its name.'))
          await db.insert(serverSounds).values({ serverId, name: name.data, url: await storeSound(fastify, serverId, info), durationMs: info.durationMs, bytes: info.bytes.length, createdBy: me })
          sounds.add(`${name.data}\n${info.bytes.length}`)
        }
        added++
        have++
      })
      await told()
      const result: MediaZipResult = { kind, added, skipped: skipped.slice(0, 200), notTried, count: have, limit }
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(result)
    } catch (err) {
      // What was added before the disk ran out of room (0.9.18), or anything else stopped it, stays: audited and announced
      await told().catch(() => {})
      if (err instanceof NotAZip) {
        // A RAR or a 7z, whatever its name says: told what it is and what to do with it. Slandr unpacks zips only.
        const other = await otherArchive(zip.file)
        return reply.status(400).send({ error: request.t('Bad request'), code: 'NOT_A_ZIP', message: other ? request.t('That’s {{archive}}: it isn’t a zip, and Slandr takes zip files. Extract it, zip the folder, and upload that.', { archive: request.t(other) }) : request.t('That file isn’t a zip, or it’s damaged.') })
      }
      throw err
    } finally {
      await removeZip(zip.file)
    }
  })

  const download = (kind: MediaZipKind) => fastify.get<{ Params: Params }>(`/${kind}/zip`, { preHandler: manage }, async (request, reply) => {
    const { serverId } = request.params
    const [server] = await db.select({ name: servers.name }).from(servers).where(eq(servers.id, serverId)).limit(1)
    const files: { name: string; key: string }[] = []
    const used = new Set<string>()
    // No two files with one name: a second "Airhorn" is "Airhorn (2)".
    const unique = (base: string, ext: string) => { let name = `${base}.${ext}`; for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base} (${i}).${ext}`; used.add(name.toLowerCase()); return name }
    if (kind === 'emoji') {
      for (const e of await db.select({ name: serverEmoji.name, url: serverEmoji.url }).from(serverEmoji).where(eq(serverEmoji.serverId, serverId)).orderBy(asc(serverEmoji.name))) {
        const key = keyOf(e.url); if (key) files.push({ name: unique(e.name, 'webp'), key })
      }
    } else if (kind === 'gifs') {
      // Numbered, oldest first, so they come back in the order they were added
      const rows = await db.select({ alt: serverGifs.alt, url: serverGifs.url }).from(serverGifs).where(eq(serverGifs.serverId, serverId)).orderBy(asc(serverGifs.createdAt))
      for (const [i, g] of rows.entries()) { const key = keyOf(g.url); if (key) files.push({ name: unique(`${String(i + 1).padStart(3, '0')}-${safeFileName(g.alt, 'gif')}`, 'webp'), key }) }
    } else {
      for (const s of await db.select({ name: serverSounds.name, url: serverSounds.url }).from(serverSounds).where(eq(serverSounds.serverId, serverId)).orderBy(asc(serverSounds.createdAt))) {
        const key = keyOf(s.url); if (key) files.push({ name: unique(safeFileName(s.name, 'sound'), key.split('.').pop() ?? 'mp3'), key })
      }
    }
    if (files.length === 0) return reply.status(404).send({ error: request.t('Not found'), message: request.t(ZIP_WORDS[kind].none) })
    await sendZip(reply, `${safeFileName(server?.name ?? 'server', 'server')} ${NOUN[kind][1]}.zip`, files) // i18n-english: the download's file name
    return reply
  })

  for (const kind of ['emoji', 'gifs', 'sounds'] as const) { upload(kind); download(kind) }
}

export default mediaZipRoutes
