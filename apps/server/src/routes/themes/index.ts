import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import { and, asc, eq, sql } from 'drizzle-orm'
import { InstancePermissions, SERVER_THEME_MAX_BYTES, SocketEvents, THEME_PACKAGE_MAX_BYTES, hasInstanceAccess } from '@slandr/shared'
import { instanceSettings, instanceThemes, serverThemeRemovals, serverThemes, servers, user, type InstanceTheme } from '../../db/index.js'
import { requireInstancePermission, requireSignedIn } from '../../middleware/requireAuth.js'
import { audit, auditServer } from '../../lib/audit.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { requireRoom } from '../../lib/storage.js'
import { fontKey, checkThemeUpload } from '../../lib/themes.js'
import { FontsBusy } from '../../lib/fontRecode.js'
import { deployersInvite } from '../../lib/versionCheck.js'
import { getInstanceSettings } from '../../lib/instance.js'
import { announceServerTheme, removeUploadFiles, takeOffRef, uploadView, uploadsAcross } from '../../lib/serverThemes.js'
import { errorWords } from '../../lib/i18n.js'

const view = (t: InstanceTheme) => ({ id: t.id, name: t.name, author: t.theme.author ?? null, format: t.theme.slandrTheme, enabled: t.enabled, bytes: t.bytes, createdAt: t.createdAt.toISOString(), theme: { ...t.theme, package: t.id } })
const UUID = /^[0-9a-f-]{36}$/
// The instance's order (0.9.14: the Admin's, on Instance admin → Themes); themes from before it keep when they were installed
const inOrder = [asc(instanceThemes.position), asc(instanceThemes.createdAt)]

// ------------------------------------------------------------------
// /api/themes — the themes this instance offers (0.9.2), for Appearance,
// and their fonts.
// ------------------------------------------------------------------
export const themeRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/', { preHandler: [requireSignedIn] }, async (_request, reply) => {
    const rows = await fastify.db.select().from(instanceThemes).where(eq(instanceThemes.enabled, true)).orderBy(...inOrder)
    return reply.send({ themes: rows.map(view) })
  })

  // A font of an installed theme. No sign-in: the sign-in page may wear a theme one day, and a font tells nobody anything.
  fastify.get('/:themeId/fonts/:file', async (request, reply) => {
    const { themeId, file } = request.params as { themeId: string; file: string }
    if (!UUID.test(themeId) || !/^[a-z0-9][a-z0-9._-]{0,60}\.woff2$/.test(file)) return reply.status(404).send({ error: request.t('Not found') })
    // An Admin's install, or (0.9.18, part ten) a theme uploaded for one server: their ids share the place in storage
    const [row] = (await fastify.db.select({ theme: instanceThemes.theme }).from(instanceThemes).where(eq(instanceThemes.id, themeId)).limit(1)).concat(
      await fastify.db.select({ theme: serverThemes.theme }).from(serverThemes).where(eq(serverThemes.id, themeId)).limit(1))
    if (!row?.theme.fonts?.some((f) => f.file === `fonts/${file}`)) return reply.status(404).send({ error: request.t('Not found') })
    try {
      const stream = await fastify.storage.get(fontKey(themeId, `fonts/${file}`))
      return reply.header('Content-Type', 'font/woff2').header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'public, max-age=31536000, immutable').send(stream)
    } catch {
      return reply.status(404).send({ error: request.t('Not found') })
    }
  })
}

// ------------------------------------------------------------------
// PUT /api/users/me/instance-theme { id } — wear one of this instance's
// themes: it's put on your account like a theme file of your own, with
// the package it came from (where its fonts are).
// ------------------------------------------------------------------
export const myInstanceThemeRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.put('/me/instance-theme', { preHandler: [requireSignedIn] }, async (request, reply) => {
    const parsed = z.object({ id: z.string().uuid() }).safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed') })
    const [row] = await fastify.db.select().from(instanceThemes).where(eq(instanceThemes.id, parsed.data.id)).limit(1)
    if (!row || !row.enabled) return reply.status(404).send({ error: request.t('Not found'), message: request.t('That theme isn’t offered here any more.') })
    const theme = { ...row.theme, package: row.id }
    await fastify.db.update(user).set({ customTheme: JSON.stringify(theme), theme: 'custom', updatedAt: new Date() }).where(eq(user.id, request.user!.id))
    return reply.send({ theme })
  })
}

