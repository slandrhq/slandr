import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import {
  FILLED_IN_LATER, LockValueSchemas, Permissions, SocketEvents, linkRulesOf, lockedBits, raidRulesOf, reasonInSentence, tk,
  type LockContext, type LockKey, type LockValue, type LockValues, type ServerLocks, type SettingLock, type Translate,
} from '@slandr/shared'
import { channels, filters, roles, servers, settingLocks, user, type getDb } from '../db/index.js'
import { audit, auditServer } from './audit.js'
import { notify, noticeSubject } from './reports.js'
import { reviewVoiceAccess } from './voice.js'
import { serverRoom } from '../socket/handlers/presence.js'
import { refreshCard } from './serverCard.js'
import { listFor } from './i18n.js'
import { secondsText } from './safety.js'
import { waitsChanged } from './talk.js'
import { announceSafety } from './raids.js'
import { memberServerView } from './serverView.js'

type Db = ReturnType<typeof getDb>

/**
 * Settings locked by an instance Admin (0.9.0, shared/schemas/locks.ts).
 * A lock is a row for one server, or for every server (server_id null);
 * a server's own wins. The effective locks of a server are read on every
 * access check, so they're kept for a few seconds here.
 */
const TTL = 5000
const cache = new Map<string, { at: number; locks: ServerLocks }>()
export const forgetLocks = () => cache.clear()

const NIL = '00000000-0000-0000-0000-000000000000'

function rowToLock(row: typeof settingLocks.$inferSelect, by: { id: string; name: string } | null): SettingLock {
  return {
    key: row.key as LockKey, value: row.value as LockValue, reason: row.reason, scope: row.serverId ? 'server' : 'instance',
    lockedBy: by, updatedAt: row.updatedAt.toISOString(),
  }
}

type LockRow = { row: typeof settingLocks.$inferSelect; byId: string | null; byName: string | null }

/**
 * One server's locks from rows that may hold others' too: its own over the instance's, except for a lock that asks for
 * "at least" (0.9.21, AT_LEAST), where the stricter of the two holds.
 */
function locksOf(rows: LockRow[], serverId: string): ServerLocks {
  const locks: ServerLocks = {}, every: ServerLocks = {}
  for (const { row, byId, byName } of rows) {
    if (row.serverId && row.serverId !== serverId) continue
    const key = row.key as LockKey
    const lock = rowToLock(row, byId ? { id: byId, name: byName! } : null)
    if (!row.serverId) every[key] = lock
    // A server's own row over the instance's
    if (locks[key] && locks[key]!.scope === 'server' && !row.serverId) continue
    locks[key] = lock
  }
  for (const [key, stricter] of Object.entries(AT_LEAST) as [LockKey, (own: SettingLock, all: SettingLock) => SettingLock][]) {
    const own = locks[key], all = every[key]
    if (own && all && own.scope === 'server') locks[key] = stricter(own, all)
  }
  return locks
}

/**
 * Locks that ask for "at least" (0.9.21): a server's own can't lower every server's default, so where
 * both hold the stricter one does, with its reason. A slow mode floor: the longer.
 */
const AT_LEAST: Partial<Record<LockKey, (own: SettingLock, all: SettingLock) => SettingLock>> = {
  slowMode: (own, all) => ((all.value as LockValues['slowMode']).seconds > (own.value as LockValues['slowMode']).seconds ? all : own),
  // Safety settings kept on: the server's own (its filters and links), with the longer wait and raid protection if either asks
  safety: (own, all) => {
    const o = own.value as LockValues['safety'], a = all.value as LockValues['safety']
    return { ...own, value: { ...o, newMemberWaitMinutes: Math.max(o.newMemberWaitMinutes, a.newMemberWaitMinutes) as LockValues['safety']['newMemberWaitMinutes'], raid: o.raid || a.raid } }
  },
}

/**
 * What Safety settings kept on asks of a server at least (0.9.21), wherever its wait and raid protection are applied:
 * the new-member wait is the longer of its own and this, raid protection on if either is. So every server's default
 * reaches a server made after it too, without changing its own settings.
 */
