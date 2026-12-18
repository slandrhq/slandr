import { and, eq, gt, inArray, sql, type SQL } from 'drizzle-orm'
import { ALL_PERMISSIONS, EVERYONE_ROLE, InstancePermissions, Permissions, hasInstanceAccess, hasPermission, type ChannelType, type InstanceAccess, type Permission, type ServerLocks, tk } from '@slandr/shared'
import { adminViews, channelModerators, channelOverrides, channels, dmParticipants, memberRoles, roles, serverMembers, servers, session, type getDb, user } from '../db/index.js'
import { getInstanceAccess } from './instanceAccess.js'
import { applyOverrides, bitSql, everyoneRoleId, overrideSource, overridesOf, roleIdsOf, seenByWholeServer, viewSql, type OverrideRow } from './overrides.js'
import { isTokenActive, tokenIdOf } from './bots.js'
import { locksFor, locksForMany, withheldFrom } from './locks.js'

type Db = ReturnType<typeof getDb>

/**
 * Who may do what in a server: every route and socket handler asks here,
 * so the rules live in one place.
 *
 * What someone can do is worked out in layers, each over the one before:
 *  1. The Principal (the server's owner) holds every permission. Being the
 *     Principal is a column on the server, not a role, so it can't be edited
 *     away or handed out by mistake; it moves only by a transfer.
 *  2. A member holds their roles' permissions, added together. A role only
 *     ever gives: there's no deny at this level.
 *  3. A channel's overrides (lib/overrides.ts) then allow or deny, for
 *     @everyone, for roles, for one person. They don't hold back the
 *     Principal, an Administrator or an Admin looking in.
 *  4. A channel's moderators always see it, and delete and pin there.
 *  5. What an instance Admin has locked (lib/locks.ts) is withheld from
 *     everyone, the Principal included: the instance overrides a server, never
 *     the other way round. It's taken off in can(), so check with can()
 *     and effectivePermissions(), not the raw bits.
 *
 * Rank is separate from permissions: holding Manage roles or Kick lets you
 * act only on roles and people below your own highest role, and switch only
 * permissions you hold, and give only roles whose permissions you hold
 * (outranks, canChangeBits, mayGive). Without it, anyone with
 * Manage roles could make themselves an Administrator.
 *
 * No access is answered as "not found" (null here, 404 in routes), never
 * "forbidden": a server or channel someone can't see shouldn't be shown to
 * exist. A direct message is its people's alone; no instance permission
 * opens one.
 *
 * Lists can't ask per row, so the same rules are written again as SQL
 * (visibleChannelsSql, seesChannelSql, overrides' viewSql). A change to who
 * sees a channel has to be made in both.
 */

export interface ServerAccess {
  isOwner: boolean
  // 64-bit (0.7.5)
  permissions: bigint
  // Position of their highest role (0 = only @everyone). The owner (the
  // server's Principal) outranks every role: Infinity.
  rank: number
  // Not a member: an instance Admin looking in (6.3), read-only or as a
  // moderator. They outrank every role but not the Principal.
  adminView?: AdminViewMode
  // Settings locked by an instance Admin (0.9.0): bits nobody here holds,
  // the Principal included, whatever their roles or a channel's overrides say
  withheld?: bigint
}

export type AdminViewMode = 'view' | 'moderate'

// What each admin view may do in the server: 'view' reads what a member who
// sees every channel reads and changes nothing; 'moderate' acts by the
// permissions listed here, like a member who held them. Nothing asks
// whether an admin view exists to let it do more: a check asks can(), so
// the mode decides.
const ADMIN_VIEW_PERMISSIONS: Record<AdminViewMode, bigint> = {
  view: Permissions.VIEW_CHANNEL | Permissions.READ_HISTORY,
  moderate: Permissions.VIEW_CHANNEL | Permissions.READ_HISTORY | Permissions.SEND_MESSAGES | Permissions.MENTION_EVERYONE |
    Permissions.MANAGE_MESSAGES | Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS |
    // 0.9.11: what stood under those until then
    Permissions.SEND_IN_THREADS | Permissions.ADD_REACTIONS | Permissions.MANAGE_THREADS | Permissions.TIMEOUT_MEMBERS,
}

/** The instance permission a look of each kind needs: when it is opened, and at every request after. */
export const adminViewNeeds = (mode: AdminViewMode) => (mode === 'moderate' ? InstancePermissions.MODERATE_SERVERS : InstancePermissions.VIEW_SERVERS)

