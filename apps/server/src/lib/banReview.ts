import type { FastifyInstance } from 'fastify'
import { and, eq, inArray, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { BAN_REVIEW_GRACE_DAYS, BAN_REVIEW_MONTHS, type BanReview } from '@slandr/shared'
import { banSignals, instanceBans, keptBans, serverBans, servers, user, type getDb } from '../db/index.js'
import { audit } from './audit.js'
import { avatarOf } from './avatar.js'
import { endKeptBan, holdChanged } from './evasion.js'

/**
 * Bans for good reviewed every year (0.9.21). Twelve months after a ban
 * for good was made or last kept, it's up for review: a server's on its Bans page (and the moderators' card), the
 * instance's for abuse on Instance admin → Reports → Flagged. **Keep** takes a reason, written on the ban's own row (the
 * audit log's entries go after two years), and the next review is twelve months on; **Lift** is lifting it, as ever.
 * Nobody tells the person banned. Unreviewed 30 days after it was due:
 *  - a live account's ban stays, but what it keeps to spot a new account of theirs (ban_signals: an email, sign-in
 *    accounts, devices, addresses) is deleted, and it isn't reviewed again (signals_dropped_at);
 *  - a deleted account's kept ban goes entirely, the name it had with it (and whoever it held is let go).
 * Timed bans end by themselves and never come up. Swept once a day with the retention sweep (lib/retention.ts), each
 * one written in the audit log as the instance's own doing (actor null).
 */

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/** When a ban for good made (or kept) now is next up for review. */
export function nextReview(from = new Date()) {
  const d = new Date(from)
  d.setUTCMonth(d.getUTCMonth() + BAN_REVIEW_MONTHS)
  return d
}

/** A new ban's review fields: due in twelve months for a ban for good, none for a timed one; nothing kept yet. */
export const freshReview = (expiresAt: Date | null) => ({ reviewDueAt: expiresAt ? null : nextReview(), keptAt: null, keptReason: null, keptById: null, signalsDroppedAt: null })

/** The day past which an unreviewed ban loses what it keeps (or, a deleted account's, goes). */
const lapsedBefore = () => new Date(Date.now() - BAN_REVIEW_GRACE_DAYS * 86_400_000)

const keeper = alias(user, 'keeper')
/** The review columns of a ban table, as a select's fields, and their view (BanReview). */
function reviewFields(t: typeof serverBans | typeof instanceBans | typeof keptBans) {
  return { reviewDueAt: t.reviewDueAt, keptAt: t.keptAt, keptReason: t.keptReason, keptById: keeper.id, keptByName: keeper.name, signalsDroppedAt: t.signalsDroppedAt }
}
export const reviewJoin = (t: typeof serverBans | typeof instanceBans | typeof keptBans) => ({ keeper, on: eq(keeper.id, t.keptById), fields: reviewFields(t) })
export function reviewView(r: { reviewDueAt: Date | null; keptAt: Date | null; keptReason: string | null; keptById: string | null; keptByName: string | null; signalsDroppedAt: Date | null }): BanReview {
  return {
    reviewDueAt: r.reviewDueAt?.toISOString() ?? null,
    keptAt: r.keptAt?.toISOString() ?? null,
    keptReason: r.keptReason,
    keptBy: r.keptById ? { id: r.keptById, name: r.keptByName ?? '' } : null,
    signalsDroppedAt: r.signalsDroppedAt?.toISOString() ?? null,
  }
}

// ------------------------------------------------------------------ keeping

/** What a Keep replaced, so Undo (the Kept toast, board 21.2-3) can put it back while nothing else changed it. */
export interface Prev { reviewDueAt: Date | null; keptAt: Date | null; keptReason: string | null; keptById: string | null }
type Kept = { name: string; reviewDueAt: Date; keptAt: Date; prev: Prev }
/** Keep it: why, by whom, next review in twelve months. Only a ban for good that's up for review; null otherwise. */
export async function keepServerBan(db: Db, serverId: string, userId: string, byId: string, reason: string): Promise<Kept | null> {
  const next = nextReview(), at = new Date()
  return db.transaction(async (tx: Tx) => {
    const [prev] = await tx.select({ reviewDueAt: serverBans.reviewDueAt, keptAt: serverBans.keptAt, keptReason: serverBans.keptReason, keptById: serverBans.keptById }).from(serverBans)
      .where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, userId), isNull(serverBans.expiresAt), isNotNull(serverBans.reviewDueAt), lte(serverBans.reviewDueAt, at))).for('update')
    if (!prev) return null
    await tx.update(serverBans).set({ keptAt: at, keptReason: reason, keptById: byId, reviewDueAt: next }).where(and(eq(serverBans.serverId, serverId), eq(serverBans.userId, userId)))
    const [who] = await tx.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1)
    return { name: who?.name ?? '', reviewDueAt: next, keptAt: at, prev }
  })
}

