import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { and, desc, eq } from 'drizzle-orm'
import { ARCHIVE_MAX_BYTES, InstancePermissions, hasInstanceAccess, issueWords, tk } from '@slandr/shared'
import { serverArchives, servers, signInProviders } from '../../db/index.js'
import { ArchiveError, DISCORD_IMPORT_SECRET, openZipSource, startImport } from '../../lib/archiveImport.js'
import { DiscordError, discordFile } from '../../lib/discord.js'
import { botGuilds, describeGuild } from '../../lib/discordImport.js'
import { decryptSecret, encryptSecret } from '../../lib/secrets.js'
import { ImageError, processImage, uploadLimit } from '../../lib/media.js'
import { noSlotMessage, serverAllowance } from '../../lib/ownership.js'
import { requireAuth, requirePerson } from '../../middleware/requireAuth.js'
import { requireOwner } from '../../middleware/serverAccess.js'
import { archiveView, cancelArchive, latestExport, removeArchive, startExport } from '../../lib/archive.js'
import { audit, auditServer } from '../../lib/audit.js'
import { IMPORTS_DIR, StorageFull, freeSpace, getStorage, isNoSpace, requireRoom } from '../../lib/storage.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { errorWords } from '../../lib/i18n.js'

const StartExportSchema = z.object({ includeFiles: z.boolean().default(true) })
// A bot token as Discord hands it out, or a stand-in's (lib/discord)
const DiscordLookSchema = z.object({ token: z.string().trim().min(10).max(200).regex(/^[A-Za-z0-9._:-]+$/, tk('That doesn’t look like a bot token.')), guildId: z.string().regex(/^\d{1,25}$/).optional() })
/** Add the bot to a Discord server with the one permission the import needs: View Channels. */
const botInviteFor = (clientId: string) => `https://discord.com/oauth2/authorize?client_id=${encodeURIComponent(clientId)}&scope=bot&permissions=1024`

// ------------------------------------------------------------------
// /api/servers/:serverId/export — the server as one archive (0.9.2), for
// its Principal only: it holds everything the members wrote.
// ------------------------------------------------------------------
export const serverExportRoutes: FastifyPluginAsync = async (fastify) => {
  const owner = [requireAuth, requirePerson, requireOwner]

  fastify.get('/', { preHandler: owner }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    return reply.send({ export: archiveView(await latestExport(fastify, serverId)) })
  })

  // Make one. Not while one is being made; the last one is replaced.
  fastify.post('/', { preHandler: [...owner, rateLimit('serverExport'), requireRoom] }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const parsed = StartExportSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
    const last = await latestExport(fastify, serverId)
    if (last?.status === 'working') return reply.status(409).send({ error: request.t('Conflict'), message: request.t('An export is already being made.') })
    if (last) await removeArchive(fastify, last)
    const row = await startExport(fastify, serverId, request.user!.id, parsed.data.includeFiles)
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.export', details: { files: parsed.data.includeFiles } })
    return reply.status(202).send({ export: archiveView(row) })
  })

  // The zip, to the Principal only, signed in.
  fastify.get('/download', { preHandler: owner }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const last = await latestExport(fastify, serverId)
    if (!last || last.status !== 'ready' || !last.fileKey || (last.expiresAt && last.expiresAt.getTime() < Date.now())) {
      return reply.status(404).send({ error: request.t('Not found'), message: request.t('There’s no archive ready. Make a new one.') })
    }
    const [server] = await fastify.db.select({ name: servers.name }).from(servers).where(eq(servers.id, serverId)).limit(1)
    const slug = (server?.name ?? 'server').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'server'
    reply.header('Content-Type', 'application/zip')
    reply.header('Content-Disposition', `attachment; filename="${slug}-${last.createdAt.toISOString().slice(0, 10)}.zip"`)
    if (last.size) reply.header('Content-Length', String(last.size))
    reply.header('Cache-Control', 'private, no-store')
    return reply.send(await getStorage().get(last.fileKey))
  })

  // Stop one being made, or delete the one that's there.
  fastify.delete('/', { preHandler: owner }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const last = await latestExport(fastify, serverId)
    if (!last) return reply.status(204).send()
    if (last.status === 'working') {
      cancelArchive(last.id)
      await fastify.db.update(serverArchives).set({ status: 'cancelled', progress: null }).where(eq(serverArchives.id, last.id))
    } else await removeArchive(fastify, last)
    // In the audit log beside asking for one (0.10.0 F9, W11-9)
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.export-delete', details: { stopped: last.status === 'working' } })
    return reply.status(204).send()
  })
}

