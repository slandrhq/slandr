import { EventEmitter } from 'node:events'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { randomBytes } from 'node:crypto'
import { and, eq, gt, isNull, lt, or, sql } from 'drizzle-orm'
import { InstancePermissions, Permissions, VANITY_RESERVED, VANITY_SLUG, hasInstanceAccess, inEnglish, serverGroupInvitesOn, type LockValues, type Translate } from '@slandr/shared'
import { heldJoins, hostInviteCounts, invites, memberRoles, roles, serverMembers, type getDb, user } from '../db/index.js'
import { can, getServerAccess, type ServerAccess } from './access.js'
import { config } from '../config.js'
import { entitlement } from './entitlements.js'
import { locksFor } from './locks.js'
import { matchJoin } from './evasion.js'
import { inviteMakesHost } from './hosting.js'
import { getInstanceAccess } from './instanceAccess.js'
import type { InviteKind, JoinVia } from './events.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

// 10 random base32 characters (~50 bits), shown as "xxxxx-xxxxx". 256 is a
// multiple of 32, so taking each byte mod 32 stays uniform.
export function generateCode() {
  const chars = Array.from(randomBytes(10), (b) => BASE32[b % 32]).join('')
  return `${chars.slice(0, 5)}-${chars.slice(5)}`
}

/**
 * A Postgres unique violation. Drizzle wraps driver errors, so the code may
 * be on the error itself or on its cause.
 */
export function isUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  if ((err as { code?: string }).code === '23505') return true
  return isUniqueViolation((err as { cause?: unknown }).cause)
}

type InviteRow = typeof invites.$inferSelect

export function inviteState(invite: Pick<InviteRow, 'expiresAt' | 'maxUses' | 'useCount'>) {
  const expired = invite.expiresAt !== null && invite.expiresAt <= new Date()
  const usedUp = invite.maxUses !== null && invite.useCount >= invite.maxUses
  return { expired, usedUp, usable: !expired && !usedUp }
}

export const deadInviteMessage = (invite: Pick<InviteRow, 'expiresAt' | 'maxUses' | 'useCount'>, t: Translate = inEnglish) =>
  inviteState(invite).expired ? t('This invite has expired') : t('This invite has been used up')

/**
 * Use up one of the invite's uses. A single conditional UPDATE, so concurrent
 * uses can't go past maxUses or sneak in after expiry. False if the invite is
 * no longer usable.
 */
export async function claimInvite(db: Db | Tx, inviteId: string) {
  const [claimed] = await db
    .update(invites)
    .set({ useCount: sql`${invites.useCount} + 1` })
    .where(
      and(
        eq(invites.id, inviteId),
        or(isNull(invites.maxUses), lt(invites.useCount, invites.maxUses)),
        or(isNull(invites.expiresAt), gt(invites.expiresAt, new Date()))
      )
    )
    .returning({ id: invites.id, grantsHost: invites.grantsHost })
  // A Host's host invite, used (0.9.20): its count in their month stays even if the invite goes later (its server
  // deleted); one that goes unused is given back
  if (claimed?.grantsHost) await db.update(hostInviteCounts).set({ usedAt: new Date() }).where(and(eq(hostInviteCounts.inviteId, inviteId), isNull(hostInviteCounts.usedAt)))
  return !!claimed
}

/**
 * Whether an invite may make an account here (0.10.0, Instance admin → Access): a server's invite (or a public server's
 * Join link) can't while registration is invite-only and Access says server invites don't make accounts ('off'), nor
 * once it has made as many as Access lets each one ('used'). An instance invite always can, and while registration is
 * open any invite can (an account needs none then). A host invite in a server that still makes a Host isn't held back
 * by the switch (it's the Admins' own way to new Hosts, and Hosting's allowance its limit; one whose maker no longer may
 * is an ordinary invite) but counts towards Access's limit like any server invite. The settings' default, on with no limit, is what every instance did before. Asked before anything is claimed.
 */
export async function signUpRefused(db: Db | Tx, invite: Pick<InviteRow, 'id' | 'serverId' | 'signUps' | 'grantsHost' | 'createdById' | 'reachesUsers'>, s: { openRegistration: boolean; serverInvitesCreateAccounts: boolean; serverInviteSignUps: number | null }): Promise<'off' | 'used' | null> {
  if (!invite.serverId || s.openRegistration) return null
  // (only while it still makes a Host: its maker still may, as hosting.ts's inviteMakesHost asks at sign-up)
  if (!s.serverInvitesCreateAccounts && !(invite.grantsHost && (await inviteMakesHost(db, invite, false)))) return 'off'
  return s.serverInviteSignUps !== null && invite.signUps >= s.serverInviteSignUps ? 'used' : null
}

