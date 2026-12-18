import { and, eq, inArray, sql } from 'drizzle-orm'
import type { ReactionSummary } from '@slandr/shared'
import { messageReactions, type getDb } from '../db/index.js'

type Db = ReturnType<typeof getDb>

/** Each message's reactions (3.17), oldest first, with whether you're among them. */
export async function reactionsFor(db: Db, messageIds: string[], viewerId: string): Promise<Map<string, ReactionSummary[]>> {
  const out = new Map<string, ReactionSummary[]>()
  if (messageIds.length === 0) return out
  const rows = await db
    .select({
      messageId: messageReactions.messageId,
      emoji: messageReactions.emoji,
      count: sql<number>`count(*)::int`,
      me: sql<boolean>`bool_or(${messageReactions.userId} = ${viewerId})`,
      first: sql<string>`min(${messageReactions.createdAt})`,
    })
    .from(messageReactions)
    .where(inArray(messageReactions.messageId, messageIds))
    .groupBy(messageReactions.messageId, messageReactions.emoji)
    .orderBy(sql`min(${messageReactions.createdAt})`)
  for (const r of rows) {
    const list = out.get(r.messageId) ?? []
    list.push({ emoji: r.emoji, count: r.count, me: r.me })
    out.set(r.messageId, list)
  }
  return out
}

/** Adds each message's reactions to it (an empty list when it has none). */
export async function withReactions<T extends { id: string }>(db: Db, rows: T[], viewerId: string): Promise<(T & { reactions: ReactionSummary[] })[]> {
  const found = await reactionsFor(db, rows.map((r) => r.id), viewerId)
  return rows.map((r) => ({ ...r, reactions: found.get(r.id) ?? [] }))
}

/** How many people reacted with this emoji. */
export async function reactionCount(db: Db, messageId: string, emoji: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(messageReactions)
    .where(and(eq(messageReactions.messageId, messageId), eq(messageReactions.emoji, emoji)))
  return row?.n ?? 0
}
