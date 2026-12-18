import type { FastifyInstance } from 'fastify'
import { and, asc, eq, inArray, isNull, or, sql, type SQLWrapper } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import {
  BUILTIN_BADGES, BUILTIN_BADGE_KINDS, INSTANCE_ADMIN_PERMISSIONS, SocketEvents, builtinBadgeWords, canOpenInstanceAdmin,
  type BadgesChanged, type BuiltinBadge, type HeldBadge,
  tk,
  inEnglish, type Translate,
} from '@slandr/shared'
import { badgeHidden, badgeHolders, badges, instanceRoles, serverMembers, user, type getDb } from '../db/index.js'
import { getInstanceSettings } from './instance.js'
import { getInstanceAccess, passwordHeld } from './instanceAccess.js'
import { serverRoom, userRoom } from '../socket/handlers/presence.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Badges (0.9.19, part nine). Who holds what, worked out in one place: the card's list (badgesOf), the Users page's
 * rows (instanceBadgeRows) and the counts on the badges' pages.
 *
 *  - Founder, Bug hunter and every made badge are held by hand (badge_holders). Staff and Years here are worked out:
 *    Staff from a role that opens Instance admin (or the Creator), with a password, as canOpenInstanceAdmin has it;
 *    Years here from the account's age, from 1.
 *  - Bots, webhook authors and demo accounts hold none: left out wherever badges are read (a holding kept from before
 *    shows again if the account turns back), and refused when given (NO_BADGES).
 *  - A badge switched off reaches nobody's card; one its holder hid reaches their own list and the Users page only,
 *    marked hidden. Staff can't be hidden while it's theirs.
 *  - The order: the built-in four as listed, the instance's by when they were made, then the server's.
 */

/** Accounts that never hold a badge: bots, webhook authors, demo accounts. */
export const badgelessSql = (u: { isBot: SQLWrapper; isWebhook: SQLWrapper; demoAt: SQLWrapper } = user) =>
  sql<boolean>`(${u.isBot} or ${u.isWebhook} or ${u.demoAt} is not null)`
export const isBadgeless = (u: { isBot?: boolean | null; isWebhook?: boolean | null; demoAt?: Date | string | null; bot?: boolean | null; demo?: boolean | null }) =>
  !!(u.isBot || u.isWebhook || u.demoAt || u.bot || u.demo)
export const NO_BADGES = tk('Bots, webhooks and demo accounts don’t hold badges.')

/**
 * Staff, in SQL, for a list (an account given as its columns): the Creator, or a role (the User role when it has none)
 * holding any of Instance admin's permissions, and a password (an account that runs the instance without one can't
 * open it until it sets one).
 */
export const staffSql = (u: { id: SQLWrapper; role: SQLWrapper; instanceRoleId: SQLWrapper } = user) => sql<boolean>`(
  (${u.role} = 'creator' or exists (
    select 1 from ${instanceRoles} r where r.id = coalesce(${u.instanceRoleId}, (select ur.id from ${instanceRoles} ur where ur.builtin = 'user' limit 1))
      and (r.permissions & ${INSTANCE_ADMIN_PERMISSIONS}) <> 0))
  and ${passwordHeld(u.id)})`
/** Whole years since the account was made, in SQL (Years here from 1) */
export const yearsSql = (u: { createdAt: SQLWrapper } = user) => sql<number>`extract(year from age(now(), ${u.createdAt}))::int`
/** Whole years between two moments, by the calendar in UTC: the same answer as yearsSql */
export function fullYears(since: Date, now = new Date()) {
  let years = now.getUTCFullYear() - since.getUTCFullYear()
  const anniversary = Date.UTC(now.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate(), since.getUTCHours(), since.getUTCMinutes(), since.getUTCSeconds(), since.getUTCMilliseconds())
  if (now.getTime() < anniversary) years--
  return Math.max(0, years)
}

/** Each built-in's own words with the instance's name in them (what a null description means) */
export const builtinDefaults = (instanceName: string) =>
  Object.fromEntries(BUILTIN_BADGE_KINDS.map((k) => [k, builtinBadgeWords(k, instanceName)])) as Record<BuiltinBadge, string>

