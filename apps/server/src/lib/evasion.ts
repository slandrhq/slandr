import type { FastifyInstance } from 'fastify'
import { createHmac, hkdfSync } from 'node:crypto'
import { isIP } from 'node:net'
import { alias } from 'drizzle-orm/pg-core'
import { and, eq, gt, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm'
import { DeviceMarkSchema, Permissions, SocketEvents, type BanMatchBan, type BanChange, type BanMatchView, type FlaggedAccountView, type KeptBanView } from '@slandr/shared'
import { rootSecrets } from './secrets.js'
import { account, banMatches, banSignals, instanceBans, keptBans, serverBans, serverMembers, session, user, type BanSignalKind, type getDb } from '../db/index.js'
import { freshReview, reviewJoin, reviewView } from './banReview.js'
import { userRoom } from '../socket/handlers/presence.js'
import { can, type ServerAccess } from './access.js'
import { avatarOf } from './avatar.js'

/** A ban's review, as a deleted account's kept ban carries it on (0.9.21). */
const reviewOf = (b: { reviewDueAt: Date | null; keptAt: Date | null; keptReason: string | null; keptById: string | null; signalsDroppedAt: Date | null }) =>
  ({ reviewDueAt: b.reviewDueAt, keptAt: b.keptAt, keptReason: b.keptReason, keptById: b.keptById, signalsDroppedAt: b.signalsDroppedAt })

// Ban evasion (0.9.18, part four; decided 2026-10-18 and 2026-10-20). A ban keeps what the instance
// already holds about the banned account, never shown to anyone: its email in a normalized form, its sign-in accounts
// (Discord, Google, GitHub, OpenID Connect), its devices' marks and its sessions' network addresses. Each is kept as an
// HMAC with a key from the instance's secret, so the raw values aren't kept a second time and nothing here can be
// read back. An account matching someone banned from a server, joining it, is held as the new-member wait holds
// (it can't post, and listens only in voice) until a moderator answers Ban or Let in: an email, a sign-in account or
// a device holds; an address alone (a household, a phone carrier, a VPN share one) only flags. An email is kept only
// once it was confirmed, so nobody can be framed or locked out by an unconfirmed address. The signals go with the ban
// (the foreign key on server_bans), and an address 90 days after its session was made. An account deleted while banned
// leaves its bans as kept bans (kept_bans: its name, the ban's facts, its email, sign-in accounts and devices, no
// addresses) until each ends (decided 2026-10-21). Across the instance: an account an Admin deactivates for abuse
// keeps its email, sign-in accounts and devices; signing up again with that email or sign-in account is refused, and
// its device flags another account to the Admins. Someone with a new device, network and email gets through: this
// raises the cost, it isn't a wall.

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** How long a network address is kept with a ban, from when the banned account's session was made (where it comes from). */
export const ADDRESS_DAYS = 90

// The current secret's key, then each earlier one's still listed (BETTER_AUTH_PREVIOUS_SECRETS, 0.10.0 S97)
const KEYS = rootSecrets().map((secret) => Buffer.from(hkdfSync('sha256', secret, 'slandr', 'ban-signals', 32)))
const hmac = (key: Buffer, kind: BanSignalKind, raw: string) => createHmac('sha256', key).update(`${kind}:${raw}`).digest('base64url')

/**
 * The HMAC a signal is kept as (under the current secret). Changing BETTER_AUTH_SECRET by hand makes every kept one
 * match nothing; rotated (deploy/slandr rotate-secret), kept ones still match while the earlier secret is listed.
 */
export const signal = (kind: BanSignalKind, raw: string) => hmac(KEYS[0], kind, raw)
/** …and every form it is compared as: under the current secret and each earlier one still listed. */
export const signalForms = (kind: BanSignalKind, raw: string) => [...new Set(KEYS.map((k) => hmac(k, kind, raw)))]

/**
 * An email address as one mailbox: lowercase, a `+tag` dropped, and Gmail's dots (googlemail.com is gmail.com).
 * Null when it isn't an address at all.
 */
export function normalizeEmail(raw: string | null | undefined): string | null {
  const email = (raw ?? '').trim().toLowerCase()
  const at = email.lastIndexOf('@')
  if (at <= 0 || at === email.length - 1) return null
  let local = email.slice(0, at)
  let domain = email.slice(at + 1).replace(/\.+$/, '')
  if (!domain) return null
  const plus = local.indexOf('+')
  if (plus > 0) local = local.slice(0, plus)
  if (domain === 'googlemail.com') domain = 'gmail.com'
  if (domain === 'gmail.com') local = local.replace(/\./g, '')
  return local ? `${local}@${domain}` : null
}

/**
 * A network address as a place: an IPv4 address as it is, an IPv6 one by its /64 (a home or a phone gets a whole /64
 * and moves around in it). Null for none, and for the machine itself or a link-local address: a proxy that doesn't
 * pass the real address on would make every session look alike.
 */
export function normalizeAddress(raw: string | null | undefined): string | null {
  let ip = (raw ?? '').split(',')[0].trim().toLowerCase().replace(/%.*$/, '')
  if (ip.startsWith('[') && ip.includes(']')) ip = ip.slice(1, ip.indexOf(']'))
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip)
  if (mapped) ip = mapped[1]
  const v = isIP(ip)
  if (v === 4) {
    if (ip.startsWith('127.') || ip === '0.0.0.0' || ip.startsWith('169.254.')) return null
    return ip
  }
  if (v !== 6) return null
  const [head, tail = ''] = ip.split('::')
  const a = head ? head.split(':') : []
  const b = ip.includes('::') ? (tail ? tail.split(':') : []) : []
  // An IPv4 tail (::1.2.3.4) counts as two groups; the /64 never reaches it
  const groups = [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b].map((g) => g.replace(/^0+(?=.)/, ''))
  const all = groups.join(':')
  if (all === '0:0:0:0:0:0:0:1' || all === '0:0:0:0:0:0:0:0' || /^fe[89ab]/.test(groups[0])) return null
  return `${groups.slice(0, 4).join(':')}::/64`
}

