import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm'
import { Permissions, EVERYONE_ROLE } from '@slandr/shared'
import { channelOverrides, channels, memberRoles, roles, type getDb } from '../db/index.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

export interface OverrideRow { kind: string; subjectId: string; allow: bigint; deny: bigint }

/**
 * Per-channel permissions (0.7.5). A channel synced with its category takes
 * the category's overrides; any other channel (or a category) its own.
 */
export const overrideSource = (c: { id: string; parentId: string | null; permissionsSynced: boolean }) =>
  c.permissionsSynced && c.parentId ? c.parentId : c.id

export async function overridesOf(db: Db | Tx, sourceId: string): Promise<OverrideRow[]> {
  return db.select({ kind: channelOverrides.kind, subjectId: channelOverrides.subjectId, allow: channelOverrides.allow, deny: channelOverrides.deny })
    .from(channelOverrides).where(eq(channelOverrides.channelId, sourceId))
}

/**
 * What someone can do in a channel: their server-wide permissions, then
 * @everyone's override, then their roles' (a deny beats an allow among
 * roles), then their own. The Principal and Administrators aren't held back
 * by overrides; callers handle them before this.
 */
export function applyOverrides(base: bigint, rows: OverrideRow[], who: { userId: string; everyoneRoleId: string | null; roleIds: Set<string> }): bigint {
  let p = base
  const everyone = who.everyoneRoleId ? rows.find((r) => r.kind === 'role' && r.subjectId === who.everyoneRoleId) : undefined
  if (everyone) p = (p & ~everyone.deny) | everyone.allow
  let allow = 0n, deny = 0n
  for (const r of rows) {
    if (r.kind !== 'role' || r.subjectId === who.everyoneRoleId || !who.roleIds.has(r.subjectId)) continue
    allow |= r.allow
    deny |= r.deny
  }
  p = (p | allow) & ~deny
  const own = rows.find((r) => r.kind === 'user' && r.subjectId === who.userId)
  if (own) p = (p & ~own.deny) | own.allow
  return p
}

/** A server's @everyone role. */
export async function everyoneRoleId(db: Db | Tx, serverId: string): Promise<string | null> {
  const [row] = await db.select({ id: roles.id }).from(roles)
    .where(and(eq(roles.serverId, serverId), eq(roles.name, EVERYONE_ROLE), eq(roles.position, 0))).limit(1)
  return row?.id ?? null
}

/** The roles someone holds in a server. */
export async function roleIdsOf(db: Db | Tx, userId: string, serverId: string): Promise<Set<string>> {
  const rows = await db.select({ id: memberRoles.roleId }).from(memberRoles).where(and(eq(memberRoles.userId, userId), eq(memberRoles.serverId, serverId)))
  return new Set(rows.map((r) => r.id))
}

const VIEW = Permissions.VIEW_CHANNEL

/**
 * Whether someone holds one channel permission (`bit`) in a channel, as SQL over "channels" (or `ch`): its overrides
 * (or its category's, when synced) decide it on top of `base`, person first, then roles (a deny wins), then @everyone.
 * The same order as applyOverrides, for list queries (0.10.0: any bit, so search can ask Read history per channel).
 */
export function bitSql(bit: bigint, userId: string | SQL, serverId: SQL | string, base: SQL, ch = '"channels"'): SQL {
  const c = sql.raw(ch)
  const src = sql`(case when ${c}."permissions_synced" and ${c}."parent_id" is not null then ${c}."parent_id" else ${c}."id" end)`
  const srv = typeof serverId === 'string' ? sql`${serverId}::uuid` : serverId
  return sql`coalesce(
    (select case when (o.allow & ${bit}) <> 0 then true when (o.deny & ${bit}) <> 0 then false end
      from channel_overrides o where o.channel_id = ${src} and o.kind = 'user' and o.subject_id = ${userId}),
    (select case when bool_or((o.deny & ${bit}) <> 0) then false when bool_or((o.allow & ${bit}) <> 0) then true end
      from channel_overrides o
      join member_roles mr on mr.role_id::text = o.subject_id and mr.user_id = ${userId} and mr.server_id = ${srv}
      join roles r on r.id = mr.role_id
      where o.channel_id = ${src} and o.kind = 'role' and not (r.name = ${EVERYONE_ROLE} and r.position = 0)),
    (select case when (o.allow & ${bit}) <> 0 then true when (o.deny & ${bit}) <> 0 then false end
      from channel_overrides o join roles r on r.id::text = o.subject_id
      where o.channel_id = ${src} and o.kind = 'role' and r.server_id = ${srv} and r.name = ${EVERYONE_ROLE} and r.position = 0),
    ${base}
  )`
}

