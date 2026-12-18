import type { FastifyInstance } from 'fastify'
import { and, count, eq, gte, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm'
import {
  EARNED_CONDITION_KEYS, InstancePermissions, SocketEvents, hasInstanceAccess, hostingSettingsOf,
  type EarnedConditions, type EarnedProgress, type HostBelow, type HostFacts, type HostHow, type HostMadeView, type HostRequestClosed, type HostingSettings, type InstanceAccess, type MyHosting,
} from '@slandr/shared'
import { hostGrants, hostInviteCounts, hostRequests, invites, user, type getDb } from '../db/index.js'
import { getInstanceSettings } from './instance.js'
import { builtinRoleId, getInstanceAccess } from './instanceAccess.js'
import { audit, auditMany } from './audit.js'
import { avatarOf } from './avatar.js'
import { chunksOf } from './chunks.js'
import { composeEmail, sendLinkEmail } from './mailer.js'
import { config } from '../config.js'
import { isNoEmail } from './demo.js'
import { HOSTING_ROOM, userRoom } from '../socket/handlers/presence.js'
import { languageOf, localeFor, tFor } from './i18n.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]
type AnyDb = Db | Tx

/**
 * How the Host role spreads (0.9.20). The four ways (Instance admin → Hosting), each off until an Admin turns it on;
 * how each Host was made (host_grants); Ask to host's requests; the host invites Hosts make, counted by the calendar
 * month (UTC); Earned automatically's conditions, checked once a day and when someone tries to make a server.
 *
 * The ways reach Users only: an account holding the built-in User role (or none), not a bot, a demo account or a
 * deactivated one. Each makes them a Host, the built-in Host role, so the default server slots apply to every Host.
 */

export async function hostingOf(db: AnyDb): Promise<{ settings: HostingSettings; emailEnabled: boolean; name: string; defaultServerSlots: number }> {
  const row = await getInstanceSettings(db as Db)
  return { settings: hostingSettingsOf(row.hosting), emailEnabled: row.emailEnabled, name: row.name, defaultServerSlots: row.defaultServerSlots }
}

const DAY = 86_400_000
/** The calendar month a host invite counts in (UTC): its first moment, and the next month's. */
export function monthOf(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1))
  return { start, next }
}

/** Accounts the ways reach: the User role (or none), a person, active. */
export async function usersOnly(db: AnyDb) {
  const userRoleId = await builtinRoleId(db, 'user')
  return and(
    eq(user.role, 'member'),
    userRoleId ? or(isNull(user.instanceRoleId), eq(user.instanceRoleId, userRoleId)) : isNull(user.instanceRoleId),
    eq(user.isBot, false), eq(user.isWebhook, false), isNull(user.demoAt), isNull(user.deactivatedAt),
  )!
}

/** Whether this account is a User the ways reach. */
export async function isPlainUser(db: AnyDb, userId: string) {
  const [row] = await db.select({ id: user.id }).from(user).where(and(eq(user.id, userId), await usersOnly(db))).limit(1)
  return !!row
}

/** Whether this account holds the built-in Host role. */
export async function holdsHost(db: AnyDb, userId: string) {
  const hostId = await builtinRoleId(db, 'host')
  if (!hostId) return false
  const [row] = await db.select({ id: user.id }).from(user).where(and(eq(user.id, userId), eq(user.role, 'member'), eq(user.instanceRoleId, hostId))).limit(1)
  return !!row
}

export interface GrantInput {
  userId: string
  how: HostHow
  byId?: string | null
  byHostInvite?: boolean
  inviteCode?: string | null
}

/**
 * An open request to host closes by itself when they become a Host another way (or stop being a User): 'closed', with
 * why. True when one closed (the count beside Hosting changed: the caller says so with hostingChanged).
 */
export async function closeOpenRequests(db: AnyDb, userIds: string[], reason: HostRequestClosed) {
  let any = false
  const at = new Date()
  // A thousand people a statement (a large instance's Earned can reach thousands at once)
  for (const ids of chunksOf(userIds)) {
    const closed = await db.update(hostRequests).set({ status: 'closed', closedReason: reason, answeredAt: at })
      .where(and(inArray(hostRequests.userId, ids), eq(hostRequests.status, 'open'))).returning({ id: hostRequests.id })
    if (closed.length) any = true
  }
  return any
}