export interface Signal { kind: BanSignalKind; value: string; seenAt: Date }

/** How long after joining a device mark heard of late still matches a server (a sign-up through an invite joins first). */
const LATE_MARK_DAYS = 7
const DAY = 86_400_000

/**
 * What the instance holds about an account, as signals: its email, its sign-in accounts, its devices' marks (on its
 * sessions) and, with `addresses`, the network addresses its sessions were made from in the last 90 days (a session's
 * address is the one it was made from, so it is dated by when it was made). With `banned` (what a ban keeps) the email
 * only once it was confirmed (by its link, or by the provider it came from): an address nobody proved theirs can't
 * frame its real owner or lock them out. None for a bot.
 */
export async function signalsOf(db: Db | Tx, userId: string, { addresses = true, banned = false, forms = false } = {}): Promise<Signal[]> {
  const [who] = await db.select({ email: user.email, verified: user.emailVerified, bot: user.isBot, webhook: user.isWebhook }).from(user).where(eq(user.id, userId)).limit(1)
  if (!who || who.bot || who.webhook) return []
  const now = new Date()
  const found = new Map<string, Signal>()
  const add = (kind: BanSignalKind, value: string, seenAt: Date) => {
    const was = found.get(value)
    if (!was || was.seenAt < seenAt) found.set(value, { kind, value, seenAt })
  }
  // With `forms` (to match, not to keep): each signal under the earlier secrets still listed too (0.10.0, S97)
  const addRaw = (kind: BanSignalKind, raw: string, seenAt: Date) => {
    for (const value of forms ? signalForms(kind, raw) : [signal(kind, raw)]) add(kind, value, seenAt)
  }
  const email = normalizeEmail(who.email)
  if (email && (!banned || who.verified)) addRaw('email', email, now)
  const linked = await db.select({ providerId: account.providerId, accountId: account.accountId }).from(account)
    .where(and(eq(account.userId, userId), ne(account.providerId, 'credential')))
  for (const a of linked) addRaw('provider', `${a.providerId}:${a.accountId}`, now)
  const sessions = await db.select({ mark: session.deviceMark, ip: session.ipAddress, made: session.createdAt, used: session.updatedAt }).from(session).where(eq(session.userId, userId))
  const since = now.getTime() - ADDRESS_DAYS * DAY
  for (const s of sessions) {
    // A session's mark is already its HMAC (noteDevice)
    if (s.mark) add('device', s.mark, s.used)
    const place = addresses && s.made.getTime() > since ? normalizeAddress(s.ip) : null
    if (place) addRaw('address', place, s.made)
  }
  return [...found.values()]
}

/** Keep what a ban keeps (`serverId` null: the instance's, which keeps no addresses), in place of whatever it kept before. */
export async function keepSignals(db: Db | Tx, serverId: string | null, userId: string, { addresses = !!serverId } = {}) {
  await db.delete(banSignals).where(and(serverId ? eq(banSignals.serverId, serverId) : isNull(banSignals.serverId), eq(banSignals.userId, userId)))
  const kept = await signalsOf(db, userId, { addresses, banned: true })
  if (kept.length) await db.insert(banSignals).values(kept.map((s) => ({ serverId, userId, kind: s.kind, value: s.value, seenAt: s.seenAt })))
  return kept
}

/** A ban a match points at: a living account's (`userId`), or a kept ban whose account was deleted (`keptId`). */
type BanRef = { userId: string; keptId?: undefined } | { keptId: string; userId?: undefined }
const refKey = (r: BanRef) => (r.keptId ? `k:${r.keptId}` : `u:${r.userId}`)

