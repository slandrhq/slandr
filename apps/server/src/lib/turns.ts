/**
 * Turns at one thing done a piece at a time, one piece at once in a process: whoever wants one waits for it. The owners
 * take turns, one piece each, and within an owner its things do; within one thing the pieces go in the order they were
 * asked for. An owner whose piece has just ended goes behind those waiting, so a long job (many pieces) keeps a short
 * one waiting for one piece of each other owner, however much is left of it. For lib/channelDeletion.ts: the order in
 * which channels being deleted are emptied.
 */
export class Turns {
  private readonly owners = new Map<string, Map<string, (() => void)[]>>()
  private busy = false

  /** Waits for this owner's and this thing's turn, then runs `piece` in it; the turn is given back however it ends */
  async take<T>(owner: string, thing: string, piece: () => Promise<T>): Promise<T> {
    await new Promise<void>((go) => {
      let things = this.owners.get(owner)
      if (!things) this.owners.set(owner, things = new Map())
      const list = things.get(thing)
      if (list) list.push(go)
      else things.set(thing, [go])
      this.next()
    })
    try { return await piece() } finally {
      // (a moment later, so a job that asks for its next piece at once is in line again when the next one is chosen)
      setImmediate(() => { this.busy = false; this.next() })
    }
  }

  /** How many pieces wait (for the tests) */
  get waiting() {
    let n = 0
    for (const things of this.owners.values()) for (const list of things.values()) n += list.length
    return n
  }

  // A Map keeps the order its keys came in: taken out and put back, an owner (and its thing) goes to the back
  private next() {
    if (this.busy) return
    for (const [owner, things] of this.owners) {
      for (const [thing, list] of things) {
        const go = list.shift()!
        things.delete(thing)
        if (list.length) things.set(thing, list)
        this.owners.delete(owner)
        if (things.size) this.owners.set(owner, things)
        this.busy = true
        go()
        return
      }
    }
  }
}