export async function keptMinimums(db: Db, serverId: string): Promise<{ wait: number; raid: boolean }> {
  const kept = lockValueOf(await locksFor(db, serverId), 'safety')
  return { wait: kept?.newMemberWaitMinutes ?? 0, raid: !!kept?.raid }
}

/** The locks that apply to a server: its own, else the instance's defaults. */
export async function locksFor(db: Db, serverId: string): Promise<ServerLocks> {
  return (await locksForMany(db, [serverId])).get(serverId)!
}

/** The same for many servers at once (0.9.14, Home's lists across your servers): one read for those not kept. */
export async function locksForMany(db: Db, serverIds: string[]): Promise<Map<string, ServerLocks>> {
  const out = new Map<string, ServerLocks>()
  const missing: string[] = []
  for (const id of new Set(serverIds)) {
    const hit = cache.get(id)
    if (hit && Date.now() - hit.at < TTL) out.set(id, hit.locks)
    else missing.push(id)
  }
  if (!missing.length) return out
  const rows = await db
    .select({ row: settingLocks, byId: user.id, byName: user.name })
    .from(settingLocks)
    .leftJoin(user, eq(settingLocks.lockedBy, user.id))
    .where(or(inArray(settingLocks.serverId, missing), isNull(settingLocks.serverId)))
  for (const id of missing) {
    const locks = locksOf(rows, id)
    cache.set(id, { at: Date.now(), locks })
    out.set(id, locks)
  }
  return out
}

/** The instance's defaults (server_id null), for Instance admin. */
export async function instanceLocks(db: Db): Promise<ServerLocks> {
  const rows = await db.select({ row: settingLocks, byId: user.id, byName: user.name }).from(settingLocks)
    .leftJoin(user, eq(settingLocks.lockedBy, user.id)).where(isNull(settingLocks.serverId))
  const locks: ServerLocks = {}
  for (const { row, byId, byName } of rows) locks[row.key as LockKey] = rowToLock(row, byId ? { id: byId, name: byName! } : null)
  return locks
}

/** What the chat locks' forms say of a server (0.9.21, shared's LockContext), for Instance admin. */
export async function lockContext(db: Db, serverId: string): Promise<LockContext> {
  const rows = await db.select({ slow: channels.slowModeSeconds }).from(channels)
    .where(and(eq(channels.serverId, serverId), inArray(channels.type, ['text', 'forum'])))
  const own = await db.select({ name: filters.name, preset: filters.preset, words: filters.words }).from(filters).where(eq(filters.serverId, serverId))
  const [server] = await db.select({ wait: servers.newMemberWaitMinutes, rules: servers.safetyRules }).from(servers).where(eq(servers.id, serverId)).limit(1)
  const links = linkRulesOf(server?.rules)
  return {
    slowModes: rows.map((r) => r.slow),
    safety: {
      lists: own.filter((f) => f.preset).map((f) => f.name),
      filters: own.filter((f) => !f.preset).length,
      words: own.filter((f) => !f.preset).reduce((n, f) => n + f.words.length, 0),
      links: [links.invites && 'invites' as const, links.scam && 'scam' as const, links.sites !== 'any' && 'sites' as const, links.noLinkChannelIds.length > 0 && 'channels' as const].filter((x) => !!x),
      newMemberWaitMinutes: server?.wait ?? 0,
      raid: raidRulesOf(server?.rules).autoLockdown,
    },
  }
}

/**
 * Safety settings kept on (0.9.21): what a lock keeps, merged at lock time with the server's own. For one server, every
 * filter it has and its link rules, the wait the longer of its own and the Admin's, raid protection on if either has it.
 * For every server (no snapshot), only the Admin's minimums: the wait and raid protection.
 */
async function keptSafety(db: Db, serverId: string | null, asked: LockValues['safety']): Promise<LockValues['safety']> {
  if (!serverId) return { filters: [], links: false, newMemberWaitMinutes: asked.newMemberWaitMinutes, raid: asked.raid }
  const own = await db.select({ id: filters.id }).from(filters).where(eq(filters.serverId, serverId))
  const [server] = await db.select({ wait: servers.newMemberWaitMinutes, rules: servers.safetyRules }).from(servers).where(eq(servers.id, serverId)).limit(1)
  const waits = [0, 10, 60, 1440] as const
  const wait = waits.find((w) => w >= Math.max(server?.wait ?? 0, asked.newMemberWaitMinutes)) ?? 1440
  return { filters: own.map((f) => f.id), links: true, newMemberWaitMinutes: wait, raid: asked.raid || raidRulesOf(server?.rules).autoLockdown }
}

