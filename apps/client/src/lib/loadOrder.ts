// ------------------------------------------------------------------
// Lists that a late answer overwrites (0.9.18, 5d). A store asks for its whole
// list more than once (a page load, a reconnect's "ready", an event that says
// "ask again") and hears changes live in between; answers land in any order.
// Without an order, whichever answer lands last is drawn, so an older one put
// back an unread dot that was cleared, a preview, a channel that was deleted,
// a server you had just left. The server list was ordered this way in 0.9.13
// (serverStore.loadServers); this is the same rule for the others:
//
//   - each load is numbered as it's asked for, and an answer older than the
//     one drawn is dropped;
//   - what a live event or your own change touched since a load was asked for
//     stays as it is here when that load's answer lands (a field of an item,
//     or the whole item: one added, changed or removed live).
//
// Every live change either touches what it changed or asks for the list again,
// so the newest answer always ends up drawn with nothing lost.
// ------------------------------------------------------------------

export class LoadOrder {
  private asked = 0
  private shown = 0
  // What was touched, and the newest load asked for when it was: by item, '*' for the whole item
  private touched = new Map<string, Map<string, number>>()

  /** A load is asked for now: its number, for take() and keep() when it's answered. */
  ask() { return ++this.asked }

  /** Whether load `n`'s answer may be drawn (not when a newer answer has been), marking it drawn if so. */
  take(n: number) {
    if (n < this.shown) return false
    this.shown = n
    // What was touched before every load still out was asked for can't matter to any of them
    for (const [id, fields] of this.touched) {
      for (const [field, at] of fields) if (at < n) fields.delete(field)
      if (!fields.size) this.touched.delete(id)
    }
    return true
  }

  /** Changed here or heard live: `fields` of item `id`, or the whole item (added or changed) when none are named. */
  touch(id: string, ...fields: string[]) {
    let mine = this.touched.get(id)
    if (!mine) this.touched.set(id, (mine = new Map()))
    if (!fields.length) mine.delete('-')
    for (const field of fields.length ? fields : ['*']) mine.set(field, this.asked)
  }

  /** Item `id` was removed here or live: an older answer that still has it leaves it out. */
  removed(id: string) {
    this.touched.set(id, new Map([['-', this.asked]]))
  }

  /** Whether `field` of item `id` (the whole item: '*'; its removal: '-') was touched since load `n` was asked for. */
  since(n: number, id: string, field = '*') {
    const at = this.touched.get(id)?.get(field)
    return at !== undefined && at >= n
  }

  /** The fields of item `id` touched since load `n` was asked for (not the whole item's marks). */
  fieldsSince(n: number, id: string) {
    const out: string[] = []
    for (const [field, at] of this.touched.get(id) ?? []) if (field !== '*' && field !== '-' && at >= n) out.push(field)
    return out
  }

  /** Forget it all (signed out, the server left): every answer still on its way is dropped. */
  reset() {
    this.shown = ++this.asked
    this.touched.clear()
  }
}

/**
 * Load `n`'s answer with what was touched since it was asked for kept as it is in `current`: an item removed since stays
 * out, one touched whole is the current one (added at the end when the answer is too old to have it), and a touched
 * field keeps its current value. Order is the answer's.
 */
export function keepTouched<T extends object>(order: LoadOrder, n: number, answer: T[], current: T[] | null | undefined, key: (item: T) => string): T[] {
  const now = new Map((current ?? []).map((item) => [key(item), item]))
  const inAnswer = new Set<string>()
  const out: T[] = []
  for (const item of answer) {
    const id = key(item)
    inAnswer.add(id)
    const here = now.get(id)
    if (order.since(n, id, '-')) continue
    if (order.since(n, id)) { out.push(here ?? item); continue }
    const fields = here ? order.fieldsSince(n, id) : []
    out.push(fields.length ? { ...item, ...Object.fromEntries(fields.map((f) => [f, here![f as keyof T]])) } : item)
  }
  for (const [id, item] of now) if (!inAnswer.has(id) && order.since(n, id)) out.push(item)
  return out
}