/** Whether a look still stands: its time isn't up, and its holder still holds the instance permission it needs. */
export const adminViewStands = (view: { mode: string; expiresAt: Date }, instance: InstanceAccess | null) =>
  view.expiresAt.getTime() > Date.now() && hasInstanceAccess(instance, adminViewNeeds(view.mode as AdminViewMode))

/**
 * An instance Admin's active view of a server they aren't in, if they still
 * hold the instance permission it needs. (A moderator's look whose holder
 * lost Moderate servers is over; it doesn't become a read-only one.) What
 * the server's locks withhold is withheld from the look as from a member
 * (0.10.0: before, a moderating look kept Mention everyone under the
 * Mentions lock).
 */
async function adminViewAccess(db: Db, userId: string, serverId: string, locks: ServerLocks): Promise<ServerAccess | null> {
  const [view] = await db
    .select({ mode: adminViews.mode, expiresAt: adminViews.expiresAt })
    .from(adminViews)
    .where(and(eq(adminViews.userId, userId), eq(adminViews.serverId, serverId), gt(adminViews.expiresAt, new Date())))
    .limit(1)
  if (!view) return null
  const mode = view.mode as AdminViewMode
  if (!adminViewStands(view, await getInstanceAccess(db, userId))) return null
  const permissions = ADMIN_VIEW_PERMISSIONS[mode]
  return { isOwner: false, permissions, rank: Number.MAX_SAFE_INTEGER, adminView: mode, withheld: withheldFrom(locks, permissions, false) }
}

/** The servers someone is looking into, and how: only the looks that still stand. */
export async function openAdminViews(db: Db, userId: string): Promise<{ serverId: string; mode: AdminViewMode }[]> {
  const rows = await db
    .select({ serverId: adminViews.serverId, mode: adminViews.mode, expiresAt: adminViews.expiresAt })
    .from(adminViews)
    .where(and(eq(adminViews.userId, userId), gt(adminViews.expiresAt, new Date())))
  if (!rows.length) return []
  const instance = await getInstanceAccess(db, userId)
  return rows.filter((v) => adminViewStands(v, instance)).map((v) => ({ serverId: v.serverId, mode: v.mode as AdminViewMode }))
}

/**
 * Whether someone is in a channel's server only as an instance Admin
 * looking in read-only. Nobody there is shown them: typing included, which
 * asks no permission of a member. One small query, for the socket.
 */
export async function looksOnlyAt(db: Db, userId: string, channelId: string): Promise<boolean> {
  const [row] = await db
    .select({ serverId: adminViews.serverId })
    .from(adminViews)
    .innerJoin(channels, eq(channels.serverId, adminViews.serverId))
    .where(and(
      eq(channels.id, channelId), eq(adminViews.userId, userId), eq(adminViews.mode, 'view'),
      sql`not exists (select 1 from ${serverMembers} where ${serverMembers.serverId} = ${adminViews.serverId} and ${serverMembers.userId} = ${userId})`,
    ))
    .limit(1)
  return !!row
}

export interface ChannelAccess extends ServerAccess {
  // serverId is null for a direct message (2.3)
  // isGroup: a group DM (2.8), which has up to 10 people
  channel: { id: string; serverId: string | null; isPrivate: boolean; isGroup: boolean; type?: ChannelType; parentId?: string | null; permissionsSynced?: boolean }
  // A moderator of this channel: deletes anyone's messages here (4.1)
  moderator: boolean
  // A direct message you're one of the two people in
  dm?: boolean
}

/** A server channel's access (its serverId is known to be set). */
export type ServerChannelAccess = ChannelAccess & { channel: { serverId: string } }

/** Whether an account has answered that it is 18 or older (a bot is taken as its owner's business). */
export async function saidAdult(db: Db, userId: string) {
  const [u] = await db.select({ adult: user.adult, isBot: user.isBot }).from(user).where(eq(user.id, userId)).limit(1)
  return !!u && (u.adult === true || u.isBot)
}

/** The same as a condition on "channels", for lists that mustn't reach into an age-restricted channel: search, who is in voice. */
export function ageOpenSql(userId: string) {
  return sql`(not "channels"."age_restricted" or exists (select 1 from "user" au where au.id = ${userId} and (au.adult is true or au.is_bot)))`
}