/** Write a match (`serverId` null: the Admins' flag); weak never lowers a strong one, and a strong one raises a weak one, dismissed or not. */
async function writeMatch(db: Db | Tx, serverId: string | null, userId: string, ref: BanRef, strength: 'strong' | 'weak') {
  const insert = db.insert(banMatches).values({ serverId, userId, bannedUserId: ref.userId ?? null, keptBanId: ref.keptId ?? null, strength })
  const target = ref.keptId
    ? { target: [banMatches.userId, banMatches.keptBanId], targetWhere: sql`${banMatches.keptBanId} is not null` }
    : serverId
      ? { target: [banMatches.serverId, banMatches.userId, banMatches.bannedUserId], targetWhere: sql`${banMatches.serverId} is not null and ${banMatches.bannedUserId} is not null` }
      : { target: [banMatches.userId, banMatches.bannedUserId], targetWhere: sql`${banMatches.serverId} is null and ${banMatches.bannedUserId} is not null` }
  const made = strength === 'weak'
    ? await insert.onConflictDoNothing().returning({ id: banMatches.id })
    // A strong signal after a weak one (a device heard of after the join): held from now, even if the weak one was
    // dismissed (an address alone was all it had); one a moderator let in on a strong match stays let in
    : await insert.onConflictDoUpdate({ ...target, set: { strength: 'strong', status: 'waiting', handledById: null, handledAt: null, createdAt: new Date() },
      setWhere: sql`${banMatches.strength} = 'weak'` }).returning({ id: banMatches.id })
  return made.length > 0
}

/**
 * Someone just joined a server: whether they match anyone banned from it whose ban still holds, a deleted account's
 * kept ban included. Each ban they match gets a row (a strong match holds them); one a moderator let in earlier stays
 * let in. Returns whether this found anything new, and whether they're held now.
 */
export async function matchJoin(db: Db | Tx, serverId: string, userId: string) {
  const mine = await signalsOf(db, userId, { forms: true })
  if (!mine.length) return { found: false, held: false }
  const values = mine.map((s) => s.value)
  const now = new Date()
  const live = await db.select({ bannedId: banSignals.userId, kind: banSignals.kind }).from(banSignals)
    .innerJoin(serverBans, and(eq(serverBans.serverId, banSignals.serverId), eq(serverBans.userId, banSignals.userId)))
    .where(and(eq(banSignals.serverId, serverId), ne(banSignals.userId, userId), inArray(banSignals.value, values), or(isNull(serverBans.expiresAt), gt(serverBans.expiresAt, now))))
  const kept = await db.select({ keptId: banSignals.keptBanId, kind: banSignals.kind }).from(banSignals)
    .innerJoin(keptBans, eq(keptBans.id, banSignals.keptBanId))
    .where(and(eq(banSignals.serverId, serverId), inArray(banSignals.value, values), or(isNull(keptBans.expiresAt), gt(keptBans.expiresAt, now))))
  const strength = new Map<string, { ref: BanRef; s: 'strong' | 'weak' }>()
  const note = (ref: BanRef, kind: string) => {
    const was = strength.get(refKey(ref))
    if (was?.s !== 'strong') strength.set(refKey(ref), { ref, s: kind === 'address' ? 'weak' : 'strong' })
  }
  for (const h of live) if (h.bannedId) note({ userId: h.bannedId }, h.kind)
  for (const h of kept) if (h.keptId) note({ keptId: h.keptId }, h.kind)
  let found = false
  for (const { ref, s } of strength.values()) if (await writeMatch(db, serverId, userId, ref, s)) found = true
  return { found, held: await heldHere(db, serverId, userId) }
}

/** Whether a strong match holds this member here: they can't post and listen only in voice until a moderator answers. */
export async function heldHere(db: Db | Tx, serverId: string, userId: string) {
  const [row] = await db.select({ id: banMatches.id }).from(banMatches)
    .where(and(eq(banMatches.serverId, serverId), eq(banMatches.userId, userId), eq(banMatches.status, 'waiting'), eq(banMatches.strength, 'strong'))).limit(1)
  return !!row
}

/** Whether anything waits for this server's moderators about this member (a hold or a flag). */
export async function matchWaits(db: Db | Tx, serverId: string, userId: string) {
  const [row] = await db.select({ id: banMatches.id }).from(banMatches)
    .where(and(eq(banMatches.serverId, serverId), eq(banMatches.userId, userId), eq(banMatches.status, 'waiting'))).limit(1)
  return !!row
}

/** Who a ban's matches hold or flag now (read before the ban goes, which takes its matches with it). */
export async function matchedBy(db: Db | Tx, serverId: string, bannedUserId: string) {
  const rows = await db.select({ userId: banMatches.userId }).from(banMatches)
    .where(and(eq(banMatches.serverId, serverId), eq(banMatches.bannedUserId, bannedUserId), eq(banMatches.status, 'waiting')))
  return rows.map((r) => r.userId)
}

