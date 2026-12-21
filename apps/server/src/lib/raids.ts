import type { FastifyInstance } from 'fastify'
import { and, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm'
import { FILLED_IN_LATER, Permissions, RAID_GATE_MINUTES, SocketEvents, inEnglish, raidRulesOf, tk, type RaidAlert, type RaidJoiner, type Translate } from '@slandr/shared'
import { adminViews, invites, memberRoles, roles, serverBans, serverMembers, servers, user, type getDb } from '../db/index.js'
import { audit, auditServer } from './audit.js'
import { avatarOf } from './avatar.js'
import { keptMinimums } from './locks.js'
import { notify, noticeSubject } from './reports.js'
import { SAFETY_ROOM, serverRoom, userRoom } from '../socket/handlers/presence.js'
import { clearRaidMute, raidAlertFor } from './raidVoice.js'
import { endKeptBan, endedKeptBans, holdChanged, matchedBy } from './evasion.js'
import { namedLimitsOn } from './rateLimit.js'
import { unlessRedisFails } from './stores.js'

// Raids (0.9.12): a burst of joins is spotted, the moderators are told, and
// the server can lock itself down for a while. What turns a newcomer away
// is gathered here too: a ban (until it ends), a lockdown (until it lifts)
// and the account-age gate.

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** Why someone can't join a server right now. */
export type JoinRefusal =
  | { kind: 'banned'; reason: string | null; expiresAt: string | null }
  | { kind: 'locked'; name: string }
  | { kind: 'too-new'; name: string; until: string }

const gateHolds = (rules: ReturnType<typeof raidRulesOf>, raidAt: Date | null, now: number) =>
  rules.ageGate === 'always' || (rules.ageGate === 'raid' && !!raidAt && now - raidAt.getTime() < RAID_GATE_MINUTES * 60_000)

/**
 * What stands between this person and the server, or null. A ban past its
 * length is gone (and removed here); a lockdown past its time no longer
 * holds (the sweep lifts it); the account-age gate counts an account's age
 * on this instance.
 */
export async function joinRefusal(tx: Db | Tx, serverId: string, userId: string): Promise<JoinRefusal | null> {
  const now = Date.now()
  const [ban] = await tx.select({ reason: serverBans.reason, expiresAt: serverBans.expiresAt }).from(serverBans)
    .where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, userId))).limit(1)
  if (ban) {
    if (!ban.expiresAt || ban.expiresAt.getTime() > now) return { kind: 'banned', reason: ban.reason, expiresAt: ban.expiresAt?.toISOString() ?? null }
    await endBan(tx, serverId, userId)
  }
  const [s] = await tx.select({ name: servers.name, lockedDownAt: servers.lockedDownAt, lockedDownUntil: servers.lockedDownUntil, raidAt: servers.raidAt, rules: servers.safetyRules })
    .from(servers).where(eq(servers.id, serverId)).limit(1)
  if (!s) return null
  if (s.lockedDownAt && (!s.lockedDownUntil || s.lockedDownUntil.getTime() > now)) return { kind: 'locked', name: s.name }
  const rules = raidRulesOf(s.rules)
  if (gateHolds(rules, s.raidAt, now)) {
    const [who] = await tx.select({ createdAt: user.createdAt, isBot: user.isBot }).from(user).where(eq(user.id, userId)).limit(1)
    const oldEnough = who ? who.createdAt.getTime() + rules.ageMinutes * 60_000 : 0
    if (who && !who.isBot && oldEnough > now) return { kind: 'too-new', name: s.name, until: new Date(oldEnough).toISOString() }
  }
  return null
}

/**
 * Whether a lockdown holds this member back (0.9.18, part seven): the server is locked down after a burst of joins,
 * and they joined during the alert (from the burst's window on). It refuses their new voice joins and holds their
 * messages, as the new-member wait does, until it lifts. A lockdown with no alert up (turned on by hand with nothing
 * spotted, or the alert put away as not a raid) holds nobody who is already a member.
 */
export async function joinedDuringLockdown(db: Db, serverId: string, userId: string) {
  const [s] = await db.select({ lockedDownAt: servers.lockedDownAt, lockedDownUntil: servers.lockedDownUntil, raidAt: servers.raidAt, rules: servers.safetyRules, name: servers.name })
    .from(servers).where(eq(servers.id, serverId)).limit(1)
  if (!s?.lockedDownAt || !s.raidAt || (s.lockedDownUntil && s.lockedDownUntil.getTime() <= Date.now())) return null
  const from = new Date(s.raidAt.getTime() - (raidRulesOf(s.rules).seconds + 5) * 1000)
  const [m] = await db.select({ joinedAt: serverMembers.joinedAt, isBot: user.isBot }).from(serverMembers).innerJoin(user, eq(user.id, serverMembers.userId))
    .where(and(eq(serverMembers.serverId, serverId), eq(serverMembers.userId, userId))).limit(1)
  if (!m || m.isBot || m.joinedAt < from) return null
  return { name: s.name }
}

