/**
 * Work a socket's leaving starts (0.9.21): its presence written down and announced. Stopping closes every open
 * connection first (plugins/socket.ts's preClose), and that work must finish before Redis and the database close, or
 * a late command fails ("Connection is closed") and the process dies before its clean-up has run. Each piece is kept
 * here until it settles; `drained()` waits for them, up to a limit.
 */
const pending = new Set<Promise<unknown>>()
let stopping = false

/** The stop has begun (plugins/socket.ts's preClose): a connection still being let in is closed instead (socket/index.ts). */
export function beginStopping() { stopping = true }
export const isStopping = () => stopping

/** Keep a piece of work until it settles; its failure is logged, never thrown at nobody. */
export function track(work: Promise<unknown>, onError: (err: unknown) => void) {
  const kept = work.catch(onError).finally(() => { pending.delete(kept) })
  pending.add(kept)
}

/** Whatever is still running, settled (or `ms` gone by). */
export async function drained(ms = 5000) {
  if (!pending.size) return
  await Promise.race([Promise.allSettled([...pending]), new Promise((r) => setTimeout(r, ms).unref())])
}