/** A server's own rows only (not the instance's defaults), for Instance admin. */
export async function ownLocks(db: Db, serverId: string): Promise<ServerLocks> {
  // (its own rows as they are: what applies, with every server's default beside them, is locksFor's)
  const rows = await db.select({ row: settingLocks, byId: user.id, byName: user.name }).from(settingLocks)
    .leftJoin(user, eq(settingLocks.lockedBy, user.id)).where(eq(settingLocks.serverId, serverId))
  const own: ServerLocks = {}
  for (const { row, byId, byName } of rows) own[row.key as LockKey] = rowToLock(row, byId ? { id: byId, name: byName! } : null)
  return own
}

/**
 * The bits withheld from one person: the locked ones, except that with
 * invites locked to managers, those with Manage server (and the Principal)
 * keep Create invites.
 */
export function withheldFrom(locks: ServerLocks, permissions: bigint, isOwner: boolean): bigint {
  let bits = lockedBits(locks)
  const invites = locks.invites?.value as LockValues['invites'] | undefined
  if (invites?.who === 'managers' && !isOwner && (permissions & (Permissions.MANAGE_SERVER | Permissions.ADMINISTRATOR)) === 0n) bits |= Permissions.CREATE_INVITE
  return bits
}

/** 409: the setting is locked. */
/**
 * What a lock refuses, each a whole sentence with and without the Admin's reason (0.9.20). The English keeps the capital
 * of "Locked" it always had (the locks suite matches it; a fix for the user to decide).
 */
const LOCKED_WORDS = {
  name: [tk("The server's name is locked by an instance Admin."), tk("The server's name is locked by an instance Admin: {{reason}}.", FILLED_IN_LATER)],
  icon: [tk("The server's icon is locked by an instance Admin."), tk("The server's icon is locked by an instance Admin: {{reason}}.", FILLED_IN_LATER)],
  iconAndBanner: [tk("The server's icon and banner are locked by an instance Admin."), tk("The server's icon and banner are locked by an instance Admin: {{reason}}.", FILLED_IN_LATER)],
  theme: [tk("The server's theme is locked by an instance Admin."), tk("The server's theme is locked by an instance Admin: {{reason}}.", FILLED_IN_LATER)],
  onboarding: [tk('Onboarding stays on here: it is locked by an instance Admin.'), tk('Onboarding stays on here: it is locked by an instance Admin: {{reason}}.', FILLED_IN_LATER)],
  rules: [tk('New members accept the rules here: it is locked by an instance Admin.'), tk('New members accept the rules here: it is locked by an instance Admin: {{reason}}.', FILLED_IN_LATER)],
  invites: [tk('Making invites here is locked by an instance Admin.'), tk('Making invites here is locked by an instance Admin: {{reason}}.', FILLED_IN_LATER)],
  inviteLength: [tk('An invite here lasts at most {{length}}, which is locked by an instance Admin.', FILLED_IN_LATER), tk('An invite here lasts at most {{length}}, which is locked by an instance Admin: {{reason}}.', FILLED_IN_LATER)],
  neverExpires: [tk('A link that never expires is locked by an instance Admin.'), tk('A link that never expires is locked by an instance Admin: {{reason}}.', FILLED_IN_LATER)],
  safetyWait: [tk('New members here wait at least {{length}}, which is locked by an instance Admin.', FILLED_IN_LATER), tk('New members here wait at least {{length}}, which is locked by an instance Admin: {{reason}}.', FILLED_IN_LATER)],
  safetyRaid: [tk('Raid protection here can be made stricter, not looser: it is locked by an instance Admin.'), tk('Raid protection here can be made stricter, not looser: it is locked by an instance Admin: {{reason}}.', FILLED_IN_LATER)],
  safetyLinks: [tk('The link rules here can be made stricter, not looser: they are locked by an instance Admin.'), tk('The link rules here can be made stricter, not looser: they are locked by an instance Admin: {{reason}}.', FILLED_IN_LATER)],
  safetyFilter: [tk('This filter can be made stricter, not looser, and it stays: it is locked by an instance Admin.'), tk('This filter can be made stricter, not looser, and it stays: it is locked by an instance Admin: {{reason}}.', FILLED_IN_LATER)],
  slowMode: [tk('Slow mode here is at least {{length}}, which is locked by an instance Admin.', FILLED_IN_LATER), tk('Slow mode here is at least {{length}}, which is locked by an instance Admin: {{reason}}.', FILLED_IN_LATER)],
}
export type LockedThing = keyof typeof LOCKED_WORDS