// What each of a DM's two people may do in it.
const DM_PERMISSIONS = Permissions.VIEW_CHANNEL | Permissions.READ_HISTORY | Permissions.SEND_MESSAGES | Permissions.ADD_REACTIONS

/**
 * What a user can do in a server, or null if the server doesn't exist or
 * they aren't a member. Callers should treat null as "not found" rather than
 * "forbidden" so the answer doesn't reveal that the server exists.
 *
 * The owner implicitly holds every permission (same as Discord).
 */
export async function getServerAccess(db: Db, userId: string, serverId: string): Promise<ServerAccess | null> {
  const [server] = await db
    .select({ ownerId: servers.ownerId })
    .from(servers)
    .where(eq(servers.id, serverId))
    .limit(1)
  if (!server) return null
  const locks = await locksFor(db, serverId)
  if (server.ownerId === userId) return { isOwner: true, permissions: ALL_PERMISSIONS, rank: Infinity, withheld: withheldFrom(locks, ALL_PERMISSIONS, true) }

  const [membership] = await db
    .select({ userId: serverMembers.userId })
    .from(serverMembers)
    .where(and(eq(serverMembers.userId, userId), eq(serverMembers.serverId, serverId)))
    .limit(1)
  if (!membership) return adminViewAccess(db, userId, serverId, locks)

  // Combine all role permission bits with bitwise OR.
  const rows = await db
    .select({ permissions: roles.permissions, position: roles.position })
    .from(memberRoles)
    .innerJoin(roles, eq(memberRoles.roleId, roles.id))
    .where(and(eq(memberRoles.userId, userId), eq(memberRoles.serverId, serverId)))

  const permissions = rows.reduce((acc, row) => acc | row.permissions, 0n)
  return {
    isOwner: false,
    permissions,
    rank: rows.reduce((acc, row) => Math.max(acc, row.position), 0),
    withheld: withheldFrom(locks, permissions, false),
  }
}

/**
 * What someone can do in each server they're in, as getServerAccess says it
 * one server at a time (0.9.14, for Home's lists across all of them): one
 * query for the memberships with their roles' bits added up, and one read
 * of the locks. Only the servers they're a member of, not those an Admin
 * looks into; with `onlyServerId`, that one (if they're in it).
 */
export async function memberAccesses(db: Db, userId: string, onlyServerId?: string): Promise<Map<string, ServerAccess>> {
  const { rows } = await db.execute<{ server_id: string; owner_id: string; permissions: string | null; rank: number | null }>(sql`
    select m.server_id, s.owner_id, bit_or(r.permissions)::text as permissions, max(r.position) as rank
    from server_members m
    join servers s on s.id = m.server_id
    left join member_roles mr on mr.user_id = m.user_id and mr.server_id = m.server_id
    left join roles r on r.id = mr.role_id
    where m.user_id = ${userId}${onlyServerId ? sql` and m.server_id = ${onlyServerId}::uuid` : sql``}
    group by m.server_id, s.owner_id`)
  const locks = await locksForMany(db, rows.map((r) => r.server_id))
  const out = new Map<string, ServerAccess>()
  for (const r of rows) {
    const held = locks.get(r.server_id)!
    if (r.owner_id === userId) {
      out.set(r.server_id, { isOwner: true, permissions: ALL_PERMISSIONS, rank: Infinity, withheld: withheldFrom(held, ALL_PERMISSIONS, true) })
      continue
    }
    const permissions = BigInt(r.permissions ?? '0')
    out.set(r.server_id, { isOwner: false, permissions, rank: Math.max(0, Number(r.rank ?? 0)), withheld: withheldFrom(held, permissions, false) })
  }
  return out
}

/**
 * Resolves a channel and what the user can do in it, or null if the channel
 * doesn't exist, the user isn't a member of its server, or they can't see it.
 *
 * The channel's permissions (0.7.5) apply here, so every caller picks them
 * up: @everyone's, their roles' and their own overrides on top of what their
 * roles give them server-wide. The Principal, Administrators and Admins looking
 * in aren't held back by them.
 */