/** The same question before an account exists: signing up through a server's invite. A new account is as new as accounts get. */
export async function signUpRefusal(db: Db, serverId: string | null): Promise<'locked' | 'too-new' | null> {
  if (!serverId) return null
  const [s] = await db.select({ lockedDownAt: servers.lockedDownAt, lockedDownUntil: servers.lockedDownUntil, raidAt: servers.raidAt, rules: servers.safetyRules })
    .from(servers).where(eq(servers.id, serverId)).limit(1)
  if (!s) return null
  const now = Date.now()
  if (s.lockedDownAt && (!s.lockedDownUntil || s.lockedDownUntil.getTime() > now)) return 'locked'
  return gateHolds(raidRulesOf(s.rules), s.raidAt, now) ? 'too-new' : null
}

/** What each refusal says to the person. */
/** Why someone can't join, as a phrase and its values (0.9.20: said in the joiner's language where it's sent) */
export function refusalWords(r: JoinRefusal): { phrase: string; values: Record<string, unknown> } {
  if (r.kind === 'banned') return { phrase: tk("You're banned from this server."), values: {} }
  if (r.kind === 'locked') return { phrase: tk('{{server}} isn’t taking new members right now. Try again later.', FILLED_IN_LATER), values: { server: r.name } }
  return { phrase: tk('{{server}} isn’t taking new accounts right now. Yours is too new: try again later.', FILLED_IN_LATER), values: { server: r.name } }
}
export function refusalMessage(r: JoinRefusal, t: Translate = inEnglish) {
  const { phrase, values } = refusalWords(r)
  return t(phrase, values)
}

/**
 * A ban that reached its length: gone, and the log says it ended by itself. What it kept goes with it, and so do its
 * matches (0.9.18, part four): who they held is returned, for the sweep to let go of.
 */
async function endBan(tx: Db | Tx, serverId: string, userId: string) {
  const released = await matchedBy(tx, serverId, userId)
  const [gone] = await tx.delete(serverBans).where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, userId), isNotNull(serverBans.expiresAt), lte(serverBans.expiresAt, new Date())))
    .returning({ userId: serverBans.userId })
  if (!gone) return []
  const [row] = await tx.select({ name: user.name, serverName: servers.name }).from(user).innerJoin(servers, eq(servers.id, serverId)).where(eq(user.id, userId)).limit(1)
  await audit(tx, { actorId: null, serverId, category: 'moderation', action: 'member.ban-ended', targetUserId: userId, details: { name: row?.name, server: row?.serverName } })
  return released
}

/** The alert a server's moderators see, while one is up. */
export function raidAlertOf(s: { raidAt: Date | null; raidCount: number; safetyRules: Parameters<typeof raidRulesOf>[0] }): RaidAlert | null {
  return s.raidAt ? { at: s.raidAt.toISOString(), count: s.raidCount, seconds: raidRulesOf(s.safetyRules).seconds } : null
}

// Moderators and above (lib/safety.ts isModerator): who sees the lockdown and the raid alert.
const MODERATES = Permissions.MANAGE_MESSAGES | Permissions.TIMEOUT_MEMBERS | Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS | Permissions.ADMINISTRATOR

/**
 * Who in the server moderates it (0.9.18, part five): its Principal, whoever holds a role with a moderator's permission,
 * and an instance Admin looking in to moderate. 'everyone' when @everyone holds one.
 */
async function moderatorIds(db: Db, serverId: string, ownerId: string): Promise<string[] | 'everyone'> {
  const [everyone] = await db.select({ id: roles.id }).from(roles)
    .where(and(eq(roles.serverId, serverId), eq(roles.position, 0), sql`(${roles.permissions} & ${MODERATES}) <> 0`)).limit(1)
  if (everyone) return 'everyone'
  const held = await db.selectDistinct({ userId: memberRoles.userId }).from(memberRoles).innerJoin(roles, eq(roles.id, memberRoles.roleId))
    .where(and(eq(memberRoles.serverId, serverId), sql`(${roles.permissions} & ${MODERATES}) <> 0`))
  const looking = await db.select({ userId: adminViews.userId }).from(adminViews)
    .where(and(eq(adminViews.serverId, serverId), eq(adminViews.mode, 'moderate'), sql`${adminViews.expiresAt} > now()`))
  return [...new Set([ownerId, ...held.map((r) => r.userId), ...looking.map((r) => r.userId)])]
}

