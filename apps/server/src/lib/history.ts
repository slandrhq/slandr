import type { SQL } from 'drizzle-orm'

/**
 * The messages around one (0.7.0: a search result or a pin, however old):
 * half before it (itself included) and half after, and near either end the
 * other side fills the page. fetchPage gets one more row than asked, to tell
 * whether there's more; older rows come newest first, newer oldest first.
 */
export async function aroundWindow<T>(
  fetchPage: (cursor: SQL, newer: boolean, n: number) => Promise<T[]>,
  olderCursor: SQL,
  newerCursor: SQL,
  limit: number,
) {
  const half = Math.ceil(limit / 2)
  let [older, newer] = await Promise.all([fetchPage(olderCursor, false, half), fetchPage(newerCursor, true, limit - half)])
  // Near the start, more of what's after; near the present, more of what's before.
  if (older.length <= half && newer.length > limit - half) newer = await fetchPage(newerCursor, true, limit - older.length)
  else if (newer.length <= limit - half && older.length > half) older = await fetchPage(olderCursor, false, limit - newer.length)
  const takeOlder = Math.min(older.length, Math.max(half, limit - newer.length))
  const takeNewer = Math.min(newer.length, limit - takeOlder)
  return {
    page: [...older.slice(0, takeOlder).reverse(), ...newer.slice(0, takeNewer)],
    hasMore: older.length > takeOlder,
    hasNewer: newer.length > takeNewer,
  }
}
