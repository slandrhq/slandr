import type { FastifyInstance } from 'fastify'
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { MAX_ATTACHMENTS_PER_MESSAGE, SocketEvents, inEnglish, markdownToPlain, type Translate, type ForumPostInfo, type ForumPostRow, type ForumSort, type ForumTag, type ForumTagColor } from '@slandr/shared'
import { attachments, forumPostTags, forumPosts, forumTags, messages, user, type getDb } from '../db/index.js'
import { describe, isShown } from './attachments.js'
import { authorIn } from './profile.js'
import { lastReplyAtSql, replyCountSql, threadUnreadSql } from './threads.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * Forums (0.9.11): a channel of posts. A post is a top-level message in a
 * forum channel plus a forum_posts row (its title, closed, pinned); its
 * replies are its thread, so following, unread and notifications are a
 * thread's. Locking it is locking its thread (messages.thread_locked_at).
 */

/** A forum's tags in their order, with how many posts carry each when asked. */
export async function forumTagsOf(db: Db | Tx, channelId: string, withCounts = false): Promise<ForumTag[]> {
  const rows = await db.select({
    id: forumTags.id, name: forumTags.name, color: forumTags.color, moderated: forumTags.moderated, position: forumTags.position,
    ...(withCounts && { posts: sql<number>`(select count(*)::int from forum_post_tags pt join messages m on m.id = pt.message_id where pt.tag_id = "forum_tags"."id" and m.deleted_at is null)` }),
  }).from(forumTags).where(eq(forumTags.channelId, channelId)).orderBy(asc(forumTags.position), asc(forumTags.createdAt))
  return rows.map((r) => ({ ...r, color: r.color as ForumTagColor | null }))
}

/** Each message's post, for the ones that start one: what travels with a post's first message. */
export async function postInfos(db: Db | Tx, messageIds: string[]): Promise<Map<string, ForumPostInfo>> {
  const out = new Map<string, ForumPostInfo>()
  if (!messageIds.length) return out
  const rows = await db.select({ id: forumPosts.messageId, title: forumPosts.title, closedAt: forumPosts.closedAt, pinnedAt: forumPosts.pinnedAt, lockedAt: messages.threadLockedAt })
    .from(forumPosts).innerJoin(messages, eq(messages.id, forumPosts.messageId)).where(inArray(forumPosts.messageId, messageIds))
  if (!rows.length) return out
  const tags = await db.select({ messageId: forumPostTags.messageId, tagId: forumPostTags.tagId }).from(forumPostTags).where(inArray(forumPostTags.messageId, rows.map((r) => r.id)))
  for (const r of rows) {
    out.set(r.id, { title: r.title, tagIds: tags.filter((t) => t.messageId === r.id).map((t) => t.tagId), locked: !!r.lockedAt,
      closedAt: r.closedAt?.toISOString() ?? null, pinnedAt: r.pinnedAt?.toISOString() ?? null })
  }
  return out
}

/** Messages with `post` on the ones that start a post. */
export async function withPosts<T extends { id: string }>(db: Db | Tx, list: T[]): Promise<(T & { post?: ForumPostInfo })[]> {
  const infos = await postInfos(db, list.map((m) => m.id))
  return infos.size ? list.map((m) => (infos.has(m.id) ? { ...m, post: infos.get(m.id)! } : m)) : list
}

export interface PostsQuery {
  state: 'open' | 'closed' | 'all'; sort: ForumSort; tag?: string; q?: string; offset: number; limit: number
  /** A gallery's list: each row also carries all its post's pictures, for the viewer to step through (0.10.2) */
  gallery?: boolean
}

/** A post's first message as one plain line; an ellipsis says it was cut. */
const excerptOf = (content: string) => {
  const plain = markdownToPlain(content).replace(/\s+/g, ' ')
  return plain.length > 220 ? `${plain.slice(0, 220).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…` : plain
}

/** A post's first message's first line, as plain text: what a gallery's post without a title shows (0.9.18). */
const firstLineOf = (content: string) => {
  const line = markdownToPlain(content).split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  return line.length > 200 ? `${line.slice(0, 200).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…` : line
}

/**
 * A forum's posts: pinned ones first among the open (or, in a gallery, all of them), then by latest activity, by
 * newest, or by most reactions on the first message (0.9.18, all time). Each carries its first picture, how many
 * pictures it has, whether it's Sensitive and its reactions, for a gallery's cards; in a gallery, all its pictures in
 * order too (0.10.2), so the viewer steps from post to post without waiting for each one's thread.
 */
