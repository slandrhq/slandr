// A filter's words read against a text (0.10.0, S9): many words together, in time proportional to the text's length ×
// the words' size, whatever they say. There is no regular expression here, on purpose: one with neighbouring steps that
// can read the same characters tries every way of dividing a run of them, and two rounds of limits on which words it
// took and what it read were each beaten. Nothing is tried twice here, so nothing needs limiting. A filter's thousand
// words as one regular expression also took over a second to build, each time the filter changed.
//
// Each word is a chain of steps, one bit each, every word's side by side in an array of 32-bit numbers, with one bit
// more before each word to begin from. A bit that's set says "a word's reading has got this far". Each character of the
// text moves all of them at once: a bit moves to its next step if that step reads the character, and stays if its own
// step repeats and reads it. Which steps read a character is one mask per character, so one pass over the array is
// every word's step for it, set bits or not. Steps that may be skipped (a *, a gap in a phrase) are passed over at once.

/** One step of a word. It reads the characters of `reads`, or `any` letter or digit ('word') or white space ('space'). */
export interface Step { reads?: string; any?: 'word' | 'space'; repeats: boolean; optional: boolean }

const WORD = /[\p{L}\p{N}]/u
const SPACE = /\s/u
// Two forms of a letter that are one to a case-insensitive regular expression (σ and ς), as these words were read before.
// Not the dotless ı: its capital is I, but it's a letter of its own (Turkish sık isn't sik).
const folded = (c: string) => { if (c === 'ı') return c; const up = c.toUpperCase(); return up.length === c.length ? up.toLowerCase() : c }
const NO_BITS = new Uint32Array(0)
// How many characters' masks are kept at once: a text of all different characters makes each anew, at the cost of one pass
const MASKS_KEPT = 256
// How many characters are read before giving way (read's Generator): a few milliseconds' work at a filter's largest
const PAUSE_EVERY = 1024

interface Seen { mask: Uint32Array; word: boolean }

/** The whole character at an index of a string (a pair of surrogates is one). */
const charAt = (text: string, i: number) => { const code = text.charCodeAt(i); return code >= 0xd800 && code < 0xdc00 && i + 1 < text.length ? text.slice(i, i + 2) : text[i] }

export class WordMatcher {
  private readonly size: number
  private readonly begin: Uint32Array
  private readonly stays: Uint32Array
  private readonly skips: Uint32Array
  private readonly ends: Uint32Array
  // The ends of words cut short (a stored word past the limit): finished with no end of a word asked for
  private readonly openEnds: Uint32Array
  private readonly opening: boolean
  private readonly wordBits: Uint32Array
  private readonly spaceBits: Uint32Array
  private readonly skipping: boolean
  // The steps that read each character, and each last bit's word
  private readonly readers = new Map<string, Int32Array>()
  private readonly endOf = new Map<number, string>()
  private readonly seen = new Map<string, Seen>()
  // Working space for one reading, kept for the next. A reading that pauses can have another beside it on this same
  // matcher (a server reads filters for many people at once), which then makes its own.
  private spare: [Uint32Array, Uint32Array] | null

  /** `words`: each as its text and its chain of steps; `open`, cut short. */
  constructor(words: { word: string; steps: Step[]; open?: boolean }[]) {
    const bits = words.reduce((sum, w) => sum + w.steps.length + 1, 0)
    this.size = Math.ceil(bits / 32)
    const array = () => new Uint32Array(this.size)
    this.begin = array(); this.stays = array(); this.skips = array(); this.ends = array(); this.openEnds = array(); this.wordBits = array(); this.spaceBits = array()
    this.spare = [array(), array()]
    const on = (set: Uint32Array, bit: number) => { set[bit >>> 5] |= 1 << (bit & 31) }
    const readers = new Map<string, number[]>()
    let bit = 0
    for (const { word, steps, open } of words) {
      on(this.begin, bit)
      // A step that may be skipped at the very start (a word read backwards ends in one): begun from past it too
      for (let i = 0; i < steps.length && steps[i].optional; i++) on(this.begin, bit + i + 1)
      steps.forEach((step, i) => {
        const at = bit + i + 1
        if (step.repeats) on(this.stays, at)
        if (step.optional) on(this.skips, at - 1)
        if (step.any === 'word') on(this.wordBits, at)
        if (step.any === 'space') on(this.spaceBits, at)
        for (const c of step.reads ?? '') {
          const key = folded(c)
          const list = readers.get(key)
          if (list) list.push(at)
          else readers.set(key, [at])
        }
      })
      bit += steps.length + 1
      on(this.ends, bit - 1)
      if (open) on(this.openEnds, bit - 1)
      this.endOf.set(bit - 1, word)
    }
    for (const [c, list] of readers) this.readers.set(c, Int32Array.from(list))
    this.skipping = this.skips.some((b) => b !== 0)
    this.opening = this.openEnds.some((b) => b !== 0)
  }

