import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { Permissions } from '@slandr/shared'
import { serverMembers, user, type getDb } from '../db/index.js'
import { can, getChannelAccess } from './access.js'
import { avatarOf } from './avatar.js'
import { viewSql } from './overrides.js'
import { preview, resolveMentions } from './notify.js'

type Db = ReturnType<typeof getDb>

/**
 * A message someone else posted in one of a server's channels since you
 * last read it, in a channel you can see (0.7.5): the Principal and anyone who
 * can manage channels see all; moderators see theirs; everyone else, what
 * View channel says after the channel's permissions. As SQL over
 * `channels c` and `messages m`, for a list that has your membership at
 * hand: `server` is the server's id, `owner` its Principal, `joined` when you
 * joined it. The server list's unread mark and mention count and Home's
 * list of mentions (0.9.13) all ask here, so they can't disagree.
 */
export function unreadNewsSql(userId: string, at: { server: SQL; owner: SQL; joined: SQL }): SQL {
  return sql`c.server_id = ${at.server} and c.type <> 'pages' and m.parent_id is null and m.deleted_at is null and m.author_id is distinct from ${userId}
    and (not c.age_restricted or exists (select 1 from "user" au where au.id = ${userId} and (au.adult is true or au.is_bot)))
    and m.created_at > coalesce((select r.last_read_at from channel_reads r where r.user_id = ${userId} and r.channel_id = c.id), ${at.joined})
    and (${at.owner} = ${userId}
      or exists (select 1 from member_roles mr join roles r on r.id = mr.role_id
        where mr.user_id = ${userId} and mr.server_id = ${at.server} and (r.permissions & ${Permissions.MANAGE_CHANNELS | Permissions.ADMINISTRATOR}) <> 0)
      or exists (select 1 from channel_moderators cm where cm.channel_id = c.id and cm.user_id = ${userId})
      or ${viewSql(userId, at.server, sql`exists (select 1 from member_roles mr join roles r on r.id = mr.role_id where mr.user_id = ${userId} and mr.server_id = ${at.server} and (r.permissions & ${Permissions.VIEW_CHANNEL}) <> 0)`, 'c')})`
}

/**
 * …that mentions you: by name, or @everyone, @here or one of your roles
 * unless you ignore those there (the channel list's "@" asks the same).
 * Never from someone you blocked (0.9.13): nobody hears from them (2.10,
 * lib/notify.ts), so their mention is no count on a server and no row on
 * Home either. Their message is still news in its channel: the unread mark
 * is unreadNewsSql's alone and asks nothing about blocks.
 */
export function mentionsYouSql(userId: string, server: SQL): SQL {
  return sql`(not exists (select 1 from blocks bl where bl.blocker_id = ${userId} and bl.blocked_id = m.author_id)
    and (position(${`<@${userId}>`} in m.content) > 0
    or ((position('<!everyone>' in m.content) > 0 or position('<!here>' in m.content) > 0)
      and not coalesce((select ns.ignore_everyone from notification_settings ns where ns.user_id = ${userId} and ns.server_id = ${server}), false))
    or (position('<@&' in m.content) > 0
      and not coalesce((select ns.ignore_roles from notification_settings ns where ns.user_id = ${userId} and ns.server_id = ${server}), false)
      and exists (select 1 from member_roles mr where mr.user_id = ${userId} and mr.server_id = ${server}
        and position('<@&' || mr.role_id::text || '>' in m.content) > 0))))`
}

export interface UnreadMention {
  messageId: string
  serverId: string
  serverName: string
  channelId: string
  channelName: string
  // null: a webhook's message, or an account that's gone
  author: { id: string; name: string; image: string | null } | null
  // As a notification shows it: no formatting, spoilers hidden, mentions as @Name, trimmed.
  // '' where you can see the channel but not read its history: who and where, not what.
  preview: string
  // ISO, UTC
  createdAt: string
}

type Row = { id: string; content: string; created_at: string; author_id: string | null; channel_id: string; channel_name: string; server_id: string; server_name: string; total: number }