/**
 * One of a server invite's sign-ups taken (0.10.0), within Access's limit while registration is invite-only: a single
 * conditional UPDATE, so sign-ups at once can't pass it. False when it has made as many as it may. Every invite's are
 * counted, whatever the settings, so a limit chosen later counts from what each has made; releaseInvite gives one back.
 */
export async function claimSignUp(db: Db | Tx, inviteId: string, limit: number | null) {
  const [claimed] = await db.update(invites).set({ signUps: sql`${invites.signUps} + 1` })
    .where(and(eq(invites.id, inviteId), limit === null ? undefined : lt(invites.signUps, limit)))
    .returning({ id: invites.id })
  return !!claimed
}
/** The limit that applies to this invite's sign-ups now: Access's, for a server's invite while registration is invite-only. */
export const signUpLimit = (invite: Pick<InviteRow, 'serverId'>, s: { openRegistration: boolean; serverInviteSignUps: number | null }) =>
  invite.serverId && !s.openRegistration ? s.serverInviteSignUps : null
/**
 * Who in a server may make a group invite, and still holds it at each sign-up through one (0.10.0 k4c, K4C-D1): someone
 * holding Manage server there as a member (not an Admin looking in), never a bot or a demo account (fix round 1, N6: an
 * Admin-driven puppet with a token). Create invites, which every member holds by default, would hand each of them the
 * lifted count for their own address (K4 round 1's B1).
 */
export const GROUP_INVITE_PERMISSION = Permissions.MANAGE_SERVER
/** An instance group invite's maker (fix round 1, N1): the instance permission that makes one, held again at each sign-up. */
export const GROUP_INSTANCE_INVITE_PERMISSION = InstancePermissions.MANAGE_ACCESS
export const mayMakeGroupInvite = (access: ServerAccess | null, maker: { bot: boolean; demo: boolean }) =>
  !!access && !access.adminView && !maker.bot && !maker.demo && can(access, GROUP_INVITE_PERMISSION)
/** A group invite needs max uses (K4C-D2): its holder lifts their address's hourly count only for so many sign-ups. */
export const groupInviteSized = (maxUses: number | null | undefined) => typeof maxUses === 'number' && maxUses > 0
export const groupNeedsUses = (request: FastifyRequest, reply: FastifyReply) =>
  reply.status(400).send({ error: request.t('Bad request'), code: 'GROUP_NEEDS_USES', message: request.t('A group invite needs a number of uses.') })

/**
 * The group invite a sign-up names (0.10.0 k4c, S122; it replaces K4's inviteBound, which lifted every Admin's instance
 * invite with max uses): an invite ticked "for a group" when made, with max uses, whose maker is still here (not
 * deactivated or being deleted, nor a bot or a demo account) and still holds what made it, asked at each sign-up as
 * hosting.ts's inviteMakesHost asks of a host invite's maker: for an instance invite, Manage access (fix round 1, N1:
 * before, an Admin's kept lifting after they lost it or were deactivated); for a server's, Manage server there, while
 * the instance still lets servers make group invites (Access's switch, while server invites can create accounts:
 * serverGroupInvitesOn). One whose maker lost it, left, or was deactivated lifts
 * nothing. Null for every other: an unticked invite, a vanity link or a public server's Join link (never made with the
 * tick), or no such invite. Only such an invite lifts the sign-up's address to signUpInvite (routes/auth); its rules
 * still decide the sign-up, Access's limit on a server invite's accounts included.
 */