/** The built-in rows: their ids and whether each is on (the migration seeds all four) */
export async function builtinRows(db: Db | Tx) {
  const rows = await db.select({ id: badges.id, builtin: badges.builtin, enabled: badges.enabled, description: badges.description }).from(badges).where(sql`${badges.builtin} is not null`)
  return new Map(rows.map((r) => [r.builtin!, r]))
}

/**
 * Someone's badges as a card shows them (with `withHidden`, their own list: the hidden ones too, marked): the instance's,
 * and inside a server (`serverId`) that server's after them. Nothing for a bot, a webhook or a demo account.
 */
export async function badgesOf(db: Db, userId: string, opts: { serverId?: string | null; withHidden?: boolean; t?: Translate } = {}): Promise<HeldBadge[]> {
  // (a built-in's name and words in the reader's language, 0.9.20)
  const t = opts.t ?? inEnglish
  const [person] = await db.select({ createdAt: user.createdAt, badgeless: badgelessSql() }).from(user).where(eq(user.id, userId)).limit(1)
  if (!person || person.badgeless) return []
  const { name: instanceName } = await getInstanceSettings(db)
  const giver = alias(user, 'giver')
  const held = await db
    .select({ badge: badges, givenAt: badgeHolders.givenAt, giverId: giver.id, giverName: giver.name })
    .from(badgeHolders)
    .innerJoin(badges, eq(badges.id, badgeHolders.badgeId))
    .leftJoin(giver, eq(giver.id, badgeHolders.givenBy))
    .where(and(
      eq(badgeHolders.userId, userId), eq(badges.enabled, true),
      opts.serverId ? or(isNull(badges.serverId), eq(badges.serverId, opts.serverId)) : isNull(badges.serverId),
    ))
    .orderBy(asc(badges.createdAt))
  const hidden = new Set((await db.select({ id: badgeHidden.badgeId }).from(badgeHidden).where(eq(badgeHidden.userId, userId))).map((r) => r.id))
  const builtins = await builtinRows(db)
  const out: HeldBadge[] = []
  const words = (kind: BuiltinBadge, custom: string | null, years?: number) => custom ?? builtinBadgeWords(kind, instanceName, years, t)
  for (const kind of BUILTIN_BADGE_KINDS) {
    const row = builtins.get(kind)
    if (!row?.enabled) continue
    const info = BUILTIN_BADGES[kind]
    const base = { id: row.id, serverId: null, builtin: kind, name: t(info.name), icon: info.icon, colour: info.colour, picture: null, automatic: info.automatic }
    if (kind === 'staff') {
      const access = await getInstanceAccess(db, userId)
      if (!canOpenInstanceAdmin(access)) continue
      // Staff stays on the card while it's theirs, whatever they hid
      out.push({ ...base, description: words(kind, row.description), role: access!.isCreator ? 'Creator' : access!.role?.name ?? '', givenAt: null, givenBy: null, ...(opts.withHidden && { hidden: false }) })
    } else if (kind === 'years') {
      const years = fullYears(person.createdAt)
      if (years < 1) continue
      out.push({ ...base, description: words(kind, row.description, years), years, givenAt: null, givenBy: null, ...(opts.withHidden && { hidden: hidden.has(row.id) }) })
    } else {
      const h = held.find((x) => x.badge.id === row.id)
      if (!h) continue
      out.push({ ...base, description: words(kind, row.description), givenAt: h.givenAt.toISOString(), givenBy: h.giverId ? { id: h.giverId, name: h.giverName! } : null, ...(opts.withHidden && { hidden: hidden.has(row.id) }) })
    }
  }
  // The instance's made badges, then the server's, each by when it was made
  for (const instance of [true, false]) {
    for (const h of held) {
      if (h.badge.builtin || (h.badge.serverId === null) !== instance) continue
      out.push({
        id: h.badge.id, serverId: h.badge.serverId, builtin: null, name: h.badge.name, description: h.badge.description ?? '',
        icon: h.badge.icon, colour: h.badge.colour, picture: h.badge.picture, automatic: false,
        givenAt: h.givenAt.toISOString(), givenBy: h.giverId ? { id: h.giverId, name: h.giverName! } : null,
        ...(opts.withHidden && { hidden: hidden.has(h.badge.id) }),
      })
    }
  }
  return opts.withHidden ? out : out.filter((b) => !hidden.has(b.id) || b.builtin === 'staff')
}