/**
 * The messages that mention you and you haven't read, across your servers,
 * newest first (0.9.13, Home's Mentions): exactly the ones the server list
 * counts. `total` is how many there are, whatever the limit.
 */
export async function unreadMentions(db: Db, userId: string, limit: number): Promise<{ mentions: UnreadMention[]; total: number }> {
  // (Aliases no part of the shared SQL uses for itself.)
  const at = { server: sql.raw('hs.id'), owner: sql.raw('hs.owner_id'), joined: sql.raw('hm.joined_at') }
  // A channel at a time, as the server list counts them (`offset 0` keeps it
  // so): each reads only what came in since you last read it, by the
  // channel's index. Joined flat, Postgres reads every message there is.
  const list = sql`
    select m.id, m.content, m.author_id,
      -- (As ISO text: a raw timestamp reaches the client as Postgres prints it.)
      to_char(m.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as created_at, c.id as channel_id, c.name as channel_name, hs.id as server_id, hs.name as server_name,
      (count(*) over ())::int as total
    from server_members hm
    join servers hs on hs.id = hm.server_id
    join channels c on c.server_id = hs.id
    cross join lateral (
      select m.id, m.content, m.author_id, m.created_at from messages m
      where m.channel_id = c.id and ${unreadNewsSql(userId, at)} and ${mentionsYouSql(userId, at.server)}
      offset 0
    ) m
    where hm.user_id = ${userId}
    order by m.created_at desc, m.id desc
    limit ${limit}`
  // Without Postgres's JIT: on a busy instance it spends several times longer compiling this than running it.
  const found = await db.transaction(async (tx) => {
    await tx.execute(sql`set local jit = off`)
    return tx.execute<Row>(list)
  })
  const rows = found.rows
  if (rows.length === 0) return { mentions: [], total: 0 }
  // What it says only where you may read the history (search, reactions and the thread list ask the same).
  const readable = new Map<string, boolean>()
  await Promise.all([...new Set(rows.map((r) => r.channel_id))].map(async (id) => {
    const access = await getChannelAccess(db, userId, id)
    readable.set(id, !!access && can(access, Permissions.VIEW_CHANNEL) && can(access, Permissions.READ_HISTORY))
  }))

  // Who wrote them, by the name and picture they go by in that server (0.7.7)
  const serverIds = [...new Set(rows.map((r) => r.server_id))]
  const authorIds = [...new Set(rows.map((r) => r.author_id).filter((id): id is string => !!id))]
  const people = authorIds.length === 0 ? [] : await db
    .select({ id: user.id, serverId: serverMembers.serverId, plain: user.name, plainImage: avatarOf(user), name: serverMembers.nickname, image: serverMembers.avatar })
    .from(user)
    .leftJoin(serverMembers, and(eq(serverMembers.userId, user.id), inArray(serverMembers.serverId, serverIds)))
    .where(inArray(user.id, authorIds))
  const author = (id: string | null, serverId: string) => {
    if (!id) return null
    const anywhere = people.find((p) => p.id === id)
    if (!anywhere) return null
    const there = people.find((p) => p.id === id && p.serverId === serverId)
    return { id, name: there?.name ?? anywhere.plain, image: there?.image ?? anywhere.plainImage }
  }
  // Names for the people and roles they mention, a server at a time
  const names = new Map<string, Awaited<ReturnType<typeof resolveMentions>>>()
  for (const id of serverIds) names.set(id, await resolveMentions(db, id, rows.filter((r) => r.server_id === id).map((r) => r.content)))

  return {
    mentions: rows.map((r) => ({
      messageId: r.id, serverId: r.server_id, serverName: r.server_name, channelId: r.channel_id, channelName: r.channel_name,
      author: author(r.author_id, r.server_id),
      preview: readable.get(r.channel_id) ? preview(r.content, names.get(r.server_id) ?? new Map()) : '',
      createdAt: r.created_at,
    })),
    total: rows[0].total,
  }
}