export async function listPosts(db: Db, serverId: string, channelId: string, me: string, query: PostsQuery): Promise<{ posts: ForumPostRow[]; open: number; closed: number; more: boolean }> {
  const live = and(eq(forumPosts.channelId, channelId), isNull(messages.deletedAt))
  const activity = sql`coalesce(${lastReplyAtSql}, ${messages.createdAt})`
  const reactionCount = sql<number>`(select count(*)::int from message_reactions r where r.message_id = "messages"."id")`
  const order = query.sort === 'newest' ? [desc(messages.createdAt)] : query.sort === 'reactions' ? [desc(reactionCount), desc(messages.createdAt)] : [desc(activity)]
  const like = query.q ? `%${query.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null
  const rows = await db.select({
    id: messages.id, channelId: messages.channelId, content: messages.content, createdAt: messages.createdAt,
    title: forumPosts.title, closedAt: forumPosts.closedAt, pinnedAt: forumPosts.pinnedAt, lockedAt: messages.threadLockedAt,
    replies: replyCountSql, lastReplyAt: lastReplyAtSql, unread: threadUnreadSql(me),
    lastReplier: sql<string | null>`(select coalesce(u2.name, r.imported_author) from messages r left join "user" u2 on u2.id = r.author_id where r.parent_id = "messages"."id" and r.deleted_at is null order by r.created_at desc limit 1)`,
    files: sql<number>`(select count(*)::int from ${attachments} a where a.message_id = "messages"."id")`,
    author: authorIn(serverId), importedAuthor: messages.importedAuthor, sensitive: messages.sensitive, reactions: reactionCount,
    topReaction: sql<string | null>`(select r.emoji from message_reactions r where r.message_id = "messages"."id" group by r.emoji order by count(*) desc, min(r.created_at) limit 1)`,
  }).from(forumPosts).innerJoin(messages, eq(messages.id, forumPosts.messageId)).leftJoin(user, eq(messages.authorId, user.id))
    .where(and(
      live,
      query.state === 'all' ? undefined : query.state === 'closed' ? isNotNull(forumPosts.closedAt) : isNull(forumPosts.closedAt),
      query.tag ? sql`exists (select 1 from ${forumPostTags} pt where pt.message_id = ${forumPosts.messageId} and pt.tag_id = ${query.tag})` : undefined,
      like ? or(ilike(forumPosts.title, like), ilike(messages.content, like)) : undefined,
    ))
    .orderBy(...(query.state !== 'closed' ? [sql`${forumPosts.pinnedAt} desc nulls last`] : []), ...order, desc(messages.id))
    .offset(query.offset).limit(query.limit + 1)
  const page = rows.slice(0, query.limit)
  const tags = page.length ? await db.select({ messageId: forumPostTags.messageId, tagId: forumPostTags.tagId }).from(forumPostTags).where(inArray(forumPostTags.messageId, page.map((r) => r.id))) : []
  // Each post's pictures, in the order they were attached: the first is its card's
  const files = page.length ? await db.select().from(attachments).where(and(inArray(attachments.messageId, page.map((r) => r.id)), isNull(attachments.removedAt))).orderBy(attachments.createdAt, attachments.id) : []
  const picturesOf = (id: string) => files.filter((a) => a.messageId === id && isShown(a))
  const [totals] = await db.select({ open: sql<number>`count(*) filter (where ${forumPosts.closedAt} is null)::int`, closed: sql<number>`count(*) filter (where ${forumPosts.closedAt} is not null)::int`, n: count() })
    .from(forumPosts).innerJoin(messages, eq(messages.id, forumPosts.messageId)).where(live)
  return {
    posts: page.map((r) => ({
      id: r.id, channelId: r.channelId, title: r.title, excerpt: excerptOf(r.content),
      author: r.author?.id ? r.author : r.importedAuthor ? { id: '', name: r.importedAuthor, image: null } : null,
      createdAt: r.createdAt.toISOString(), replies: r.replies, lastReplyAt: r.lastReplyAt ? new Date(r.lastReplyAt).toISOString() : null, lastReplier: r.lastReplier,
      unread: !!r.unread, files: r.files, tagIds: tags.filter((t) => t.messageId === r.id).map((t) => t.tagId),
      locked: !!r.lockedAt, closedAt: r.closedAt?.toISOString() ?? null, pinnedAt: r.pinnedAt?.toISOString() ?? null,
      firstLine: firstLineOf(r.content), cover: picturesOf(r.id)[0] ? describe(picturesOf(r.id)[0]) : null, pictures: picturesOf(r.id).length,
      sensitive: r.sensitive, reactions: r.reactions, topReaction: r.topReaction,
      ...(query.gallery && { shown: picturesOf(r.id).slice(0, MAX_ATTACHMENTS_PER_MESSAGE).map(describe) }),
    })),
    open: totals?.open ?? 0, closed: totals?.closed ?? 0, more: rows.length > query.limit,
  }
}

/** Everyone looking at the forum hears that a post was made or changed, and reads it again. */
export function announcePost(fastify: FastifyInstance, channelId: string, postId: string, kind: 'created' | 'updated' | 'deleted') {
  fastify.io.to(`channel:${channelId}`).emit(SocketEvents.FORUM_POST, { channelId, postId, kind })
}

/**
 * The tags a post may carry: this forum's, five at most, the moderators'
 * ones only from someone with Manage threads (kept if they were already
 * on it), and at least one where the forum asks. An error's words, or the ids.
 */
export async function checkPostTags(db: Db | Tx, forum: { id: string; requireTag: boolean }, wanted: string[], manages: boolean, already: string[] = [], t: Translate = inEnglish): Promise<{ ok: string[] } | { error: string }> {
  const ids = [...new Set(wanted)]
  const tags = ids.length ? await db.select({ id: forumTags.id, moderated: forumTags.moderated, name: forumTags.name }).from(forumTags).where(and(eq(forumTags.channelId, forum.id), inArray(forumTags.id, ids))) : []
  if (tags.length !== ids.length) return { error: t('One of those tags isn’t this forum’s.') }
  const reserved = tags.find((t) => t.moderated && !manages && !already.includes(t.id))
  if (reserved) return { error: t('Only moderators set “{{tag}}”.', { tag: reserved.name }) }
  // What the author may not take off: a moderators' tag that's on it
  const kept = manages ? [] : (await db.select({ id: forumTags.id }).from(forumTags).where(and(eq(forumTags.channelId, forum.id), eq(forumTags.moderated, true), inArray(forumTags.id, already.length ? already : ['00000000-0000-0000-0000-000000000000'])))).map((t) => t.id)
  const all = [...new Set([...ids, ...kept])]
  if (forum.requireTag && all.length === 0) return { error: t('This forum asks every post for at least one tag.') }
  return { ok: all }
}
