import { routePassword, sendTooManyPasswords } from '../../lib/passwordChecks.js'
import type { FastifyPluginAsync } from 'fastify'
import { linkedTo } from '../../lib/people.js'
import { eq, and, desc, gt, isNull, ne, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { account, channelNotifications, notificationSettings, serverBans, servers, session, user, serverMembers } from '../../db/index.js'
import { requireAuth, requireNotDemo, requireSignedIn } from '../../middleware/requireAuth.js'
import { serverAllowance } from '../../lib/ownership.js'
import { announceProfile, customStatusOf, dropRevokedSockets } from '../../lib/profile.js'
import { forgetTrustedDevices } from '../../lib/twoFactor.js'
import { forgetPasses } from '../../lib/knownDevice.js'
import { deactivate, deactivatedByAdmin, reactivate } from '../../lib/deactivation.js'
import { AgeAnswerSchema, ChannelNotificationSchema, CustomStatusSchema, DEFAULT_NOTIFICATION_LEVEL, DeactivateSchema, DeviceMarkSchema, NotificationLevelSchema, SeenTipSchema, ServerOrderSchema, SetStatusSchema, SocketEvents, THEME_FILE_MAX_BYTES, THEME_FORMAT, newerThemeFormat, ThemeFileSchema, reactivateUntil, issueWords } from '@slandr/shared'
import { getChannelAccess } from '../../lib/access.js'
import { presenceOf, setPresenceStatus, userRoom } from '../../socket/handlers/presence.js'
import { avatarOf } from '../../lib/avatar.js'
import { noteDevice } from '../../lib/evasion.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { erasureCounts, readStatus, requestErasure } from '../../lib/erasure.js'
import { heldFor } from '../../lib/deletions.js'
import { getInstanceSettings } from '../../lib/instance.js'
import { badgesOf } from '../../lib/badges.js'

// Profile edits and account deletion go through Better Auth
// (POST /api/auth/update-user, POST /api/auth/delete-user) — see lib/auth.ts.
// Your own full profile, including email, is at GET /api/auth/me.
const userRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // GET /api/users/me
  // Who you are: for a bot (0.8.0), which has no session to read it from.
  // ----------------------------------------------------------------
  fastify.get('/me', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const [row] = await fastify.db.select({ id: user.id, name: user.name, image: avatarOf(user), bot: user.isBot }).from(user).where(eq(user.id, request.user!.id)).limit(1)
      return reply.send({ user: row })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/users/me/theme — your own theme (0.8.0): a theme file, kept
  // on the account and put on. DELETE takes it off (back to System).
  // ----------------------------------------------------------------
  fastify.put('/me/theme', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const raw = JSON.stringify(request.body ?? null)
      if (raw.length > THEME_FILE_MAX_BYTES) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('That theme file is too big.') })
      const newer = newerThemeFormat(request.body)
      if (newer) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('That theme is format {{newer}}, newer than this version of Slandr reads (format {{most}} at the most).', { newer, most: THEME_FORMAT }) })
      const parsed = ThemeFileSchema.safeParse(request.body)
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: parsed.error.issues[0] ? issueWords(parsed.error.issues[0], request.t) : request.t('Not a theme file'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      if (parsed.data.fonts?.length || parsed.data.package) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('A theme with its own fonts has to be installed by an Admin, as a package.') })
      const customTheme = JSON.stringify(parsed.data)
      await fastify.db.update(user).set({ customTheme, theme: 'custom', updatedAt: new Date() }).where(eq(user.id, request.user!.id))
      return reply.send({ theme: parsed.data })
    },
  })
  fastify.delete('/me/theme', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      await fastify.db.update(user).set({ customTheme: null, theme: sql`case when ${user.theme} = 'custom' then 'system' else ${user.theme} end`, updatedAt: new Date() }).where(eq(user.id, request.user!.id))
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/me/account
  // Account details the session doesn't carry: when the password last
  // changed, and when the account was made.
  // ----------------------------------------------------------------
  fastify.get('/me/account', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const [credential] = await fastify.db
        .select({ updatedAt: account.updatedAt })
        .from(account)
        .where(and(eq(account.userId, me), eq(account.providerId, 'credential')))
        .limit(1)
      const [row] = await fastify.db.select({ createdAt: user.createdAt }).from(user).where(eq(user.id, me)).limit(1)
      return reply.send({ passwordChangedAt: credential?.updatedAt ?? null, createdAt: row?.createdAt ?? null })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/me/sessions
  // Where you're signed in (5.7), this device first. Never the tokens.
  // ----------------------------------------------------------------
  fastify.get('/me/sessions', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const rows = await fastify.db
        .select({ id: session.id, userAgent: session.userAgent, ipAddress: session.ipAddress, createdAt: session.createdAt, lastActiveAt: session.updatedAt })
        .from(session)
        .where(and(eq(session.userId, request.user!.id), gt(session.expiresAt, new Date())))
        .orderBy(desc(session.updatedAt))
      const sessions = rows.map((s) => ({ ...s, current: s.id === request.sessionId }))
      sessions.sort((a, b) => Number(b.current) - Number(a.current))
      return reply.send({ sessions })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/users/me/sessions/:sessionId — sign that device out.
  // DELETE /api/users/me/sessions — sign out everywhere but here.
  // Their live connections drop straight away.
  // ----------------------------------------------------------------
  fastify.delete('/me/sessions/:sessionId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { sessionId } = request.params as { sessionId: string }
      const me = request.user!.id
      if (sessionId === request.sessionId) {
        return reply.status(400).send({ error: request.t('Use Sign out for this device') })
      }
      const [gone] = await fastify.db
        .delete(session)
        .where(and(eq(session.id, sessionId), eq(session.userId, me)))
        .returning({ id: session.id })
      if (!gone) return reply.status(404).send({ error: request.t('Not found') })
      // Every device that skipped the 2FA code asks for it again (0.10.0, S21): Better Auth's trusted devices aren't tied
      // to a session, so signing one device out forgets them all
      await forgetTrustedDevices(me)
      // …and every device pass given before now (lib/knownDevice.ts; fix round 2), the same rule
      await forgetPasses(me)
      await dropRevokedSockets(fastify, me)
      return reply.status(204).send()
    },
  })

  fastify.delete('/me/sessions', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const gone = await fastify.db
        .delete(session)
        .where(and(eq(session.userId, me), ne(session.id, request.sessionId!)))
        .returning({ id: session.id })
      // (0.10.0, S21: what the page always said; Better Auth's own sign-out-everywhere did it, this one didn't)
      await forgetTrustedDevices(me)
      await forgetPasses(me)
      await dropRevokedSockets(fastify, me)
      return reply.send({ signedOut: gone.length })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/users/me/deactivate  { password }   (5.8)
  // Not while you own servers: hand them off first. Signs you out
  // everywhere and hides you from member lists; your messages stay, marked
  // "Deactivated", and your servers and roles are kept.
  // ----------------------------------------------------------------
  fastify.post('/me/deactivate', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const result = DeactivateSchema.safeParse(request.body)
      if (!result.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })

      const owned = await fastify.db.select({ id: servers.id, name: servers.name }).from(servers).where(eq(servers.ownerId, me))
      if (owned.length > 0) {
        return reply.status(409).send({ error: request.t('Hand off your servers first'), ownedServers: owned })
      }
      // Counted per account with every other password asked of someone signed in (0.10.0, lib/passwordChecks.ts)
      const checked = await routePassword(fastify, me, result.data.password)
      if (!checked.ok && !checked.wrong) return sendTooManyPasswords(request, reply, checked.retryAfter)
      if (!checked.ok) return reply.status(403).send({ error: request.t("That password isn't right") })

      const at = await deactivate(fastify, me)
      return reply.send({ reactivateUntil: reactivateUntil(at) })
    },
  })

  // ----------------------------------------------------------------
  // Delete account → Also delete everything I posted (0.9.21, lib/erasure.ts)
  // GET  /api/users/me/erasure          what would go, counted, for the dialog
  // POST /api/users/me/erase { password }
  //   The same checks as Delete account (no servers owned: 409 with
  //   ownedServers; the password: 403; a deletion guard on the account: 423
  //   DELETION_HELD). Marks the account as being deleted: signed out
  //   everywhere and refused every sign-in at once; a job deletes what it
  //   posted, then the account, then emails them. 202 { ticket, counts,
  //   waiting, email }: the ticket reads the progress, with no session.
  // GET  /api/users/erasure/:ticket      { state, done, total, held }, until two days after it ends (404 after)
  // ----------------------------------------------------------------
  fastify.get('/me/erasure', {
    preHandler: [requireAuth, requireNotDemo],
    async handler(request, reply) {
      return reply.send({ counts: await erasureCounts(fastify, request.user!.id) })
    },
  })

  fastify.post('/me/erase', {
    preHandler: [requireAuth, requireNotDemo],
    async handler(request, reply) {
      const me = request.user!.id
      if (request.user!.bot) return reply.status(403).send({ error: request.t('Forbidden') })
      const result = DeactivateSchema.safeParse(request.body)
      if (!result.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      const owned = await fastify.db.select({ id: servers.id, name: servers.name }).from(servers).where(eq(servers.ownerId, me))
      if (owned.length > 0) {
        return reply.status(409).send({ error: request.t('Delete or transfer the servers you own before deleting your account.'), ownedServers: owned })
      }
      const checked = await routePassword(fastify, me, result.data.password)
      if (!checked.ok && !checked.wrong) return sendTooManyPasswords(request, reply, checked.retryAfter)
      if (!checked.ok) return reply.status(403).send({ error: request.t("That password isn't right") })
      const held = await heldFor({ kind: 'account', ids: [me], actorId: me, reason: 'deleted' })
      if (held) return reply.status(423).send({ error: held, code: 'DELETION_HELD' })
      const asked = await requestErasure(fastify, me)
      return reply.status(202).send({ ticket: asked.ticket, counts: asked.counts, waiting: asked.waiting, email: (await getInstanceSettings(fastify.db)).emailEnabled })
    },
  })

  fastify.get<{ Params: { ticket: string } }>('/erasure/:ticket', {
    preHandler: [rateLimit('homeLists', 'erasure')],
    async handler(request, reply) {
      const status = await readStatus(fastify, request.params.ticket)
      if (!status) return reply.status(404).send({ error: request.t('Not found') })
      return reply.header('cache-control', 'no-store').send(status)
    },
  })

  // ----------------------------------------------------------------
  // POST /api/users/me/reactivate   (1.5)
  // Signed in to a deactivated account: bring it back, within the window.
  // After that it takes an Admin, or a new invite.
  // ----------------------------------------------------------------
  fastify.post('/me/reactivate', {
    preHandler: [requireSignedIn],
    async handler(request, reply) {
      const { id, deactivatedAt } = request.user!
      if (!deactivatedAt) return reply.send({ reactivated: false })
      if (await deactivatedByAdmin(fastify, id)) {
        return reply.status(403).send({ error: request.t('Deactivated by an Admin'), message: request.t('An Admin deactivated your account. Only an Admin can bring it back.') })
      }
      if (reactivateUntil(deactivatedAt) <= new Date()) {
        return reply.status(403).send({ error: request.t('Too late to reactivate here'), message: request.t('Ask an Admin, or open a new invite from someone in one of your servers.') })
      }
      await reactivate(fastify, id)
      return reply.send({ reactivated: true })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/users/me/tips  { tip }
  // A one-time hint dismissed: it doesn't show again, on any device.
  // ----------------------------------------------------------------
  // ----------------------------------------------------------------
  // POST /api/users/me/device  { mark }
  // This device's mark (0.9.18, part four: ban evasion), sent as the app starts signed in and after signing in: kept
  // as an HMAC on this session, read only if this account is banned or joins a server. A bot's token has none.
  // ----------------------------------------------------------------
  fastify.post('/me/device', {
    preHandler: [requireAuth, rateLimit('deviceMark')],
    async handler(request, reply) {
      const mark = DeviceMarkSchema.safeParse((request.body as { mark?: unknown } | undefined)?.mark)
      if (!mark.success) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('That isn’t a device mark.') })
      const sessionId = request.sessionId
      if (request.user!.bot || !sessionId || sessionId.startsWith('token:')) return reply.status(204).send()
      await noteDevice(fastify, { userId: request.user!.id, sessionId, mark: mark.data })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/me/bans
  // The servers that ban you now (0.9.18, part four), for Delete account to say that deleting doesn't end them: each
  // stays, with your name as it was, until it's lifted or its length runs out. What you're told when banned, no more.
  // ----------------------------------------------------------------
  fastify.get('/me/bans', {
    preHandler: [requireSignedIn],
    async handler(request, reply) {
      const rows = await fastify.db.select({ server: servers.name, expiresAt: serverBans.expiresAt }).from(serverBans).innerJoin(servers, eq(servers.id, serverBans.serverId))
        .where(and(eq(serverBans.userId, request.user!.id), or(isNull(serverBans.expiresAt), gt(serverBans.expiresAt, new Date()))))
      return reply.send({ bans: rows.map((r) => ({ server: r.server, expiresAt: r.expiresAt?.toISOString() ?? null })) })
    },
  })

  fastify.post('/me/tips', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const result = SeenTipSchema.safeParse(request.body)
      if (!result.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      const [row] = await fastify.db.select({ tipsSeen: user.tipsSeen }).from(user).where(eq(user.id, request.user!.id)).limit(1)
      const seen = new Set((row?.tipsSeen ?? '').split(',').filter(Boolean))
      seen.add(result.data.tip)
      const tipsSeen = [...seen].sort().join(',')
      await fastify.db.update(user).set({ tipsSeen }).where(eq(user.id, request.user!.id))
      return reply.send({ tipsSeen })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/me/notifications — for each of your servers: its level
  // (5.6: all, mentions or nothing; the default is mentions), whether
  // @everyone and @here or role mentions count, and muted until when; and
  // each channel you've set differently (0.7.5).
  // PUT /api/users/me/notifications/:serverId  { level?, ignoreEveryone?, ignoreRoles?, mutedUntil? }
  // PUT /api/users/me/notifications/:serverId/channels/:channelId  { level?, mutedUntil? }
  // ----------------------------------------------------------------
  fastify.get('/me/notifications', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const rows = await fastify.db
        .select({ serverId: serverMembers.serverId, level: notificationSettings.level, ignoreEveryone: notificationSettings.ignoreEveryone,
          ignoreRoles: notificationSettings.ignoreRoles, mutedUntil: notificationSettings.mutedUntil })
        .from(serverMembers)
        .leftJoin(notificationSettings, and(eq(notificationSettings.userId, serverMembers.userId), eq(notificationSettings.serverId, serverMembers.serverId)))
        .where(eq(serverMembers.userId, me))
      const servers = Object.fromEntries(rows.map((r) => [r.serverId, {
        level: r.level ?? DEFAULT_NOTIFICATION_LEVEL, ignoreEveryone: !!r.ignoreEveryone, ignoreRoles: !!r.ignoreRoles, mutedUntil: r.mutedUntil?.toISOString() ?? null,
      }]))
      const own = await fastify.db.select({ channelId: channelNotifications.channelId, level: channelNotifications.level, mutedUntil: channelNotifications.mutedUntil })
        .from(channelNotifications).where(eq(channelNotifications.userId, me))
      return reply.send({
        levels: Object.fromEntries(rows.map((r) => [r.serverId, r.level ?? DEFAULT_NOTIFICATION_LEVEL])),
        servers,
        channels: Object.fromEntries(own.map((c) => [c.channelId, { level: c.level, mutedUntil: c.mutedUntil?.toISOString() ?? null }])),
      })
    },
  })

  fastify.put('/me/notifications/:serverId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const { serverId } = request.params as { serverId: string }
      const result = NotificationLevelSchema.safeParse(request.body)
      if (!result.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      const [member] = await fastify.db
        .select({ userId: serverMembers.userId })
        .from(serverMembers)
        .where(and(eq(serverMembers.userId, me), eq(serverMembers.serverId, serverId)))
        .limit(1)
      if (!member) return reply.status(404).send({ error: request.t('Not found') })
      const { level, ignoreEveryone, ignoreRoles, mutedUntil } = result.data
      const set = {
        ...(level && { level }), ...(ignoreEveryone !== undefined && { ignoreEveryone }), ...(ignoreRoles !== undefined && { ignoreRoles }),
        ...(mutedUntil !== undefined && { mutedUntil: mutedUntil ? new Date(mutedUntil) : null }),
      }
      const [row] = await fastify.db
        .insert(notificationSettings)
        .values({ userId: me, serverId, level: level ?? DEFAULT_NOTIFICATION_LEVEL, ...set })
        .onConflictDoUpdate({ target: [notificationSettings.userId, notificationSettings.serverId], set: Object.keys(set).length ? set : { level: sql`${notificationSettings.level}` } })
        .returning()
      const settings = { level: row.level, ignoreEveryone: row.ignoreEveryone, ignoreRoles: row.ignoreRoles, mutedUntil: row.mutedUntil?.toISOString() ?? null }
      fastify.io.to(userRoom(me)).emit(SocketEvents.NOTIFICATIONS_CHANGED, { serverId, settings })
      return reply.send({ serverId, ...settings })
    },
  })

  fastify.put('/me/notifications/:serverId/channels/:channelId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const me = request.user!.id
      const { serverId, channelId } = request.params as { serverId: string; channelId: string }
      const result = ChannelNotificationSchema.safeParse(request.body)
      if (!result.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      const access = await getChannelAccess(fastify.db, me, channelId)
      if (!access || access.channel.serverId !== serverId) return reply.status(404).send({ error: request.t('Not found') })
      const [old] = await fastify.db.select().from(channelNotifications).where(and(eq(channelNotifications.userId, me), eq(channelNotifications.channelId, channelId))).limit(1)
      const level = result.data.level !== undefined ? result.data.level : old?.level ?? null
      const mutedUntil = result.data.mutedUntil !== undefined ? (result.data.mutedUntil ? new Date(result.data.mutedUntil) : null) : old?.mutedUntil ?? null
      if (!level && !mutedUntil) {
        await fastify.db.delete(channelNotifications).where(and(eq(channelNotifications.userId, me), eq(channelNotifications.channelId, channelId)))
      } else {
        await fastify.db.insert(channelNotifications).values({ userId: me, channelId, level, mutedUntil })
          .onConflictDoUpdate({ target: [channelNotifications.userId, channelNotifications.channelId], set: { level, mutedUntil } })
      }
      const settings = { level, mutedUntil: mutedUntil?.toISOString() ?? null }
      fastify.io.to(userRoom(me)).emit(SocketEvents.NOTIFICATIONS_CHANGED, { serverId, channelId, settings })
      return reply.send({ channelId, ...settings })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/users/me/servers/order  { serverIds }
  // Your servers in your order (0.7.7), on every device. Ids that aren't
  // your servers are ignored; your servers left out go after, as they were.
  // ----------------------------------------------------------------
  fastify.put('/me/servers/order', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const body = ServerOrderSchema.safeParse(request.body)
      if (!body.success) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Send your servers’ ids, top first.') })
      const me = request.user!.id
      const mine = await fastify.db.select({ serverId: serverMembers.serverId }).from(serverMembers).where(eq(serverMembers.userId, me))
        .orderBy(sql`${serverMembers.position} asc nulls last`, serverMembers.joinedAt)
      const known = new Set(mine.map((m) => m.serverId))
      const named = [...new Set(body.data.serverIds)].filter((id) => known.has(id))
      const order = [...named, ...mine.map((m) => m.serverId).filter((id) => !named.includes(id))]
      await fastify.db.transaction(async (tx) => {
        for (const [i, serverId] of order.entries()) {
          await tx.update(serverMembers).set({ position: i }).where(and(eq(serverMembers.userId, me), eq(serverMembers.serverId, serverId)))
        }
      })
      fastify.io.to(userRoom(me)).emit(SocketEvents.SERVERS_ORDER, { serverIds: order })
      return reply.send({ serverIds: order })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/me/adult — your own answer (fix round 4): { adult: true, false or null }, so an 18+ server's page,
  // an invite's page and Discord's list show "stays closed" to someone who said they're under 18, not the question
  // ----------------------------------------------------------------
  fastify.get('/me/adult', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const [me] = await fastify.db.select({ adult: user.adult }).from(user).where(eq(user.id, request.user!.id)).limit(1)
      return reply.send({ adult: me?.adult ?? null })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/users/me/adult  { adult }
  // "Are you 18 or older?" (0.9.12), asked once before an age-restricted
  // channel. The instance keeps the answer and its date, nothing else. An
  // answer stays until an instance Admin clears it.
  // ----------------------------------------------------------------
  fastify.put('/me/adult', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const parsed = AgeAnswerSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed') })
      const me = request.user!.id
      const [answered] = await fastify.db.update(user).set({ adult: parsed.data.adult, adultAnsweredAt: new Date() })
        .where(and(eq(user.id, me), isNull(user.adult))).returning({ adult: user.adult, at: user.adultAnsweredAt })
      if (!answered) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('You’ve answered already. An instance Admin can clear the answer.') })
      // Their tabs look at every server's channels again: what was closed opens, or says it stays closed.
      fastify.io.to(userRoom(me)).emit(SocketEvents.CHANNELS_CHANGED, { serverId: null })
      return reply.send({ adult: answered.adult, answeredAt: answered.at?.toISOString() ?? null })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/users/me/status  { status: 'online' | 'invisible' }
  // Your status (2.1). Invisible: everyone else sees you offline.
  // ----------------------------------------------------------------
  fastify.put('/me/status', {
    // A demo account (0.9.19) is always shown offline, with no status
    preHandler: [requireAuth, requireNotDemo, rateLimit('status')],
    async handler(request, reply) {
      const parsed = SetStatusSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      await setPresenceStatus(fastify, request.user!.id, parsed.data.status)
      // Your custom status is withheld while Invisible: out of it, people get it again.
      await announceProfile(fastify, request.user!.id)
      return reply.send({ status: parsed.data.status })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/users/me/custom-status  { emoji?, text, expiresAt? }
  // DELETE /api/users/me/custom-status
  // A custom status (0.7.7): an emoji and up to 128 characters, until it's
  // cleared or runs out. Everyone who shares a server with you hears.
  // ----------------------------------------------------------------
  fastify.put('/me/custom-status', {
    preHandler: [requireAuth, requireNotDemo, rateLimit('status')],
    async handler(request, reply) {
      const parsed = CustomStatusSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), message: (parsed.error.issues[0] && issueWords(parsed.error.issues[0], request.t)) ?? request.t('Check your status.') })
      const { emoji, text, expiresAt } = parsed.data
      const until = expiresAt ? new Date(expiresAt) : null
      if (until && until.getTime() <= Date.now()) return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('Pick a time that hasn’t passed.') })
      const me = request.user!.id
      await fastify.db.update(user).set({ statusEmoji: emoji || null, statusText: text || null, statusExpiresAt: until }).where(eq(user.id, me))
      await announceProfile(fastify, me)
      return reply.send({ customStatus: { emoji: emoji || null, text, expiresAt: until?.toISOString() ?? null } })
    },
  })
  fastify.delete('/me/custom-status', {
    preHandler: [requireAuth, rateLimit('status')],
    async handler(request, reply) {
      const me = request.user!.id
      await fastify.db.update(user).set({ statusEmoji: null, statusText: null, statusExpiresAt: null }).where(eq(user.id, me))
      await announceProfile(fastify, me)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/me/ownership
  // How many servers you may own (limit null: no limit) and how many you do.
  // ----------------------------------------------------------------
  fastify.get('/me/ownership', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { limit, owned, role } = await serverAllowance(fastify.db, request.user!.id)
      return reply.send({ role, limit, owned })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/:userId
  // Public profile (id, name, image, about — never email). Only visible if
  // you share a server, a friendship or a conversation with them, otherwise
  // 404 so the endpoint can't be used to check whether a user id exists.
  // ----------------------------------------------------------------
  fastify.get('/:userId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { userId } = request.params as { userId: string }
      const requesterId = request.user!.id

      // Their custom status (0.7.7) only while they're seen online or away.
      const publicFields = { id: user.id, name: user.name, image: avatarOf(user), bio: user.bio, banner: user.banner, bannerColor: user.bannerColor, bannerDesign: user.bannerDesign, customStatus: customStatusOf(user), bot: user.isBot, demo: sql<boolean>`${user.demoAt} is not null` }
      const shown = async <T extends { id: string; customStatus: unknown }>(u: T) => ((await presenceOf(fastify, [u.id])).get(u.id)?.online ? u : { ...u, customStatus: null })

      // You can always see yourself, even if you're in no servers.
      if (userId === requesterId) {
        const [self] = await fastify.db
          .select(publicFields)
          .from(user)
          .where(eq(user.id, userId))
          .limit(1)
        return reply.send({ user: self })
      }

      // Self-join server_members: their memberships (theirs) matched against
      // yours (mine) on the same server.
      const theirs = alias(serverMembers, 'theirs')
      const mine = alias(serverMembers, 'mine')

      const [found] = await fastify.db
        .select(publicFields)
        .from(user)
        .innerJoin(theirs, eq(theirs.userId, user.id))
        .innerJoin(mine, and(eq(mine.serverId, theirs.serverId), eq(mine.userId, requesterId)))
        .where(eq(user.id, userId))
        .limit(1)

      if (found) return reply.send({ user: await shown(found) })

      // Friends and people in a DM or group with you, with no server in
      // common (2.4, 2.8), still see each other's card. (The same link, with a request or a block added, lets you report
      // someone outside a server, 0.9.18: lib/people.ts linkedTo.)
      if (await linkedTo(fastify.db, requesterId, userId)) {
        const [person] = await fastify.db.select(publicFields).from(user).where(and(eq(user.id, userId), isNull(user.deactivatedAt))).limit(1)
        if (person) return reply.send({ user: await shown(person) })
      }
      return reply.status(404).send({ error: request.t('Not found') })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/users/:userId/badges
  // Someone's badges as their card outside a server shows them (0.9.19, part nine): the instance's only, in order,
  // hidden and switched-off ones left out. Yourself, or someone you share a server, a friendship or a conversation with
  // (lib/people.ts linkedTo); otherwise 404, as for their card. Kept apart from GET /:userId, whose fields are fixed.
  // A server's badges come with GET /api/servers/:serverId/badges/members/:userId.
  // ----------------------------------------------------------------
  fastify.get('/:userId/badges', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { userId } = request.params as { userId: string }
      const me = request.user!.id
      if (userId !== me) {
        if (!(await linkedTo(fastify.db, me, userId))) return reply.status(404).send({ error: request.t('Not found') })
        const [person] = await fastify.db.select({ id: user.id }).from(user).where(and(eq(user.id, userId), isNull(user.deactivatedAt))).limit(1)
        if (!person) return reply.status(404).send({ error: request.t('Not found') })
      }
      return reply.send({ badges: await badgesOf(fastify.db, userId, { t: request.t }) })
    },
  })
}

export default userRoutes