/**
 * The server's tabs hear how it stands. Its moderators hear the lockdown and the alert, who locked it down included;
 * everyone else only that the new-member wait may have changed (0.9.18, part five: until then the whole server's
 * room heard all of it, and only the app kept it from members).
 */
export async function announceSafety(fastify: FastifyInstance, serverId: string) {
  const [s] = await fastify.db
    .select({ lockedDownAt: servers.lockedDownAt, lockedDownUntil: servers.lockedDownUntil, by: user.name, wait: servers.newMemberWaitMinutes, raidAt: servers.raidAt, raidCount: servers.raidCount, safetyRules: servers.safetyRules, ownerId: servers.ownerId })
    .from(servers).leftJoin(user, eq(user.id, servers.lockedDownBy)).where(eq(servers.id, serverId)).limit(1)
  if (!s) return
  const full = {
    serverId, lockedDownAt: s.lockedDownAt?.toISOString() ?? null, lockedDownBy: s.lockedDownAt ? s.by : null,
    lockedDownUntil: s.lockedDownAt ? s.lockedDownUntil?.toISOString() ?? null : null, newMemberWaitMinutes: s.wait, raidAlert: await raidAlertFor(fastify, serverId, raidAlertOf(s)),
  }
  const mods = await moderatorIds(fastify.db, serverId, s.ownerId)
  if (mods === 'everyone') fastify.io.to(serverRoom(serverId)).emit(SocketEvents.SERVER_SAFETY, full)
  else {
    const rooms = mods.map(userRoom)
    fastify.io.to(rooms).emit(SocketEvents.SERVER_SAFETY, full)
    fastify.io.to(serverRoom(serverId)).except(rooms).emit(SocketEvents.SERVER_SAFETY, { serverId, newMemberWaitMinutes: s.wait })
  }
  // Instance health (0.9.14): whoever holds Manage safety asks what's theirs to see (nothing about it is said here)
  fastify.io.to(SAFETY_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})
}

// Who is told of a raid: the Principal and anyone who could lock the server down.
const CAN_ANSWER = Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS | Permissions.MANAGE_SERVER | Permissions.ADMINISTRATOR

async function moderatorsOf(db: Db, serverId: string, ownerId: string) {
  const rows = await db.selectDistinct({ userId: memberRoles.userId }).from(memberRoles).innerJoin(roles, eq(roles.id, memberRoles.roleId))
    .innerJoin(user, eq(user.id, memberRoles.userId))
    .where(and(eq(memberRoles.serverId, serverId), eq(user.isBot, false), sql`(${roles.permissions} & ${CAN_ANSWER}) <> 0`))
  return [...new Set([ownerId, ...rows.map((r) => r.userId)])]
}

/**
 * Someone joined: count it, and when the server's number of joins is
 * reached within its window, that is a raid. The moderators are told (a
 * banner, and a notice for those away), and the server locks down by
 * itself when it asks for that. One alert a burst: while it's up, further
 * joins only raise its count, those counted at the same moment too (1.0.1).
 */