/** 409 LOCKED, in the asker's words: `what` the lock holds, with the values its sentence names (`count`, `length`) */
export function refuseLocked(request: FastifyRequest, reply: FastifyReply, lock: SettingLock | undefined, what: LockedThing, values: Record<string, unknown> = {}) {
  const [plain, withReason] = LOCKED_WORDS[what]
  const reason = reasonInSentence(lock?.reason)
  const message = reason ? request.t(withReason, { ...values, reason }) : request.t(plain, values)
  return reply.status(409).send({ error: request.t('Locked'), code: 'LOCKED', message })
}

/** 409 LOCKED for a voice channel past the locked size: a count, so its sentences are written here, where they're counted */
export function refuseVoiceLimit(request: FastifyRequest, reply: FastifyReply, lock: SettingLock | undefined, count: number) {
  const reason = reasonInSentence(lock?.reason)
  const message = reason
    ? request.t('A voice channel here takes at most {{count}} people, which is locked by an instance Admin: {{reason}}.', { count, reason, defaultValue_one: 'A voice channel here takes at most {{count}} person, which is locked by an instance Admin: {{reason}}.' })
    : request.t('A voice channel here takes at most {{count}} people, which is locked by an instance Admin.', { count, defaultValue_one: 'A voice channel here takes at most {{count}} person, which is locked by an instance Admin.' })
  return reply.status(409).send({ error: request.t('Locked'), code: 'LOCKED', message })
}

/** 409 LOCKED for permissions no role here may hold (their names, in the asker's words) */
export function refuseLockedBits(request: FastifyRequest, reply: FastifyReply, names: string[]) {
  const permissions = listFor(request.language)(names.map((n) => request.t(n)))
  return reply.status(409).send({
    error: request.t('Locked'), code: 'LOCKED',
    message: request.t('{{permissions}} are locked by an instance Admin.', { permissions, count: names.length, defaultValue_one: '{{permissions}} is locked by an instance Admin.' }),
  })
}

export const lockValueOf = <K extends LockKey>(locks: ServerLocks, key: K) => locks[key]?.value as LockValues[K] | undefined

/**
 * Puts a lock into effect on a server's existing settings: the name,
 * roles' bits, voice channels' limits, onboarding. The members hear
 * what changed.
 */