export async function getChannelAccess(db: Db, userId: string, channelId: string): Promise<ChannelAccess | null> {
  const [channel] = await db
    .select({ id: channels.id, serverId: channels.serverId, isPrivate: channels.isPrivate, isGroup: channels.isGroup, type: channels.type,
      parentId: channels.parentId, permissionsSynced: channels.permissionsSynced, ageRestricted: channels.ageRestricted })
    .from(channels)
    .where(eq(channels.id, channelId))
    .limit(1)
  if (!channel) return null
  // An age-restricted channel (0.9.12) is closed to an account that hasn't said it is 18 or older: to everyone
  // alike, the Principal and an Admin looking in included. Its name still shows in the channel list, with the question.
  if (channel.ageRestricted && !(await saidAdult(db, userId))) return null

  // A direct message: only its people, nobody else, not even Admins.
  if (!channel.serverId) {
    const [me] = await db
      .select({ userId: dmParticipants.userId })
      .from(dmParticipants)
      .where(and(eq(dmParticipants.channelId, channelId), eq(dmParticipants.userId, userId)))
      .limit(1)
    if (!me) return null
    return { isOwner: false, permissions: DM_PERMISSIONS, rank: 0, channel, moderator: false, dm: true }
  }

  const access = await getServerAccess(db, userId, channel.serverId)
  if (!access) return null
  const [mod] = await db
    .select({ userId: channelModerators.userId })
    .from(channelModerators)
    .where(and(eq(channelModerators.channelId, channelId), eq(channelModerators.userId, userId)))
    .limit(1)
  const moderator = !!mod
  let permissions = access.permissions
  if (!access.isOwner && !access.adminView && !can(access, Permissions.ADMINISTRATOR)) {
    const rows = await overridesOf(db, overrideSource(channel))
    if (rows.length) {
      permissions = applyOverrides(permissions, rows, {
        userId, everyoneRoleId: await everyoneRoleId(db, channel.serverId), roleIds: await roleIdsOf(db, userId, channel.serverId),
      })
    }
  }
  // A channel they can't see is invisible, like one that doesn't exist.
  // Those who manage channels, and its moderators, always see it.
  if (!hasPermission(permissions, Permissions.VIEW_CHANNEL) && !moderator && !seesEveryChannel(access)) return null
  if (moderator || seesEveryChannel(access)) permissions |= Permissions.VIEW_CHANNEL
  return {
    ...access,
    // A channel moderator deletes and pins anyone's messages here.
    permissions: moderator ? permissions | Permissions.MANAGE_MESSAGES | Permissions.PIN_MESSAGES : permissions,
    channel,
    moderator,
  }
}

/**
 * What someone effectively holds in each of a server's channels (0.9.11), for
 * the channel list: the same answer getChannelAccess gives one at a time
 * (overrides, a channel moderator's two, what a lock withholds), worked out
 * for all of them from one read of the server's overrides. The app draws a
 * read-only channel's bar from it, and a bot knows where it may post.
 */
export async function channelPermissionsOf(
  db: Db, userId: string, serverId: string, access: ServerAccess,
  list: { id: string; parentId: string | null; permissionsSynced: boolean; moderator: boolean }[],
): Promise<Map<string, bigint>> {
  return channelPermissionsIn(db, userId, new Map([[serverId, access]]), list.map((c) => ({ ...c, serverId })))
}

/**
 * The same for channels of several servers at once (0.9.14, Home's count of
 * held messages), each by what the person can do in its server: one read of
 * the overrides that apply, of the servers' @everyone roles and of the
 * person's roles, whatever the number of servers.
 */