export async function groupInvite(db: Db, code: unknown, s: { serverGroupInvites: boolean; serverInvitesCreateAccounts: boolean }) {
  if (typeof code !== 'string' || !code || code.length > 64) return null
  const [invite] = await db.select({
    id: invites.id, maxUses: invites.maxUses, serverId: invites.serverId, forGroup: invites.forGroup, vanity: invites.vanity, publicJoin: invites.publicJoin,
    createdById: invites.createdById, makerBot: user.isBot, makerDemo: user.demoAt, makerDeactivated: user.deactivatedAt, makerErasing: user.erasingAt,
  }).from(invites).innerJoin(user, eq(invites.createdById, user.id)).where(eq(invites.code, code)).limit(1)
  if (!invite?.forGroup || invite.vanity || invite.publicJoin || !groupInviteSized(invite.maxUses)) return null
  if (invite.makerDeactivated || invite.makerErasing) return null
  const maker = { bot: invite.makerBot, demo: invite.makerDemo !== null }
  if (maker.bot || maker.demo) return null
  const group = { id: invite.id, bound: invite.maxUses as number }
  if (invite.serverId === null) return hasInstanceAccess(await getInstanceAccess(db, invite.createdById), GROUP_INSTANCE_INVITE_PERMISSION) ? group : null
  if (!serverGroupInvitesOn(s)) return null
  return mayMakeGroupInvite(await getServerAccess(db, invite.createdById, invite.serverId), maker) ? group : null
}
/** A sign-up given back, where the use it came with wasn't claimed after all. */
export async function releaseSignUp(db: Db | Tx, inviteId: string) {
  await db.update(invites).set({ signUps: sql`greatest(${invites.signUps} - 1, 0)` }).where(eq(invites.id, inviteId))
}

/** A sign-up that failed after the gate: its invite's use, and its sign-up (0.10.0), given back. */
/**
 * One use of an invite given back, the account it made still counted (fix round 4): a sign-up through an 18+ server's
 * invite makes the account without joining, so the invite works again for that account once it says 18+, while its
 * count of accounts made (Instance admin → Access) still holds this one.
 */
export async function releaseInviteUse(db: Db, inviteId: string) {
  const [left] = await db.update(invites).set({ useCount: sql`greatest(${invites.useCount} - 1, 0)` }).where(eq(invites.id, inviteId)).returning({ useCount: invites.useCount })
  if (left?.useCount === 0) await db.update(hostInviteCounts).set({ usedAt: null }).where(eq(hostInviteCounts.inviteId, inviteId))
}

export async function releaseInvite(db: Db, inviteId: string) {
  const [left] = await db
    .update(invites)
    .set({ useCount: sql`greatest(${invites.useCount} - 1, 0)`, signUps: sql`greatest(${invites.signUps} - 1, 0)` })
    .where(eq(invites.id, inviteId))
    .returning({ useCount: invites.useCount })
  if (left?.useCount === 0) await db.update(hostInviteCounts).set({ usedAt: null }).where(eq(hostInviteCounts.inviteId, inviteId))
}

/** The invite's channel, or the server's first text channel in sidebar order. */
export async function landingChannel(db: Db | Tx, invite: Pick<InviteRow, 'serverId' | 'channelId'>) {
  if (invite.channelId) return invite.channelId
  if (!invite.serverId) return null
  // A text channel if there is one, the first by position; never a category (0.7.5).
  const rows = await db.execute<{ id: string }>(sql`
    select c.id from channels c
    where c.server_id = ${invite.serverId} and c.type <> 'category'
    order by (c.type <> 'text'), c.position, c.created_at
    limit 1`)
  return rows.rows[0]?.id ?? null
}

/**
 * A join held for an account (fix round 5, held_joins): made at a sign-up through an 18+ server's invite that couldn't
 * join; the account's alone, for 30 days after the sign-up (whatever the invite's own life, the simplest rule that
 * outlives a one-hour invite and doesn't keep a place for good).
 */
export const HELD_JOIN_DAYS = 30
export async function holdJoin(db: Db, userId: string, inviteId: string, serverId: string) {
  await db.insert(heldJoins).values({ userId, inviteId, serverId }).onConflictDoNothing()
}
/** The account's held place by this invite, if it's still live (a lapsed one is removed). */
export async function heldJoinFor(db: Db | Tx, userId: string, inviteId: string) {
  const [held] = await db.select({ createdAt: heldJoins.createdAt }).from(heldJoins).where(and(eq(heldJoins.userId, userId), eq(heldJoins.inviteId, inviteId))).limit(1)
  if (!held) return false
  if (held.createdAt.getTime() > Date.now() - HELD_JOIN_DAYS * 86_400_000) return true
  await db.delete(heldJoins).where(eq(heldJoins.userId, userId))
  return false
}

/**
 * Add a member with @everyone. Safe to repeat: whether this made them one (1.0.1), false when they were already. While
 * another tab's join of theirs is being written, it waits for that and is then told false.
 */
