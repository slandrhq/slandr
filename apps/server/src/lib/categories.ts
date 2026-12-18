import { and, asc, eq, inArray, min } from 'drizzle-orm'
import { channelOverrides, channels, servers, type getDb } from '../db/index.js'
import { unsync } from './overrides.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

// The categories every server starts with (0.7.5), in this order, and the
// kinds of channel that go in each.
export const DEFAULT_CATEGORIES = [
  { name: 'Text channels', kinds: ['text', 'video'] },
  { name: 'Voice channels', kinds: ['voice'] },
  { name: 'Pages', kinds: ['pages'] },
] as const

/**
 * Give a server its default categories once (0.7.5), and put its channels
 * in them by kind, so nothing looks different until the server changes it.
 * A channel with permissions of its own keeps them (not synced). The
 * categories go above every channel's position, keeping each channel's
 * order within its category.
 */
export async function setUpCategories(db: Db | Tx, serverId: string) {
  const [server] = await db.select({ done: servers.categoriesSetUp }).from(servers).where(eq(servers.id, serverId)).limit(1)
  if (!server || server.done) return
  const [{ lowest }] = await db.select({ lowest: min(channels.position) }).from(channels).where(eq(channels.serverId, serverId))
  const top = (lowest ?? 0) - DEFAULT_CATEGORIES.length
  const ownRules = new Set((await db.selectDistinct({ id: channelOverrides.channelId }).from(channelOverrides)
    .innerJoin(channels, eq(channels.id, channelOverrides.channelId)).where(eq(channels.serverId, serverId))).map((r) => r.id))
  for (const [i, cat] of DEFAULT_CATEGORIES.entries()) {
    const [made] = await db.insert(channels).values({ serverId, name: cat.name, type: 'category', position: top + i }).returning({ id: channels.id })
    const inIt = await db.select({ id: channels.id }).from(channels)
      .where(and(eq(channels.serverId, serverId), inArray(channels.type, [...cat.kinds]))).orderBy(asc(channels.position))
    for (const c of inIt) await db.update(channels).set({ parentId: made.id, permissionsSynced: !ownRules.has(c.id) }).where(eq(channels.id, c.id))
  }
  await db.update(servers).set({ categoriesSetUp: true }).where(eq(servers.id, serverId))
}

/** Every server that hasn't had them yet (run as the server starts). */
export async function setUpAllCategories(db: Db) {
  const waiting = await db.select({ id: servers.id }).from(servers).where(eq(servers.categoriesSetUp, false))
  for (const s of waiting) await db.transaction((tx) => setUpCategories(tx, s.id))
  return waiting.length
}

/** Deleting a category: its channels keep its permissions as their own, and move above every category. */
export async function releaseChannelsOf(db: Db | Tx, categoryId: string) {
  const inIt = await db.select({ id: channels.id, synced: channels.permissionsSynced }).from(channels).where(eq(channels.parentId, categoryId))
  for (const c of inIt) {
    if (c.synced) await unsync(db, c.id, categoryId)
    await db.update(channels).set({ parentId: null }).where(eq(channels.id, c.id))
  }
}