/** The same for a deleted account's kept ban (a server's, or the instance's with `serverId` null). */
export async function keepKeptBan(db: Db, keptId: string, serverId: string | null, byId: string, reason: string): Promise<Kept | null> {
  const next = nextReview(), at = new Date()
  return db.transaction(async (tx: Tx) => {
    const [prev] = await tx.select({ name: keptBans.name, reviewDueAt: keptBans.reviewDueAt, keptAt: keptBans.keptAt, keptReason: keptBans.keptReason, keptById: keptBans.keptById }).from(keptBans)
      .where(and(eq(keptBans.id, keptId), serverId ? eq(keptBans.serverId, serverId) : isNull(keptBans.serverId), isNull(keptBans.expiresAt), isNotNull(keptBans.reviewDueAt), lte(keptBans.reviewDueAt, at))).for('update')
    if (!prev) return null
    await tx.update(keptBans).set({ keptAt: at, keptReason: reason, keptById: byId, reviewDueAt: next }).where(eq(keptBans.id, keptId))
    const { name, ...was } = prev
    return { name, reviewDueAt: next, keptAt: at, prev: was }
  })
}

/**
 * Undo a server's Keep (the toast's Undo): its review put back as it was, if nothing has changed it since (the same
 * keep, by its time). Returns the name, or null when it can't be put back.
 */
export async function undoKeep(db: Db, ban: { serverId: string; userId?: string; keptId?: string; keptAt: Date; prev: Prev }) {
  const back = { reviewDueAt: ban.prev.reviewDueAt, keptAt: ban.prev.keptAt, keptReason: ban.prev.keptReason, keptById: ban.prev.keptById }
  if (ban.userId) {
    const [row] = await db.update(serverBans).set(back).where(and(eq(serverBans.serverId, ban.serverId), eq(serverBans.userId, ban.userId), eq(serverBans.keptAt, ban.keptAt))).returning({ userId: serverBans.userId })
    if (!row) return null
    const [who] = await db.select({ name: user.name }).from(user).where(eq(user.id, ban.userId)).limit(1)
    return who?.name ?? ''
  }
  const [row] = await db.update(keptBans).set(back).where(and(eq(keptBans.id, ban.keptId!), eq(keptBans.serverId, ban.serverId), eq(keptBans.keptAt, ban.keptAt))).returning({ name: keptBans.name })
  return row?.name ?? null
}

/** The same for the instance's ban of an account deactivated for abuse. */
export async function keepInstanceBan(db: Db, userId: string, byId: string, reason: string): Promise<Pick<Kept, 'name' | 'reviewDueAt'> | null> {
  const next = nextReview()
  const [row] = await db.update(instanceBans).set({ keptAt: new Date(), keptReason: reason, keptById: byId, reviewDueAt: next })
    .where(and(eq(instanceBans.userId, userId), isNotNull(instanceBans.reviewDueAt), lte(instanceBans.reviewDueAt, new Date())))
    .returning({ userId: instanceBans.userId })
  if (!row) return null
  const [who] = await db.select({ name: user.name }).from(user).where(eq(user.id, userId)).limit(1)
  return { name: who?.name ?? '', reviewDueAt: next }
}

// ------------------------------------------------------------------ counting