const grantRow = (g: GrantInput, at: Date) => ({
  how: g.how, byId: g.byId ?? null, byHostInvite: !!g.byHostInvite, inviteCode: g.inviteCode ?? null, at,
  seenAt: null, endedAt: null, endedById: null, endedTake: null, endedChain: false, endedFromRoleId: null, endedToRoleId: null,
})

/**
 * Write how someone became a Host (a new one replaces the old, taken away or not). Any other way than answering their
 * request closes an open one. True when a request closed.
 */
export async function recordGrant(db: AnyDb, g: GrantInput, at = new Date()) {
  const row = grantRow(g, at)
  await db.insert(hostGrants).values({ userId: g.userId, ...row }).onConflictDoUpdate({ target: hostGrants.userId, set: row })
  return g.how === 'request' ? false : closeOpenRequests(db, [g.userId], g.how)
}

/**
 * Make a User a Host: the built-in Host role (only while they still hold the User role, so two answers at once make
 * one change), how, and the audit entry. The audit's actor: whoever did it (null: the instance itself, as Earned is).
 * Returns their name, or null when they weren't a User any more. Becoming a Host this way closes an open request
 * (not the one being approved), so the caller tells the count (hostingChanged).
 */
export async function makeHost(db: AnyDb, g: GrantInput & { actorId: string | null; action?: string; details?: Record<string, unknown> }) {
  const hostId = await builtinRoleId(db, 'host')
  if (!hostId) return null
  const [moved] = await db.update(user).set({ instanceRoleId: hostId, updatedAt: new Date() })
    .where(and(eq(user.id, g.userId), await usersOnly(db))).returning({ id: user.id, name: user.name })
  if (!moved) return null
  await recordGrant(db, g)
  const [by] = g.byId ? await db.select({ name: user.name }).from(user).where(eq(user.id, g.byId)).limit(1) : []
  await audit(db, {
    actorId: g.actorId, category: 'hosting', action: g.action ?? 'hosting.grant', targetUserId: g.userId,
    details: { name: moved.name, how: g.how, ...(by && { by: by.name }), ...(g.byHostInvite && { byHost: true }), ...(g.inviteCode && { code: g.inviteCode }), ...g.details },
  })
  return moved.name
}

// ------------------------------------------------------------------
// Earned automatically
// ------------------------------------------------------------------

/** The conditions that count: the ticked ones, email only while the instance sends email. */
export function tickedConditions(c: EarnedConditions, emailEnabled: boolean) {
  return EARNED_CONDITION_KEYS.filter((k) => c[k].on && (k !== 'email' || emailEnabled))
}

const TROUBLE_ACTIONS = ['member.ban', 'member.timeout']

/** The ticked conditions as one SQL condition on "user" (Earned automatically's, or who may ask). */
export function conditionsWhere(c: EarnedConditions, emailEnabled: boolean): SQL {
  const ticked = tickedConditions(c, emailEnabled)
  const parts = [sql`true`]
  const ago = (d: number) => sql`now() - make_interval(days => ${d})`
  if (ticked.includes('age')) parts.push(sql`${user.createdAt} <= ${ago(c.age.days)}`)
  if (ticked.includes('email')) parts.push(sql`${user.emailVerified}`)
  if (ticked.includes('twoStep')) parts.push(sql`${user.twoFactorEnabled}`)
  if (ticked.includes('clean')) {
    const since = ago(c.clean.days)
    parts.push(sql`not exists (select 1 from server_bans b where b.user_id = ${user.id} and b.created_at > ${since})`)
    parts.push(sql`not exists (select 1 from instance_bans ib where ib.user_id = ${user.id})`)
    parts.push(sql`not exists (select 1 from audit_log l where l.target_user_id = ${user.id} and l.action in (${sql.join(TROUBLE_ACTIONS.map((a) => sql`${a}`), sql`, `)}) and l.created_at > ${since})`)
    parts.push(sql`not exists (select 1 from server_members tm where tm.user_id = ${user.id} and tm.timed_out_until > ${since})`)
    parts.push(sql`not exists (select 1 from held_messages h where h.author_id = ${user.id} and h.status in ('refused', 'deleted') and h.handled_at > ${since})`)
  }
  if (ticked.includes('member')) parts.push(sql`exists (select 1 from server_members m where m.user_id = ${user.id} and m.joined_at <= ${ago(c.member.days)})`)
  return sql.join(parts, sql` and `)
}

