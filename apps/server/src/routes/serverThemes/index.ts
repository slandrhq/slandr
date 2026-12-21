import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { and, asc, count, eq, sql } from 'drizzle-orm'
import { Permissions, SERVER_THEMES_PER_SERVER, SERVER_THEME_MAX_BYTES, SetServerThemeSchema, SocketEvents, themeKind, type ServerThemeSettings, issueWords } from '@slandr/shared'
import { instanceThemes, serverMembers, serverThemeRemovals, serverThemes, servers } from '../../db/index.js'
import { requireAuth, requireSignedIn } from '../../middleware/requireAuth.js'
import { requireMembership, requirePermission } from '../../middleware/serverAccess.js'
import { auditServer } from '../../lib/audit.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { requireRoom } from '../../lib/storage.js'
import { fontKey, checkThemeUpload, failsContrast, tooLarge } from '../../lib/themes.js'
import { FontsBusy } from '../../lib/fontRecode.js'
import { locksFor, refuseLocked } from '../../lib/locks.js'
import { getInstanceSettings, instanceName } from '../../lib/instance.js'
import { userRoom } from '../../socket/handlers/presence.js'
import { announceServerTheme, instanceView, myServerThemes, removeUploadFiles, uploadsOf, wornBy } from '../../lib/serverThemes.js'
import { countedMembersSql } from '../../lib/demo.js'
import { errorWords } from '../../lib/i18n.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
/** Who can update Slandr, for a refusal a moderator can do nothing about themselves */

// ------------------------------------------------------------------
// GET /api/users/me/server-themes — what each of your servers wears, and
// the ones you keep in your own (0.9.18, part ten).
// ------------------------------------------------------------------
export const myServerThemeRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/me/server-themes', { preHandler: [requireSignedIn] }, async (request, reply) => reply.send(await myServerThemes(fastify.db, request.user!.id)))
}

