import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify'
import { and, eq, inArray } from 'drizzle-orm'
import { FILTERS_MAX, FILTER_WORDS_MAX, FilterSchema, LinkRulesSchema, Permissions, TimeoutSchema, UpdateSafetySchema, filterLooser, linkRulesOf, linksLooser, raidLooser, normalizeSite, raidRulesOf, spamRulesOf, type SafetySettings, issueWords } from '@slandr/shared'
import { channels, filters, roles, servers, serverMembers, user } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requireMember, requirePermission } from '../../middleware/serverAccess.js'
import { can, getServerAccess, type ServerAccess } from '../../lib/access.js'
import { isModerator, liftTimeout, mustAcceptRules, skipsTimeouts, spanText, timeOut } from '../../lib/safety.js'
import { keptMinimums, lockValueOf, locksFor, refuseLocked } from '../../lib/locks.js'
import { auditServer } from '../../lib/audit.js'
import { outranksMember } from '../moderation/index.js'
import { filterOf, filterView, filtersFor, ownFilterCount } from '../../lib/filters.js'
import { announceSafety, joinedDuringLockdown, raidAlertOf, raidJoiners } from '../../lib/raids.js'
import { heldHere } from '../../lib/evasion.js'
import { clearRaidMute, muteRaidJoiners, raidAlertFor, raidVoicePeople, unmuteRaidJoiners } from '../../lib/raidVoice.js'
import { talkingCeiling, waitsChanged } from '../../lib/talk.js'
import { readyList, readyLists } from '../../lib/readyLists.js'
import { scamListFor } from '../../lib/scamSites.js'
import { getInstanceSettings } from '../../lib/instance.js'

type Params = { serverId: string; userId: string }

/** Each once, whatever its capitals; the first way it was written stays. */
export function once(list: string[]) {
  const seen = new Set<string>()
  return list.filter((w) => !seen.has(w.toLowerCase()) && !!seen.add(w.toLowerCase()))
}

const byAdmin = (request: FastifyRequest) => !!request.serverAccess?.adminView
// Locking down is for anyone who can remove people: raids don't wait for the Principal. (An instance Admin
// looking in as a moderator can; one looking in read-only can't.)
const canLockDown = (a: ServerAccess) => a.isOwner || can(a, Permissions.KICK_MEMBERS) || can(a, Permissions.BAN_MEMBERS) || can(a, Permissions.MANAGE_SERVER)

