/**
 * What a server's roles or members changing makes this app fetch again (0.10.0), coalesced per server and kind (and
 * Home's lists and the threads you follow, each its own key: a reply a second in a followed thread asked for them about
 * once a second in each tab, past their limit with two tabs open): the
 * first change at once, then at most one more every REFETCH_EVERY_MS, at the end of that wait, so the last change is
 * never missed. A moderator giving sixty roles in a minute was sixty refetches of every open member list here, past
 * the server's own limit on them; now it's one at once and one every three seconds at most.
 */
export const REFETCH_EVERY_MS = 3000

const last = new Map<string, number>()
// What each key's wait runs when it's over: the latest asker's (K1 fix round 1: a panel closed and opened again while one
// waited had its own refresh swallowed, the wait running the closed panel's, which did nothing)
const waiting = new Map<string, () => void>()

export function refetchSoon(key: string, run: () => void, now: () => number = Date.now, wait: (f: () => void, ms: number) => unknown = setTimeout) {
  if (waiting.has(key)) { waiting.set(key, run); return }
  const since = now() - (last.get(key) ?? -Infinity)
  if (since >= REFETCH_EVERY_MS) {
    last.set(key, now())
    run()
    return
  }
  waiting.set(key, run)
  wait(() => {
    const latest = waiting.get(key) ?? run
    waiting.delete(key)
    last.set(key, now())
    latest()
  }, REFETCH_EVERY_MS - since)
}

/** The longest a refused background refresh waits before it asks once more, in seconds */
export const RETRY_MOST_SECONDS = 60

/**
 * A background refresh refused for asking too often (a 429, 0.10.0): asked once more after its Retry-After (60 seconds
 * at most; 5 when it said none), so the list it keeps isn't left stale until the next change. Once: refused again, it
 * waits for the next change. Any other failure is the caller's, as before.
 */
export async function retryRefused(run: () => Promise<unknown>, wait: (f: () => void, ms: number) => unknown = setTimeout) {
  try {
    await run()
  } catch (err) {
    const refused = err as { status?: number; retryAfter?: number }
    if (refused?.status !== 429) throw err
    const seconds = Math.min(RETRY_MOST_SECONDS, Math.max(1, refused.retryAfter ?? 5))
    wait(() => { run().catch(() => {}) }, seconds * 1000)
  }
}

/**
 * A load that may be overtaken (0.10.0): `load` reads what's wanted at the version it's given; if the version moved
 * on while it was reading (a change the trailing refetch above asked for, landing on a load still under way, would
 * otherwise be lost), it reads again, at most `most` times in a row. False when it gave up with the version still
 * moved: what it loaded stays stale, and whoever shows it loads again once it's quiet (useMemberList's effect).
 */
export async function loadCaughtUp(versionNow: () => number, load: (version: number) => Promise<void>, most = 3) {
  for (let i = 0; i < most; i++) {
    const version = versionNow()
    await load(version)
    if (versionNow() === version) return true
  }
  return false
}