// ------------------------------------------------------------------
// /api/instance/themes — installing and removing them (Instance admin →
// Themes), for those who manage the instance's settings.
// ------------------------------------------------------------------
export const instanceThemeRoutes: FastifyPluginAsync = async (fastify) => {
  const manage = [requireInstancePermission(InstancePermissions.MANAGE_ACCESS)]
  // The outer row is named in full: inside the subquery a bare "id" would be the account's.
  const wearers = sql<number>`(select count(*)::int from "user" u where u.theme = 'custom' and u.custom_theme is not null and (u.custom_theme::jsonb ->> 'package') = "instance_themes"."id"::text)`

  /** Everyone wearing this package goes back to System. */
  const takeOff = (id: string) => fastify.db.update(user).set({ customTheme: null, theme: 'system', updatedAt: new Date() })
    .where(sql`${user.customTheme} is not null and (${user.customTheme}::jsonb ->> 'package') = ${id}`)
  /** What's offered changed (installed, on or off, removed, reordered): open Appearance pages and Home's Themes card ask again. */
  const announce = () => fastify.io.emit(SocketEvents.THEMES_CHANGED, {})

  fastify.get('/themes', { preHandler: manage }, async (request, reply) => {
    const rows = await fastify.db.select({ row: instanceThemes, wearers }).from(instanceThemes).orderBy(...inOrder)
    // Servers wearing an install (0.9.18, part ten), named on its row; and every server's own uploads, with the switch
    const wornBy = await fastify.db.select({ id: servers.id, name: servers.name, theme: servers.theme }).from(servers).where(sql`${servers.theme} like 'instance:%'`).orderBy(asc(servers.name))
    const uploads = await uploadsAcross(fastify.db)
    const settings = await getInstanceSettings(fastify.db)
    // Which servers, by name, icon and members, is for those who may see every server (View servers); the rest see
    // how many, and may still remove a server's upload
    const seesServers = hasInstanceAccess(request.user!.instance, InstancePermissions.VIEW_SERVERS)
    // The deployers' server (0.9.18), where themes are shared: the empty list points there once an invite is known
    return reply.send({
      themes: rows.map((r) => {
        const on = wornBy.filter((s) => s.theme === `instance:${r.row.id}`)
        return { ...view(r.row), wearers: r.wearers, servers: seesServers ? on.map((s) => ({ id: s.id, name: s.name })) : on.map(() => ({ id: null, name: null })) }
      }),
      maxBytes: THEME_PACKAGE_MAX_BYTES, deployersInvite: await deployersInvite(fastify),
      serverUploads: settings.serverThemeUploads, serverMaxBytes: SERVER_THEME_MAX_BYTES,
      serverThemes: uploads.map((u) => ({
        ...uploadView(u.row, u.byId ? { id: u.byId, name: u.byName! } : null),
        server: seesServers
          ? { id: u.server.id, name: u.server.name, iconUrl: u.server.iconUrl, iconColor: u.server.iconColor, iconLabel: u.server.iconLabel, iconStyle: u.server.iconStyle }
          : { id: null, name: null, iconUrl: null, iconColor: null, iconLabel: null, iconStyle: null },
        worn: u.server.wears === `server:${u.row.id}` || u.server.partner === `server:${u.row.id}`, members: seesServers ? u.members : null,
      })),
    })
  })

  // Servers may upload their own (0.9.18, part ten): off stops new uploads and replacements; those kept stay worn (asks 10)
  fastify.put('/themes/server-uploads', { preHandler: manage }, async (request, reply) => {
    const parsed = z.object({ on: z.boolean() }).strict().safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed') })
    await fastify.db.update(instanceSettings).set({ serverThemeUploads: parsed.data.on, updatedAt: new Date() }).where(eq(instanceSettings.id, 1))
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'instance.theme.server-uploads', details: { on: parsed.data.on } })
    return reply.send({ serverUploads: parsed.data.on })
  })

  // Remove a server's upload (asks 17): with a reason its moderators see in Server settings → Theme, audited; a server
  // wearing it goes back to each member's own at once, and its fonts are deleted.
  fastify.delete('/server-themes/:themeId', { preHandler: manage }, async (request, reply) => {
    const { themeId } = request.params as { themeId: string }
    const parsed = z.object({ reason: z.string().trim().max(300).nullable().optional() }).strict().safeParse(request.body ?? {})
    if (!UUID.test(themeId) || !parsed.success) return reply.status(400).send({ error: request.t('Validation failed') })
    const reason = parsed.data.reason || null
    const [row] = await fastify.db.delete(serverThemes).where(eq(serverThemes.id, themeId)).returning()
    if (!row) return reply.status(404).send({ error: request.t('Not found') })
    await removeUploadFiles(fastify, [row])
    const ref = `server:${row.id}` as const
    const [server] = await fastify.db.select({ name: servers.name, wears: servers.theme, partner: servers.themePartner }).from(servers).where(eq(servers.id, row.serverId)).limit(1)
    await fastify.db.update(servers).set({ theme: null, themePartner: null }).where(and(eq(servers.id, row.serverId), eq(servers.theme, ref)))
    await fastify.db.update(servers).set({ themePartner: null }).where(and(eq(servers.id, row.serverId), eq(servers.themePartner, ref)))
    await fastify.db.insert(serverThemeRemovals).values({ serverId: row.serverId, themeName: row.name, reason, removedBy: request.user!.id })
      .onConflictDoUpdate({ target: serverThemeRemovals.serverId, set: { themeName: row.name, reason, removedBy: request.user!.id, createdAt: new Date() } })
    const details = { server: server?.name ?? null, name: row.name, reason, worn: server?.wears === ref || server?.partner === ref }
    await audit(fastify.db, { actorId: request.user!.id, category: 'servers', action: 'instance.server-theme.remove', details })
    await auditServer(fastify.db, { actorId: request.user!.id, serverId: row.serverId, category: 'servers', action: 'server.theme.removed', details })
    announceServerTheme(fastify, row.serverId)
    return reply.status(204).send()
  })

  // Upload a package (multipart, "file"). ?check=1 only says what's in it; without it, a package that passes is installed.
  // Its own limit (0.9.16, lib/rateLimit.ts): a whole set of themes, checked and installed one after another, fits
  fastify.post('/themes', { preHandler: [...manage, rateLimit('themeInstall'), requireRoom] }, async (request, reply) => {
    let file
    try {
      file = await request.file({ limits: { fileSize: THEME_PACKAGE_MAX_BYTES, files: 1, fields: 0 } })
    } catch {
      return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Send one theme package.') })
    }
    const data = file ? await file.toBuffer().catch(() => null) : null
    if (!file || !data || file.file.truncated) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('A theme package is at most {{size}} MB.', { size: THEME_PACKAGE_MAX_BYTES / 1024 / 1024 }) })
    let read
    try {
      read = await checkThemeUpload(data, { account: request.user!.id, t: request.t, language: request.language })
    } catch (err) {
      if (err instanceof FontsBusy) return reply.status(503).header('Retry-After', '60').send({ error: request.t('Busy'), message: errorWords(err, request.t) })
      throw err
    }
    const summary = { name: read.theme?.name ?? null, author: read.theme?.author ?? null, checks: read.checks, bytes: read.bytes }
    if (!read.theme) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('That theme can’t be installed.'), ...summary })
    if ((request.query as { check?: string }).check) return reply.send({ ok: true, ...summary })
    // A new one goes last in the order
    const [row] = await fastify.db.insert(instanceThemes).values({ name: read.theme.name, theme: read.theme, bytes: read.bytes, installedBy: request.user!.id,
      position: sql`(select coalesce(max(position) + 1, 0) from instance_themes)` }).returning()
    // Its fonts; one that can't be written (a full disk, 0.9.18) takes the theme and the fonts written before it back out
    const written: string[] = []
    try {
      for (const [name, bytes] of read.fonts) {
        const key = fontKey(row.id, name)
        await fastify.storage.put(key, bytes, 'font/woff2')
        written.push(key)
      }
    } catch (err) {
      for (const key of written) await fastify.storage.remove(key).catch(() => {})
      await fastify.db.delete(instanceThemes).where(eq(instanceThemes.id, row.id))
      throw err
    }
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'instance.theme.install', details: { name: row.name, fonts: read.fonts.size } })
    announce()
    return reply.status(201).send({ theme: { ...view(row), wearers: 0 }, checks: read.checks })
  })

  fastify.patch('/themes/:themeId', { preHandler: manage }, async (request, reply) => {
    const { themeId } = request.params as { themeId: string }
    const parsed = z.object({ enabled: z.boolean() }).safeParse(request.body ?? {})
    if (!UUID.test(themeId) || !parsed.success) return reply.status(400).send({ error: request.t('Validation failed') })
    const [row] = await fastify.db.update(instanceThemes).set({ enabled: parsed.data.enabled }).where(eq(instanceThemes.id, themeId)).returning()
    if (!row) return reply.status(404).send({ error: request.t('Not found') })
    // Off: whoever wears it goes back to System, as when it's removed (the desktop app finds out at its next check).
    if (!row.enabled) { await takeOff(row.id); await takeOffRef(fastify, `instance:${row.id}`) }
    announce()
    return reply.send({ theme: view(row) })
  })

  // The order people see them in (0.9.14): every installed theme's id, each once, first to last. A theme that's off keeps its place.
  fastify.put('/themes/order', { preHandler: manage }, async (request, reply) => {
    const parsed = z.object({ ids: z.array(z.string().uuid()).max(500) }).safeParse(request.body ?? {})
    if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed') })
    const ids = parsed.data.ids
    const rows = await fastify.db.select({ id: instanceThemes.id, name: instanceThemes.name }).from(instanceThemes).orderBy(...inOrder)
    if (ids.length !== rows.length || new Set(ids).size !== ids.length || !rows.every((r) => ids.includes(r.id))) {
      return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('The themes changed meanwhile. Load the page again.') })
    }
    if (rows.every((r, i) => r.id === ids[i])) return reply.send({ ids })
    await fastify.db.transaction(async (tx) => {
      for (const [i, id] of ids.entries()) await tx.update(instanceThemes).set({ position: i }).where(eq(instanceThemes.id, id))
    })
    const names = new Map(rows.map((r) => [r.id, r.name]))
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'instance.theme.order', details: { names: ids.map((id) => names.get(id)!) } })
    announce()
    return reply.send({ ids })
  })

  // Remove one: whoever wears it goes back to System, a server wearing it to each member's own, and its fonts go from storage.
  fastify.delete('/themes/:themeId', { preHandler: manage }, async (request, reply) => {
    const { themeId } = request.params as { themeId: string }
    if (!UUID.test(themeId)) return reply.status(404).send({ error: request.t('Not found') })
    const [row] = await fastify.db.delete(instanceThemes).where(eq(instanceThemes.id, themeId)).returning()
    if (!row) return reply.status(404).send({ error: request.t('Not found') })
    for (const f of row.theme.fonts ?? []) await fastify.storage.remove(fontKey(row.id, f.file)).catch(() => undefined)
    await takeOff(row.id)
    // A server wearing it goes back to each member's own (0.9.18, part ten)
    await takeOffRef(fastify, `instance:${row.id}`)
    await audit(fastify.db, { actorId: request.user!.id, category: 'access', action: 'instance.theme.remove', details: { name: row.name } })
    announce()
    return reply.status(204).send()
  })
}
