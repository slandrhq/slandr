import type { FastifyInstance } from 'fastify'
import { and, count, eq, inArray, isNull, max, or, sql } from 'drizzle-orm'
import { Permissions, SocketEvents, markdownToPlain } from '@slandr/shared'
import { can, getChannelAccess, membersSeeing, type ChannelAccess } from './access.js'
import { channels, messages, serverMembers, threadFollows, threadReads, type getDb } from '../db/index.js'
import { userRoom } from '../socket/handlers/presence.js'

type Db = ReturnType<typeof getDb>

/**
 * Who follows a thread (3.2, 3.23): whoever started it (the parent's
 * author) and everyone who replied, unless they unfollowed it, and anyone
 * who followed it by hand. They get its replies as notifications and an
 * unseen dot.
 */
export async function threadFollowers(db: Db, parentId: string): Promise<string[]> {
  const rows = await db
    .selectDistinct({ authorId: messages.authorId })
    .from(messages)
    .where(or(eq(messages.id, parentId), eq(messages.parentId, parentId)))
  const choices = await db.select({ userId: threadFollows.userId, following: threadFollows.following }).from(threadFollows).where(eq(threadFollows.parentId, parentId))
  const out = new Set(choices.filter((c) => !c.following).map((c) => c.userId))
  const followers = new Set(rows.map((r) => r.authorId).filter((id): id is string => !!id && !out.has(id)))
  for (const c of choices) if (c.following) followers.add(c.userId)
  return [...followers]
}

/** Whether you follow a thread (3.23), and why: you chose to, or you took part. */
export async function followState(db: Db, userId: string, parentId: string): Promise<{ following: boolean; why: 'chose' | 'took part' | null }> {
  const [choice] = await db.select({ following: threadFollows.following }).from(threadFollows)
    .where(and(eq(threadFollows.userId, userId), eq(threadFollows.parentId, parentId))).limit(1)
  if (choice) return { following: choice.following, why: choice.following ? 'chose' : null }
  const [part] = await db.select({ id: messages.id }).from(messages)
    .where(and(eq(messages.authorId, userId), or(eq(messages.id, parentId), eq(messages.parentId, parentId)))).limit(1)
  return part ? { following: true, why: 'took part' } : { following: false, why: null }
}

/** Follow or unfollow a thread by hand (3.23). */
export async function setFollowing(db: Db, userId: string, parentId: string, following: boolean) {
  await db.insert(threadFollows).values({ userId, parentId, following })
    .onConflictDoUpdate({ target: [threadFollows.userId, threadFollows.parentId], set: { following, updatedAt: new Date() } })
}

/** Posting in a thread (or opening it) counts as reading it. */
export async function markThreadRead(db: Db, userId: string, parentId: string) {
  const now = new Date()
  await db
    .insert(threadReads)
    .values({ userId, parentId, lastReadAt: now })
    .onConflictDoUpdate({ target: [threadReads.userId, threadReads.parentId], set: { lastReadAt: now } })
}

/**
 * Tell the channel a thread changed: its reply count and latest reply,
 * who takes part, and who wrote the latest reply (so they don't see their
 * own reply as unseen).
 */