/** The same for a kept ban. */
export async function matchedByKept(db: Db | Tx, keptId: string) {
  const rows = await db.select({ userId: banMatches.userId }).from(banMatches).where(and(eq(banMatches.keptBanId, keptId), eq(banMatches.status, 'waiting')))
  return rows.map((r) => r.userId)
}

/**
 * A member's hold came or went (matched, let in, banned, the ban it pointed at lifted): the moderators' Held tab and
 * count, the member's own standing (their composer) and the server's calls (listening only, or their microphone back).
 */
export async function holdChanged(fastify: FastifyInstance, serverId: string, userIds: string[]) {
  if (!userIds.length) return
  const { reportsChanged } = await import('./reports.js')
  const { waitsChanged } = await import('./talk.js')
  reportsChanged(fastify, 'server', serverId)
  for (const id of new Set(userIds)) fastify.io.to(userRoom(id)).emit(SocketEvents.SERVER_ONBOARDING, { serverId })
  await waitsChanged(fastify, serverId).catch((err) => fastify.log.error({ err }, 'putting a hold into effect in calls failed'))
}

// ------------------------------------------------------------------ devices

/**
 * A device's mark arrived with a session (signing in, opening the app, joining a server): kept on the session as an
 * HMAC. Then: a device of an account deactivated for abuse flags this one to the Admins; and the servers they joined
 * in the last 7 days are matched again (a sign-up through an invite joins before its device is heard of).
 */
export async function noteDevice(fastify: FastifyInstance, p: { userId: string; sessionId: string; mark: string }) {
  const db = fastify.db
  const value = signal('device', p.mark)
  const changed = await db.update(session).set({ deviceMark: value })
    .where(and(eq(session.id, p.sessionId), eq(session.userId, p.userId), or(isNull(session.deviceMark), ne(session.deviceMark, value))))
    .returning({ id: session.id })
  if (!changed.length) return
  if (await flagForAdmins(db, p.userId, signalForms('device', p.mark))) {
    const { reportsChanged } = await import('./reports.js')
    reportsChanged(fastify, 'instance', null)
  }
  const recent = await db.select({ serverId: serverMembers.serverId }).from(serverMembers)
    .where(and(eq(serverMembers.userId, p.userId), gt(serverMembers.joinedAt, new Date(Date.now() - LATE_MARK_DAYS * DAY))))
  for (const { serverId } of recent) {
    const m = await matchJoin(db, serverId, p.userId)
    if (m.found) await holdChanged(fastify, serverId, [p.userId])
  }
}

/** A join's request may bring this device's mark ({ deviceMark }): kept first, so the join is matched with it. */
export async function deviceFromJoin(fastify: FastifyInstance, request: { body?: unknown; sessionId?: string | null; user?: { id: string; bot?: boolean } | null }) {
  const raw = (request.body as { deviceMark?: unknown } | null | undefined)?.deviceMark
  const mark = DeviceMarkSchema.safeParse(raw)
  if (!mark.success || !request.user || request.user.bot || !request.sessionId || request.sessionId.startsWith('token:')) return
  await noteDevice(fastify, { userId: request.user.id, sessionId: request.sessionId, mark: mark.data }).catch((err) => fastify.log.warn({ err }, 'keeping a device mark failed'))
}

// ------------------------------------------------------------------ across the instance

/**
 * Deactivated for abuse: the instance's ban, with what it keeps, and every other account already signed in on one of
 * its devices flagged to the Admins. Returns whether anyone was flagged.
 */
export async function banFromInstance(db: Db | Tx, p: { userId: string; byId: string; reason: string | null }) {
  // Up for review in twelve months (0.9.21, lib/banReview.ts); banned again, it starts over
  const review = freshReview(null)
  await db.insert(instanceBans).values({ userId: p.userId, bannedById: p.byId, reason: p.reason, ...review })
    .onConflictDoUpdate({ target: instanceBans.userId, set: { bannedById: p.byId, reason: p.reason, createdAt: new Date(), ...review } })
  const kept = await keepSignals(db, null, p.userId)
  const marks = kept.filter((s) => s.kind === 'device').map((s) => s.value)
  if (!marks.length) return false
  const others = await db.selectDistinct({ userId: session.userId }).from(session).where(and(inArray(session.deviceMark, marks), ne(session.userId, p.userId)))
  let flagged = false
  for (const o of others) if (await flagForAdmins(db, o.userId, marks)) flagged = true
  return flagged
}

/** Restored: the instance's ban is lifted, what it kept goes, and so do the flags it raised. */
export async function liftInstanceBan(db: Db | Tx, userId: string) {
  await db.delete(banSignals).where(and(isNull(banSignals.serverId), eq(banSignals.userId, userId)))
  await db.delete(banMatches).where(and(isNull(banMatches.serverId), eq(banMatches.bannedUserId, userId)))
  const gone = await db.delete(instanceBans).where(eq(instanceBans.userId, userId)).returning({ userId: instanceBans.userId })
  return gone.length > 0
}

