import type { FastifyInstance } from 'fastify'
import { and, eq, gt, inArray, isNull, sql, type SQL } from 'drizzle-orm'
import { MEMBER_BATCH_MAX, MEMBER_PAGE_MAX, MEMBER_SEARCH_MAX, type BannerDesign } from '@slandr/shared'
import { channels, memberRoles, roles, serverMembers, servers, user } from '../db/index.js'
import { PRESENCE_KEY, presenceFields, presenceOf } from '../socket/handlers/presence.js'
import { customStatusOf } from './profile.js'
import { avatarOf } from './avatar.js'
import { getChannelAccess, seesChannelSql } from './access.js'
import { seenByWholeServer } from './overrides.js'
import { holdsNul } from './longLists.js'

/**
 * A server's members (0.9.0: in pages, filtered, or by id), for the members
 * panel, the people cache in the app, name searches and the Members page.
 * The order is the panel's: the Principal, then by top role from the highest,
 * then by name; `after` is a cursor into it.
 */
export interface MemberQuery {
  ids?: string[]
  q?: string
  roleId?: string // a role's id, 'none' or 'master'
  channelId?: string // only those who can see this (private) channel
  online?: boolean // true: only those online now; false: only those not
  // Demo accounts (0.9.19): true, only them (the panel's own group); false, everyone but them, `total` too (the
  // members the panel counts); unset, everyone (Server settings → Members, the mention picker, ids)
  demo?: boolean
  after?: string
  limit?: number
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The query string of GET /members as a MemberQuery, or what's wrong with it. */
export function parseMemberQuery(q: Record<string, string | undefined>): MemberQuery | string {
  const out: MemberQuery = {}
  if (q.ids !== undefined) {
    const ids = q.ids.split(',').map((s) => s.trim()).filter(Boolean)
    if (ids.length === 0 || ids.length > MEMBER_BATCH_MAX) return `ids: 1 to ${MEMBER_BATCH_MAX}`
    out.ids = [...new Set(ids)]
  }
  if (q.q !== undefined) {
    const text = q.q.trim().toLowerCase()
    if (text.length > 64) return 'q: too long'
    out.q = text
  }
  if (q.roleId !== undefined) {
    if (q.roleId !== 'none' && q.roleId !== 'master' && !UUID.test(q.roleId)) return 'roleId: a role id, none or master'
    out.roleId = q.roleId
  }
  if (q.channelId !== undefined) {
    if (!UUID.test(q.channelId)) return 'channelId: a channel id'
    out.channelId = q.channelId
  }
  if (q.online !== undefined) {
    if (q.online !== '1' && q.online !== '0') return 'online: 1 or 0'
    out.online = q.online === '1'
  }
  if (q.demo !== undefined) {
    if (q.demo !== '1' && q.demo !== '0') return 'demo: 1 or 0'
    out.demo = q.demo === '1'
  }
  if (q.after !== undefined) {
    if (!decodeCursor(q.after)) return 'after: not a cursor from here'
    out.after = q.after
  }
  if (q.limit !== undefined) {
    const n = Number(q.limit)
    if (!Number.isInteger(n) || n < 1 || n > MEMBER_PAGE_MAX) return `limit: 1 to ${MEMBER_PAGE_MAX}`
    out.limit = n
  }
  return out
}

type Cursor = [ownerRank: number, top: number, name: string, id: string]
const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url')
function decodeCursor(s: string): Cursor | null {
  try {
    const c = JSON.parse(Buffer.from(s, 'base64url').toString())
    if (!Array.isArray(c) || c.length !== 4 || typeof c[0] !== 'number' || typeof c[1] !== 'number' || typeof c[2] !== 'string' || typeof c[3] !== 'string') return null
    // (nor one the database couldn't compare with, made by hand: 1.0.1)
    if (!Number.isInteger(c[0]) || !Number.isInteger(c[1]) || Math.max(Math.abs(c[0]), Math.abs(c[1])) > 2 ** 31 - 1 || holdsNul(c)) return null
    return c as Cursor
  } catch {
    return null
  }
}

/** Ids as one array parameter (drizzle spells a JS array out as a tuple). */
const idArray = (ids: string[]) => sql`string_to_array(${ids.join(',')}, ',')`

/** `%`, `_` and `\` in a search are letters, not wildcards. */
const likePrefix = (q: string) => q.replace(/[\\%_]/g, (ch) => `\\${ch}`) + '%'

/** Everyone with an open socket right now, from the presence hash. */
async function onlineIds(fastify: FastifyInstance): Promise<string[]> {
  const counts = await fastify.redis.hgetall(PRESENCE_KEY)
  return Object.entries(counts).filter(([, n]) => Number(n) > 0).map(([id]) => id)
}

export interface MemberList {
  members: Awaited<ReturnType<typeof membersById>>
  total: number
  next: string | null
}

/**
 * The members matching a query, a page at a time. `ids` and `q` answer at
 * once (no cursor); the rest page through the panel's order, and `total`
 * says how many match in all. `askerId` is who asks: `channelId` names the
 * viewers of a channel only to someone who sees it (0.10.0).
 */
export async function listMembers(fastify: FastifyInstance, serverId: string, query: MemberQuery, askerId: string): Promise<MemberList> {
  const [server] = await fastify.db.select({ ownerId: servers.ownerId }).from(servers).where(eq(servers.id, serverId)).limit(1)
  if (!server) return { members: [], total: 0, next: null }
  const owner = server.ownerId

  const where: SQL[] = [sql`sm.server_id = ${serverId}::uuid`, sql`u.deactivated_at is null`]
  let joins = sql``
  if (query.ids) where.push(sql`sm.user_id = any(${idArray(query.ids)})`)
  // By the start of any word in their name here ("Jade Ostrander" matches "os")
  if (query.q) where.push(sql`(lower(coalesce(sm.nickname, u.name)) like ${likePrefix(query.q)} or lower(coalesce(sm.nickname, u.name)) like ${'% ' + likePrefix(query.q)})`)
  if (query.roleId === 'master') where.push(sql`u.id = ${owner}`)
  else if (query.roleId === 'none') {
    where.push(sql`u.id <> ${owner}`, sql`t.top is null`)
  } else if (query.roleId) {
    where.push(sql`exists (select 1 from member_roles mr where mr.user_id = sm.user_id and mr.server_id = sm.server_id and mr.role_id = ${query.roleId}::uuid)`)
  }
  if (query.channelId) {
    const [channel] = await fastify.db
      .select({ id: channels.id, serverId: channels.serverId, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced })
      .from(channels).where(and(eq(channels.id, query.channelId), eq(channels.serverId, serverId))).limit(1)
    // A channel they can't see reads as one that isn't there (0.10.0: before, its viewers were named to anyone in the server)
    if (!channel || !(await getChannelAccess(fastify.db, askerId, channel.id))) return { members: [], total: 0, next: null }
    // One every member sees: everyone; any other: who the rule lets see it (0.10.0: "nobody's View is denied" alone
    // isn't every member, on a server whose @everyone isn't given View).
    if (!(await seenByWholeServer(fastify.db, { ...channel, serverId }))) {
      joins = sql`join servers s on s.id = sm.server_id join channels ch on ch.id = ${channel.id}::uuid`
      where.push(seesChannelSql('sm', 's.owner_id', 'ch'))
    }
  }
  if (query.online !== undefined) {
    const ids = await onlineIds(fastify)
    const connected = sql`(sm.user_id = any(${idArray(ids)}) and u.presence_status <> 'invisible')`
    where.push(query.online ? connected : sql`not ${connected}`)
  }
  if (query.demo !== undefined) where.push(query.demo ? sql`u.demo_at is not null` : sql`u.demo_at is null`)
  // Each member's top role as one aggregate joined in, not a subquery per
  // row: that plan cost enough to trigger Postgres's JIT, seconds on first use.
  const tops = sql`left join (select mr.user_id, max(r.position) as top from member_roles mr join roles r on r.id = mr.role_id
    where mr.server_id = ${serverId}::uuid and r.position > 0 group by mr.user_id) t on t.user_id = sm.user_id`
  const from = sql`from server_members sm join "user" u on u.id = sm.user_id ${tops} ${joins} where ${sql.join(where, sql` and `)}`

  // By id or by name: the matches, in the panel's order, no paging.
  const direct = !!query.ids || query.q !== undefined
  const limit = direct ? (query.ids ? MEMBER_BATCH_MAX : Math.min(query.limit ?? MEMBER_SEARCH_MAX, MEMBER_SEARCH_MAX)) : query.limit ?? MEMBER_PAGE_MAX

  const top = sql`coalesce(t.top, 0)`
  const ownerRank = sql`case when u.id = ${owner} then 0 else 1 end`
  const name = sql`coalesce(sm.nickname, u.name)`
  const cursor = !direct && query.after ? decodeCursor(query.after) : null
  const afterSql = cursor
    ? sql`and (${ownerRank}, -${top}, ${name}, u.id) > (${cursor[0]}::int, ${-cursor[1]}::int, ${cursor[2]}::text, ${cursor[3]}::text)`
    : sql``
  const [page, counted] = await Promise.all([
    fastify.db.execute<{ id: string; owner_rank: number; top: number; name: string }>(sql`
      select sm.user_id as id, ${ownerRank} as owner_rank, ${top} as top, ${name} as name ${from} ${afterSql}
      order by owner_rank, top desc, name, u.id
      limit ${limit + 1}`),
    direct ? null : fastify.db.execute<{ n: number }>(sql`select count(*)::int as n ${from}`),
  ])
  const rows = page.rows.slice(0, limit)
  const last = rows[rows.length - 1]
  const next = !direct && page.rows.length > limit && last ? encodeCursor([Number(last.owner_rank), Number(last.top), last.name, last.id]) : null
  const members = await membersById(fastify, serverId, rows.map((r) => r.id), owner)
  return { members, total: direct ? members.length : Number(counted!.rows[0]?.n ?? 0), next }
}

/**
 * The listed shape of some members (the same as the full list always had):
 * their profile here, each one's roles, top role and color, presence and
 * custom status. In the order of `ids`.
 */
export async function membersById(fastify: FastifyInstance, serverId: string, ids: string[], ownerId?: string) {
  if (ids.length === 0) return []
  const owner = ownerId ?? (await fastify.db.select({ ownerId: servers.ownerId }).from(servers).where(eq(servers.id, serverId)).limit(1))[0]?.ownerId
  const rows = await fastify.db
    .select({
      id: user.id,
      // Their profile here (0.7.7): nickname, avatar, banner and About,
      // each falling back to the account's.
      name: sql<string>`coalesce(${serverMembers.nickname}, ${user.name})`,
      accountName: user.name,
      nickname: serverMembers.nickname,
      image: sql<string | null>`coalesce(${serverMembers.avatar}, ${avatarOf(user)})`,
      bio: sql<string | null>`coalesce(${serverMembers.bio}, ${user.bio})`,
      banner: sql<string | null>`case when ${serverMembers.banner} is not null then ${serverMembers.banner} when ${serverMembers.bannerColor} is not null or ${serverMembers.bannerDesign} is not null then null else ${user.banner} end`,
      bannerColor: sql<string | null>`case when ${serverMembers.banner} is not null then null else coalesce(${serverMembers.bannerColor}, case when ${user.banner} is not null or ${serverMembers.bannerDesign} is not null then null else ${user.bannerColor} end) end`,
      // A banner made in the app (0.9.21): an uploaded picture wins, and the server's own over the account's
      bannerDesign: sql<BannerDesign | null>`case when ${serverMembers.banner} is not null then null when ${serverMembers.bannerDesign} is not null then ${serverMembers.bannerDesign} when ${serverMembers.bannerColor} is not null or ${user.banner} is not null then null else ${user.bannerDesign} end`,
      // Colors their profile card (3.5)
      accent: user.accent,
      // Their custom status (0.7.7); dropped below while they're seen offline
      customStatus: customStatusOf(user),
      joinedAt: serverMembers.joinedAt,
      // A bot (0.8.0)
      bot: user.isBot,
      // A demo account (0.9.19): its own group, first in the list
      demo: sql<boolean>`${user.demoAt} is not null`,
    })
    .from(serverMembers)
    .innerJoin(user, eq(serverMembers.userId, user.id))
    // Deactivated accounts stay members but aren't listed.
    .where(and(eq(serverMembers.serverId, serverId), inArray(serverMembers.userId, ids), isNull(user.deactivatedAt)))

  // Each member's highest role (members panel groups by it) and the
  // color of their highest colored role (names show in it).
  const grants = await fastify.db
    .select({ userId: memberRoles.userId, id: roles.id, name: roles.name, color: roles.color, position: roles.position })
    .from(memberRoles)
    .innerJoin(roles, eq(memberRoles.roleId, roles.id))
    .where(and(eq(memberRoles.serverId, serverId), inArray(memberRoles.userId, ids), gt(roles.position, 0)))
    .orderBy(sql`${roles.position} desc`)
  const topRole = new Map<string, { id: string; name: string; position: number }>()
  const color = new Map<string, string>()
  // Every role each member holds, highest first (server settings' Members page)
  const roleIds = new Map<string, string[]>()
  for (const g of grants) {
    roleIds.set(g.userId, [...(roleIds.get(g.userId) ?? []), g.id])
    if (!topRole.has(g.userId)) topRole.set(g.userId, { id: g.id, name: g.name, position: g.position })
    if (g.color && !color.has(g.userId)) color.set(g.userId, g.color)
  }

  // Current status, so the list is right before any presence:update arrives.
  const presence = await presenceOf(fastify, rows.map((m) => m.id))
  const byId = new Map(rows.map((m) => [m.id, m]))
  return ids.flatMap((id) => {
    const m = byId.get(id)
    if (!m) return []
    const fields = presenceFields(presence, m.id)
    return [{
      ...m,
      ...fields,
      customStatus: fields.online ? m.customStatus : null,
      isOwner: m.id === owner,
      role: topRole.get(m.id) ?? null,
      roleIds: roleIds.get(m.id) ?? [],
      color: color.get(m.id) ?? null,
    }]
  })
}