export async function addMember(db: Db | Tx, userId: string, serverId: string, via: string | null = null): Promise<boolean> {
  const joined = await db.insert(serverMembers).values({ userId, serverId, joinedVia: via }).onConflictDoNothing().returning({ userId: serverMembers.userId })
  // A join held for this account there (fix round 5) is done now, by whatever way in
  await db.delete(heldJoins).where(and(eq(heldJoins.userId, userId), eq(heldJoins.serverId, serverId)))
  // Ban evasion (0.9.18, part four): someone who matches an account banned here is held from the moment they join,
  // in the same transaction, so nothing they send gets in first. announceJoin tells the moderators.
  if (joined.length) await matchJoin(db, serverId, userId)

  const [everyone] = await db
    .select({ id: roles.id })
    .from(roles)
    .where(and(eq(roles.serverId, serverId), eq(roles.name, '@everyone')))
    .limit(1)
  if (everyone) {
    await db.insert(memberRoles).values({ userId, serverId, roleId: everyone.id }).onConflictDoNothing()
  }
  return joined.length > 0
}

/**
 * The kind of invite a code is (0.9.19, for the bus's events): a public server's Join link, a vanity link, one that
 * grants Server Host, a server's, or the instance's alone; null when there's no such invite (any more).
 */
export async function inviteKindOf(db: Db | Tx, code: string | null | undefined): Promise<{ kind: InviteKind; serverId: string | null } | null> {
  if (!code) return null
  const [row] = await db.select({ serverId: invites.serverId, publicJoin: invites.publicJoin, vanity: invites.vanity, grantsHost: invites.grantsHost })
    .from(invites).where(eq(invites.code, code)).limit(1)
  if (!row) return null
  const kind: InviteKind = row.publicJoin ? 'public_join' : row.vanity ? 'vanity' : row.grantsHost ? 'host' : row.serverId ? 'server' : 'instance'
  return { kind, serverId: row.serverId }
}

/** How someone joined a server, from the invite their membership names (server_members.joined_via): null when none. */
export async function joinViaOf(db: Db | Tx, userId: string, serverId: string): Promise<JoinVia> {
  const [row] = await db.select({ code: serverMembers.joinedVia }).from(serverMembers)
    .where(and(eq(serverMembers.userId, userId), eq(serverMembers.serverId, serverId))).limit(1)
  const invite = await inviteKindOf(db, row?.code)
  if (!invite) return null
  return invite.kind === 'public_join' ? 'public_join' : invite.kind === 'vanity' ? 'vanity' : 'invite'
}

/**
 * Someone joined a server outside a route that can reach Socket.IO (signing
 * up with a server invite happens inside Better Auth). The invite routes
 * listen and tell the server's members.
 */
export const memberEvents = new EventEmitter<{ joined: [{ userId: string; serverId: string }] }>()

/**
 * Whether a word may be a server's own link (0.9.2): not one of the app's
 * own words, nor the instance's name. Null when it may; else why not.
 */
export function vanityRefusal(slug: string): 'invalid' | 'reserved' | null {
  if (!VANITY_SLUG.test(slug)) return 'invalid'
  const host = (() => { try { return new URL(config.CLIENT_URL).hostname.toLowerCase() } catch { return '' } })()
  const own = [host, host.replace(/\./g, '-'), ...host.split('.')].filter((w) => w.length >= 3)
  return (VANITY_RESERVED as readonly string[]).includes(slug) || own.includes(slug) ? 'reserved' : null
}

/** An Admin's lock on invites (nobody may make them, or they must expire) rules out a link that never does. */
export async function vanityLocked(db: Db, serverId: string) {
  const lock = (await locksFor(db, serverId)).invites
  const rule = lock?.value as LockValues['invites'] | undefined
  return rule?.who === 'nobody' || rule?.maxHours ? lock : undefined
}

/**
 * A server's own link counts only while the server may have one: an
 * entitlement a module can end, and an Admin's lock on invites. A lapsed
 * link is as if it weren't there, but its word stays the server's.
 */
export async function vanityLapsed(db: Db, invite: { vanity: boolean; serverId: string | null }) {
  if (!invite.vanity || !invite.serverId) return false
  if (await vanityLocked(db, invite.serverId)) return true
  return !(await entitlement(db, 'server.vanityInvite', { serverId: invite.serverId })).value
}