/** An account deactivated (by an Admin, or itself): its own flags are settled, nothing left to answer. */
export async function settleFlagsOf(db: Db | Tx, userId: string) {
  const gone = await db.delete(banMatches).where(and(isNull(banMatches.serverId), eq(banMatches.userId, userId), eq(banMatches.status, 'waiting'))).returning({ id: banMatches.id })
  return gone.length > 0
}

/** Whether the instance refuses a new account with this email: one an Admin deactivated for abuse had it, confirmed. */
export async function emailRefused(db: Db | Tx, email: string | null | undefined) {
  const n = normalizeEmail(email)
  return !!n && instanceHas(db, 'email', signalForms('email', n))
}

/** Whether the instance refuses this sign-in account (a provider and its id) on any account but the banned one. */
export async function providerRefused(db: Db | Tx, providerId: string, accountId: string, userId?: string) {
  return instanceHas(db, 'provider', signalForms('provider', `${providerId}:${accountId}`), userId)
}

async function instanceHas(db: Db | Tx, kind: BanSignalKind, values: string[], except?: string) {
  const [row] = await db.select({ id: banSignals.id }).from(banSignals)
    .where(and(isNull(banSignals.serverId), eq(banSignals.kind, kind), inArray(banSignals.value, values), except ? or(isNull(banSignals.userId), ne(banSignals.userId, except)) : undefined)).limit(1)
  return !!row
}

/** A device of an account deactivated for abuse (or its kept ban), on another account: flagged to the Admins. Whether this flagged it now. */
async function flagForAdmins(db: Db | Tx, userId: string, marks: string[]) {
  const bans = await db.selectDistinct({ userId: banSignals.userId, keptId: banSignals.keptBanId }).from(banSignals)
    .where(and(isNull(banSignals.serverId), eq(banSignals.kind, 'device'), inArray(banSignals.value, marks), or(isNull(banSignals.userId), ne(banSignals.userId, userId))))
  let made = false
  for (const b of bans) {
    const ref: BanRef | null = b.keptId ? { keptId: b.keptId } : b.userId ? { userId: b.userId } : null
    if (ref && (await writeMatch(db, null, userId, ref, 'strong'))) made = true
  }
  return made
}

// ------------------------------------------------------------------ a deleted account's bans

/**
 * An account is being deleted (its owner's own Delete account): each ban that still holds on it becomes a kept ban,
 * with its name, the ban's facts and what it keeps (refreshed now: a confirmed email, sign-in accounts and devices, no
 * network addresses), so a new account of theirs is still noticed until the ban ends (decided 2026-10-21): lifted by
 * a moderator, or its own length running out, with no end for a ban without one. An instance ban for abuse the same,
 * until an Admin removes it. All in one transaction, so a failure leaves nothing half-moved; kept bans from an earlier
 * try whose delete then failed are undone first, so a retry doesn't keep them twice. Called last before the deletion.
 */
export async function keepBansOfDeleted(db: Db, userId: string) {
  return db.transaction(async (tx) => {
    await undoKeptBansOf(tx, userId)
    const [who] = await tx.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1)
    if (!who) return 0
    const now = new Date()
    let n = 0
    const bans = await tx.select().from(serverBans).where(and(eq(serverBans.userId, userId), or(isNull(serverBans.expiresAt), gt(serverBans.expiresAt, now))))
    for (const b of bans) {
      // Its review goes with it (0.9.21); a ban whose signals went unreviewed keeps none, and gathers none now
      if (!b.signalsDroppedAt) await keepSignals(tx, b.serverId, userId, { addresses: false })
      const [k] = await tx.insert(keptBans).values({ serverId: b.serverId, name: who.name, reason: b.reason, bannedById: b.bannedById, bannedAt: b.createdAt, expiresAt: b.expiresAt, formerUserId: userId, byAdmin: b.byAdmin, ...reviewOf(b) }).returning({ id: keptBans.id })
      await tx.update(banSignals).set({ userId: null, keptBanId: k.id }).where(and(eq(banSignals.serverId, b.serverId), eq(banSignals.userId, userId)))
      await tx.update(banMatches).set({ bannedUserId: null, keptBanId: k.id }).where(and(eq(banMatches.serverId, b.serverId), eq(banMatches.bannedUserId, userId)))
      n++
    }
    const [ib] = await tx.select().from(instanceBans).where(eq(instanceBans.userId, userId)).limit(1)
    if (ib) {
      if (!ib.signalsDroppedAt) await keepSignals(tx, null, userId)
      const [k] = await tx.insert(keptBans).values({ serverId: null, name: who.name, reason: ib.reason, bannedById: ib.bannedById, bannedAt: ib.createdAt, formerUserId: userId, ...reviewOf(ib) }).returning({ id: keptBans.id })
      await tx.update(banSignals).set({ userId: null, keptBanId: k.id }).where(and(isNull(banSignals.serverId), eq(banSignals.userId, userId)))
      await tx.update(banMatches).set({ bannedUserId: null, keptBanId: k.id }).where(and(isNull(banMatches.serverId), eq(banMatches.bannedUserId, userId)))
      n++
    }
    return n
  })
}

