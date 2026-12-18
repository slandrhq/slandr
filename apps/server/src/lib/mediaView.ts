import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm'
import { markdownToPlain, Permissions, type MediaItem, type MediaPage, type MediaQuery } from '@slandr/shared'
import { attachments, channels, forumPosts, messages, user, type getDb } from '../db/index.js'
import { ageOpenSql, channelPermissionsOf, visibleChannelsSql, type ServerAccess } from './access.js'
import { describe } from './attachments.js'
import { authorIn } from './profile.js'
import { withReactions } from './reactions.js'
import { mentionsIn, resolveMentions } from './notify.js'
import { replyCountSql } from './threads.js'

type Db = ReturnType<typeof getDb>

/**
 * The Media view (0.9.18): every picture in a server's channels someone can read, newest first. The channels are the
 * ones they can see (with the channels' own permissions, overrides included) and read the history of, less an
 * age-restricted one before they've said they're 18 or older. A picture counts when its message was sent and not
 * deleted (a held message's pictures wait outside it), it isn't a page's, it wasn't removed to make room, and it was
 * never sealed (a server's channels never are; a conversation is never in it). A video (0.9.18) is one the server copied
 * and gave a cover; `kind` asks for pictures, videos or both.
 */
export async function readableChannels(db: Db, access: ServerAccess, userId: string, serverId: string) {
  const rows = await db.select({
    id: channels.id, name: channels.name, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced,
    moderator: sql<boolean>`exists (select 1 from channel_moderators cm where cm.channel_id = "channels"."id" and cm.user_id = ${userId})`,
  }).from(channels).where(sql`${visibleChannelsSql(access, userId, serverId)} and ${ageOpenSql(userId)} and "channels"."type" <> 'category'`)
  const perms = await channelPermissionsOf(db, userId, serverId, access, rows)
  const reads = Permissions.VIEW_CHANNEL | Permissions.READ_HISTORY
  return rows.filter((c) => ((perms.get(c.id) ?? 0n) & reads) === reads)
}

export async function mediaPage(db: Db, access: ServerAccess, userId: string, serverId: string, query: MediaQuery): Promise<MediaPage> {
  const readable = await readableChannels(db, access, userId, serverId)
  const names = new Map(readable.map((c) => [c.id, c.name]))
  const ids = query.channelId ? readable.filter((c) => c.id === query.channelId).map((c) => c.id) : readable.map((c) => c.id)
  if (!ids.length) return { items: [], hasMore: false, total: query.before ? null : 0 }
  // What's asked of the picture alone (a deleted message's files go with it, so the count needn't read messages; and the
  // uploader of a sent picture is its message's author, a forward's too)
  const pictures: (SQL | undefined)[] = [
    inArray(attachments.channelId, ids), sql`${attachments.sentAt} is not null`, isNull(attachments.pageId), isNull(attachments.removedAt),
    eq(attachments.encrypted, false), sql`${attachments.width} is not null`,
    // A picture, or a video the server copied (0.9.18: only those have a length)
    query.kind === 'pictures' ? eq(attachments.contentType, 'image/webp')
      : query.kind === 'videos' ? sql`${attachments.contentType} in ('video/mp4', 'video/webm') and ${attachments.durationMs} is not null`
        : sql`(${attachments.contentType} = 'image/webp' or (${attachments.contentType} in ('video/mp4', 'video/webm') and ${attachments.durationMs} is not null))`,
    query.authorId ? eq(attachments.uploaderId, query.authorId) : undefined,
  ]
  const where: (SQL | undefined)[] = [...pictures, isNull(messages.deletedAt), isNull(messages.e2eeEpoch)]
  // The next page: after the last picture of the one before, in the same order (newest sent first, then a message's
  // pictures in the order they were attached), which is the order of attachments_media_idx
  // (a picture of a channel they can't read is no place to start from: nothing comes after it)
  if (query.before) {
    const from = sql`from attachments a2 where a2.id = ${query.before} and a2.channel_id in ${ids}`
    where.push(sql`(
      ${attachments.sentAt} < (select a2.sent_at ${from})
      or (${attachments.sentAt} = (select a2.sent_at ${from})
        and (${attachments.createdAt}, ${attachments.id}) > (select a2.created_at, a2.id ${from})))`)
  }
  const rows = await db.select({
    a: attachments,
    message: {
      id: messages.id, channelId: messages.channelId, parentId: messages.parentId, authorId: messages.authorId, importedAuthor: messages.importedAuthor,
      content: messages.content, createdAt: messages.createdAt, editedAt: messages.editedAt, sensitive: messages.sensitive,
    },
    author: authorIn(serverId),
    postTitle: forumPosts.title,
    replies: replyCountSql,
    forwardedFrom: sql<string | null>`(select coalesce((select u.name from "user" u where u.id = f.author_id), f.author_name) from message_forwards f where f.message_id = ${messages.id})`,
    index: sql<number>`(select count(*)::int from attachments o where o.message_id = ${attachments.messageId} and o.width is not null and o.removed_at is null and (o.created_at, o.id) < (${attachments.createdAt}, ${attachments.id}))`,
    pictures: sql<number>`(select count(*)::int from attachments o where o.message_id = ${attachments.messageId} and o.width is not null and o.removed_at is null)`,
  }).from(attachments)
    .innerJoin(messages, eq(messages.id, attachments.messageId))
    .leftJoin(user, eq(messages.authorId, user.id))
    .leftJoin(forumPosts, eq(forumPosts.messageId, messages.id))
    .where(and(...where))
    .orderBy(desc(attachments.sentAt), asc(attachments.createdAt), asc(attachments.id))
    .limit(query.limit + 1)
  const page = rows.slice(0, query.limit)
  // How many there are, with the filters: said on the first page
  const total = query.before ? null : (await db.select({ n: sql<number>`count(*)::int` }).from(attachments).where(and(...pictures)))[0].n
  const plain = page.map((r) => r.message)
  const reacted = await withReactions(db, plain, userId)
  const resolved = await resolveMentions(db, serverId, plain.map((m) => m.content))
  const items: MediaItem[] = page.map((r, i) => ({
    attachment: describe(r.a), index: r.index, pictures: r.pictures,
    message: {
      ...r.message, channelName: names.get(r.message.channelId) ?? '', author: r.author?.id ? r.author : null,
      createdAt: r.message.createdAt.toISOString(), editedAt: r.message.editedAt?.toISOString() ?? null, reactions: reacted[i].reactions,
      mentions: mentionsIn(r.message.content, resolved),
      ...(r.forwardedFrom !== null && { forwardedFrom: r.forwardedFrom }),
      ...(r.postTitle !== null && !r.message.parentId && { post: { title: r.postTitle, firstLine: markdownToPlain(r.message.content).split('\n').map((l) => l.trim()).find(Boolean) ?? '', replies: r.replies } }),
    },
  }))
  return { items, hasMore: rows.length > query.limit, total }
}