/** The Users who meet every ticked condition now (all of them, or only these), oldest accounts first. */
export async function earnedCandidates(db: AnyDb, c: EarnedConditions, emailEnabled: boolean, only?: string[]) {
  if (only && only.length === 0) return []
  return db.select({ id: user.id, name: user.name }).from(user)
    .where(and(await usersOnly(db), only ? inArray(user.id, only) : undefined, conditionsWhere(c, emailEnabled)))
    .orderBy(user.createdAt)
}

/** Where one person stands on each condition (every one, ticked or not: the queue shows them all). */
export async function progressOf(db: AnyDb, userId: string, c: EarnedConditions): Promise<{ conditions: Record<string, EarnedProgress>; servers: number } | null> {
  const [me] = await db.select({ createdAt: user.createdAt, emailVerified: user.emailVerified, twoStep: user.twoFactorEnabled }).from(user).where(eq(user.id, userId)).limit(1)
  if (!me) return null
  const now = Date.now()
  const dayCount = (from: Date) => Math.floor((now - from.getTime()) / DAY)
  const plus = (from: Date, d: number) => new Date(from.getTime() + d * DAY).toISOString()
  // An instance ban doesn't wear off (as conditionsWhere): while there is one, clean never holds
  const rows = await db.execute<{ joined: string | null; servers: number; trouble: string | null; banned: boolean }>(sql`
    select
      (select min(joined_at) from server_members where user_id = ${userId}) as joined,
      (select count(*)::int from server_members where user_id = ${userId}) as servers,
      exists (select 1 from instance_bans where user_id = ${userId}) as banned,
      greatest(
        (select max(created_at) from server_bans where user_id = ${userId}),
        (select max(created_at) from instance_bans where user_id = ${userId}),
        (select max(created_at) from audit_log where target_user_id = ${userId} and action in (${sql.join(TROUBLE_ACTIONS.map((a) => sql`${a}`), sql`, `)})),
        (select max(least(timed_out_until, now())) from server_members where user_id = ${userId} and timed_out_until is not null),
        (select max(handled_at) from held_messages where author_id = ${userId} and status in ('refused', 'deleted'))
      ) as trouble`)
  const f = rows.rows[0]
  const joined = f?.joined ? new Date(f.joined) : null
  const trouble = f?.trouble ? new Date(f.trouble) : null
  const age = dayCount(me.createdAt)
  const cleanFor = trouble ? dayCount(trouble) : null
  const longest = joined ? dayCount(joined) : null
  return {
    servers: f?.servers ?? 0,
    conditions: {
      age: { key: 'age', ok: age >= c.age.days, days: c.age.days, have: age, on: age >= c.age.days ? null : plus(me.createdAt, c.age.days) },
      email: { key: 'email', ok: !!me.emailVerified, days: null, have: null, on: null },
      twoStep: { key: 'twoStep', ok: !!me.twoStep, days: null, have: null, on: null },
      clean: f?.banned
        ? { key: 'clean', ok: false, days: c.clean.days, have: cleanFor, on: null }
        : { key: 'clean', ok: cleanFor === null || cleanFor >= c.clean.days, days: c.clean.days, have: cleanFor, on: trouble && cleanFor! < c.clean.days ? plus(trouble, c.clean.days) : null },
      member: { key: 'member', ok: longest !== null && longest >= c.member.days, days: c.member.days, have: longest, on: joined && longest! < c.member.days ? plus(joined, c.member.days) : null },
    },
  }
}