export async function channelPermissionsIn(
  db: Db, userId: string, accesses: Map<string, ServerAccess>,
  list: { id: string; serverId: string | null; parentId: string | null; permissionsSynced: boolean; moderator: boolean }[],
): Promise<Map<string, bigint>> {
  const out = new Map<string, bigint>()
  const free = (access: ServerAccess) => access.isOwner || !!access.adminView || can(access, Permissions.ADMINISTRATOR)
  const ruled = list.filter((c) => c.serverId && accesses.has(c.serverId) && !free(accesses.get(c.serverId)!))
  const bySource = new Map<string, OverrideRow[]>()
  const everyoneOf = new Map<string, string>(), rolesOf = new Map<string, Set<string>>()
  if (ruled.length) {
    const rows = await db
      .select({ channelId: channelOverrides.channelId, kind: channelOverrides.kind, subjectId: channelOverrides.subjectId, allow: channelOverrides.allow, deny: channelOverrides.deny })
      .from(channelOverrides).where(inArray(channelOverrides.channelId, [...new Set(ruled.map(overrideSource))]))
    for (const r of rows) bySource.set(r.channelId, [...(bySource.get(r.channelId) ?? []), r])
    const servers = [...new Set(ruled.filter((c) => bySource.has(overrideSource(c))).map((c) => c.serverId!))]
    if (servers.length) {
      const [everyone, mine] = await Promise.all([
        db.select({ id: roles.id, serverId: roles.serverId }).from(roles).where(and(inArray(roles.serverId, servers), eq(roles.name, EVERYONE_ROLE), eq(roles.position, 0))),
        db.select({ id: memberRoles.roleId, serverId: memberRoles.serverId }).from(memberRoles).where(and(eq(memberRoles.userId, userId), inArray(memberRoles.serverId, servers))),
      ])
      for (const r of everyone) if (!everyoneOf.has(r.serverId)) everyoneOf.set(r.serverId, r.id)
      for (const r of mine) rolesOf.set(r.serverId, (rolesOf.get(r.serverId) ?? new Set()).add(r.id))
    }
  }
  for (const c of list) {
    const access = c.serverId ? accesses.get(c.serverId) : undefined
    if (!access) continue
    let p = access.isOwner || can(access, Permissions.ADMINISTRATOR) ? ALL_PERMISSIONS : access.permissions
    const rows = free(access) ? undefined : bySource.get(overrideSource(c))
    if (rows?.length) p = applyOverrides(p, rows, { userId, everyoneRoleId: everyoneOf.get(c.serverId!) ?? null, roleIds: rolesOf.get(c.serverId!) ?? new Set() })
    if (c.moderator || seesEveryChannel(access)) p |= Permissions.VIEW_CHANNEL
    if (c.moderator) p |= Permissions.MANAGE_MESSAGES | Permissions.PIN_MESSAGES
    out.set(c.id, p & ~(access.withheld ?? 0n))
  }
  return out
}

/**
 * Who sees every channel, private ones included (4.1): the Principal, anyone
 * who can manage channels (or is an administrator), and instance Admins
 * looking in (6.3).
 */
export function seesEveryChannel(access: ServerAccess) {
  return access.isOwner || !!access.adminView || can(access, Permissions.MANAGE_CHANNELS)
}

/**
 * The channels of a server they can see, as a condition on "channels"
 * (0.7.5): View channel after the channel's permissions (or its category's,
 * when synced), or moderating it; every one for those who see every channel.
 */
export function visibleChannelsSql(access: ServerAccess, userId: string, serverId: string) {
  if (seesEveryChannel(access) || can(access, Permissions.ADMINISTRATOR)) return sql`"channels"."server_id" = ${serverId}`
  const baseView = can(access, Permissions.VIEW_CHANNEL) ? sql`true` : sql`false`
  // i18n-english: SQL
  return sql`"channels"."server_id" = ${serverId} and (
    exists (select 1 from channel_moderators cm where cm.channel_id = "channels"."id" and cm.user_id = ${userId})
    or ${viewSql(userId, serverId, baseView)}
  )`
}

/**
 * The channels of a server whose messages they can read (0.10.0, for search): those visibleChannelsSql lists, where
 * Read history also holds after the channel's permissions, as getChannelAccess and can() answer one at a time. Every
 * one for the Principal, an Administrator and an Admin looking in (overrides don't hold them back, and both looks
 * read); a channel's moderators and those who manage channels see every channel they moderate or manage, but read one
 * only where Read history holds. Before, search asked Read history server-wide alone: a channel's deny didn't count,
 * nor did a channel's allow for someone whose roles give neither View nor Read history server-wide.
 */
export function readableChannelsSql(access: ServerAccess, userId: string, serverId: string) {
  if (access.isOwner || access.adminView || can(access, Permissions.ADMINISTRATOR)) {
    return can(access, Permissions.READ_HISTORY) ? sql`"channels"."server_id" = ${serverId}` : sql`false`
  }
  const baseRead = can(access, Permissions.READ_HISTORY) ? sql`true` : sql`false`
  return sql`(${visibleChannelsSql(access, userId, serverId)}) and ${bitSql(Permissions.READ_HISTORY, userId, serverId, baseRead)}`
}