// ------------------------------------------------------------------
// /api/server-imports — a server brought in from an archive (0.9.2), as
// a new server of the importer's own. Two steps: upload (the archive is
// checked and described), then start. For those with Import servers and
// a free server slot.
// ------------------------------------------------------------------
// Uploaded archives wait on the uploads volume (0.9.18: they waited in the container's /tmp, which an update deleted)
const UPLOADS = IMPORTS_DIR

export const serverImportRoutes: FastifyPluginAsync = async (fastify) => {
  const signedIn = [requireAuth, requirePerson]
  const mine = async (userId: string, id?: string) => {
    const rows = await fastify.db.select().from(serverArchives)
      .where(and(eq(serverArchives.userId, userId), eq(serverArchives.kind, 'import'), id ? eq(serverArchives.id, id) : undefined))
      .orderBy(desc(serverArchives.createdAt)).limit(1)
    return rows[0]
  }
  /** Whether they may import at all, else why not (and the reply is sent). */
  async function refused(request: FastifyRequest, reply: FastifyReply) {
    if (!hasInstanceAccess(request.user!.instance, InstancePermissions.IMPORT_SERVERS)) {
      reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Importing a server is for people an Admin has allowed. Ask an Admin of this instance.'), code: 'NOT_ALLOWED' })
      return true
    }
    const allowance = await serverAllowance(fastify.db, request.user!.id)
    if (!allowance.free) {
      reply.status(403).send({ error: request.t('Forbidden'), message: noSlotMessage(allowance.limit, allowance.owned, request.t), code: 'NO_SLOT' })
      return true
    }
    return false
  }

  // Your latest import, and whether you may start one. For Discord (0.9.10): the link that adds a bot
  // to a server, from the application this instance signs in with, when it has one.
  fastify.get('/', { preHandler: signedIn }, async (request, reply) => {
    const allowance = await serverAllowance(fastify.db, request.user!.id)
    const [discord] = await fastify.db.select({ clientId: signInProviders.clientId }).from(signInProviders).where(and(eq(signInProviders.kind, 'discord'), eq(signInProviders.enabled, true))).limit(1)
    return reply.send({
      import: archiveView(await mine(request.user!.id)),
      allowed: hasInstanceAccess(request.user!.instance, InstancePermissions.IMPORT_SERVERS),
      slots: { free: allowance.free, limit: allowance.limit, owned: allowance.owned },
      maxBytes: ARCHIVE_MAX_BYTES,
      discord: { botInvite: discord ? botInviteFor(discord.clientId) : null },
    })
  })

  // Look at a Discord server through the owner's bot (0.9.10): the token is tried, the bot's servers
  // listed, and the one chosen described, so the owner confirms what the import would make. The token
  // is kept encrypted with the job and deleted when it ends.
  fastify.post('/discord', { preHandler: [...signedIn, rateLimit('serverImport')] }, async (request, reply) => {
    if (await refused(request, reply)) return
    const parsed = DiscordLookSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)) ?? request.t('Paste the bot token.') })
    const last = await mine(request.user!.id)
    if (last?.status === 'working') return reply.status(409).send({ error: request.t('Conflict'), message: request.t('An import of yours is already running.') })
    const { token, guildId } = parsed.data
    try {
      const guilds = await botGuilds(token)
      if (!guilds.length) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('The bot isn’t in any Discord server yet. Add it to yours, then try again.') })
      const pick = guildId ? guilds.find((g) => g.id === guildId) : guilds.length === 1 ? guilds[0] : null
      if (!pick) {
        if (guildId) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('The bot isn’t in that Discord server.') })
        return reply.send({ guilds: guilds.map(({ id, name }) => ({ id, name })) })
      }
      const preview = await describeGuild(token, pick.id)
      if (last && last.status !== 'ready') await removeArchive(fastify, last)
      const [row] = await fastify.db.insert(serverArchives).values({
        kind: 'import', userId: request.user!.id, status: 'uploaded', includeFiles: true, source: 'discord', sourceRef: pick.id,
        sourceSecret: encryptSecret(token, DISCORD_IMPORT_SECRET), expiresAt: new Date(Date.now() + 86_400_000), preview,
      }).returning()
      return reply.status(201).send({ import: archiveView(row) })
    } catch (err) {
      if (err instanceof DiscordError || err instanceof ArchiveError) return reply.status(400).send({ error: request.t('Bad request'), message: errorWords(err, request.t) })
      throw err
    }
  })

  // The Discord server's icon on the page that asks the owner to confirm (0.9.19): fetched through this instance with
  // the bot's token, as the import fetches it, and re-encoded here, so the page never loads anything from Discord's CDN.
  fastify.get('/:importId/icon', { preHandler: [...signedIn, rateLimit('invitePreview')] }, async (request, reply) => {
    const { importId } = request.params as { importId: string }
    const job = /^[0-9a-f-]{36}$/.test(importId) ? await mine(request.user!.id, importId) : undefined
    const at = job?.status === 'uploaded' && job.source === 'discord' ? job.preview?.discord?.icon : null
    const token = at && job?.sourceSecret ? decryptSecret(job.sourceSecret, DISCORD_IMPORT_SECRET) : null
    // An animated icon is asked for as a still (Discord serves its first frame as PNG): the page shows one frame
    const data = token && at ? await discordFile(token, `${at.replace(/\.gif$/, '.png')}?size=128`, uploadLimit('icon')) : null
    let icon: Buffer | null = null
    if (data && data !== 'too-large') {
      try { const made = await processImage(data, 'icon'); icon = made.still ?? made.data } catch (err) { if (!(err instanceof ImageError)) throw err }
    }
    if (!icon) return reply.status(404).send({ error: request.t('Not found'), message: request.t('That server has no icon to show.') })
    return reply.header('Content-Type', 'image/webp').header('Cache-Control', 'private, max-age=3600').header('X-Content-Type-Options', 'nosniff').send(icon)
  })

  // Upload an archive (multipart, "file"). It's kept on this machine's disk (the uploads volume) for a day at most,
  // checked, and described.
  fastify.post('/', { preHandler: [...signedIn, rateLimit('serverImport'), requireRoom] }, async (request, reply) => {
    if (await refused(request, reply)) return
    const last = await mine(request.user!.id)
    if (last?.status === 'working') return reply.status(409).send({ error: request.t('Conflict'), message: request.t('An import of yours is already running.') })
    await mkdir(UPLOADS, { recursive: true })
    // Room for the upload and for what it unpacks to, on the disk it waits on, with the floor kept free beside it.
    const declared = Number(request.headers['content-length'] ?? 0)
    const room = await freeSpace(fastify)
    const free = room.uploads?.free
    if (free !== undefined && declared && free < declared * 3 + room.floorBytes) {
      return reply.status(507).send({ error: request.t('Insufficient storage'), message: request.t('This instance doesn’t have the free disk space to take that archive.') })
    }
    let file
    try {
      file = await request.file({ limits: { fileSize: ARCHIVE_MAX_BYTES, files: 1, fields: 0 } })
    } catch {
      return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Send one archive.') })
    }
    if (!file) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Choose an archive to upload.') })
    const uploadPath = path.join(UPLOADS, `${randomUUID()}.zip`)
    try {
      await pipeline(file.file, createWriteStream(uploadPath, { mode: 0o600 }))
      if (file.file.truncated) throw new ArchiveError(tk('That archive is larger than the 4 GB an import takes.'))
      const source = await openZipSource(uploadPath)
      const { manifest, summary } = source
      await source.close()
      if (last && last.status !== 'ready') await removeArchive(fastify, last)
      const [row] = await fastify.db.insert(serverArchives).values({
        kind: 'import', userId: request.user!.id, status: 'uploaded', includeFiles: manifest.includesFiles, uploadPath,
        size: (await stat(uploadPath)).size, expiresAt: new Date(Date.now() + 86_400_000),
        preview: {
          name: manifest.server.name, instance: manifest.instance.slice(0, 200), exportedAt: manifest.exportedAt, includesFiles: manifest.includesFiles,
          channels: manifest.channels.length, roles: manifest.roles.length, emoji: manifest.emoji.length, messages: summary.messages, files: summary.files,
          sounds: manifest.sounds?.length ?? 0, events: manifest.events?.length ?? 0,
        },
      }).returning()
      return reply.status(201).send({ import: archiveView(row) })
    } catch (err) {
      await rm(uploadPath, { force: true })
      if (err instanceof ArchiveError) return reply.status(400).send({ error: request.t('Bad request'), message: errorWords(err, request.t) })
      // The disk filled while it arrived (0.9.18): 507, the part written already removed
      if (isNoSpace(err)) throw new StorageFull({ cause: err })
      throw err
    }
  })

  // Start it: the uploaded archive becomes a new server, in the background.
  fastify.post('/:importId/start', { preHandler: [...signedIn, requireRoom] }, async (request, reply) => {
    const { importId } = request.params as { importId: string }
    const job = /^[0-9a-f-]{36}$/.test(importId) ? await mine(request.user!.id, importId) : undefined
    if (!job || job.status !== 'uploaded' || !(job.uploadPath || (job.source === 'discord' && job.sourceSecret))) return reply.status(404).send({ error: request.t('Not found'), message: job?.source === 'discord' ? request.t('That look at Discord has lapsed. Paste the token again.') : request.t('That upload is gone. Upload the archive again.') })
    if (!z.object({ confirm: z.literal(true) }).safeParse(request.body ?? {}).success) {
      return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Confirm that you may move this community’s data here.') })
    }
    if (await refused(request, reply)) return
    const [working] = await fastify.db.update(serverArchives)
      .set({ status: 'working', expiresAt: null, progress: { step: 'structure', done: 0, total: job.preview ? job.preview.channels + job.preview.roles + job.preview.emoji + (job.preview.sounds ?? 0) + (job.preview.events ?? 0) : 0 } })
      .where(and(eq(serverArchives.id, job.id), eq(serverArchives.status, 'uploaded'))).returning()
    if (!working) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('That import already started.') })
    startImport(fastify, working)
    return reply.status(202).send({ import: archiveView(working) })
  })

  // Stop one that's running (what it made is removed), or clear one that's done or waiting.
  fastify.delete('/:importId', { preHandler: signedIn }, async (request, reply) => {
    const { importId } = request.params as { importId: string }
    const job = /^[0-9a-f-]{36}$/.test(importId) ? await mine(request.user!.id, importId) : undefined
    if (!job) return reply.status(204).send()
    if (job.status === 'working') cancelArchive(job.id)
    else await removeArchive(fastify, job)
    // In the audit log (0.10.0 F9, W11-9): the import by the server's name in it, stopped or cleared; on the instance's
    // log, as the server it made may be gone (a stopped import's is removed)
    await audit(fastify.db, { actorId: request.user!.id, category: 'servers', action: 'server.import-delete', details: { name: job.preview?.name ?? null, kind: job.source, stopped: job.status === 'working' } })
    return reply.status(204).send()
  })
}
