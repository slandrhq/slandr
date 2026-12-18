import { withAttachments } from './attachments.js'
import { withForwards } from './forwards.js'
import { and, desc, eq, isNull, sql, type SQL } from 'drizzle-orm'
import { markdownToPlain, parseSearch, type SearchQuery } from '@slandr/shared'
import { channels, messages, pages, user, type getDb } from '../db/index.js'
import { mentionsIn, resolveMentions } from './notify.js'
import { authorIn } from './profile.js'


type Db = ReturnType<typeof getDb>

// Where a search looks: the channels of a server you can read (as a
// condition on "channels"), or one direct message.
export type SearchScope =
  | { serverId: string; channels: SQL }
  | { serverId: null; channelId: string }

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

/**
 * How far a search counts its matches (0.10.0): a word as short as a letter in a large server matched hundreds of
 * thousands of messages, every one of them counted for each page asked for. Past this, `total` says this many and
 * `totalCapped` that there are more.
 */
export const SEARCH_COUNT_MOST = 10_000

/**
 * Messages matching a search (3.4, 2.3), newest first: every word (or a
 * longer word it starts), plus the filters, whether chosen as chips or
 * typed (from:, in:, has:). Deleted messages never match; thread replies do.
 */
export async function searchMessages(db: Db, scope: SearchScope, query: SearchQuery) {
  const parsed = parseSearch(query.q)
  const empty = { results: [], total: 0, totalCapped: false, hasMore: false, terms: parsed.terms }
  const filtered = parsed.terms.length > 0 || parsed.from || parsed.in || parsed.has || query.channelId || query.authorId || query.has || query.after
  if (!filtered) return empty

  // A conversation's lines (a call, a group's change) aren't messages to find (0.9.18)
  const where: (SQL | undefined)[] = [isNull(messages.deletedAt), isNull(messages.event)]
  // A page's discussion root (0.7.4) is the page's title, found as a page instead.
  where.push(sql`not exists (select 1 from pages p where p.thread_root_id = ${messages.id})`)
  if (scope.serverId === null) {
    where.push(eq(messages.channelId, scope.channelId))
    // Encrypted messages (0.9.2) are ciphertext here: searching them is the device's job.
    where.push(isNull(messages.e2eeEpoch))
  } else {
    where.push(sql`${messages.channelId} in (select "channels"."id" from "channels" where ${scope.channels})`)
    if (query.channelId) where.push(eq(messages.channelId, query.channelId))
    if (parsed.in) where.push(sql`${messages.channelId} in (select c.id from channels c where c.server_id = ${scope.serverId} and c.name = ${parsed.in})`)
  }
  if (query.authorId) where.push(eq(messages.authorId, query.authorId))
  if (parsed.from) where.push(sql`${messages.authorId} in (select u.id from "user" u where u.name ilike ${`${likeEscape(parsed.from)}%`})`)
  const has = query.has ?? parsed.has
  if (has === 'link') where.push(sql`${messages.content} ~* 'https?://'`)
  if (has === 'file') where.push(sql`exists (select 1 from attachments a where a.message_id = ${messages.id})`)
  if (has === 'image') where.push(sql`exists (select 1 from attachments a where a.message_id = ${messages.id} and a.content_type = 'image/webp' and a.width is not null)`)
  if (query.after) where.push(sql`${messages.createdAt} > ${query.after.toISOString()}::timestamptz`)
  // Only letters and digits reach the tsquery (see searchTerms).
  if (parsed.terms.length) where.push(sql`${messages.search} @@ to_tsquery('simple', ${parsed.terms.map((t) => `${t}:*`).join(' & ')})`)

  const matches = db.select({ one: sql`1`.as('one') }).from(messages).where(and(...where)).limit(SEARCH_COUNT_MOST + 1).as('matches')
  const [{ counted }] = await db.select({ counted: sql<number>`count(*)::int` }).from(matches)
  if (counted === 0) return empty
  const total = Math.min(counted, SEARCH_COUNT_MOST)

  if (query.before) where.push(sql`(${messages.createdAt}, ${messages.id}) < (select created_at, id from messages where id = ${query.before})`)
  const rows = await db
    .select({
      id: messages.id,
      channelId: messages.channelId,
      channelName: channels.name,
      parentId: messages.parentId,
      content: messages.content,
      viaAdmin: messages.viaAdmin,
      editedAt: messages.editedAt,
      createdAt: messages.createdAt,
      sensitive: messages.sensitive,
      author: authorIn(scope.serverId ?? null),
      // An imported message (0.9.2): the name its author had, with no account behind it
      importedAuthor: messages.importedAuthor,
    })
    .from(messages)
    .innerJoin(channels, eq(messages.channelId, channels.id))
    .leftJoin(user, eq(messages.authorId, user.id))
    .where(and(...where))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(query.limit + 1)

  const page = rows.slice(0, query.limit)
  const resolved = await resolveMentions(db, scope.serverId, page.map((m) => m.content))
  return {
    results: await withForwards(db, await withAttachments(db, page.map((m) => ({ ...m, author: m.author?.id ? m.author : null, mentions: mentionsIn(m.content, resolved) })))),
    total,
    totalCapped: counted > SEARCH_COUNT_MOST,
    hasMore: rows.length > query.limit,
    terms: parsed.terms,
  }
}

/**
 * Pages matching a search (0.7.4), shown above messages: every word in the
 * title or text, in the channels you can see (or the one chosen, or in:).
 * Filters about people or files leave pages out. Up to 10, best first.
 */
export async function searchPages(db: Db, scope: SearchScope, query: SearchQuery) {
  if (scope.serverId === null) return []
  const parsed = parseSearch(query.q)
  if (!parsed.terms.length || parsed.from || parsed.has || query.has || query.authorId || query.before) return []
  const tsq = parsed.terms.map((t) => `${t}:*`).join(' & ')
  const where: SQL[] = [
    sql`${pages.channelId} in (select "channels"."id" from "channels" where ${scope.channels})`,
    sql`${pages.search} @@ to_tsquery('simple', ${tsq})`,
  ]
  if (query.channelId) where.push(eq(pages.channelId, query.channelId))
  if (parsed.in) where.push(sql`${pages.channelId} in (select c.id from channels c where c.server_id = ${scope.serverId} and c.name = ${parsed.in})`)
  if (query.after) where.push(sql`${pages.updatedAt} > ${query.after.toISOString()}::timestamptz`)
  const rows = await db
    .select({
      id: pages.id, channelId: pages.channelId, channelName: channels.name, title: pages.title, content: pages.content,
      updatedAt: pages.updatedAt, updatedBy: user.name,
    })
    .from(pages)
    .innerJoin(channels, eq(channels.id, pages.channelId))
    .leftJoin(user, eq(user.id, pages.updatedBy))
    .where(and(...where))
    .orderBy(sql`ts_rank(${pages.search}, to_tsquery('simple', ${tsq})) desc`, desc(pages.updatedAt))
    .limit(10)
  return rows.map(({ content, ...p }) => ({ ...p, snippet: snippetAround(markdownToPlain(content).replace(/\s+/g, ' '), parsed.terms) }))
}

/** A line of the page around the first word found (the whole start when the title matched). */
function snippetAround(text: string, terms: string[]) {
  const lower = text.toLowerCase()
  const at = terms.map((t) => lower.indexOf(t.toLowerCase())).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0
  const start = Math.max(0, at - 60)
  return (start > 0 ? '…' : '') + text.slice(start, start + 180).trim() + (start + 180 < text.length ? '…' : '')
}