/**
 * visibleChannelsSql for several servers at once (0.9.14), each by what
 * someone can do there: the channels of these servers they can see.
 */
export function visibleChannelsInSql(accesses: Map<string, ServerAccess>, userId: string): SQL {
  const every: string[] = [], each: SQL[] = []
  for (const [serverId, access] of accesses) {
    if (seesEveryChannel(access) || can(access, Permissions.ADMINISTRATOR)) every.push(serverId)
    else each.push(sql`(${visibleChannelsSql(access, userId, serverId)})`)
  }
  if (every.length) each.unshift(inArray(channels.serverId, every))
  return each.length ? sql`(${sql.join(each, sql` or `)})` : sql`false`
}

/**
 * Whether a member (the row aliased `m`, with `s.owner_id` the server's
 * Principal) can see the channel aliased `ch`, as SQL for list queries: the
 * Principal, those who manage channels or administer, the channel's
 * moderators, and whoever the overrides let see it over what their roles
 * give (the same rule as getChannelAccess).
 */
export function seesChannelSql(m: string, ownerId: string, ch: string): SQL {
  const me = sql.raw(`${m}.user_id`), srv = sql.raw(`${m}.server_id`), owner = sql.raw(ownerId), c = sql.raw(ch)
  const sees = Permissions.MANAGE_CHANNELS | Permissions.ADMINISTRATOR
  return sql`(
    ${owner} = ${me}
    or exists (select 1 from channel_moderators cm where cm.channel_id = ${c}.id and cm.user_id = ${me})
    or exists (select 1 from member_roles mr join roles r on r.id = mr.role_id
      where mr.user_id = ${me} and mr.server_id = ${srv} and (r.permissions & ${sees}) <> 0)
    or ${viewSql(me, srv, sql`exists (select 1 from member_roles mr join roles r on r.id = mr.role_id
      where mr.user_id = ${me} and mr.server_id = ${srv} and (r.permissions & ${Permissions.VIEW_CHANNEL}) <> 0)`, ch)}
  )`
}

/**
 * Who can see a channel: a server's members for one every member sees
 * (seenByWholeServer); otherwise those let in plus those who see every
 * channel, worked out per person; for a direct message, its two people.
 */
export async function channelViewers(db: Db, channelId: string): Promise<string[]> {
  const [channel] = await db.select({ id: channels.id, serverId: channels.serverId, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced })
    .from(channels).where(eq(channels.id, channelId)).limit(1)
  if (!channel) return []
  // A direct message: its two people.
  if (!channel.serverId) {
    return (await db.select({ userId: dmParticipants.userId }).from(dmParticipants).where(eq(dmParticipants.channelId, channelId))).map((p) => p.userId)
  }
  // Every member sees it (nobody's View is denied here, and @everyone holds View): the whole server.
  if (await seenByWholeServer(db, { ...channel, serverId: channel.serverId })) {
    return (await db.select({ userId: serverMembers.userId }).from(serverMembers).where(eq(serverMembers.serverId, channel.serverId))).map((m) => m.userId)
  }
  // Every member at once (0.9.0; it was one access check per member).
  const rows = await db.execute<{ user_id: string }>(sql`
    select m.user_id from server_members m
    join servers s on s.id = m.server_id
    join channels ch on ch.id = ${channelId}::uuid
    where m.server_id = ${channel.serverId}::uuid and ${seesChannelSql('m', 's.owner_id', 'ch')}`)
  return rows.rows.map((r) => r.user_id)
}

/**
 * Which of these members can see which of these channels of a server, as `userId:channelId` (0.10.0, for taking sockets
 * out of the rooms of channels their holders can no longer see): the rule getChannelAccess applies one at a time
 * (overrides, a category's when synced, a channel's moderators, those who see every channel, an 18+ channel only for
 * those who said they're 18), for every pair in one query. Members only: someone who isn't one (an instance Admin
 * looking in) is never in the answer, so callers ask getChannelAccess about them.
 */