async function enforce(fastify: FastifyInstance, serverId: string, key: LockKey, value: LockValue, everyServer = false) {
  const db = fastify.db
  const strip = async (bits: bigint) => {
    const changed = await db.update(roles).set({ permissions: sql`${roles.permissions} & ~${bits}::bigint` })
      .where(and(eq(roles.serverId, serverId), sql`(${roles.permissions} & ${bits}::bigint) <> 0`)).returning({ id: roles.id })
    if (changed.length) fastify.io.to(serverRoom(serverId)).emit(SocketEvents.ROLES_UPDATED, { serverId })
    return changed.length
  }
  switch (key) {
    case 'name': {
      const v = value as LockValues['name']
      const [updated] = await db.update(servers).set({ name: v.name, updatedAt: new Date() }).where(and(eq(servers.id, serverId), sql`${servers.name} <> ${v.name}`)).returning()
      if (updated) {
        fastify.io.to(serverRoom(serverId)).emit(SocketEvents.SERVER_UPDATED, { server: memberServerView(updated) })
        // The card a public server draws itself shows its name (0.9.18)
        void refreshCard(db, serverId, fastify.log)
      }
      break
    }
    case 'invites': {
      const v = value as LockValues['invites']
      if (v.who === 'nobody') await strip(Permissions.CREATE_INVITE)
      break
    }
    case 'video': {
      const v = value as LockValues['video']
      if (!v.cameras) await strip(Permissions.VIDEO)
      if (v.memberLimitMax) {
        await db.update(channels).set({ memberLimit: v.memberLimitMax })
          .where(and(eq(channels.serverId, serverId), eq(channels.type, 'voice'), or(isNull(channels.memberLimit), sql`${channels.memberLimit} > ${v.memberLimitMax}`)))
        fastify.io.to(serverRoom(serverId)).emit(SocketEvents.CHANNELS_CHANGED, { serverId })
      }
      await reviewVoiceAccess(fastify, serverId)
      break
    }
    case 'files': {
      const v = value as LockValues['files']
      if (!v.attachments) await strip(Permissions.ATTACH_FILES)
      break
    }
    // Mentions of everyone (0.9.21): stripped from every role, as Files strips Attach files
    case 'mentions':
      await strip(Permissions.MENTION_EVERYONE)
      break
    // Safety settings kept on (0.9.21): the new-member wait raised to the Admin's, raid protection turned on; the rest is
    // kept as it is, and only loosening is refused (routes/safety)
    case 'safety': {
      // Every server's default changes no server's own settings: it's read as a minimum where they're applied
      // (keptMinimums), so it reaches servers made later and goes with the lock
      if (everyServer) {
        // …but who is in a call now is held to the new minimum at once, as a Safety save does, and members' composers
        // hear the new wait
        await waitsChanged(fastify, serverId)
        await announceSafety(fastify, serverId)
        break
      }
      const v = value as LockValues['safety']
      const [s] = await db.select({ wait: servers.newMemberWaitMinutes, rules: servers.safetyRules }).from(servers).where(eq(servers.id, serverId)).limit(1)
      if (!s) break
      const raise = s.wait < v.newMemberWaitMinutes
      const raid = v.raid && !raidRulesOf(s.rules).autoLockdown
      if (!raise && !raid) break
      await db.update(servers).set({
        ...(raise && { newMemberWaitMinutes: v.newMemberWaitMinutes }),
        ...(raid && { safetyRules: { ...s.rules, raid: { ...s.rules?.raid, autoLockdown: true } } }),
        updatedAt: new Date(),
      }).where(eq(servers.id, serverId))
      if (raise) await waitsChanged(fastify, serverId)
      await announceSafety(fastify, serverId)
      break
    }
    case 'onboarding': {
      const v = value as LockValues['onboarding']
      await db.update(servers).set({ onboardingEnabled: true, ...(v.rulesRequired && { rulesRequired: true }), updatedAt: new Date() }).where(eq(servers.id, serverId))
      break
    }
    // (posting paused, 0.9.21: nothing to change; every post is refused while the lock is there, lib/safety's pausedIn.
    // A slow mode floor: channels keep their own; posting waits the longer of the two, lib/safety's posted)
    case 'icon':
    case 'theme':
    case 'posting':
    case 'slowMode':
      break
  }
}

/** The servers a lock reaches: one, or every server without its own lock for that key (every server for AT_LEAST's keys). */
async function reached(db: Db, serverId: string | null, key: LockKey) {
  const all = await db.select({ id: servers.id, name: servers.name, ownerId: servers.ownerId }).from(servers)
    .where(serverId ? eq(servers.id, serverId) : sql`true`)
  if (serverId) return all
  // A lock that asks for "at least" (0.9.21) reaches every server, its own lock or not: the stricter of the two holds, so
  // every server is told and audited
  if (AT_LEAST[key]) return all
  const own = new Set((await db.select({ serverId: settingLocks.serverId }).from(settingLocks).where(and(eq(settingLocks.key, key), sql`${settingLocks.serverId} is not null`))).map((r) => r.serverId!))
  return all.filter((s) => !own.has(s.id))
}

/**
 * An Admin sets a lock (for a server, or for every server) and it's put
 * into effect at once: audited on the instance and in each server, and
 * each server's Principal is told.
 */