/**
 * Kept bans of an account that still exists (its delete failed after they were kept): each goes back to the account's
 * ban, what it keeps and its matches with it; one whose ban has since ended goes, with what it kept.
 */
export async function undoKeptBansOf(db: Db | Tx, userId: string) {
  const kept = await db.select({ id: keptBans.id, serverId: keptBans.serverId }).from(keptBans).where(eq(keptBans.formerUserId, userId))
  for (const k of kept) {
    const [ban] = k.serverId
      ? await db.select({ id: serverBans.userId }).from(serverBans).where(and(eq(serverBans.serverId, k.serverId), eq(serverBans.userId, userId))).limit(1)
      : await db.select({ id: instanceBans.userId }).from(instanceBans).where(eq(instanceBans.userId, userId)).limit(1)
    if (ban) {
      await db.update(banSignals).set({ userId, keptBanId: null }).where(eq(banSignals.keptBanId, k.id))
      await db.update(banMatches).set({ bannedUserId: userId, keptBanId: null }).where(eq(banMatches.keptBanId, k.id))
    }
    await db.delete(keptBans).where(eq(keptBans.id, k.id))
  }
  return kept.length
}

/** At start-up: kept bans whose account still exists (Better Auth's own delete failed after they were kept) are undone. */
export async function undoUnfinishedKeptBans(db: Db) {
  const rows = await db.selectDistinct({ userId: keptBans.formerUserId }).from(keptBans).innerJoin(user, eq(user.id, keptBans.formerUserId))
  let n = 0
  for (const r of rows) if (r.userId) n += await db.transaction((tx) => undoKeptBansOf(tx, r.userId!))
  return n
}

/** Kept bans of deleted accounts: a server's (for its Bans page) or the instance's (`serverId` null, for the Admins). */
export async function keptBansOf(db: Db, serverId: string | null): Promise<KeptBanView[]> {
  const banner = alias(user, 'banner')
  // Where it stands in its yearly review (0.9.21), and who last kept it
  const review = reviewJoin(keptBans)
  const rows = await db.select({ k: keptBans, byId: banner.id, byName: banner.name, keeperId: review.keeper.id, keeperName: review.keeper.name }).from(keptBans).leftJoin(banner, eq(banner.id, keptBans.bannedById))
    .leftJoin(review.keeper, review.on)
    .where(and(serverId ? eq(keptBans.serverId, serverId) : isNull(keptBans.serverId), or(isNull(keptBans.expiresAt), gt(keptBans.expiresAt, new Date()))))
    .orderBy(keptBans.bannedAt)
  return rows.map(({ k, byId, byName, keeperId, keeperName }) => ({
    id: k.id, name: k.name, reason: k.reason, createdAt: k.bannedAt.toISOString(), expiresAt: k.expiresAt?.toISOString() ?? null,
    deletedAt: k.deletedAt.toISOString(), bannedBy: byId ? { id: byId, name: byName! } : null,
    ...reviewView({ reviewDueAt: k.reviewDueAt, keptAt: k.keptAt, keptReason: k.keptReason, keptById: keeperId, keptByName: keeperName, signalsDroppedAt: k.signalsDroppedAt }),
  }))
}

/** A kept ban ends (lifted, removed, or its length ran out): what it kept and its matches go with it. Who it held is returned. */
export async function endKeptBan(db: Db | Tx, keptId: string, serverId: string | null) {
  const released = await matchedByKept(db, keptId)
  const [gone] = await db.delete(keptBans).where(and(eq(keptBans.id, keptId), serverId ? eq(keptBans.serverId, serverId) : isNull(keptBans.serverId)))
    .returning({ name: keptBans.name, serverId: keptBans.serverId })
  return gone ? { ...gone, released } : null
}

/** Kept bans whose length ran out: ended, each with its released holds. For the half-minute sweep. */
export async function endedKeptBans(db: Db) {
  return db.select({ id: keptBans.id, serverId: keptBans.serverId }).from(keptBans)
    .where(and(sql`${keptBans.expiresAt} is not null`, lt(keptBans.expiresAt, new Date()))).limit(200)
}

// ------------------------------------------------------------------ keeping

/** Network addresses kept with a ban go 90 days after the session they came from was made. Hourly. */
export async function pruneAddresses(db: Db) {
  const gone = await db.delete(banSignals).where(and(eq(banSignals.kind, 'address'), lt(banSignals.seenAt, new Date(Date.now() - ADDRESS_DAYS * DAY))))
    .returning({ id: banSignals.id })
  return gone.length
}

/**
 * What is kept because of a ban, for the person's own data download: where, since when, and how many of each kind;
 * never the values (they're HMACs, which say nothing) nor anything about anyone else.
 */