  /** About what this keeps in memory, in bytes. */
  get bytes() {
    let steps = 0
    for (const list of this.readers.values()) steps += list.length * 4 + 80
    return steps + this.size * 4 * 9 + this.endOf.size * 64
  }

  /** The masks made for a text: kept across the readings of one text, let go after it. A reading beside this one makes its own again. */
  forget() { this.seen.clear() }

  /** What a character does: which steps read it, and whether it's part of a word. */
  private look(c: string): Seen {
    const kept = this.seen.get(c)
    if (kept) return kept
    const word = WORD.test(c)
    const space = SPACE.test(c)
    const list = this.readers.get(folded(c))
    let mask = word ? this.wordBits : space ? this.spaceBits : NO_BITS
    if (list) {
      mask = mask === NO_BITS ? new Uint32Array(this.size) : mask.slice()
      for (const bit of list) mask[bit >>> 5] |= 1 << (bit & 31)
    }
    if (this.seen.size >= MASKS_KEPT) this.seen.clear()
    const fresh = { mask, word }
    this.seen.set(c, fresh)
    return fresh
  }

  /**
   * Reads the text from `from`, saying each place a word stands finished and alone (`found`: its end, and which bits
   * finished there; true stops). `once`: words begin only at `from`, and nothing is asked of what comes before it.
   * `to`: where reading stops. Gives way every PAUSE_EVERY characters, and returns how many it read.
   */
  private *read(text: string, from: number, once: boolean, found: (end: number, bits: number, at: number) => boolean, to = text.length): Generator<void, number> {
    const { size, begin, stays, skips, ends, openEnds, opening, skipping } = this
    // The character before where this starts is part of a word
    let before = false
    if (from > 0 && !once) {
      const code = text.charCodeAt(from - 1)
      before = this.look(code >= 0xdc00 && code < 0xe000 && from > 1 ? text.slice(from - 2, from) : text[from - 1]).word
    }
    let [now, next] = this.spare ?? [new Uint32Array(size), new Uint32Array(size)]
    this.spare = null
    now.fill(0)
    let alive = false
    let starting = true
    let i = from
    let pause = from + PAUSE_EVERY
    while (i < to) {
      if (i >= pause) {
        pause = i + PAUSE_EVERY
        yield
      }
      const c = charAt(text, i)
      const after = i + c.length
      const { mask, word } = this.look(c)
      const beginning = once ? starting : !before
      starting = false
      // Nothing under way, and no word can begin here: nothing to do
      if ((alive || beginning) && mask !== NO_BITS) {
        let carry = 0
        let over = 0
        let overAgain = 0
        let any = 0
        for (let w = 0; w < size; w++) {
          const was = beginning ? now[w] | begin[w] : now[w]
          let is = (((was << 1) | carry) | (was & stays[w])) & mask[w]
          carry = was >>> 31
          // Passed over at once, twice: a * and the gap after it are the most that follow each other
          if (skipping) {
            const one = is & skips[w]
            is |= (one << 1) | over
            over = one >>> 31
            const two = is & skips[w]
            is |= (two << 1) | overAgain
            overAgain = two >>> 31
          }
          next[w] = is
          any |= is
        }
        alive = any !== 0
        const turned = now
        now = next
        next = turned
        const standing = alive && (after >= text.length || !this.look(charAt(text, after)).word)
        if (standing || (alive && opening)) {
          for (let w = 0; w < size; w++) {
            const done = now[w] & (standing ? ends[w] : openEnds[w])
            if (done && found(after, done, w)) {
              this.spare = [now, next]
              return after - from
            }
          }
        }
      } else if (alive) {
        // A character no step reads ends everything under way
        now.fill(0)
        alive = false
      } else if (once) {
        break
      }
      before = word
      i = after
    }
    this.spare = [now, next]
    return i - from
  }

  /** The word found in this text first, standing alone (no letter or digit touching either end), or null. */
  *first(text: string): Generator<void, string | null> {
    let hit: string | null = null
    yield* this.read(text, 0, false, (_end, bits, at) => {
      hit = this.endOf.get(at * 32 + (31 - Math.clz32(bits & -bits))) ?? null
      return true
    })
    this.forget()
    return hit
  }

  /** Every place in this text a word ends, standing alone, in order. */
  *endsIn(text: string): Generator<void, number[]> {
    const out: number[] = []
    yield* this.read(text, 0, false, (end) => {
      if (out[out.length - 1] !== end) out.push(end)
      return false
    })
    return out
  }

  /** How far a word beginning exactly at `from` reaches, at its longest (reading no further than `to`), or -1; and how much that read. */
  *reachFrom(text: string, from: number, to = text.length): Generator<void, { far: number; read: number }> {
    let far = -1
    const read = yield* this.read(text, from, true, (end) => { far = end; return false }, to)
    return { far, read }
  }
}