export async function announceThread(fastify: FastifyInstance, channelId: string, parentId: string, lastAuthorId: string | null) {
  const [summary] = await fastify.db
    .select({ replyCount: count(), lastReplyAt: max(messages.createdAt) })
    .from(messages)
    .where(and(eq(messages.parentId, parentId), isNull(messages.deletedAt)))
  const followers = await threadFollowers(fastify.db, parentId)
  fastify.io.to(`channel:${channelId}`).emit(SocketEvents.THREAD_UPDATED, {
    channelId,
    parentId,
    replyCount: summary?.replyCount ?? 0,
    lastReplyAt: summary?.lastReplyAt ?? null,
    lastAuthorId,
    // Its followers (3.23); the name is from when only participants counted.
    participantIds: followers,
  })
  // A new reply: its followers hear wherever they are in the server, for the
  // dot on the Threads button (0.7.0).
  if (!lastAuthorId) return
  const [channel] = await fastify.db.select({ serverId: channels.serverId }).from(channels).where(eq(channels.id, channelId)).limit(1)
  const following = followers.filter((id) => id !== lastAuthorId)
  if (channel?.serverId && following.length) {
    // Only those who can still see the channel (0.10.0): a follower who lost the role that let them in, or left, isn't told
    // (members in one query; anyone else, an Admin looking in, each at once beside the others)
    const sees = await membersSeeing(fastify.db, channel.serverId, following, [channelId])
    const members = new Set((await fastify.db.select({ userId: serverMembers.userId }).from(serverMembers)
      .where(and(eq(serverMembers.serverId, channel.serverId), inArray(serverMembers.userId, following)))).map((m) => m.userId))
    const looking = following.filter((id) => !members.has(id))
    const lookers = await Promise.all(looking.map(async (id) => ((await getChannelAccess(fastify.db, id, channelId)) ? id : null)))
    const others = [...following.filter((id) => sees.has(`${id}:${channelId}`)), ...lookers.filter((id): id is string => !!id)]
    if (others.length) fastify.io.to(others.map(userRoom)).emit(SocketEvents.THREAD_ACTIVITY, { serverId: channel.serverId, channelId, parentId })
  }
}

// For the history query: a top-level message's thread, as columns.
export const replyCountSql = sql<number>`(select count(*)::int from messages r where r.parent_id = "messages"."id" and r.deleted_at is null)`
// Decoded like the column itself: a raw timestamp would reach the client with
// no time zone and be read as local time.
export const lastReplyAtSql = sql<Date | null>`(select max(r.created_at) from messages r where r.parent_id = "messages"."id" and r.deleted_at is null)`.mapWith(messages.createdAt)
/** Whether you follow a thread (3.23): chose to, or took part and didn't unfollow. */
export const followsSql = (me: string, parent = sql.raw('"messages"."id"'), author = sql.raw('"messages"."author_id"')) => sql<boolean>`(
  exists (select 1 from thread_follows f where f.user_id = ${me} and f.parent_id = ${parent} and f.following)
  or ((${author} = ${me} or exists (select 1 from messages p where p.parent_id = ${parent} and p.author_id = ${me}))
      and not exists (select 1 from thread_follows f where f.user_id = ${me} and f.parent_id = ${parent} and not f.following))
)`

/** Whether a thread has replies you haven't seen: only if you follow it. */
export const threadUnreadSql = (me: string) => sql<boolean>`(
  ${followsSql(me)}
  and exists (
    select 1 from messages r
    where r.parent_id = "messages"."id" and r.deleted_at is null and r.author_id is distinct from ${me}
      and r.created_at > coalesce((select tr.last_read_at from thread_reads tr where tr.user_id = ${me} and tr.parent_id = "messages"."id"), "messages"."created_at")
  )
)`

type FollowedRow = {
  parent_id: string; channel_id: string; channel_name: string; server_id: string; server_name: string; content: string; deleted: boolean
  author_id: string | null; author_name: string | null
  reply_count: number; last_reply_iso: string; last_replier: string | null; unread: boolean; new_replies: number; why: 'chose' | 'started' | 'replied'
  page_id: string | null
}

export interface FollowedThread {
  serverId: string
  serverName: string
  parentId: string
  channelId: string
  channelName: string
  starter: { id: string; name: string | null } | null
  // The first message's text, plain; '' when it was deleted
  preview: string
  replyCount: number
  // ISO, UTC
  lastReplyAt: string
  lastReplier: string | null
  unread: boolean
  // Replies by others since you last read it (0.9.13)
  newReplies: number
  why: 'chose' | 'started' | 'replied'
  // A page's discussion (0.7.4): opened on the page, titled by it
  pageId: string | null
}

/**
 * The threads you follow (3.23): the ones you started or replied in (unless
 * you unfollowed them) and the ones you followed by hand, in channels you
 * can read now, with whether they have replies you haven't seen. In one
 * server, latest reply first (its Threads list); or across all the servers
 * you're in (0.9.13, Home), those with news first, then by latest reply.
 * `most` caps what is read before the channels you can't read are taken out.
 */