export async function membersSeeing(db: Db, serverId: string, userIds: string[], channelIds: string[]): Promise<Set<string>> {
  if (!userIds.length || !channelIds.length) return new Set()
  const ids = (list: string[]) => sql`array(select jsonb_array_elements_text(${JSON.stringify(list)}::jsonb))::uuid[]`
  const { rows } = await db.execute<{ user_id: string; channel_id: string }>(sql`
    select m.user_id, ch.id as channel_id
    from server_members m
    join servers s on s.id = m.server_id
    join channels ch on ch.server_id = m.server_id and ch.id = any(${ids(channelIds)})
    where m.server_id = ${serverId}::uuid and m.user_id = any(array(select jsonb_array_elements_text(${JSON.stringify(userIds)}::jsonb)))
      and (not ch.age_restricted or exists (select 1 from "user" au where au.id = m.user_id and (au.adult is true or au.is_bot)))
      and ${seesChannelSql('m', 's.owner_id', 'ch')}`)
  return new Set(rows.map((r) => `${r.user_id}:${r.channel_id}`))
}

export function can(access: ServerAccess, permission: Permission): boolean {
  // What an instance Admin's lock withholds is never granted, not even by Administrator, the Principal's included
  // (0.9.21: before, Administrator answered yes to a withheld bit, so the Principal and anyone holding Administrator kept
  // Attach files under the Files lock and Video under the Voice and video lock). Of several bits asked, the withheld
  // ones don't count.
  const withheld = access.withheld ?? 0n
  const asked = permission & ~withheld
  if (!asked) return false
  return hasPermission(access.permissions & ~withheld, asked as Permission)
}

/**
 * For what a member does just by being one, or by having written
 * something, and so asks no permission of them: voting, taking a reaction
 * off, editing or deleting their own message. An instance Admin looking in
 * isn't a member, so they do it only when their view's mode holds the
 * permission nearest to it. A read-only look changes nothing, whatever its
 * holder once wrote there as a member or as a moderator.
 */
export function actsBy(access: ServerAccess, permission: Permission): boolean {
  return !access.adminView || can(access, permission)
}

/** What a read-only look is told when it tries. */
export const LOOKING_ONLY = tk('You’re looking in read-only, so nothing here can be changed.')

/** Every bit they effectively hold: all of them for the owner or an ADMINISTRATOR, less what a lock withholds. */
export function effectivePermissions(access: ServerAccess): bigint {
  return (can(access, Permissions.ADMINISTRATOR) ? ALL_PERMISSIONS : access.permissions) & ~(access.withheld ?? 0n)
}

/**
 * The rank rule: you can only edit, move, delete or hand out roles below your
 * own highest role (the owner outranks all of them)...
 */
export function outranks(access: ServerAccess, rolePosition: number): boolean {
  return rolePosition < access.rank
}

/** ...and only switch on or off permissions you hold yourself. */
export function canChangeBits(access: ServerAccess, before: bigint, after: bigint): boolean {
  return ((before ^ after) & ~effectivePermissions(access)) === 0n
}

/**
 * ...and give only a role whose permissions you hold yourself (0.9.21): its place alone let anyone with Manage roles
 * give themselves a new role holding Administrator, since a new role starts at the bottom. Judged without the locks:
 * a withheld bit is held by nobody, so the Principal, or whoever holds it by their roles, still gives a role that
 * had it before the lock (and the lock goes on withholding it from whoever is given the role).
 */
export function mayGive(access: ServerAccess, rolePermissions: bigint): boolean {
  return canChangeBits({ ...access, withheld: 0n }, 0n, rolePermissions)
}

/**
 * When a signed-in session runs out (0.10.0 F9a, for a socket's timer): its row's time, or null once it is gone. A
 * bot's or a demo account's token isn't a session and has none.
 */
export async function sessionExpiresAt(db: Db, sessionId: string): Promise<Date | null> {
  if (tokenIdOf(sessionId)) return null
  const [row] = await db.select({ expiresAt: session.expiresAt }).from(session).where(eq(session.id, sessionId)).limit(1)
  return row?.expiresAt ?? null
}

/**
 * Sockets authenticate once at connect time, so a session revoked afterwards
 * ("sign out of other sessions", account deletion) would otherwise keep a
 * live socket working. Check the session row before acting on socket events.
 */
export async function isSessionActive(db: Db, sessionId: string): Promise<boolean> {
  // A bot's connection (0.8.0) lives as long as its token does.
  const tokenId = tokenIdOf(sessionId)
  if (tokenId) return isTokenActive(db, tokenId)
  const [row] = await db
    .select({ id: session.id })
    .from(session)
    .where(and(eq(session.id, sessionId), gt(session.expiresAt, new Date())))
    .limit(1)
  return !!row
}
