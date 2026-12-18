/**
 * Where a message may be missing in an encrypted conversation (0.10.0 E3-5 slice 5, decision E-D5). Each format-3
 * message carries its sender device's counter (`seq: [deviceId, n]`, copied into each edit). Within the stretch of a
 * conversation a device holds (its loaded messages, in the instance's order), for each author and sending device, the
 * counters of the messages it opened: where the next one it opened skips numbers that it hasn't seen anywhere in the
 * stretch, those are missing unless as many of that author's messages between the two are ones this device couldn't
 * show (no key, didn't arrive as sealed, needs a newer Slandr, still opening), or the instance lists that many of the
 * author's encrypted messages deleted between them. Otherwise one quiet line goes after the first of the two. A counter
 * going back, or repeated, says nothing (decision E35-D4). Nothing here asks or keeps anything (e2eeStore does).
 */

/**
 * A message as the gap rule reads it: its counter if it opened in format 3, whether this device couldn't show it, and
 * whether it's still being opened (`opening`: it counts as one that couldn't be shown, and a skip across it is neither
 * drawn nor asked about until it has opened, so a page being opened asks nothing on the way), and whether the list isn't
 * known to run on to it from the message before it (`breakBefore`, fix round 1: two runs joined that weren't seen to meet)
 */
export interface GapItem { id: string; authorId: string | null; seq?: [string, number] | null; unshown: boolean; opening?: boolean; breakBefore?: boolean }
/**
 * (fix round 1, C5) In an answer, by this key: the instance counted more deleted messages in the range than it counts
 * (@slandr/shared's DELETED_COUNT_MAX), which covers any skip there
 */
export const MANY = '*'
/** A range of the listing a device asks the instance about: deleted messages strictly between `from` and `to` */
export interface GapRange { from: string; to: string }
export const rangeKey = (r: GapRange) => `${r.from}:${r.to}`

/**
 * The lines to draw (after which message, whose; `afterId` '' for the top of the stretch) and the ranges still to ask
 * about, given the instance's answers so far (`deleted`: by rangeKey, each author's count; a range not answered yet
 * draws nothing). `fromStart`: the stretch begins where the conversation does, so a device's counter, which starts at 1
 * in each conversation, says what's missing before its first message there too (a range from the start: `from` '').
 * `self`: this device's id, whose own counter it doesn't check (it knows what it sent, and its own sends that failed
 * would be lines to itself)
 */
export function findGaps(items: GapItem[], deleted: (key: string) => Record<string, number> | undefined, { fromStart = false, self }: { fromStart?: boolean; self?: string } = {}): { gaps: { afterId: string; authorId: string }[]; asks: GapRange[] } {
  // (fix round 1, S1: a stretch ends where the list joins two runs that weren't seen to meet (`breakBefore`): nothing is
  // compared across it, so no line is drawn over messages the device hasn't loaded; only the first may start at the
  // conversation's start)
  const out: { gaps: { afterId: string; authorId: string }[]; asks: GapRange[] } = { gaps: [], asks: [] }
  let from = 0
  for (let i = 1; i <= items.length; i++) {
    if (i < items.length && !items[i].breakBefore) continue
    const part = findInStretch(items.slice(from, i), deleted, { fromStart: fromStart && from === 0, self })
    out.gaps.push(...part.gaps)
    out.asks.push(...part.asks)
    from = i
  }
  return out
}
function findInStretch(items: GapItem[], deleted: (key: string) => Record<string, number> | undefined, { fromStart, self }: { fromStart: boolean; self?: string }): { gaps: { afterId: string; authorId: string }[]; asks: GapRange[] } {
  const runs = new Map<string, { i: number; n: number }[]>()
  items.forEach((m, i) => {
    if (!m.authorId || !m.seq || m.unshown || m.seq[0] === self) return
    const k = `${m.authorId}|${m.seq[0]}`
    // (fix round 3, Codex's round 3 NIT: added to the run in place, not copied each time)
    const run = runs.get(k)
    if (run) run.push({ i, n: m.seq[1] })
    else runs.set(k, [{ i, n: m.seq[1] }])
  })
  const gaps: { afterId: string; authorId: string }[] = [], asks: GapRange[] = []
  for (const [k, run] of runs) {
    const authorId = k.slice(0, k.indexOf('|'))
    const seen = new Set(run.map((x) => x.n))
    // (from the highest counter so far: one that goes back, or repeats, moves nothing and says nothing; from the start, a
    // counter 0 before the stretch)
    if (fromStart) run.unshift({ i: -1, n: 0 })
    let a = run[0]
    for (let j = 1; j < run.length; j++) {
      const b = run[j]
      if (b.n <= a.n) continue
      const was = a
      a = b
      if (b.n === was.n + 1) continue
      // (numbers seen elsewhere in the stretch aren't missing: out of the counter's order says nothing)
      let missing = 0
      for (let n = was.n + 1; n < b.n && missing <= 1000; n++) if (!seen.has(n)) missing++
      if (!missing) continue
      let unshown = 0, opening = false
      for (let i = was.i + 1; i < b.i; i++) {
        if (items[i].opening) opening = true
        if (items[i].authorId === authorId && items[i].unshown) unshown++
      }
      if (unshown >= missing || opening) continue
      const range = { from: was.i < 0 ? '' : items[was.i].id, to: items[b.i].id }
      const answer = deleted(rangeKey(range))
      if (!answer) { asks.push(range); continue }
      if (answer[MANY] || unshown + (answer[authorId] ?? 0) >= missing) continue
      // (one from the start goes after the message before it in the stretch, or at its top)
      gaps.push({ afterId: was.i >= 0 ? items[was.i].id : b.i > 0 ? items[b.i - 1].id : '', authorId })
    }
  }
  return { gaps, asks }
}