/** What Earned would check of someone, for the queue: all five as the instance sets them (email only with email on). */
export async function factsOf(db: AnyDb, userId: string, settings: HostingSettings, emailEnabled: boolean): Promise<HostFacts> {
  const p = await progressOf(db, userId, settings.earned.conditions)
  if (!p) return { conditions: [], servers: 0 }
  return { servers: p.servers, conditions: EARNED_CONDITION_KEYS.filter((k) => k !== 'email' || emailEnabled).map((k) => p.conditions[k]) }
}

/** Some conditions with one person's progress: the ticked ones, how many are left, the soonest day all hold by waiting. */
export async function conditionsFor(db: AnyDb, userId: string, c: EarnedConditions, emailEnabled: boolean) {
  const p = await progressOf(db, userId, c)
  if (!p) return null
  const conditions = tickedConditions(c, emailEnabled).map((k) => p.conditions[k])
  const waiting = conditions.filter((x) => !x.ok && x.on).map((x) => x.on!).sort()
  return { conditions, left: conditions.filter((x) => !x.ok).length, soonest: waiting.length ? waiting[waiting.length - 1] : null }
}

/** Earned's conditions with one person's progress. */
export const earnedFor = (db: AnyDb, userId: string, settings: HostingSettings, emailEnabled: boolean) => conditionsFor(db, userId, settings.earned.conditions, emailEnabled)

/** Who can ask is "only people who meet conditions": theirs with this person's progress; null when anyone can ask. */
export const askConditionsFor = (db: AnyDb, userId: string, settings: HostingSettings, emailEnabled: boolean) =>
  settings.ask.who === 'conditions' ? conditionsFor(db, userId, settings.ask.conditions, emailEnabled) : Promise.resolve(null)

/** Run `fn` over the items a few at a time (emails to a crowd: never all at once). */
export async function inTurns<T>(items: T[], at: number, fn: (item: T) => Promise<unknown>) {
  let next = 0
  const lane = async () => { while (next < items.length) { const item = items[next++]; await fn(item).catch(() => {}) } }
  await Promise.all(Array.from({ length: Math.min(at, items.length) }, lane))
}

/**
 * Make many Users Hosts at once (Earned turned on or its daily check; New accounts start as Hosts with the Users already
 * here): one UPDATE … RETURNING for the role change, their grants written and their open requests closed in bulk, and
 * an audit entry each, all in one transaction (the bulk writes a thousand rows a statement, lib/chunks.ts). Who: the Users meeting these conditions (all, or only
 * these ids). Returns who became Hosts.
 */
export async function makeHostsMany(fastify: FastifyInstance, who: { conditions: EarnedConditions; emailEnabled: boolean; only?: string[] }, g: { how: HostHow; byId?: string | null; actorId: string | null; details?: Record<string, unknown> }) {
  if (who.only && who.only.length === 0) return []
  const hostId = await builtinRoleId(fastify.db, 'host')
  if (!hostId) return []
  const { made, closed } = await fastify.db.transaction(async (tx) => {
    const made = await tx.update(user).set({ instanceRoleId: hostId, updatedAt: new Date() })
      .where(and(await usersOnly(tx), who.only ? inArray(user.id, who.only) : undefined, conditionsWhere(who.conditions, who.emailEnabled)))
      .returning({ id: user.id, name: user.name })
    if (!made.length) return { made, closed: false }
    const at = new Date()
    const row = grantRow({ userId: '', how: g.how, byId: g.byId }, at)
    // In chunks, all in this transaction: a statement takes at most 65,535 bind parameters (about 5,000 grants)
    for (const some of chunksOf(made)) {
      await tx.insert(hostGrants).values(some.map((m) => ({ userId: m.id, ...row }))).onConflictDoUpdate({
        target: hostGrants.userId,
        set: { how: sql`excluded.how`, byId: sql`excluded.by_id`, byHostInvite: false, inviteCode: null, at, seenAt: null, endedAt: null, endedById: null, endedTake: null, endedChain: false, endedFromRoleId: null, endedToRoleId: null },
      })
    }
    const closed = await closeOpenRequests(tx, made.map((m) => m.id), g.how)
    const [by] = g.byId ? await tx.select({ name: user.name }).from(user).where(eq(user.id, g.byId)).limit(1) : []
    await auditMany(tx, g.actorId, made.map((m) => ({
      category: 'hosting' as const, action: 'hosting.grant', targetUserId: m.id,
      details: { name: m.name, how: g.how, ...(by && { by: by.name }), ...g.details },
    })))
    return { made, closed }
  })
  if (closed) hostingChanged(fastify)
  for (const person of made) tellMine(fastify, person.id)
  return made
}