/** Whether someone may see a channel, as SQL: bitSql's View channel case. */
export const viewSql = (userId: string | SQL, serverId: SQL | string, baseView: SQL, ch = '"channels"'): SQL => bitSql(VIEW, userId, serverId, baseView, ch)

/** Someone's View channel can be denied here: who sees it is worked out per person. */
export async function viewRestricted(db: Db | Tx, channel: { id: string; parentId: string | null; permissionsSynced: boolean }) {
  const [row] = await db.select({ one: sql<number>`1` }).from(channelOverrides)
    .where(and(eq(channelOverrides.channelId, overrideSource(channel)), sql`(${channelOverrides.deny} & ${VIEW}) <> 0`)).limit(1)
  return !!row
}

/**
 * Every member of the channel's server sees it (0.10.0): nobody's View channel is denied there, and the server's
 * @everyone holds View channel, so every member does. Only then may who hears of it be the whole server; otherwise
 * (a private channel, or a server whose @everyone isn't given View, the "verified role" setup) it is worked out per
 * person, the rule getChannelAccess applies. Before, "no deny" alone counted, and a member whose roles give no View
 * heard of channels they can't open. One query.
 */
export async function seenByWholeServer(db: Db | Tx, channel: { id: string; serverId: string; parentId: string | null; permissionsSynced: boolean }) {
  const { rows } = await db.execute<{ whole: boolean }>(sql`select
    not exists (select 1 from channel_overrides o where o.channel_id = ${overrideSource(channel)}::uuid and (o.deny & ${VIEW}) <> 0)
    and exists (select 1 from roles r where r.server_id = ${channel.serverId}::uuid and r.name = ${EVERYONE_ROLE} and r.position = 0
      and (r.permissions & ${VIEW | Permissions.ADMINISTRATOR}) <> 0) as whole`)
  return rows[0]?.whole === true
}

/**
 * Whether @everyone is denied View channel here, on the channel or on the category whose permissions it follows: the
 * lock, worked out now rather than read from is_private (a channel made in or moved into a private category before
 * 1.0.0 was stored as public). Outgoing webhooks send such a channel's being made, changed or deleted only to webhooks
 * that tick it. A ban of one person, or a role denied View, doesn't count: who may see it is checked per person
 * (lib/outgoing.ts). True for a channel that isn't there.
 */
export async function shutToEveryone(db: Db | Tx, channelId: string) {
  const { rows } = await db.execute<{ shut: boolean }>(sql`select exists (select 1 from channel_overrides o
      join roles r on r.id::text = o.subject_id and r.server_id = c.server_id and r.name = ${EVERYONE_ROLE} and r.position = 0
    where o.kind = 'role' and o.channel_id = (case when c.permissions_synced and c.parent_id is not null then c.parent_id else c.id end)
      and (o.deny & ${VIEW}) <> 0) as shut
    from channels c where c.id = ${channelId}::uuid`)
  return rows[0]?.shut !== false
}

/**
 * Keep is_private (the lock beside a name) in step with the permissions:
 * @everyone is denied View channel, on the channel or (1.0.0) on the category
 * whose permissions it follows. For a category, its synced channels too.
 */
export async function refreshPrivacy(db: Db | Tx, channelId: string) {
  const [c] = await db.select({ id: channels.id, serverId: channels.serverId, type: channels.type, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced })
    .from(channels).where(eq(channels.id, channelId)).limit(1)
  if (!c?.serverId) return
  const everyone = await everyoneRoleId(db, c.serverId)
  const [row] = everyone ? await db.select({ deny: channelOverrides.deny }).from(channelOverrides)
    .where(and(eq(channelOverrides.channelId, overrideSource(c)), eq(channelOverrides.kind, 'role'), eq(channelOverrides.subjectId, everyone))).limit(1) : []
  const isPrivate = !!row && (row.deny & VIEW) !== 0n
  await db.update(channels).set({ isPrivate }).where(or(eq(channels.id, c.id), and(eq(channels.parentId, c.id), eq(channels.permissionsSynced, true))))
}

/**
 * Change one subject's override (an empty one is removed). A synced channel
 * first takes a copy of its category's overrides and stops being synced.
 */
