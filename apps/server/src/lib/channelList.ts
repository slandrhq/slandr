import { asc, sql } from 'drizzle-orm'
import { channels, messages, type getDb } from '../db/index.js'
import { visibleChannelsSql, type ServerAccess } from './access.js'

type Db = ReturnType<typeof getDb>

/**
 * A server's channel list for one person (GET /api/servers/:serverId/channels): the channels they can see, in sidebar
 * order, each with its unread and mention marks, where they left off, and their own folds and views. createdAt is the
 * tiebreaker in case two channels ever end up with the same position. The query unrun (1.0.x, moved here from the
 * route), so the channel indexes suite can measure and explain the very read the route makes.
 */
export function channelListQuery(db: Db, access: ServerAccess, me: string, serverId: string) {
  // Unread: someone else posted since you last had the channel open, or
  // since you joined if you never have. The outer columns are spelled
  // out: drizzle writes a bare "id" in a one-table query, which inside
  // the subquery would mean the message's id.
  // Where you left off: the "New" divider goes before the first message
  // after this.
  const lastReadAt = sql<Date>`coalesce(
    (select r.last_read_at from channel_reads r where r.user_id = ${me} and r.channel_id = "channels"."id"),
    (select sm.joined_at from server_members sm where sm.user_id = ${me} and sm.server_id = "channels"."server_id")
  )`.mapWith(messages.createdAt)
  // A pages channel (0.7.4) is unread while a page has changed since you
  // last read it (by someone else); its messages are only discussions.
  const pagesUnread = sql`exists (
    select 1 from pages p
    where p.channel_id = "channels"."id"
      and p.updated_by is distinct from ${me}
      and p.updated_at > coalesce(
        (select pr.read_at from page_reads pr where pr.user_id = ${me} and pr.page_id = p.id),
        (select sm.joined_at from server_members sm where sm.user_id = ${me} and sm.server_id = "channels"."server_id"),
        p.created_at
      )
  )`
  const unread = sql<boolean>`case when "channels"."type" = 'pages' then ${pagesUnread} when "channels"."type" = 'stage' then false else exists (
    select 1 from messages m
    where m.channel_id = "channels"."id"
      and m.parent_id is null
      and m.deleted_at is null
      and m.author_id is distinct from ${me}
      and m.created_at > coalesce(
        (select r.last_read_at from channel_reads r where r.user_id = ${me} and r.channel_id = "channels"."id"),
        (select sm.joined_at from server_members sm where sm.user_id = ${me} and sm.server_id = "channels"."server_id")
      )
  ) end`

  // Someone mentioned you there since then (the "@" in the channel list). Never someone you blocked (0.9.13),
  // as the server list's count and Home's Mentions leave them out (lib/unreadMentions.ts): the three agree.
  // Their message is still unread there: `unread` above asks nothing about blocks.
  // i18n-english: SQL
  const mentioned = sql<boolean>`"channels"."type" <> 'pages' and exists (
    select 1 from messages m
    where m.channel_id = "channels"."id"
      and m.parent_id is null
      and m.deleted_at is null
      and m.author_id is distinct from ${me}
      and m.created_at > ${lastReadAt}
      and not exists (select 1 from blocks bl where bl.blocker_id = ${me} and bl.blocked_id = m.author_id)
      and (position(${`<@${me}>`} in m.content) > 0
        -- @everyone, @here and your roles (0.7.5), unless you ignore them here
        or ((position('<!everyone>' in m.content) > 0 or position('<!here>' in m.content) > 0)
          and not coalesce((select ns.ignore_everyone from notification_settings ns where ns.user_id = ${me} and ns.server_id = "channels"."server_id"), false))
        or (position('<@&' in m.content) > 0
          and not coalesce((select ns.ignore_roles from notification_settings ns where ns.user_id = ${me} and ns.server_id = "channels"."server_id"), false)
          and exists (select 1 from member_roles mr where mr.user_id = ${me} and mr.server_id = "channels"."server_id"
            and position('<@&' || mr.role_id::text || '>' in m.content) > 0)))
  )`

  return db
    .select({
      id: channels.id,
      serverId: channels.serverId,
      name: channels.name,
      type: channels.type,
      topic: channels.topic,
      position: channels.position,
      createdAt: channels.createdAt,
      updatedAt: channels.updatedAt,
      unread,
      mentioned,
      lastReadAt,
      isPrivate: channels.isPrivate,
      // Categories (0.7.5): the one it's in, whether it follows its
      // permissions, and (for a category) whether you've folded it
      parentId: channels.parentId,
      permissionsSynced: channels.permissionsSynced,
      folded: sql<boolean>`exists (select 1 from category_folds f where f.category_id = "channels"."id" and f.user_id = ${me})`,
      // (a voice channel) whether you show its people as avatars only (0.7.7)
      compact: sql<boolean>`exists (select 1 from voice_compact v where v.channel_id = "channels"."id" and v.user_id = ${me})`,
      memberLimit: channels.memberLimit,
      // People talking at once (0.9.18, part seven): its own number, or null
      talkLimit: channels.talkLimit,
      slowModeSeconds: channels.slowModeSeconds,
      // A forum (0.9.11): what it asks of a post, and how its list starts out
      forumRequireTag: channels.forumRequireTag,
      forumSort: channels.forumSort,
      // Its layout, and where a gallery's view starts (0.9.18)
      forumLayout: channels.forumLayout,
      forumGalleryView: channels.forumGalleryView,
      // Age-restricted (0.9.12)
      ageRestricted: channels.ageRestricted,
      moderator: sql<boolean>`exists (select 1 from channel_moderators cm where cm.channel_id = "channels"."id" and cm.user_id = ${me})`,
    })
    .from(channels)
    .where(visibleChannelsSql(access, me, serverId))
    .orderBy(asc(channels.position), asc(channels.createdAt))
}