/** What the Users page needs to put the instance's badges in each row: read once for the page (or for one person). */
export async function instanceBadgeRows(db: Db, only?: string) {
  const builtins = await builtinRows(db)
  const held = await db
    .select({ userId: badgeHolders.userId, id: badges.id, builtin: badges.builtin })
    .from(badgeHolders)
    .innerJoin(badges, eq(badges.id, badgeHolders.badgeId))
    .where(and(isNull(badgeHolders.serverId), eq(badges.enabled, true), only ? eq(badgeHolders.userId, only) : undefined))
    .orderBy(asc(badges.createdAt))
  const hidden = await db.select({ userId: badgeHidden.userId, id: badgeHidden.badgeId }).from(badgeHidden).where(only ? eq(badgeHidden.userId, only) : undefined)
  const heldBy = new Map<string, typeof held>()
  for (const h of held) heldBy.set(h.userId, [...(heldBy.get(h.userId) ?? []), h])
  const hiddenBy = new Map<string, Set<string>>()
  for (const h of hidden) hiddenBy.set(h.userId, (hiddenBy.get(h.userId) ?? new Set()).add(h.id))
  const now = new Date()
  /** One row's badges, in the card's order: { id, hidden, years? } (the instance's only; switched-off ones left out) */
  return (person: { id: string; isCreator: boolean; permissions: number; hasPassword: boolean; createdAt: Date; bot: boolean; demo: boolean }) => {
    if (person.bot || person.demo) return []
    const mine = heldBy.get(person.id) ?? []
    const hid = hiddenBy.get(person.id) ?? new Set<string>()
    const out: { id: string; hidden: boolean; years?: number }[] = []
    for (const kind of BUILTIN_BADGE_KINDS) {
      const row = builtins.get(kind)
      if (!row?.enabled) continue
      if (kind === 'staff') {
        if ((person.isCreator || (person.permissions & INSTANCE_ADMIN_PERMISSIONS) !== 0) && person.hasPassword) out.push({ id: row.id, hidden: false })
      } else if (kind === 'years') {
        const years = fullYears(person.createdAt, now)
        if (years >= 1) out.push({ id: row.id, hidden: hid.has(row.id), years })
      } else if (mine.some((h) => h.id === row.id)) out.push({ id: row.id, hidden: hid.has(row.id) })
    }
    for (const h of mine) if (!h.builtin) out.push({ id: h.id, hidden: hid.has(h.id) })
    return out
  }
}

/**
 * Tell the apps a list of badges changed (badges:changed, ids only): a server's to its room; the instance's list to
 * everyone; the instance's given or taken to those people and the rooms of the servers they're in (as a profile change
 * is), so a card open on them anywhere asks again.
 */
export async function announceBadges(fastify: FastifyInstance, change: BadgesChanged) {
  const payload: BadgesChanged = { serverId: change.serverId, ...(change.userIds && { userIds: change.userIds }) }
  if (change.serverId) {
    fastify.io.to(serverRoom(change.serverId)).emit(SocketEvents.BADGES_CHANGED, payload)
    return
  }
  if (!change.userIds) {
    fastify.io.emit(SocketEvents.BADGES_CHANGED, payload)
    return
  }
  if (!change.userIds.length) return
  const memberships = await fastify.db.selectDistinct({ serverId: serverMembers.serverId }).from(serverMembers).where(inArray(serverMembers.userId, change.userIds))
  fastify.io.to([...change.userIds.map(userRoom), ...memberships.map((m) => serverRoom(m.serverId))]).emit(SocketEvents.BADGES_CHANGED, payload)
}