/**
 * Earned automatically, now: the Users who meet every ticked condition become Hosts (all of them, or only these), each
 * audited as the instance's own doing, told on their Dashboard and by email. Returns who became one.
 */
export async function runEarned(fastify: FastifyInstance, { only, force = false }: { only?: string[]; force?: boolean } = {}) {
  const { settings, emailEnabled } = await hostingOf(fastify.db)
  if (!settings.earned.on && !force) return []
  const made = await makeHostsMany(fastify, { conditions: settings.earned.conditions, emailEnabled, only }, { how: 'earned', actorId: null })
  // Told by email a few at a time, after the answer (a crowd made Hosts at once mustn't send a crowd of mails at once)
  if (made.length) void inTurns(made, 4, (person) => emailHostNews(fastify, person.id, 'earned', null))
  return made
}

/** Earned's daily check: once a day across the instance (one process at a time), from the hourly sweep. */
const EARNED_DAY_MARK = 'hosting:earned:day'
export async function sweepEarned(fastify: FastifyInstance) {
  const { settings } = await hostingOf(fastify.db)
  if (!settings.earned.on) return
  if ((await fastify.redis.set(EARNED_DAY_MARK, new Date().toISOString(), 'EX', 23 * 3600, 'NX')) !== 'OK') return
  try {
    const made = await runEarned(fastify)
    if (made.length) fastify.log.info({ n: made.length }, 'Earned automatically made Hosts')
  } catch (err) {
    await fastify.redis.del(EARNED_DAY_MARK).catch(() => {})
    throw err
  }
}

/** When someone tries to make a server (or opens the + to): Earned is checked for them alone. True if they became a Host. */
export async function checkEarnedFor(fastify: FastifyInstance, userId: string) {
  if (!(await isPlainUser(fastify.db, userId))) return false
  return (await runEarned(fastify, { only: [userId] })).length > 0
}

// ------------------------------------------------------------------
// Hosts invite Hosts
// ------------------------------------------------------------------

/** How someone became a Host, while they hold it. */
export async function grantOf(db: AnyDb, userId: string) {
  const [g] = await db.select().from(hostGrants).where(and(eq(hostGrants.userId, userId), isNull(hostGrants.endedAt))).limit(1)
  return g ?? null
}

/** How someone became a Host, held now or taken away since (the chain climbs through either). */
export async function grantRecordOf(db: AnyDb, userId: string) {
  const [g] = await db.select().from(hostGrants).where(eq(hostGrants.userId, userId)).limit(1)
  return g ?? null
}

/**
 * Host invites someone has used this month: counted when made, given back when one expired, was revoked or went with
 * its server unused (a revoked one's row is gone; one whose invite is gone counts only if it was used, used_at).
 */
export async function hostInvitesUsed(db: AnyDb, userId: string, now = new Date()) {
  const { start } = monthOf(now)
  const [row] = await db.select({ n: count() }).from(hostInviteCounts)
    .leftJoin(invites, eq(invites.id, hostInviteCounts.inviteId))
    .where(and(eq(hostInviteCounts.userId, userId), gte(hostInviteCounts.countedAt, start), or(
      isNotNull(hostInviteCounts.usedAt),
      sql`${invites.id} is not null and not (${invites.useCount} = 0 and ${invites.expiresAt} is not null and ${invites.expiresAt} <= now())`,
    )))
  return row?.n ?? 0
}

