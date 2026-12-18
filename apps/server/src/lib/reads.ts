import type { FastifyInstance } from 'fastify'
import { sql } from 'drizzle-orm'
import { SocketEvents, type ReadsChanged } from '@slandr/shared'
import { ageOpenSql, visibleChannelsSql, type ServerAccess } from './access.js'
import { userRoom } from '../socket/handlers/presence.js'
import type { getDb } from '../db/index.js'

type Db = ReturnType<typeof getDb>

/**
 * Where someone has read to (channel_reads, thread_reads, page_reads) moves
 * forward by itself: reading keeps the later time. Two things move it on
 * purpose (0.9.18, part six), and both tell the person's devices, which ask
 * for their unread marks and counts again.
 */
export function readsChanged(fastify: FastifyInstance, userId: string, change: ReadsChanged) {
  fastify.io.to(userRoom(userId)).emit(SocketEvents.READS_CHANGED, change)
}

/**
 * Mark unread (0.9.18): the one way back. Their place in the channel or
 * conversation goes to just before this message, so it and what follows
 * count as unread again (mentions among them too), until they read it
 * again. A thread's reply moves their place in that thread instead. The
 * caller has checked they can see the message.
 *
 * Just before it at the app's precision: the app holds times to the
 * millisecond (the list's lastReadAt, a message's createdAt) and draws the
 * "New" line before the first message after the place, so the place is a
 * microsecond before the start of the message's millisecond. The counts in
 * SQL (microseconds) then agree with the line: both start at the first
 * message of that millisecond, which is this one unless another was
 * written in the same millisecond just before it.
 *
 * On your own message the place still goes back, but your own messages are
 * never unread to you: the mark and the line start at the next one from
 * someone else, as the boards draw it (Mark unread on your own message too).
 */
export async function markUnreadAt(db: Db, userId: string, message: { id: string; channelId: string; parentId: string | null }): Promise<string> {
  const before = sql`(select date_trunc('milliseconds', created_at) - interval '1 microsecond' from messages where id = ${message.id})`
  const { rows } = message.parentId
    ? await db.execute<{ at: string }>(sql`
      insert into thread_reads (user_id, parent_id, last_read_at) values (${userId}, ${message.parentId}, ${before})
      on conflict (user_id, parent_id) do update set last_read_at = excluded.last_read_at
      returning to_char(last_read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`)
    : await db.execute<{ at: string }>(sql`
      insert into channel_reads (user_id, channel_id, last_read_at) values (${userId}, ${message.channelId}, ${before})
      on conflict (user_id, channel_id) do update set last_read_at = excluded.last_read_at
      returning to_char(last_read_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at`)
  return rows[0].at
}

/**
 * Mark as read for a whole server (0.9.18): every channel they can see
 * there, the threads they follow in those channels, and the pages that
 * changed since they last read them. Three statements however many
 * channels there are, in one transaction. Never moves anything back.
 * Returns the channels whose place moved.
 */
export async function markServerRead(db: Db, userId: string, serverId: string, access: ServerAccess): Promise<string[]> {
  // The channels they can see (private ones narrow it, 4.1), and not one closed to them by its age (0.9.12).
  const visible = sql`${visibleChannelsSql(access, userId, serverId)} and ${ageOpenSql(userId)}`
  return db.transaction(async (tx) => {
    // Up to each channel's newest message, as reading it does (a thread's replies aren't the channel's).
    const moved = await tx.execute<{ channel_id: string }>(sql`
      insert into channel_reads (user_id, channel_id, last_read_at)
      select ${userId}, "channels"."id", newest.at
      from "channels"
      cross join lateral (select max(m.created_at) as at from messages m where m.channel_id = "channels"."id" and m.parent_id is null) newest
      where ${visible} and "channels"."type" <> 'category' and newest.at is not null
      on conflict (user_id, channel_id) do update set last_read_at = excluded.last_read_at
        where channel_reads.last_read_at < excluded.last_read_at
      returning channel_id`)
    // The threads they follow there with a reply they haven't seen (lib/threads.ts: started, replied in, or followed by
    // hand), each up to its newest reply. Found from what they did, not from every thread there is.
    await tx.execute(sql`
      with here as (select c.id from channels c where c.server_id = ${serverId}::uuid),
      mine as (
        select f.parent_id as id from thread_follows f join messages p on p.id = f.parent_id
          where f.user_id = ${userId} and f.following and p.channel_id in (select id from here)
        union
        select r.parent_id from messages r where r.author_id = ${userId} and r.parent_id is not null and r.channel_id in (select id from here)
        union
        select p.id from messages p where p.author_id = ${userId} and p.parent_id is null and p.channel_id in (select id from here)
      )
      insert into thread_reads (user_id, parent_id, last_read_at)
      select ${userId}, t.id, newest.at
      from mine
      join messages t on t.id = mine.id and t.parent_id is null
      join "channels" on "channels"."id" = t.channel_id
      cross join lateral (select max(r.created_at) as at from messages r where r.parent_id = t.id and r.deleted_at is null) newest
      where ${visible} and newest.at is not null
        and newest.at > coalesce((select tr.last_read_at from thread_reads tr where tr.user_id = ${userId} and tr.parent_id = t.id), t.created_at)
      on conflict (user_id, parent_id) do update set last_read_at = excluded.last_read_at
        where thread_reads.last_read_at < excluded.last_read_at`)
    // A pages channel (0.7.4) is unread while a page changed since they read it: each page that did, read now.
    await tx.execute(sql`
      insert into page_reads (user_id, page_id, read_at)
      select ${userId}, p.id, now()
      from pages p
      join "channels" on "channels"."id" = p.channel_id
      where ${visible} and "channels"."type" = 'pages' and p.updated_by is distinct from ${userId}
        and p.updated_at > coalesce((select pr.read_at from page_reads pr where pr.user_id = ${userId} and pr.page_id = p.id), '-infinity')
      on conflict (user_id, page_id) do update set read_at = excluded.read_at`)
    return moved.rows.map((r) => r.channel_id)
  })
}