// ------------------------------------------------------------------
// /api/servers/:serverId/theme… — a server's own theme: Server settings →
// Theme (Manage server), and a member's Use my theme here.
// ------------------------------------------------------------------
export const serverThemeRoutes: FastifyPluginAsync = async (fastify) => {
  const manage = [requireAuth, requirePermission(Permissions.MANAGE_SERVER)]

  /** The Theme page: what it wears, what it may pick, its uploads and whether more may be uploaded. */
  async function settingsOf(request: FastifyRequest, serverId: string): Promise<ServerThemeSettings | null> {
    const [server] = await fastify.db.select({ wears: servers.theme, partner: servers.themePartner, members: countedMembersSql(servers.id) })
      .from(servers).where(eq(servers.id, serverId)).limit(1)
    if (!server) return null
    const [{ worn, partnerWorn }, installs, uploads, settings, [removed]] = await Promise.all([
      wornBy(fastify.db, serverId, server.wears, server.partner, request.t, request.language),
      fastify.db.select().from(instanceThemes).where(eq(instanceThemes.enabled, true)).orderBy(asc(instanceThemes.position), asc(instanceThemes.createdAt)),
      uploadsOf(fastify.db, serverId, request.t, request.language),
      getInstanceSettings(fastify.db),
      fastify.db.select().from(serverThemeRemovals).where(eq(serverThemeRemovals.serverId, serverId)).limit(1),
    ])
    return {
      wears: (server.wears as ServerThemeSettings['wears']) ?? null, partner: (server.partner as ServerThemeSettings['partner']) ?? null, worn, partnerWorn,
      instance: installs.map((row) => ({ ...instanceView(row, request.t, request.language), author: row.theme.author ?? null })),
      uploads, uploadsAllowed: settings.serverThemeUploads, maxBytes: SERVER_THEME_MAX_BYTES, maxUploads: SERVER_THEMES_PER_SERVER, members: server.members,
      removed: removed ? { name: removed.themeName, reason: removed.reason, at: removed.createdAt.toISOString() } : null,
    }
  }

  fastify.get('/:serverId/theme', { preHandler: manage }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const settings = await settingsOf(request, serverId)
    return settings ? reply.send(settings) : reply.status(404).send({ error: request.t('Not found') })
  })

  // Choosing previews on the page; this saves it, for everyone (asks 12). A theme that fails a contrast check can't be
  // chosen (asks 11), nor one that's gone; a partner is of the other kind, beside a theme.
  fastify.put('/:serverId/theme', { preHandler: manage }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const parsed = SetServerThemeSchema.safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)) ?? request.t('That isn’t a theme.') })
    const locks = await locksFor(fastify.db, serverId)
    if (locks.theme) return refuseLocked(request, reply, locks.theme, 'theme')
    const wears = parsed.data.wears
    const partner = wears ? parsed.data.partner ?? null : null
    const { worn, partnerWorn } = await wornBy(fastify.db, serverId, wears, partner)
    const refuse = (message: string) => reply.status(400).send({ error: request.t('Validation failed'), message })
    if (wears && !worn) return refuse(request.t('That theme isn’t offered here any more.'))
    if (partner && !partnerWorn) return refuse(request.t('That theme isn’t offered here any more.'))
    for (const one of [worn, partnerWorn]) if (one && one.fails.length) return refuse(request.t('{{theme}} can’t be chosen: it fails {{count}} contrast checks, and every theme a server wears passes the checks Candr’s packs pass.', { theme: one.name, count: one.fails.length, defaultValue_one: '{{theme}} can’t be chosen: it fails a contrast check, and every theme a server wears passes the checks Candr’s packs pass.' }))
    if (worn && partnerWorn && themeKind(worn.base) === themeKind(partnerWorn.base)) return refuse(themeKind(worn.base) === 'light' ? request.t('For members on a dark theme, pick a dark one.') : request.t('For members on a light theme, pick a light one.'))
    const [before] = await fastify.db.select({ name: servers.name, wears: servers.theme, partner: servers.themePartner }).from(servers).where(eq(servers.id, serverId)).limit(1)
    if (!before) return reply.status(404).send({ error: request.t('Not found') })
    await fastify.db.update(servers).set({ theme: wears, themePartner: partner, updatedAt: new Date() }).where(eq(servers.id, serverId))
    // Picking one answers an Admin's removal: the note goes
    await fastify.db.delete(serverThemeRemovals).where(eq(serverThemeRemovals.serverId, serverId))
    if (before.wears !== wears || before.partner !== partner) {
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.theme', details: { server: before.name, theme: worn?.name ?? null, partner: partnerWorn?.name ?? null } })
      announceServerTheme(fastify, serverId)
    }
    return reply.send(await settingsOf(request, serverId))
  })

  /**
   * Upload a theme for this server alone (multipart, "file"): the checks an Admin's install runs, at a server's limits
   * (1 MB, three fonts). ?check=1 only says what's in it. ?replace=<id> puts it in place of an upload of this server's:
   * whatever wore that one wears the new one, and the old one's fonts go.
   */
  fastify.post('/:serverId/themes', { preHandler: [...manage, rateLimit('serverTheme'), requireRoom] }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const query = request.query as { check?: string; replace?: string }
    const locks = await locksFor(fastify.db, serverId)
    if (locks.theme) return refuseLocked(request, reply, locks.theme, 'theme')
    if (!(await getInstanceSettings(fastify.db)).serverThemeUploads) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('{{instance}}’s Admins have turned off themes uploaded by servers.', { instance: instanceName() }) })
    const replacing = query.replace && UUID.test(query.replace)
      ? (await fastify.db.select().from(serverThemes).where(and(eq(serverThemes.id, query.replace), eq(serverThemes.serverId, serverId))).limit(1))[0] ?? null
      : null
    if (query.replace && !replacing) return reply.status(404).send({ error: request.t('Not found'), message: request.t('That theme isn’t this server’s any more.') })
    // A check counts against the cap as an upload does (it's the same request, kept or not)
    const full = request.t('A server keeps {{count}} themes of its own at the most. Replace or remove one first.', { count: SERVER_THEMES_PER_SERVER })
    if (!replacing) {
      const [{ n }] = await fastify.db.select({ n: count() }).from(serverThemes).where(eq(serverThemes.serverId, serverId))
      if (n >= SERVER_THEMES_PER_SERVER) return reply.status(409).send({ error: request.t('Conflict'), message: full })
    }
    let file
    try {
      file = await request.file({ limits: { fileSize: SERVER_THEME_MAX_BYTES, files: 1, fields: 0 } })
    } catch {
      return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Send one theme package.') })
    }
    if (!file) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Send one theme package.') })
    const fileName = (file.filename?.replaceAll('\0', '') || 'theme').slice(0, 120)
    const data = await file.toBuffer().catch(() => null)
    // Cut off at the limit: refused in the checks' own sentence, as the Theme page shows any refusal
    if (!data || file.file.truncated) {
      if (!file.file.truncated) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Send one theme package.') })
      return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('That theme can\u2019t be used here.'), name: null, author: null, checks: [tooLarge({ server: { instance: instanceName() }, t: request.t })], bytes: SERVER_THEME_MAX_BYTES, fileName })
    }
    let read
    try {
      read = await checkThemeUpload(data, { server: { instance: instanceName() }, account: request.user!.id, t: request.t, language: request.language })
    } catch (err) {
      if (err instanceof FontsBusy) return reply.status(503).header('Retry-After', '60').send({ error: request.t('Busy'), message: errorWords(err, request.t) })
      throw err
    }
    const summary = { name: read.theme?.name ?? null, author: read.theme?.author ?? null, checks: read.checks, bytes: read.bytes, fileName }
    // `contrast` (0.9.20): refused by a contrast check, so the page says what to change whatever the checks' language
    if (!read.theme) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('That theme can’t be used here.'), ...summary, ...(failsContrast(read) && { contrast: true }) })
    if (query.check) return reply.send({ ok: true, ...summary })
    // Counted again with the server's row held, so two uploads at once can't both take the last place
    const row = await fastify.db.transaction(async (tx) => {
      await tx.execute(sql`select id from servers where id = ${serverId} for update`)
      if (!replacing) {
        const [{ n }] = await tx.select({ n: count() }).from(serverThemes).where(eq(serverThemes.serverId, serverId))
        if (n >= SERVER_THEMES_PER_SERVER) return null
      }
      return (await tx.insert(serverThemes).values({ serverId, name: read.theme!.name, theme: read.theme!, fileName, bytes: read.bytes, uploadedBy: request.user!.id }).returning())[0]
    })
    if (!row) return reply.status(409).send({ error: request.t('Conflict'), message: full })
    const written: string[] = []
    try {
      for (const [name, bytes] of read.fonts) {
        const key = fontKey(row.id, name)
        await fastify.storage.put(key, bytes, 'font/woff2')
        written.push(key)
      }
    } catch (err) {
      for (const key of written) await fastify.storage.remove(key).catch(() => {})
      await fastify.db.delete(serverThemes).where(eq(serverThemes.id, row.id))
      throw err
    }
    const [server] = await fastify.db.select({ name: servers.name }).from(servers).where(eq(servers.id, serverId)).limit(1)
    if (replacing) {
      // What wore the old one wears the new one (a partner too), then the old one goes
      await fastify.db.update(servers).set({ theme: `server:${row.id}` }).where(and(eq(servers.id, serverId), eq(servers.theme, `server:${replacing.id}`)))
      await fastify.db.update(servers).set({ themePartner: `server:${row.id}` }).where(and(eq(servers.id, serverId), eq(servers.themePartner, `server:${replacing.id}`)))
      await fastify.db.delete(serverThemes).where(eq(serverThemes.id, replacing.id))
      await removeUploadFiles(fastify, [replacing])
    }
    await fastify.db.delete(serverThemeRemovals).where(eq(serverThemeRemovals.serverId, serverId))
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.theme.upload', details: { server: server?.name, name: row.name, fonts: read.fonts.size, ...(replacing && { replaced: replacing.name }) } })
    announceServerTheme(fastify, serverId)
    return reply.status(201).send({ ...(await settingsOf(request, serverId)), uploaded: row.id, checks: read.checks })
  })

  // Remove an upload: a server wearing it goes back to each member's own (a partner, to none), and its fonts go.
  fastify.delete('/:serverId/themes/:themeId', { preHandler: manage }, async (request, reply) => {
    const { serverId, themeId } = request.params as { serverId: string; themeId: string }
    if (!UUID.test(themeId)) return reply.status(404).send({ error: request.t('Not found') })
    const locks = await locksFor(fastify.db, serverId)
    if (locks.theme) return refuseLocked(request, reply, locks.theme, 'theme')
    const [row] = await fastify.db.delete(serverThemes).where(and(eq(serverThemes.id, themeId), eq(serverThemes.serverId, serverId))).returning()
    if (!row) return reply.status(404).send({ error: request.t('Not found') })
    await removeUploadFiles(fastify, [row])
    await unwear(serverId, `server:${row.id}`)
    const [server] = await fastify.db.select({ name: servers.name }).from(servers).where(eq(servers.id, serverId)).limit(1)
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'server.theme.remove', details: { server: server?.name, name: row.name } })
    announceServerTheme(fastify, serverId)
    return reply.send(await settingsOf(request, serverId))
  })

  /** A reference gone from one server: worn, it's each member's own again; a partner, none. */
  async function unwear(serverId: string, ref: string) {
    await fastify.db.update(servers).set({ theme: null, themePartner: null }).where(and(eq(servers.id, serverId), eq(servers.theme, ref)))
    await fastify.db.update(servers).set({ themePartner: null }).where(and(eq(servers.id, serverId), eq(servers.themePartner, ref)))
  }

  // Use my theme here (a server's menu): this server in your own theme, on your account; your other devices follow.
  fastify.put('/:serverId/own-theme', { preHandler: [requireAuth, requireMembership] }, async (request, reply) => {
    const { serverId } = request.params as { serverId: string }
    const parsed = z.object({ on: z.boolean() }).strict().safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed') })
    const userId = request.user!.id
    const [row] = await fastify.db.update(serverMembers).set({ ownThemeAt: parsed.data.on ? sql`coalesce(${serverMembers.ownThemeAt}, now())` : null })
      .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).returning({ at: serverMembers.ownThemeAt })
    if (!row) return reply.status(404).send({ error: request.t('Not found') })
    fastify.io.to(userRoom(userId)).emit(SocketEvents.SERVER_THEMES_MINE, {})
    return reply.send({ own: row.at?.toISOString() ?? null })
  })
}