/** Whether someone may make a host invite now, and the month's count (MyHosting's invites). */
export async function hostInviteAllowance(db: AnyDb, userId: string, access?: InstanceAccess | null): Promise<MyHosting['invites']> {
  const { settings } = await hostingOf(db)
  const who = access === undefined ? await getInstanceAccess(db, userId) : access
  const perMonth = settings.invite.perMonth
  const resetsAt = monthOf().next.toISOString()
  if (hasInstanceAccess(who, InstancePermissions.HOST_INVITES)) return { allowed: true, unlimited: true, used: 0, perMonth, resetsAt, why: null }
  if (!settings.invite.on || !hasInstanceAccess(who, InstancePermissions.OWN_SERVERS) || who?.isCreator) return { allowed: false, unlimited: false, used: 0, perMonth, resetsAt, why: 'off' }
  if (settings.invite.oneGeneration) {
    const g = await grantOf(db, userId)
    if (g?.how === 'invite' && g.byHostInvite) return { allowed: false, unlimited: false, used: 0, perMonth, resetsAt, why: 'generation' }
  }
  const used = await hostInvitesUsed(db, userId)
  return { allowed: used < perMonth, unlimited: false, used, perMonth, resetsAt, why: used < perMonth ? null : 'none-left' }
}

/**
 * Whether an invite makes whoever opens it a Host now: one with grantsHost, its maker still holding Make host invites,
 * or a Host's own (counted in their month) while Hosts invite Hosts is on and they're still a Host and allowed (a Host
 * whose Host was taken away: their unused host invites stop). For someone who already has an account (`existing`),
 * only an invite made since 0.9.20 (reachesUsers): one made before still makes only a new account a Host. null when
 * it doesn't.
 */
export async function inviteMakesHost(db: AnyDb, invite: { id: string; grantsHost: boolean; createdById: string; reachesUsers: boolean }, existing: boolean) {
  if (!invite.grantsHost || (existing && !invite.reachesUsers)) return null
  const maker = await getInstanceAccess(db, invite.createdById)
  if (hasInstanceAccess(maker, InstancePermissions.HOST_INVITES)) return { byHostInvite: false }
  const [counted] = await db.select({ id: hostInviteCounts.id }).from(hostInviteCounts).where(eq(hostInviteCounts.inviteId, invite.id)).limit(1)
  if (!counted) return null
  const { settings } = await hostingOf(db)
  if (!settings.invite.on || !hasInstanceAccess(maker, InstancePermissions.OWN_SERVERS)) return null
  if (settings.invite.oneGeneration) {
    const g = await grantOf(db, invite.createdById)
    if (g?.how === 'invite' && g.byHostInvite) return null
  }
  return { byHostInvite: true }
}

/** What a sign-up gets: Host by a host invite (whose), Host because New accounts start as Hosts, or nothing (a User). */
export async function hostAtSignUp(db: AnyDb, invite: { id: string; code: string; grantsHost: boolean; createdById: string; reachesUsers: boolean } | null): Promise<GrantInput | null> {
  if (invite) {
    const by = await inviteMakesHost(db, invite, false)
    if (by) return { userId: '', how: 'invite', byId: invite.createdById, byHostInvite: by.byHostInvite, inviteCode: invite.code }
  }
  const { settings } = await hostingOf(db)
  return settings.everyone.on ? { userId: '', how: 'new-account' } : null
}

// What the sign-up's before-hook decided, by address, for its after-hook to write down once the account has an id
const pending = new Map<string, { grant: GrantInput; at: number }>()
export function rememberSignUpHost(email: string, grant: GrantInput) {
  const now = Date.now()
  for (const [k, v] of pending) if (now - v.at > 600_000) pending.delete(k)
  pending.set(email.toLowerCase(), { grant, at: now })
}
/** The before-hook made them a User: nothing left from an earlier try at this address may say otherwise. */
export function forgetSignUpHost(email: string) {
  pending.delete(email.toLowerCase())
}
/**
 * The account was made: how it became a Host, in host_grants and the audit log (its own doing, at sign-up). Only if
 * the account really holds Host (a remembered decision that didn't reach the account writes nothing).
 */