export async function noteJoin(fastify: FastifyInstance, serverId: string, userId: string) {
  const db = fastify.db
  const [who] = await db.select({ isBot: user.isBot }).from(user).where(eq(user.id, userId)).limit(1)
  if (!who || who.isBot) return
  const [s] = await db.select({ name: servers.name, ownerId: servers.ownerId, rules: servers.safetyRules, raidAt: servers.raidAt, raidCount: servers.raidCount, lockedDownAt: servers.lockedDownAt })
    .from(servers).where(eq(servers.id, serverId)).limit(1)
  if (!s) return
  const rules = raidRulesOf(s.rules)
  // Counted by people, not joins (0.10.0): until then one account leaving and joining again ten times was a raid of ten,
  // and could lock a server down. The window starts with its first join, as before.
  const key = `raid:joiners:${serverId}`
  const [, , [, joined]] = (await fastify.redis.multi().sadd(key, userId).expire(key, rules.seconds, 'NX').scard(key).exec()) as [unknown, unknown, [null, number]]
  await noteRejoin(fastify, serverId, userId)
  if (joined < rules.joins) return
  const now = new Date()
  // An alert already up for this burst: the count grows, nothing is announced twice.
  const before = new Date(now.getTime() - Math.max(rules.seconds, 600) * 1000)
  // (only ever up: joins counted at once write theirs in any order)
  const growCount = async () => {
    const [grew] = await db.update(servers).set({ raidCount: joined }).where(and(eq(servers.id, serverId), lt(servers.raidCount, joined))).returning({ id: servers.id })
    if (grew) await announceSafety(fastify, serverId)
  }
  if (s.raidAt && s.raidAt >= before) return growCount()
  // (on by itself where Safety settings kept on asks for raid protection too, 0.9.21)
  const locks = rules.autoLockdown || (await keptMinimums(db, serverId)).raid
  // The joins of one burst all come here at once, from every process (1.0.1): the first raises the alert, and the
  // others, which wait for its row, find it up. A lockdown that's on already stays as it is
  const raised = await db.transaction(async (tx) => {
    const [up] = await tx.update(servers).set({ raidAt: now, raidCount: joined })
      .where(and(eq(servers.id, serverId), or(isNull(servers.raidAt), lt(servers.raidAt, before)))).returning({ id: servers.id })
    if (!up) return null
    if (!locks) return { lock: false }
    const [locked] = await tx.update(servers)
      .set({ lockedDownAt: now, lockedDownBy: null, lockedDownUntil: rules.liftMinutes ? new Date(now.getTime() + rules.liftMinutes * 60_000) : null })
      .where(and(eq(servers.id, serverId), isNull(servers.lockedDownAt))).returning({ id: servers.id })
    return { lock: !!locked }
  })
  if (!raised) return growCount()
  const { lock } = raised
  await auditServer(db, { actorId: null, serverId, category: 'moderation', action: 'server.raid', details: { joins: joined, seconds: rules.seconds, lockedDown: lock } })
  if (lock) await auditServer(db, { actorId: null, serverId, category: 'moderation', action: 'server.lockdown', details: { auto: true, minutes: rules.liftMinutes || null } })
  await announceSafety(fastify, serverId)
  // In each moderator's language (0.9.20): two sentences side by side, each whole
  const said = (t: Translate) => {
    // (each sentence given only its own values: one counts the people, the other the minutes)
    const joins = rules.seconds === 60
      ? t('{{count}} people joined {{server}} in the last minute.', { count: joined, server: s.name, defaultValue_one: '{{count}} person joined {{server}} in the last minute.' })
      : t('{{count}} people joined {{server}} in {{seconds}} seconds.', { count: joined, server: s.name, seconds: rules.seconds, defaultValue_one: '{{count}} person joined {{server}} in {{seconds}} seconds.' })
    const then = lock
      ? (rules.liftMinutes
        ? t('It locked down by itself: invites and new joins are paused for {{count}} minutes.', { count: rules.liftMinutes, defaultValue_one: 'It locked down by itself: invites and new joins are paused for {{count}} minute.' })
        : t('It locked down by itself: invites and new joins are paused until a moderator lifts it.'))
      : t('That looks like a raid. Invites still work.')
    return `${joins} ${then}`
  }
  for (const id of await moderatorsOf(db, serverId, s.ownerId)) {
    await notify(fastify, id, said, 'raid', noticeSubject.server(serverId)).catch((err) => fastify.log.error({ err }, 'telling a moderator of a raid failed'))
  }
}

/**
 * Joining the same server again and again (0.10.0): each join tells every member, writes the join message where the
 * server has one and goes out on the server's webhooks, so one person's joins of one server are limited to
 * REJOINS_PER_HOUR. Counted here, after the join; asked before the next (rejoinRefused), so a join refused for another
 * reason, or by someone already in, isn't counted.
 */
export const REJOINS_PER_HOUR = 5
const rejoinKey = (serverId: string, userId: string) => `limit:rejoin:${serverId}:${userId}`
async function noteRejoin(fastify: FastifyInstance, serverId: string, userId: string) {
  const key = rejoinKey(serverId, userId)
  await fastify.redis.multi().incr(key).expire(key, 3600, 'NX').exec()
}
/**
 * Seconds until this person may join this server again, or 0 (with limits on, as every named limit): rounded up from the
 * key's milliseconds, never under them (0.10.0 F9a). With Redis away, 0 (1.0.1): the join goes on, as every limit lets
 * one through then, rather than every join answering 503.
 */