export async function keptBecauseOfBans(db: Db, userId: string) {
  const rows = await db.select({ serverId: banSignals.serverId, kind: banSignals.kind, createdAt: banSignals.createdAt }).from(banSignals).where(eq(banSignals.userId, userId))
  const by = new Map<string, { serverId: string | null; since: Date; kinds: Record<string, number> }>()
  for (const r of rows) {
    const key = r.serverId ?? 'instance'
    const e = by.get(key) ?? { serverId: r.serverId, since: r.createdAt, kinds: {} }
    e.kinds[r.kind] = (e.kinds[r.kind] ?? 0) + 1
    if (r.createdAt < e.since) e.since = r.createdAt
    by.set(key, e)
  }
  return [...by.values()]
}

// ------------------------------------------------------------------ what moderators and Admins see

const waitingLive = (now: Date) => or(isNull(serverBans.expiresAt), gt(serverBans.expiresAt, now))
const waitingKept = (now: Date) => or(isNull(keptBans.expiresAt), gt(keptBans.expiresAt, now))

/**
 * A server's members who may belong to someone banned there (GET /api/servers/:serverId/ban-matches), oldest first:
 * a living account's ban, or a deleted account's kept ban ("a deleted account", with the name it had). Never which
 * signal matched, only strong or weak. `changeOf` says whether whoever asks may answer each (Let in lifts the ban for
 * them, 0.10.0 F9: the rank rule on the ban's maker), from the ban's maker and whether an Admin's look made it.
 */