export async function recordSignUpHost(db: Db, account: { id: string; email: string; name: string }) {
  const kept = pending.get(account.email.toLowerCase())
  if (!kept) return
  pending.delete(account.email.toLowerCase())
  if (!(await holdsHost(db, account.id))) return
  const g = { ...kept.grant, userId: account.id }
  await recordGrant(db, g)
  const [by] = g.byId ? await db.select({ name: user.name }).from(user).where(eq(user.id, g.byId)).limit(1) : []
  await audit(db, {
    actorId: account.id, category: 'hosting', action: 'hosting.grant', targetUserId: account.id,
    details: { name: account.name, how: g.how, atSignUp: true, ...(by && { by: by.name }), ...(g.byHostInvite && { byHost: true }), ...(g.inviteCode && { code: g.inviteCode }) },
  })
}

// ------------------------------------------------------------------
// Telling people
// ------------------------------------------------------------------

/** Open requests to host: the count beside Hosting. */
export async function openHostRequests(db: AnyDb) {
  const [row] = await db.select({ n: count() }).from(hostRequests).where(eq(hostRequests.status, 'open'))
  return row?.n ?? 0
}

/** Whoever answers or sees requests hears the count changed (the nav, and the page if it's open). */
export function hostingChanged(fastify: FastifyInstance) {
  openHostRequests(fastify.db)
    .then((open) => fastify.io.to(HOSTING_ROOM).emit(SocketEvents.HOSTING_CHANGED, { open }))
    .catch((err) => fastify.log.error({ err }, 'announcing host requests failed'))
}

/** Their own side changed: their open tabs ask again (and refetch what they may do: Host changes that). */
export function tellMine(fastify: FastifyInstance, userId: string) {
  fastify.io.to(userRoom(userId)).emit(SocketEvents.HOSTING_MINE, {})
  fastify.io.to(userRoom(userId)).emit(SocketEvents.INSTANCE_ACCESS_CHANGED, {})
}