export async function followedThreads(db: Db, me: string, { serverId, most }: { serverId?: string; most: number }): Promise<FollowedThread[]> {
  const unseen = sql`r.parent_id = m.id and r.deleted_at is null and r.author_id is distinct from ${me}
    and r.created_at > coalesce((select tr.last_read_at from thread_reads tr where tr.user_id = ${me} and tr.parent_id = m.id), m.created_at)`
  // From what you chose, replied in or started (followsSql, as a list: by
  // your own messages, messages_author_idx, not by reading every message
  // there is), then only the ones that are threads and that you didn't unfollow.
  const rows = await db.execute<FollowedRow>(sql`
    with mine as (
      select f.parent_id as id from thread_follows f where f.user_id = ${me} and f.following
      union
      select r.parent_id from messages r where r.author_id = ${me} and r.parent_id is not null
      union
      select p.id from messages p where p.author_id = ${me} and p.parent_id is null
    )
    -- (As ISO text: a raw timestamp reaches the client as Postgres prints it.)
    select t.*, to_char(t.last_reply_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_reply_iso from (
      select m.id as parent_id, m.channel_id, c.name as channel_name, c.server_id, s.name as server_name, m.content, m.deleted_at is not null as deleted,
        m.author_id, u.name as author_name,
        -- A page's discussion (0.7.4): opened on the page, titled by it
        (select p.id from pages p where p.thread_root_id = m.id) as page_id,
        (select count(*)::int from messages r where r.parent_id = m.id and r.deleted_at is null) as reply_count,
        (select max(r.created_at) from messages r where r.parent_id = m.id and r.deleted_at is null) as last_reply_at,
        (select lu.name from messages r left join "user" lu on lu.id = r.author_id where r.parent_id = m.id and r.deleted_at is null order by r.created_at desc limit 1) as last_replier,
        exists (select 1 from messages r where ${unseen}) as unread,
        (select count(*)::int from messages r where ${unseen}) as new_replies,
        case when exists (select 1 from thread_follows f where f.user_id = ${me} and f.parent_id = m.id and f.following) then 'chose'
             when m.author_id = ${me} then 'started' else 'replied' end as why
      from mine
      join messages m on m.id = mine.id
      join channels c on c.id = m.channel_id and ${serverId ? sql`c.server_id = ${serverId}` : sql`c.server_id in (select sm.server_id from server_members sm where sm.user_id = ${me})`}
      join servers s on s.id = c.server_id
      left join "user" u on u.id = m.author_id
      where m.parent_id is null
        and exists (select 1 from messages r where r.parent_id = m.id and r.deleted_at is null)
        and not exists (select 1 from thread_follows f where f.user_id = ${me} and f.parent_id = m.id and not f.following)
    ) t
    order by ${serverId ? sql`t.last_reply_at desc` : sql`t.unread desc, t.last_reply_at desc`}
    limit ${most}`)
  // Only channels you can read now (private ones narrow it, 4.1).
  const access = new Map<string, ChannelAccess | null>()
  await Promise.all([...new Set(rows.rows.map((r) => r.channel_id))].map(async (id) => { access.set(id, await getChannelAccess(db, me, id)) }))
  const threads: FollowedThread[] = []
  for (const r of rows.rows) {
    const a = access.get(r.channel_id)
    if (!a || !can(a, Permissions.VIEW_CHANNEL) || !can(a, Permissions.READ_HISTORY)) continue
    threads.push({
      serverId: r.server_id, serverName: r.server_name,
      parentId: r.parent_id, channelId: r.channel_id, channelName: r.channel_name,
      starter: r.author_id ? { id: r.author_id, name: r.author_name } : null,
      preview: r.deleted ? '' : markdownToPlain(r.content).replace(/\s+/g, ' ').slice(0, 200),
      replyCount: r.reply_count, lastReplyAt: r.last_reply_iso, lastReplier: r.last_replier,
      unread: r.unread, newReplies: r.new_replies, why: r.why, pageId: r.page_id,
    })
  }
  return threads
}