export async function setLock(fastify: FastifyInstance, actor: { id: string; name: string }, serverId: string | null, key: LockKey, raw: unknown, reason: string | null) {
  const parsed = LockValueSchemas[key].safeParse(raw)
  if (!parsed.success) return { error: parsed.error.flatten() }
  const value = (key === 'safety' ? await keptSafety(fastify.db, serverId, parsed.data as LockValues['safety']) : parsed.data) as LockValue
  const db = fastify.db
  const [existing] = await db.select({ id: settingLocks.id }).from(settingLocks)
    .where(and(eq(settingLocks.key, key), serverId ? eq(settingLocks.serverId, serverId) : isNull(settingLocks.serverId))).limit(1)
  if (existing) await db.update(settingLocks).set({ value: value as Record<string, unknown>, reason, lockedBy: actor.id, updatedAt: new Date() }).where(eq(settingLocks.id, existing.id))
  else await db.insert(settingLocks).values({ serverId, key, value: value as Record<string, unknown>, reason, lockedBy: actor.id })
  forgetLocks()
  const affected = await reached(db, serverId, key)
  for (const s of affected) {
    await enforce(fastify, s.id, key, value, !serverId)
    await auditServer(db, { actorId: actor.id, serverId: s.id, category: 'servers', action: 'lock.set', details: { key, value, reason, everyServer: !serverId } })
    const why = reasonInSentence(reason)
    await notify(fastify, s.ownerId, (t) => (why ? t(LOCK_NOTICES[key][1], { ...noticeValues(key, value, t), server: s.name, reason: why }) : t(LOCK_NOTICES[key][0], { ...noticeValues(key, value, t), server: s.name })), 'settings-locked', noticeSubject.server(s.id, key))
  }
  await audit(db, { actorId: actor.id, category: 'servers', action: 'instance.lock', details: { key, value, reason, server: serverId ? affected[0]?.name ?? serverId : null } })
  fastify.io.to(serverId ? serverRoom(serverId) : affected.map((s) => serverRoom(s.id))).emit(SocketEvents.SERVER_LOCKS, { serverId })
  return { ok: true as const }
}

/** An Admin removes a lock. The setting stays as it is, changeable again. */
export async function clearLock(fastify: FastifyInstance, actor: { id: string; name: string }, serverId: string | null, key: LockKey) {
  const db = fastify.db
  const removed = await db.delete(settingLocks)
    .where(and(eq(settingLocks.key, key), serverId ? eq(settingLocks.serverId, serverId) : isNull(settingLocks.serverId))).returning({ id: settingLocks.id })
  if (!removed.length) return false
  forgetLocks()
  const affected = await reached(db, serverId, key)
  for (const s of affected) {
    await auditServer(db, { actorId: actor.id, serverId: s.id, category: 'servers', action: 'lock.clear', details: { key, everyServer: !serverId } })
    await notify(fastify, s.ownerId, (t) => t(LOCK_NOTICES[key][2], { server: s.name }), 'settings-locked', noticeSubject.server(s.id, key))
    // Safety settings kept on (0.9.21): a minimum lifted lets who is in a call go at once, and members hear the wait
    if (key === 'safety') {
      await waitsChanged(fastify, s.id)
      await announceSafety(fastify, s.id)
    }
  }
  await audit(db, { actorId: actor.id, category: 'servers', action: 'instance.unlock', details: { key, server: serverId ? affected[0]?.name ?? serverId : null } })
  fastify.io.to(serverId ? serverRoom(serverId) : affected.map((s) => serverRoom(s.id))).emit(SocketEvents.SERVER_LOCKS, { serverId })
  return true
}