export async function banMatchList(db: Db, serverId: string,
  changeOf: (ban: { bannedById: string | null; byAdmin: boolean }) => Promise<BanChange>): Promise<BanMatchView[]> {
  const matched = alias(user, 'matched')
  const banner = alias(user, 'banner')
  const now = new Date()
  const member = { id: matched.id, name: matched.name, image: avatarOf(matched), accountCreatedAt: matched.createdAt }
  const live = await db.select({
    id: banMatches.id, strength: banMatches.strength, createdAt: banMatches.createdAt, member, joinedAt: serverMembers.joinedAt,
    banned: { id: user.id, name: user.name, image: avatarOf(user) },
    reason: serverBans.reason, bannedAt: serverBans.createdAt, expiresAt: serverBans.expiresAt, byId: banner.id, byName: banner.name, byAdmin: serverBans.byAdmin,
  }).from(banMatches)
    .innerJoin(serverMembers, and(eq(serverMembers.serverId, banMatches.serverId), eq(serverMembers.userId, banMatches.userId)))
    .innerJoin(matched, eq(matched.id, banMatches.userId))
    .innerJoin(serverBans, and(eq(serverBans.serverId, banMatches.serverId), eq(serverBans.userId, banMatches.bannedUserId)))
    .innerJoin(user, eq(user.id, banMatches.bannedUserId))
    .leftJoin(banner, eq(banner.id, serverBans.bannedById))
    .where(and(eq(banMatches.serverId, serverId), eq(banMatches.status, 'waiting'), waitingLive(now)))
  const kept = await db.select({
    id: banMatches.id, strength: banMatches.strength, createdAt: banMatches.createdAt, member, joinedAt: serverMembers.joinedAt,
    keptId: keptBans.id, name: keptBans.name, reason: keptBans.reason, bannedAt: keptBans.bannedAt, expiresAt: keptBans.expiresAt, byId: banner.id, byName: banner.name, byAdmin: keptBans.byAdmin,
  }).from(banMatches)
    .innerJoin(serverMembers, and(eq(serverMembers.serverId, banMatches.serverId), eq(serverMembers.userId, banMatches.userId)))
    .innerJoin(matched, eq(matched.id, banMatches.userId))
    .innerJoin(keptBans, eq(keptBans.id, banMatches.keptBanId))
    .leftJoin(banner, eq(banner.id, keptBans.bannedById))
    .where(and(eq(banMatches.serverId, serverId), eq(banMatches.status, 'waiting'), waitingKept(now)))
  const by = (byId: string | null, byName: string | null) => (byId ? { id: byId, name: byName! } : null)
  const view = async (r: { id: string; strength: 'strong' | 'weak'; createdAt: Date; member: typeof live[number]['member']; joinedAt: Date; byId: string | null; byAdmin: boolean }, ban: BanMatchBan): Promise<BanMatchView> => ({
    id: r.id, strength: r.strength, createdAt: r.createdAt.toISOString(),
    member: { ...r.member, accountCreatedAt: r.member.accountCreatedAt.toISOString(), joinedAt: r.joinedAt.toISOString() }, ban,
    ...(await changeOf({ bannedById: r.byId, byAdmin: r.byAdmin })),
  })
  return (await Promise.all([
    ...live.map((r) => view(r, { user: r.banned, reason: r.reason, createdAt: r.bannedAt.toISOString(), expiresAt: r.expiresAt?.toISOString() ?? null, bannedBy: by(r.byId, r.byName) })),
    ...kept.map((r) => view(r, { user: { id: null, name: r.name, image: null }, deleted: true, reason: r.reason, createdAt: r.bannedAt.toISOString(), expiresAt: r.expiresAt?.toISOString() ?? null, bannedBy: by(r.byId, r.byName) })),
  ])).sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/**
 * How many members may belong to someone banned, per server, for whoever answers them there: Ban members (the Principal
 * and administrators included). Servers with none are left out. Counted as the moderators' Held tab lists them.
 */
export async function matchCounts(db: Db, accesses: Map<string, ServerAccess>) {
  const out = new Map<string, number>()
  const ids = [...accesses].filter(([, a]) => a.isOwner || can(a, Permissions.BAN_MEMBERS)).map(([id]) => id)
  if (!ids.length) return out
  const now = new Date()
  const member = and(eq(serverMembers.serverId, banMatches.serverId), eq(serverMembers.userId, banMatches.userId))
  const waiting = and(inArray(banMatches.serverId, ids), eq(banMatches.status, 'waiting'))
  const live = await db.select({ serverId: banMatches.serverId, n: sql<number>`count(*)::int` }).from(banMatches).innerJoin(serverMembers, member)
    .innerJoin(serverBans, and(eq(serverBans.serverId, banMatches.serverId), eq(serverBans.userId, banMatches.bannedUserId)))
    .where(and(waiting, waitingLive(now))).groupBy(banMatches.serverId)
  const kept = await db.select({ serverId: banMatches.serverId, n: sql<number>`count(*)::int` }).from(banMatches).innerJoin(serverMembers, member)
    .innerJoin(keptBans, eq(keptBans.id, banMatches.keptBanId))
    .where(and(waiting, waitingKept(now))).groupBy(banMatches.serverId)
  for (const r of [...live, ...kept]) if (r.serverId && r.n) out.set(r.serverId, (out.get(r.serverId) ?? 0) + r.n)
  return out
}

/** Accounts flagged to the Admins (a device of one deactivated for abuse) that nobody has answered, deactivated ones aside. */
export async function flaggedCount(db: Db) {
  return (await flaggedList(db)).length
}

/** The same, listed for Instance admin → Reports → Flagged, oldest first; never which signal matched (only ever a device). */
export async function flaggedList(db: Db): Promise<FlaggedAccountView[]> {
  const flagged = alias(user, 'flagged')
  const banner = alias(user, 'banner')
  const account_ = { id: flagged.id, name: flagged.name, image: avatarOf(flagged), accountCreatedAt: flagged.createdAt, deactivatedAt: flagged.deactivatedAt }
  const open = and(isNull(banMatches.serverId), eq(banMatches.status, 'waiting'), isNull(flagged.deactivatedAt))
  const live = await db.select({
    id: banMatches.id, createdAt: banMatches.createdAt, account: account_, banned: { id: user.id, name: user.name, image: avatarOf(user) },
    reason: instanceBans.reason, bannedAt: instanceBans.createdAt, byId: banner.id, byName: banner.name,
  }).from(banMatches)
    .innerJoin(instanceBans, eq(instanceBans.userId, banMatches.bannedUserId))
    .innerJoin(flagged, eq(flagged.id, banMatches.userId))
    .innerJoin(user, eq(user.id, banMatches.bannedUserId))
    .leftJoin(banner, eq(banner.id, instanceBans.bannedById))
    .where(open)
  const kept = await db.select({
    id: banMatches.id, createdAt: banMatches.createdAt, account: account_, name: keptBans.name,
    reason: keptBans.reason, bannedAt: keptBans.bannedAt, byId: banner.id, byName: banner.name,
  }).from(banMatches)
    .innerJoin(keptBans, eq(keptBans.id, banMatches.keptBanId))
    .innerJoin(flagged, eq(flagged.id, banMatches.userId))
    .leftJoin(banner, eq(banner.id, keptBans.bannedById))
    .where(open)
  const by = (byId: string | null, byName: string | null) => (byId ? { id: byId, name: byName! } : null)
  const acct = (a: typeof live[number]['account']) => ({ ...a, accountCreatedAt: a.accountCreatedAt.toISOString(), deactivatedAt: a.deactivatedAt?.toISOString() ?? null })
  return [
    ...live.map((r) => ({ id: r.id, createdAt: r.createdAt.toISOString(), account: acct(r.account), ban: { user: r.banned, reason: r.reason, createdAt: r.bannedAt.toISOString(), expiresAt: null, bannedBy: by(r.byId, r.byName) } })),
    ...kept.map((r) => ({ id: r.id, createdAt: r.createdAt.toISOString(), account: acct(r.account), ban: { user: { id: null, name: r.name, image: null }, deleted: true, reason: r.reason, createdAt: r.bannedAt.toISOString(), expiresAt: null, bannedBy: by(r.byId, r.byName) } })),
  ].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}