// ------------------------------------------------------------------
// Keeping a server safe (0.6.0): timeouts (3.49), and the Safety settings
// (4.8): lockdown, the new-member wait, spam limits and filters; since
// 0.9.12 filters with an answer each, link rules, the numbers a server
// judges by, and the answer to a raid.
// Mounted at /api/servers/:serverId.
// ------------------------------------------------------------------
const safetyRoutes: FastifyPluginAsync = async (fastify) => {
  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/members/:userId/timeout  { minutes, reason? }
  // Reading only for a while: no posting, reacting, calls or speaking.
  // With Time out members (0.9.11; it was Kick members), and the rank rule.
  // ----------------------------------------------------------------
  fastify.post<{ Params: Params }>('/members/:userId/timeout', {
    preHandler: [requireAuth, requirePermission(Permissions.TIMEOUT_MEMBERS)],
    async handler(request, reply) {
      const { serverId, userId } = request.params
      const parsed = TimeoutSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      if (userId === request.user!.id) return reply.status(400).send({ error: request.t('Bad request'), message: request.t("You can't time yourself out.") })
      const target = await getServerAccess(fastify.db, userId, serverId)
      if (!target || target.adminView) return reply.status(404).send({ error: request.t('Not found'), message: request.t("They're not a member of this server.") })
      if (!outranksMember(request.serverAccess!, target)) {
        return reply.status(403).send({ error: request.t('Forbidden'), message: target.isOwner ? request.t('Nobody can time out the Principal.') : request.t('You can only time out people whose highest role is below yours.') })
      }
      const until = await timeOut(fastify, serverId, userId, parsed.data.minutes)
      const [who] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1)
      await auditServer(fastify.db, {
        actorId: request.user!.id, serverId, category: 'moderation', action: 'member.timeout', targetUserId: userId,
        details: { name: who?.name, minutes: parsed.data.minutes, reason: parsed.data.reason || null, ...(byAdmin(request) && { byAdmin: true }) },
      })
      return reply.send({ timedOutUntil: until.toISOString() })
    },
  })

  // DELETE /api/servers/:serverId/members/:userId/timeout: lift it early.
  fastify.delete<{ Params: Params }>('/members/:userId/timeout', {
    preHandler: [requireAuth, requirePermission(Permissions.TIMEOUT_MEMBERS)],
    async handler(request, reply) {
      const { serverId, userId } = request.params
      const target = await getServerAccess(fastify.db, userId, serverId)
      if (!target || target.adminView) return reply.status(404).send({ error: request.t('Not found') })
      if (!outranksMember(request.serverAccess!, target)) return reply.status(403).send({ error: request.t('Forbidden') })
      await liftTimeout(fastify, serverId, userId)
      const [who] = await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1)
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: 'member.timeout-lifted', targetUserId: userId, details: { name: who?.name } })
      return reply.status(204).send()
    },
  })

  async function describe(serverId: string): Promise<SafetySettings> {
    const [s] = await fastify.db
      .select({ wait: servers.newMemberWaitMinutes, needsEmail: servers.newMemberNeedsEmail, spam: servers.spamLimits, at: servers.lockedDownAt, until: servers.lockedDownUntil, by: user.name,
        raidAt: servers.raidAt, raidCount: servers.raidCount, safetyRules: servers.safetyRules, talkLimitDefault: servers.talkLimitDefault })
      .from(servers)
      .leftJoin(user, eq(user.id, servers.lockedDownBy))
      .where(eq(servers.id, serverId))
      .limit(1)
    // A lockdown that has run its time no longer holds, even before the sweep lifts it.
    const locked = !!s.at && (!s.until || s.until.getTime() > Date.now())
    return {
      newMemberWaitMinutes: s.wait, newMemberNeedsEmail: s.needsEmail, spamLimits: s.spam,
      lockedDownAt: locked ? s.at!.toISOString() : null, lockedDownBy: locked ? s.by : null, lockedDownUntil: locked ? s.until?.toISOString() ?? null : null,
      spam: spamRulesOf(s.safetyRules), raid: raidRulesOf(s.safetyRules), links: linkRulesOf(s.safetyRules),
      // The instance's filters come without their words: its list isn't shown to servers.
      filters: (await filtersFor(fastify.db, serverId)).map((f) => filterView(f, { hideWords: !f.serverId })),
      raidAlert: await raidAlertFor(fastify, serverId, raidAlertOf(s)),
      scamList: await scamListFor(fastify.db),
      // People talking at once (0.9.18, part seven): what new voice channels start with, under the instance's ceiling
      talkLimitDefault: s.talkLimitDefault, talkingCeiling: await talkingCeiling(fastify.db),
      // What holds where an instance Admin's Safety settings kept on asks for more than the server has (0.9.21): the
      // page says what holds, beside the server's own (still what it edits)
      atLeast: await (async () => {
        const kept = await keptMinimums(fastify.db, serverId)
        const raid = raidRulesOf(s.safetyRules)
        return kept.wait > s.wait || (kept.raid && !raid.autoLockdown) ? { newMemberWaitMinutes: Math.max(kept.wait, s.wait), autoLockdown: raid.autoLockdown || kept.raid } : null
      })(),
    }
  }

  /** Only this server's own channels and roles stay in a rule: an id from elsewhere, or of something deleted, is dropped. */
  async function ownIds(serverId: string, channelIds: string[], roleIds: string[]) {
    const chans = channelIds.length ? new Set((await fastify.db.select({ id: channels.id }).from(channels).where(and(eq(channels.serverId, serverId), inArray(channels.id, channelIds)))).map((c) => c.id)) : new Set<string>()
    const rs = roleIds.length ? new Set((await fastify.db.select({ id: roles.id }).from(roles).where(and(eq(roles.serverId, serverId), inArray(roles.id, roleIds)))).map((r) => r.id)) : new Set<string>()
    return { channelIds: channelIds.filter((id) => chans.has(id)), roleIds: roleIds.filter((id) => rs.has(id)) }
  }

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/safety: for moderators, and for Manage server,
  // which changes these settings (0.10.0 F9a, S119: decided
  // 2026-11-03; it was moderators alone).
  // ----------------------------------------------------------------
  fastify.get<{ Params: { serverId: string } }>('/safety', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      if (!isModerator(request.serverAccess!) && !can(request.serverAccess!, Permissions.MANAGE_SERVER)) return reply.status(403).send({ error: request.t('Forbidden') })
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await describe(request.params.serverId))
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/servers/:serverId/safety
  //   { lockdown?, raidAlert?: false, newMemberWaitMinutes?, newMemberNeedsEmail?, spamLimits?, spam?, raid?, links? }
  // Lockdown, and putting a raid alert away, for anyone who can remove
  // people; the rest with Manage server. The numbers the spam limits and a
  // raid are judged by, and the link rules (0.9.12), are each sent whole.
  // ----------------------------------------------------------------
  fastify.patch<{ Params: { serverId: string } }>('/safety', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId } = request.params
      const access = request.serverAccess!
      const parsed = UpdateSafetySchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const { lockdown, raidAlert, spam, raid, links, ...settings } = parsed.data
      const managesServer = access.isOwner || can(access, Permissions.MANAGE_SERVER)
      // Whoever can do neither has nothing to send here, an empty save included (it answers with the settings).
      if (!managesServer && !canLockDown(access)) return reply.status(403).send({ error: request.t('Forbidden') })
      if ((Object.keys(settings).length || spam || raid || links) && !managesServer) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Changing these needs Manage server.') })
      if ((lockdown !== undefined || raidAlert !== undefined) && !canLockDown(access)) return reply.status(403).send({ error: request.t('Forbidden') })

      const [before] = await fastify.db.select().from(servers).where(eq(servers.id, serverId)).limit(1)
      // Safety settings kept on by an instance Admin (0.9.21): stricter passes, looser is refused
      const locks = await locksFor(fastify.db, serverId)
      const kept = lockValueOf(locks, 'safety')
      if (kept) {
        // Below what it has and below the minimum: a server under the minimum (made after every server's default) can
        // still raise its own wait a step at a time
        const floor = Math.min(before.newMemberWaitMinutes, kept.newMemberWaitMinutes)
        if (settings.newMemberWaitMinutes !== undefined && settings.newMemberWaitMinutes < floor) return refuseLocked(request, reply, locks.safety, 'safetyWait', { length: spanText(kept.newMemberWaitMinutes, request.t) })
        if (raid && kept.raid && raidLooser(raidRulesOf(before.safetyRules), raid)) return refuseLocked(request, reply, locks.safety, 'safetyRaid')
        if (links && kept.links && linksLooser(linkRulesOf(before.safetyRules), LinkRulesSchema.parse({ ...links, siteList: links.siteList.map((x) => normalizeSite(x) ?? x) }))) return refuseLocked(request, reply, locks.safety, 'safetyLinks')
      }
      const changes: Partial<typeof servers.$inferInsert> = { ...settings, updatedAt: new Date() }
      const rules = { ...before.safetyRules }
      if (spam) {
        const own = await ownIds(serverId, [], spam.exemptRoleIds)
        rules.spam = { ...spam, exemptRoleIds: own.roleIds }
      }
      if (raid) rules.raid = raid
      if (links) {
        const sites = links.siteList.map((site) => ({ site, name: normalizeSite(site) }))
        const bad = sites.find((x) => !x.name)
        if (bad) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('“{{site}}” isn’t a site. Write it like example.com.', { site: bad.site }) })
        const own = await ownIds(serverId, links.noLinkChannelIds, links.exemptRoleIds)
        rules.links = { ...links, siteList: [...new Set(sites.map((x) => x.name!))], noLinkChannelIds: own.channelIds, exemptRoleIds: own.roleIds }
      }
      if (spam || raid || links) changes.safetyRules = rules
      // A lockdown turned on by hand stays until it's lifted by hand; lifting one puts the alert away with it.
      const lockedNow = !!before.lockedDownAt && (!before.lockedDownUntil || before.lockedDownUntil.getTime() > Date.now())
      const locking = lockdown === true && !lockedNow, lifting = lockdown === false && !!before.lockedDownAt
      if (locking) Object.assign(changes, { lockedDownAt: new Date(), lockedDownBy: request.user!.id, lockedDownUntil: null })
      if (lifting) Object.assign(changes, { lockedDownAt: null, lockedDownBy: null, lockedDownUntil: null, raidAt: null, raidCount: 0 })
      if (raidAlert === false) Object.assign(changes, { raidAt: null, raidCount: 0 })
      await fastify.db.update(servers).set(changes).where(eq(servers.id, serverId))
      // The alert's voice mute stops catching newcomers with it (0.9.18, part seven); who it muted stays muted
      if (lifting || raidAlert === false) await clearRaidMute(fastify, serverId)
      // The new-member wait changed: whoever is in the server's calls now is held to it, or let go of it, at once
      if ((settings.newMemberWaitMinutes !== undefined && settings.newMemberWaitMinutes !== before.newMemberWaitMinutes)
        || (settings.newMemberNeedsEmail !== undefined && settings.newMemberNeedsEmail !== before.newMemberNeedsEmail)) await waitsChanged(fastify, serverId)

      if (locking || lifting) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: locking ? 'server.lockdown' : 'server.lockdown-lifted', details: {} })
      }
      if (raidAlert === false && before.raidAt && !lifting) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: 'server.raid-dismissed', details: {} })
      }
      const said = { ...settings, ...(spam && { spam: rules.spam }), ...(raid && { raid }), ...(links && { links: rules.links }) }
      if (Object.keys(said).length) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: 'server.safety', details: said })
      }
      // Members' tabs: the lockdown banner and the alert (moderators) and what posting needs.
      await announceSafety(fastify, serverId)
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await describe(serverId))
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/safety/raid
  // Who joined in the burst, and the invites they came in by, for whoever
  // can answer a raid. One person at a time from here: kick or ban each.
  // ----------------------------------------------------------------
  fastify.get<{ Params: { serverId: string } }>('/safety/raid', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      if (!canLockDown(request.serverAccess!)) return reply.status(403).send({ error: request.t('Forbidden') })
      // nosemgrep: javascript.express.security.audit.xss.direct-response-write.direct-response-write (Fastify's reply.send: an object goes out as JSON, and this rule is Express's)
      return reply.send(await raidJoiners(fastify.db, request.params.serverId))
    },
  })

  // ----------------------------------------------------------------
  // Voice in a raid's answer (0.9.18, part seven), for whoever can mute members, while an alert is up:
  // GET    /api/servers/:serverId/safety/raid/voice  who joined in the last hour and is in voice now (the dialog names them)
  // POST   /api/servers/:serverId/safety/raid/voice  mute them all, and anyone else of that hour coming into voice while the alert is up
  // DELETE /api/servers/:serverId/safety/raid/voice  "Unmute them": undo it while the alert is up
  // ----------------------------------------------------------------
  const canMuteRaid = (a: ServerAccess) => a.isOwner || can(a, Permissions.MUTE_MEMBERS)
  fastify.get<{ Params: { serverId: string } }>('/safety/raid/voice', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      if (!canMuteRaid(request.serverAccess!)) return reply.status(403).send({ error: request.t('Forbidden') })
      return reply.send({ people: await raidVoicePeople(fastify, request.params.serverId) })
    },
  })

  fastify.post<{ Params: { serverId: string } }>('/safety/raid/voice', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const access = request.serverAccess!
      if (!canMuteRaid(access)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Muting people takes Mute others.') })
      const done = await muteRaidJoiners(fastify, request.params.serverId, { id: request.user!.id, name: request.user!.name, access })
      if (done === 'no-alert') return reply.status(409).send({ error: request.t('Conflict'), message: request.t('There is no raid alert up here.') })
      return reply.send({ muted: done.map((p) => p.id) })
    },
  })

  fastify.delete<{ Params: { serverId: string } }>('/safety/raid/voice', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      if (!canMuteRaid(request.serverAccess!)) return reply.status(403).send({ error: request.t('Forbidden') })
      const done = await unmuteRaidJoiners(fastify, request.params.serverId, { id: request.user!.id, name: request.user!.name })
      return reply.send({ unmuted: done === 'none' ? [] : done })
    },
  })

  // ----------------------------------------------------------------
  // Filters (0.9.12; a flat list of word filters before), with Manage server.
  // POST   /api/servers/:serverId/filters  { name, words, allowed, loose, action, timeoutMinutes, report, scope, channelIds, exemptRoleIds, fromList? }
  // PUT    /api/servers/:serverId/filters/:filterId  the same, whole
  // DELETE /api/servers/:serverId/filters/:filterId
  // GET    /api/servers/:serverId/filters/lists  the ready-made lists a filter can start from
  // ----------------------------------------------------------------
  const manages = [requireAuth, requirePermission(Permissions.MANAGE_SERVER)]

  /** A filter's fields as kept: words once each (capitals aside), the channels and roles this server's own. */
  async function cleaned(serverId: string, body: unknown, reply: FastifyReply) {
    const parsed = FilterSchema.safeParse(body ?? {})
    if (!parsed.success) {
      reply.status(400).send({ error: reply.request.t('Validation failed'), message: parsed.error.issues[0] ? issueWords(parsed.error.issues[0], reply.request.t) : reply.request.t('Check the filter.'), issues: parsed.error.flatten((i) => issueWords(i, reply.request.t)) })
      return null
    }
    const f = parsed.data
    const own = await ownIds(serverId, f.channelIds, f.exemptRoleIds)
    return { ...f, words: once(f.words), allowed: once(f.allowed), channelIds: own.channelIds, exemptRoleIds: own.roleIds }
  }

  fastify.get<{ Params: { serverId: string } }>('/filters/lists', {
    preHandler: manages,
    async handler(request, reply) {
      const mine = await filtersFor(fastify.db, request.params.serverId)
      return reply.send({ lists: readyLists().map((l) => ({ id: l.id, name: l.name, count: l.words.length, source: l.source, licence: l.licence, version: l.version, inUse: mine.some((f) => f.serverId && f.preset === l.id) })) })
    },
  })

  fastify.post<{ Params: { serverId: string } }>('/filters', {
    preHandler: manages,
    async handler(request, reply) {
      const { serverId } = request.params
      const f = await cleaned(serverId, request.body, reply)
      if (!f) return
      if (await ownFilterCount(fastify.db, serverId) >= FILTERS_MAX) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('A server can have {{max}} filters at most.', { max: FILTERS_MAX }) })
      // Started from a ready-made list: its words, with any given here after them.
      const fromList = (request.body as { fromList?: unknown } | undefined)?.fromList
      const list = typeof fromList === 'string' ? readyList(fromList) : null
      if (typeof fromList === 'string' && !list) return reply.status(404).send({ error: request.t('Not found'), message: request.t('That list isn’t on this instance.') })
      const words = list ? once([...list.words, ...f.words]).slice(0, FILTER_WORDS_MAX) : f.words
      const [row] = await fastify.db.insert(filters).values({ ...f, words, serverId, preset: list?.id ?? null, presetVersion: list?.version ?? null, createdById: request.user!.id }).returning()
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: 'filter.add', details: { filter: row.name, words: row.words.length, does: row.action, ...(list && { list: list.name }) } })
      return reply.status(201).send({ filter: filterView(row) })
    },
  })

  fastify.put<{ Params: { serverId: string; filterId: string } }>('/filters/:filterId', {
    preHandler: manages,
    async handler(request, reply) {
      const { serverId, filterId } = request.params
      const before = await filterOf(fastify.db, filterId, serverId)
      if (!before) return reply.status(404).send({ error: request.t('Not found') })
      const f = await cleaned(serverId, request.body, reply)
      if (!f) return
      // Kept on by an instance Admin (0.9.21): words added, a stricter answer and more channels pass; looser is refused.
      // What it had is read as what it sends is, deleted channels and roles left out, so they don't make it look looser
      const locks = await locksFor(fastify.db, serverId)
      if (lockValueOf(locks, 'safety')?.filters.includes(filterId)) {
        const had = await ownIds(serverId, before.channelIds, before.exemptRoleIds)
        if (filterLooser({ ...before, channelIds: had.channelIds, exemptRoleIds: had.roleIds }, f)) return refuseLocked(request, reply, locks.safety, 'safetyFilter')
      }
      const [row] = await fastify.db.update(filters).set({ ...f, updatedAt: new Date() }).where(eq(filters.id, filterId)).returning()
      await auditServer(fastify.db, {
        actorId: request.user!.id, serverId, category: 'moderation', action: 'filter.change',
        details: { filter: row.name, ...(before.name !== row.name && { was: before.name }), words: row.words.length, wordsBefore: before.words.length, does: row.action, ...(before.action !== row.action && { did: before.action }) },
      })
      return reply.send({ filter: filterView(row) })
    },
  })

  fastify.delete<{ Params: { serverId: string; filterId: string } }>('/filters/:filterId', {
    preHandler: manages,
    async handler(request, reply) {
      const { serverId, filterId } = request.params
      const locks = await locksFor(fastify.db, serverId)
      if (lockValueOf(locks, 'safety')?.filters.includes(filterId)) return refuseLocked(request, reply, locks.safety, 'safetyFilter')
      const [row] = await fastify.db.delete(filters).where(and(eq(filters.id, filterId), eq(filters.serverId, serverId))).returning({ name: filters.name, words: filters.words })
      if (!row) return reply.status(404).send({ error: request.t('Not found') })
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: 'filter.remove', details: { filter: row.name, words: row.words.length } })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/me/limits
  // Your own standing here, for the composer (3.48): a timeout, when the
  // new-member wait ends, and whether the rules wait to be accepted.
  // ----------------------------------------------------------------
  fastify.get<{ Params: { serverId: string } }>('/me/limits', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId } = request.params
      const [row] = await fastify.db
        .select({ until: serverMembers.timedOutUntil, joinedAt: serverMembers.joinedAt, wait: servers.newMemberWaitMinutes,
          accepted: serverMembers.rulesAcceptedVersion, rulesRequired: servers.rulesRequired, rules: servers.rules, rulesVersion: servers.rulesVersion,
          needsEmail: servers.newMemberNeedsEmail, emailVerified: user.emailVerified, isBot: user.isBot })
        .from(serverMembers).innerJoin(servers, eq(servers.id, serverMembers.serverId)).innerJoin(user, eq(user.id, serverMembers.userId))
        .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, request.user!.id))).limit(1)
      // A moderator's own timeout and wait show like anyone's: they're held to them. No timeout holds the Principal.
      const exempt = skipsTimeouts(request.serverAccess!)
      const now = Date.now()
      // (the longer of its own wait and what Safety settings kept on asks, 0.9.21)
      const wait = row ? Math.max(row.wait, (await keptMinimums(fastify.db, serverId)).wait) : 0
      const waitEnds = row && wait ? row.joinedAt.getTime() + wait * 60_000 : 0
      return reply.send({
        timedOutUntil: !exempt && row?.until && row.until.getTime() > now ? row.until.toISOString() : null,
        newMemberUntil: waitEnds > now ? new Date(waitEnds).toISOString() : null,
        // The server's rules wait to be accepted (0.7.3); whether you'd accepted an earlier version
        mustAcceptRules: !!row && mustAcceptRules(row, row.accepted, request.serverAccess!),
        acceptedRulesBefore: row?.accepted != null,
        // The server asks new members to confirm their email first and yours isn't confirmed (0.9.18: voice says so before you join)
        newMemberEmail: !!row && !row.isBot && row.needsEmail && !row.emailVerified && (await getInstanceSettings(fastify.db)).emailEnabled,
        // Locked down after a raid alert, and you joined during it: your messages and voice wait until it lifts (0.9.18)
        lockdownHeld: !!row && !!(await joinedDuringLockdown(fastify.db, serverId, request.user!.id)),
        // A moderator looks at your account before you post or talk here (0.9.18, part four: it may belong to someone
        // banned here, which you aren't told): no end time
        heldForModerators: !!row && !row.isBot && (await heldHere(fastify.db, serverId, request.user!.id)),
      })
    },
  })
}

export default safetyRoutes