export async function rejoinRefused(fastify: FastifyInstance, serverId: string, userId: string): Promise<number> {
  if (!namedLimitsOn) return 0
  const key = rejoinKey(serverId, userId)
  const [[, n], [, ms]] = await unlessRedisFails(fastify.log, 'reading how often someone joined',
    async () => (await fastify.redis.multi().get(key).pttl(key).exec()) as [[null, string | null], [null, number]], [[null, null], [null, 0]])
  return Number(n ?? 0) >= REJOINS_PER_HOUR ? Math.max(1, Math.ceil(ms / 1000)) : 0
}

/** Who joined in the burst, newest last, and the invites they came in by. */
export async function raidJoiners(db: Db, serverId: string) {
  const [s] = await db.select({ raidAt: servers.raidAt, rules: servers.safetyRules }).from(servers).where(eq(servers.id, serverId)).limit(1)
  if (!s?.raidAt) return { joiners: [] as (RaidJoiner & { invite: string | null })[], invites: [] }
  const from = new Date(s.raidAt.getTime() - (raidRulesOf(s.rules).seconds + 5) * 1000)
  const rows = await db
    .select({ id: user.id, name: user.name, image: avatarOf(user), joinedAt: serverMembers.joinedAt, accountCreatedAt: user.createdAt, invite: serverMembers.joinedVia,
      otherServers: sql<number>`(select count(*)::int from server_members o where o.user_id = ${user.id} and o.server_id <> ${serverId})` })
    .from(serverMembers).innerJoin(user, eq(user.id, serverMembers.userId))
    .where(and(eq(serverMembers.serverId, serverId), gte(serverMembers.joinedAt, from), eq(user.isBot, false)))
    .orderBy(serverMembers.joinedAt).limit(500)
  const codes = [...new Set(rows.map((r) => r.invite).filter((c): c is string => !!c))]
  const used = codes.length
    ? await db.select({ id: invites.id, code: invites.code, useCount: invites.useCount, maxUses: invites.maxUses, createdAt: invites.createdAt, createdBy: user.name, vanity: invites.vanity, publicJoin: invites.publicJoin })
      .from(invites).innerJoin(user, eq(user.id, invites.createdById)).where(and(eq(invites.serverId, serverId), inArray(invites.code, codes)))
    : []
  return {
    joiners: rows.map((r) => ({ ...r, joinedAt: r.joinedAt.toISOString(), accountCreatedAt: r.accountCreatedAt.toISOString() })),
    invites: used.map((i) => ({ ...i, createdAt: i.createdAt.toISOString(), joined: rows.filter((r) => r.invite === i.code).length })),
  }
}

/**
 * Every half minute: lockdowns that started by themselves and have run
 * their time are lifted, bans past their length end, and an alert nobody
 * put away goes after a day.
 */
export async function sweepSafety(fastify: FastifyInstance) {
  const db = fastify.db
  const now = new Date()
  const lifted = await db.update(servers).set({ lockedDownAt: null, lockedDownBy: null, lockedDownUntil: null, raidAt: null, raidCount: 0 })
    .where(and(isNotNull(servers.lockedDownUntil), lte(servers.lockedDownUntil, now))).returning({ id: servers.id })
  for (const s of lifted) {
    await auditServer(db, { actorId: null, serverId: s.id, category: 'moderation', action: 'server.lockdown-lifted', details: { auto: true } })
    // The alert goes with the lockdown, and its voice mute stops catching newcomers (who it muted stay muted, one at a time)
    await clearRaidMute(fastify, s.id)
    await announceSafety(fastify, s.id)
  }
  const stale = await db.update(servers).set({ raidAt: null, raidCount: 0 })
    .where(and(isNotNull(servers.raidAt), lte(servers.raidAt, new Date(now.getTime() - 24 * 60 * 60 * 1000)))).returning({ id: servers.id })
  for (const s of stale) {
    await clearRaidMute(fastify, s.id)
    await announceSafety(fastify, s.id)
  }
  const ended = await db.select({ serverId: serverBans.serverId, userId: serverBans.userId }).from(serverBans).where(and(isNotNull(serverBans.expiresAt), lte(serverBans.expiresAt, now))).limit(200)
  for (const b of ended) await holdChanged(fastify, b.serverId, await endBan(db, b.serverId, b.userId))
  // A deleted account's kept ban (0.9.18, part four) that reached its length: gone, and the log says so
  for (const k of await endedKeptBans(db)) {
    const gone = await endKeptBan(db, k.id, k.serverId)
    if (!gone || !k.serverId) continue
    await audit(db, { actorId: null, serverId: k.serverId, category: 'moderation', action: 'member.ban-ended', details: { name: gone.name, deleted: true } })
    await holdChanged(fastify, k.serverId, gone.released)
  }
}