/** A lock's notice to a server's Principal, each whole (0.9.20): locked with or without the Admin's reason, unlocked */
const LOCK_NOTICES: Record<LockKey, [locked: string, lockedWhy: string, unlocked: string]> = {
  name: [tk("An instance Admin locked a setting of {{server}}: the name. Server settings shows what's locked.", FILLED_IN_LATER), tk("An instance Admin locked a setting of {{server}}: the name ({{reason}}). Server settings shows what's locked.", FILLED_IN_LATER), tk('An instance Admin unlocked a setting of {{server}}: the name.', FILLED_IN_LATER)],
  icon: [tk("An instance Admin locked a setting of {{server}}: the icon. Server settings shows what's locked.", FILLED_IN_LATER), tk("An instance Admin locked a setting of {{server}}: the icon ({{reason}}). Server settings shows what's locked.", FILLED_IN_LATER), tk('An instance Admin unlocked a setting of {{server}}: the icon.', FILLED_IN_LATER)],
  invites: [tk("An instance Admin locked a setting of {{server}}: invites. Server settings shows what's locked.", FILLED_IN_LATER), tk("An instance Admin locked a setting of {{server}}: invites ({{reason}}). Server settings shows what's locked.", FILLED_IN_LATER), tk('An instance Admin unlocked a setting of {{server}}: invites.', FILLED_IN_LATER)],
  video: [tk("An instance Admin locked a setting of {{server}}: voice and video. Server settings shows what's locked.", FILLED_IN_LATER), tk("An instance Admin locked a setting of {{server}}: voice and video ({{reason}}). Server settings shows what's locked.", FILLED_IN_LATER), tk('An instance Admin unlocked a setting of {{server}}: voice and video.', FILLED_IN_LATER)],
  files: [tk("An instance Admin locked a setting of {{server}}: files and links. Server settings shows what's locked.", FILLED_IN_LATER), tk("An instance Admin locked a setting of {{server}}: files and links ({{reason}}). Server settings shows what's locked.", FILLED_IN_LATER), tk('An instance Admin unlocked a setting of {{server}}: files and links.', FILLED_IN_LATER)],
  onboarding: [tk("An instance Admin locked a setting of {{server}}: onboarding. Server settings shows what's locked.", FILLED_IN_LATER), tk("An instance Admin locked a setting of {{server}}: onboarding ({{reason}}). Server settings shows what's locked.", FILLED_IN_LATER), tk('An instance Admin unlocked a setting of {{server}}: onboarding.', FILLED_IN_LATER)],
  theme: [tk("An instance Admin locked a setting of {{server}}: the theme. Server settings shows what's locked.", FILLED_IN_LATER), tk("An instance Admin locked a setting of {{server}}: the theme ({{reason}}). Server settings shows what's locked.", FILLED_IN_LATER), tk('An instance Admin unlocked a setting of {{server}}: the theme.', FILLED_IN_LATER)],
  posting: [tk("An instance Admin paused posting in {{server}}. Server settings shows what's locked.", FILLED_IN_LATER), tk("An instance Admin paused posting in {{server}} ({{reason}}). Server settings shows what's locked.", FILLED_IN_LATER), tk('An instance Admin unpaused posting in {{server}}.', FILLED_IN_LATER)],
  mentions: [tk("An instance Admin locked a setting of {{server}}: mentions of everyone. Server settings shows what's locked.", FILLED_IN_LATER), tk("An instance Admin locked a setting of {{server}}: mentions of everyone ({{reason}}). Server settings shows what's locked.", FILLED_IN_LATER), tk('An instance Admin unlocked a setting of {{server}}: mentions of everyone.', FILLED_IN_LATER)],
  safety: [tk("An instance Admin locked a setting of {{server}}: its safety settings, kept on. Server settings shows what's locked.", FILLED_IN_LATER), tk("An instance Admin locked a setting of {{server}}: its safety settings, kept on ({{reason}}). Server settings shows what's locked.", FILLED_IN_LATER), tk('An instance Admin unlocked a setting of {{server}}: its safety settings.', FILLED_IN_LATER)],
  slowMode: [tk("An instance Admin locked a setting of {{server}}: a slow mode floor of {{length}}. Server settings shows what's locked.", FILLED_IN_LATER), tk("An instance Admin locked a setting of {{server}}: a slow mode floor of {{length}} ({{reason}}). Server settings shows what's locked.", FILLED_IN_LATER), tk('An instance Admin unlocked a setting of {{server}}: the slow mode floor.', FILLED_IN_LATER)],
}

/** What a lock's notice names besides the server (0.9.21): a slow mode floor's length, in the Principal's words */
function noticeValues(key: LockKey, value: LockValue, t: Translate): Record<string, string> {
  if (key === 'slowMode') return { length: secondsText((value as LockValues['slowMode']).seconds, t) }
  return {}
}

/** For rows that outlive their server: never, the column cascades; kept for the unique index's sentinel. */
export const NIL_SERVER = NIL
void inArray