/** An email when the instance sends email: a request answered, or Host earned. Never fails the caller. */
export async function emailHostNews(fastify: FastifyInstance, userId: string, kind: 'approved' | 'declined' | 'earned', reply: string | null, againAt?: Date | null) {
  try {
    const { emailEnabled, name: instanceName } = await hostingOf(fastify.db)
    if (!emailEnabled) return
    const [to] = await fastify.db.select({ email: user.email, name: user.name, language: user.language }).from(user).where(eq(user.id, userId)).limit(1)
    if (!to || isNoEmail(to.email)) return
    // In their language (0.9.20), the date as it writes one
    const language = languageOf(to)
    const t = tFor(language)
    const v = { name: to.name.trim().split(/\s+/)[0], instance: instanceName }
    const said = reply ? [t('They wrote: “{{reply}}”', { reply })] : []
    const content = kind === 'declined'
      ? { subject: t('Your request to host servers on {{instance}}', v), heading: t('Not this time'), paragraphs: [t('Hi {{name}}, {{instance}}’s Admins said no to your request to host servers.', v), ...said, ...(againAt ? [t('You can ask again from {{date}}.', { date: localeFor(language) === 'en' ? againAt.toUTCString().slice(5, 16) : new Intl.DateTimeFormat(localeFor(language), { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(againAt) })] : [])] }
      : kind === 'approved'
        ? { subject: t('You can host servers on {{instance}}', v), heading: t('You can host servers now'), paragraphs: [t('Hi {{name}}, {{instance}}’s Admins said yes to your request: you can make servers of your own.', v), ...said] }
        : { subject: t('You’re a Host on {{instance}}', v), heading: t('You’re a Host now'), paragraphs: [t('Hi {{name}}, you met {{instance}}’s conditions for hosting servers, so you can make servers of your own now.', v)] }
    await sendLinkEmail(fastify.db, {
      to: to.email, subject: content.subject,
      ...composeEmail({ instanceName, language, heading: content.heading, paragraphs: content.paragraphs, action: { label: t('Open {{instance}}', v), url: `${config.CLIENT_URL}/home` } }),
    }, 'a hosting answer')
  } catch (err) {
    fastify.log.warn({ err }, 'emailing a hosting answer failed')
  }
}

/**
 * "Made a Host by…" for Users (0.9.20): how each account with a record became a Host, by whom and when, how many Hosts
 * their invites made who still hold it, and (taken away) when and by whom. One account, or everyone.
 */
export async function hostLines(db: AnyDb, only?: string): Promise<Map<string, HostMadeView>> {
  const by = sql<string | null>`(select name from "user" b where b.id = ${hostGrants.byId})`
  const endedBy = sql<string | null>`(select name from "user" e where e.id = ${hostGrants.endedById})`
  const rows = await db.select({ g: hostGrants, by, endedBy }).from(hostGrants).where(only ? eq(hostGrants.userId, only) : undefined)
  const hostId = await builtinRoleId(db, 'host')
  const made = await db.select({ byId: hostGrants.byId, n: count() }).from(hostGrants).innerJoin(user, eq(user.id, hostGrants.userId))
    .where(and(eq(hostGrants.how, 'invite'), isNull(hostGrants.endedAt), hostId ? eq(user.instanceRoleId, hostId) : undefined, only ? eq(hostGrants.byId, only) : undefined))
    .groupBy(hostGrants.byId)
  const madeBy = new Map(made.map((m) => [m.byId, m.n]))
  return new Map(rows.map(({ g, by: byName, endedBy: endedName }) => [g.userId, {
    how: g.how, by: g.byId && byName ? { id: g.byId, name: byName } : null, byHost: g.byHostInvite, at: g.at?.toISOString() ?? null,
    made: madeBy.get(g.userId) ?? 0,
    ended: g.endedAt ? { at: g.endedAt.toISOString(), by: endedName } : null,
  }]))
}

/** How far down the chain and a take reach (and how far up the chain climbs); past it, they say so. */
export const CHAIN_DEPTH = 20

/**
 * The Hosts someone's invites made who still hold the built-in Host role, level by level; with `all`, theirs too, all
 * the way down (to CHAIN_DEPTH). The one list for the chain on Users, the take-away dialog and the take itself (one
 * generation only: their own Hosts; off: everyone below). `cut`: there are more below than the list goes.
 */
export async function hostsBelow(db: AnyDb, userId: string, all: boolean): Promise<{ people: HostBelow[]; cut: boolean }> {
  const hostId = await builtinRoleId(db, 'host')
  if (!hostId) return { people: [], cut: false }
  const people: HostBelow[] = []
  const seen = new Set([userId])
  const names = new Map<string, string>()
  let level = [userId]
  const below = (ids: string[]) => db.select({ id: user.id, name: user.name, image: avatarOf(user), at: hostGrants.at, byId: hostGrants.byId })
    .from(hostGrants).innerJoin(user, eq(user.id, hostGrants.userId))
    .where(and(inArray(hostGrants.byId, ids), eq(hostGrants.how, 'invite'), isNull(hostGrants.endedAt), eq(user.instanceRoleId, hostId)))
  const depthLimit = all ? CHAIN_DEPTH : 1
  for (let depth = 1; level.length && depth <= depthLimit; depth++) {
    if (depth === 1) {
      const [me] = await db.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1)
      if (me) names.set(userId, me.name)
    }
    const fresh = (await below(level)).filter((r) => !seen.has(r.id))
    for (const r of fresh) {
      seen.add(r.id)
      names.set(r.id, r.name)
      people.push({ id: r.id, name: r.name, image: r.image, at: r.at?.toISOString() ?? null, depth, by: names.get(r.byId!) ?? '' })
    }
    level = fresh.map((r) => r.id)
  }
  // Stopped at the limit with people still to look under: are there more?
  const cut = all && level.length > 0 && (await below(level)).some((r) => !seen.has(r.id))
  return { people, cut }
}