export async function setOverride(db: Db | Tx, channelId: string, subject: { kind: 'role' | 'user'; subjectId: string }, allow: bigint, deny: bigint) {
  const [c] = await db.select({ id: channels.id, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced }).from(channels).where(eq(channels.id, channelId)).limit(1)
  if (!c) return
  if (c.permissionsSynced && c.parentId) await unsync(db, c.id, c.parentId)
  if (allow === 0n && deny === 0n) {
    await db.delete(channelOverrides).where(and(eq(channelOverrides.channelId, c.id), eq(channelOverrides.kind, subject.kind), eq(channelOverrides.subjectId, subject.subjectId)))
  } else {
    await db.insert(channelOverrides).values({ channelId: c.id, kind: subject.kind, subjectId: subject.subjectId, allow, deny })
      .onConflictDoUpdate({ target: [channelOverrides.channelId, channelOverrides.kind, channelOverrides.subjectId], set: { allow, deny, updatedAt: new Date() } })
  }
  await refreshPrivacy(db, c.id)
}

/** Stop following the category: the channel keeps a copy of its overrides. */
export async function unsync(db: Db | Tx, channelId: string, parentId: string) {
  const theirs = await overridesOf(db, parentId)
  await db.delete(channelOverrides).where(eq(channelOverrides.channelId, channelId))
  if (theirs.length) await db.insert(channelOverrides).values(theirs.map((o) => ({ channelId, ...o })))
  await db.update(channels).set({ permissionsSynced: false }).where(eq(channels.id, channelId))
}

/** Follow the category again: its own overrides go. */
export async function sync(db: Db | Tx, channelId: string) {
  await db.delete(channelOverrides).where(eq(channelOverrides.channelId, channelId))
  await db.update(channels).set({ permissionsSynced: true }).where(eq(channels.id, channelId))
  await refreshPrivacy(db, channelId)
}

/** Overrides naming these subjects, everywhere in a server (a role deleted, someone leaving). */
export async function dropOverridesFor(db: Db | Tx, serverId: string, kind: 'role' | 'user', subjectIds: string[]) {
  if (!subjectIds.length) return
  const inServer = db.select({ id: channels.id }).from(channels).where(eq(channels.serverId, serverId))
  const touched = await db.delete(channelOverrides)
    .where(and(eq(channelOverrides.kind, kind), inArray(channelOverrides.subjectId, subjectIds), inArray(channelOverrides.channelId, inServer)))
    .returning({ channelId: channelOverrides.channelId })
  for (const id of new Set(touched.map((t) => t.channelId))) await refreshPrivacy(db, id)
}

/**
 * Make a channel private or not (4.1): View channel denied for @everyone, or
 * no longer. The rest of @everyone's override stays as it was.
 */
export async function setPrivate(db: Db | Tx, channelId: string, serverId: string, isPrivate: boolean) {
  const everyone = await everyoneRoleId(db, serverId)
  if (!everyone) return
  const [c] = await db.select({ id: channels.id, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced }).from(channels).where(eq(channels.id, channelId)).limit(1)
  if (!c) return
  const current = (await overridesOf(db, overrideSource(c))).find((o) => o.kind === 'role' && o.subjectId === everyone) ?? { allow: 0n, deny: 0n }
  const deny = isPrivate ? current.deny | VIEW : current.deny & ~VIEW
  const allow = isPrivate ? current.allow & ~VIEW : current.allow
  await setOverride(db, channelId, { kind: 'role', subjectId: everyone }, allow, deny)
}

/**
 * Put a channel in a category, or take it out of every one (0.7.5). Synced,
 * it follows the category's permissions; otherwise it keeps what it had
 * (a copy of the old category's, if it was following that one).
 */
export async function moveToCategory(db: Db | Tx, channelId: string, parentId: string | null, synced: boolean) {
  const [c] = await db.select({ id: channels.id, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced }).from(channels).where(eq(channels.id, channelId)).limit(1)
  if (!c) return
  if (c.permissionsSynced && c.parentId && (!synced || !parentId)) await unsync(db, c.id, c.parentId)
  // Keeping its own permissions: said so on its row, in the same write. A channel in no category says "follows its
  // category" (the column's default), so in the new one its own would go unread, and a private channel open to whoever
  // sees the category (1.0.1; since 0.7.5)
  await db.update(channels).set({ parentId, ...(parentId && !synced && { permissionsSynced: false }) }).where(eq(channels.id, channelId))
  if (synced && parentId) await sync(db, channelId)
  else await refreshPrivacy(db, channelId)
}