/** Bans up for review in each of these servers (a living account's and a deleted one's), for the moderators' card. */
export async function serverReviewCounts(db: Db, serverIds: string[]) {
  const counts = new Map<string, number>()
  if (!serverIds.length) return counts
  const now = new Date()
  const [live, kept] = await Promise.all([
    db.select({ serverId: serverBans.serverId, n: sql<number>`count(*)::int` }).from(serverBans)
      .where(and(inArray(serverBans.serverId, serverIds), isNotNull(serverBans.reviewDueAt), lte(serverBans.reviewDueAt, now))).groupBy(serverBans.serverId),
    db.select({ serverId: keptBans.serverId, n: sql<number>`count(*)::int` }).from(keptBans)
      .where(and(inArray(keptBans.serverId, serverIds), isNotNull(keptBans.reviewDueAt), lte(keptBans.reviewDueAt, now))).groupBy(keptBans.serverId),
  ])
  for (const r of [...live, ...kept]) if (r.serverId) counts.set(r.serverId, (counts.get(r.serverId) ?? 0) + r.n)
  return counts
}

/** The instance's bans for abuse up for review: a deactivated account's, with who it is, and (counted) deleted ones'. */
export async function instanceReviewList(db: Db) {
  const banner = alias(user, 'banner')
  const { on, fields } = reviewJoin(instanceBans)
  const rows = await db.select({ user: { id: user.id, name: user.name, image: avatarOf(user), deactivatedAt: user.deactivatedAt }, reason: instanceBans.reason, createdAt: instanceBans.createdAt, byId: banner.id, byName: banner.name, ...fields })
    .from(instanceBans).innerJoin(user, eq(user.id, instanceBans.userId)).leftJoin(banner, eq(banner.id, instanceBans.bannedById)).leftJoin(keeper, on)
    .where(and(isNotNull(instanceBans.reviewDueAt), lte(instanceBans.reviewDueAt, new Date())))
    .orderBy(instanceBans.reviewDueAt)
  return rows.map(({ user: u, reason, createdAt, byId, byName, ...r }) => ({
    user: { id: u.id, name: u.name, image: u.image, deactivatedAt: u.deactivatedAt?.toISOString() ?? null },
    reason, createdAt: createdAt.toISOString(), bannedBy: byId ? { id: byId, name: byName ?? '' } : null, ...reviewView(r),
  }))
}

export async function instanceReviewCount(db: Db) {
  const now = new Date()
  const [[a], [b]] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(instanceBans).where(and(isNotNull(instanceBans.reviewDueAt), lte(instanceBans.reviewDueAt, now))),
    db.select({ n: sql<number>`count(*)::int` }).from(keptBans).where(and(isNull(keptBans.serverId), isNotNull(keptBans.reviewDueAt), lte(keptBans.reviewDueAt, now))),
  ])
  return (a?.n ?? 0) + (b?.n ?? 0)
}

// ------------------------------------------------------------------ the daily sweep

export interface BanReviewSwept { signalsDropped: number; ended: number }

const BATCH = 200

/**
 * Bans nobody reviewed within 30 days of being due (part of the daily retention sweep, under its lock): a live account's
 * signals deleted and its review ended; a deleted account's kept ban ended entirely. Each written in the audit log as
 * the instance's own doing.
 */
export async function sweepBanReviews(fastify: Pick<FastifyInstance, 'db' | 'log'> & { io?: FastifyInstance['io'] }): Promise<BanReviewSwept> {
  const db = fastify.db
  const before = lapsedBefore()
  let signalsDropped = 0, ended = 0

  // A server's ban of a living account: what it keeps goes, the ban stays
  for (;;) {
    const lapsed = await db.select({ serverId: serverBans.serverId, userId: serverBans.userId, name: user.name, server: servers.name }).from(serverBans)
      .innerJoin(user, eq(user.id, serverBans.userId)).innerJoin(servers, eq(servers.id, serverBans.serverId))
      .where(and(isNull(serverBans.expiresAt), isNotNull(serverBans.reviewDueAt), lt(serverBans.reviewDueAt, before))).limit(BATCH)
    for (const b of lapsed) {
      // Still lapsed as it's changed (a Keep, a lift or a new ban landing since it was read leaves it be)
      const done = await db.transaction(async (tx: Tx) => {
        const [still] = await tx.update(serverBans).set({ signalsDroppedAt: new Date(), reviewDueAt: null })
          .where(and(eq(serverBans.serverId, b.serverId), eq(serverBans.userId, b.userId), isNull(serverBans.expiresAt), lt(serverBans.reviewDueAt, before))).returning({ userId: serverBans.userId })
        if (!still) return false
        await tx.delete(banSignals).where(and(eq(banSignals.serverId, b.serverId), eq(banSignals.userId, b.userId)))
        await audit(tx, { actorId: null, serverId: b.serverId, category: 'moderation', action: 'member.ban-signals-dropped', targetUserId: b.userId, details: { name: b.name, server: b.server } })
        return true
      })
      if (done) signalsDropped++
    }
    if (lapsed.length < BATCH) break
  }

  // The instance's ban of an account deactivated for abuse: the same
  for (;;) {
    const lapsed = await db.select({ userId: instanceBans.userId, name: user.name }).from(instanceBans).innerJoin(user, eq(user.id, instanceBans.userId))
      .where(and(isNotNull(instanceBans.reviewDueAt), lt(instanceBans.reviewDueAt, before))).limit(BATCH)
    for (const b of lapsed) {
      const done = await db.transaction(async (tx: Tx) => {
        const [still] = await tx.update(instanceBans).set({ signalsDroppedAt: new Date(), reviewDueAt: null })
          .where(and(eq(instanceBans.userId, b.userId), lt(instanceBans.reviewDueAt, before))).returning({ userId: instanceBans.userId })
        if (!still) return false
        await tx.delete(banSignals).where(and(isNull(banSignals.serverId), eq(banSignals.userId, b.userId)))
        await audit(tx, { actorId: null, category: 'access', action: 'instance.ban-signals-dropped', targetUserId: b.userId, details: { name: b.name } })
        return true
      })
      if (done) signalsDropped++
    }
    if (lapsed.length < BATCH) break
  }

  // A deleted account's kept ban, a server's or the instance's: it ends, its name with it
  const touched = new Map<string, string[]>()
  let instanceTouched = false
  for (;;) {
    const lapsed = await db.select({ id: keptBans.id, serverId: keptBans.serverId, name: keptBans.name, server: servers.name }).from(keptBans)
      .leftJoin(servers, eq(servers.id, keptBans.serverId))
      .where(and(isNull(keptBans.expiresAt), isNotNull(keptBans.reviewDueAt), lt(keptBans.reviewDueAt, before))).limit(BATCH)
    for (const k of lapsed) {
      // Ended only if still lapsed as it ends (a Keep landing since it was read leaves it be): checked under its row's lock
      const gone = await db.transaction(async (tx: Tx) => {
        const [still] = await tx.select({ id: keptBans.id }).from(keptBans)
          .where(and(eq(keptBans.id, k.id), isNull(keptBans.expiresAt), lt(keptBans.reviewDueAt, before))).for('update')
        return still ? endKeptBan(tx, k.id, k.serverId) : null
      })
      if (!gone) continue
      await audit(db, k.serverId
        ? { actorId: null, serverId: k.serverId, category: 'moderation', action: 'member.ban-ended', details: { name: k.name, server: k.server, deleted: true, unreviewed: true } }
        : { actorId: null, category: 'access', action: 'instance.ban-ended', details: { name: k.name, deleted: true, unreviewed: true } })
      if (k.serverId) touched.set(k.serverId, [...(touched.get(k.serverId) ?? []), ...gone.released])
      else instanceTouched = true
      ended++
    }
    if (lapsed.length < BATCH) break
  }
  // Whoever those held is let go, and the moderators' and Admins' lists hear of it
  if (fastify.io) {
    for (const [serverId, released] of touched) await holdChanged(fastify as FastifyInstance, serverId, released).catch((err) => fastify.log.error({ err }, 'letting go of a lapsed ban’s holds failed'))
    if (instanceTouched) {
      const { reportsChanged } = await import('./reports.js')
      reportsChanged(fastify as FastifyInstance, 'instance', null)
    }
  }
  if (signalsDropped || ended) fastify.log.info({ signalsDropped, ended }, 'ban reviews: unreviewed bans past their 30 days')
  return { signalsDropped, ended }
}
