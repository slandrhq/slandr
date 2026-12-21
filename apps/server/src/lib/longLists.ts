/**
 * Lists and objects larger than anything Slandr takes (0.10.0, S17 T4). Zod 3 reads every element of an array even
 * after its `.max()` has failed, and every key of a record, and makes an issue for each bad one: a 1 MB body of
 * 450,000 elements, or a message event whose `alts` held 28,000 keys, was that many issues to build and send back.
 * Requests and socket events are refused here first, so no schema reads them. What's counted: each list's length, each
 * object's keys, and every value in the whole body or event together.
 *
 * The largest Slandr takes: a filter saved whole (1,000 words, 200 allowed phrases and its settings: about 1,250
 * values), the channel order (a server's 500 channels as a list and a record of their parents: about 1,500), a badge
 * given to 500 people. The ceilings are well past those.
 */
export const LIST_MOST = 10_000
export const KEYS_MOST = 1_000
export const VALUES_MOST = 20_000

/**
 * A live event's own, far lower (0.10.0): what the app, the desktop app and bots send over the socket is a message (its
 * largest: ten files, their ten alt texts, a poll's ten answers, five tags, under 100 values), joining or leaving a
 * channel, typing, presence and voice state (a few each). 1,000 values in all is ten times the largest; a 64 kB event
 * holds about 10,000 short keys, which split into objects under KEYS_MOST cost a bystander as much as one wide one.
 */
export const SOCKET_MOST = { list: 1_000, keys: 1_000, values: 1_000 }

/** Whether anything in this parsed JSON is past those: walked without recursion, so no depth stops it. */
export function listTooLong(value: unknown, most = { list: LIST_MOST, keys: KEYS_MOST, values: VALUES_MOST }): boolean {
  const stack: unknown[] = [value]
  let values = 0
  while (stack.length) {
    const v = stack.pop()
    if (v === null || typeof v !== 'object') continue
    if (Array.isArray(v)) {
      if (v.length > most.list || (values += v.length) > most.values) return true
      for (const item of v) if (item !== null && typeof item === 'object') stack.push(item)
    } else {
      let keys = 0
      for (const key in v) {
        if (++keys > most.keys || ++values > most.values) return true
        const item = (v as Record<string, unknown>)[key]
        if (item !== null && typeof item === 'object') stack.push(item)
      }
    }
  }
  return false
}

/**
 * Whether any text in this has a NUL in it, a key's name too (1.0.1): Postgres can't keep one in text or in JSON, so what
 * carries one can't be saved or looked up, and failed as a 500. Walked as above; asked after it, so what's walked is
 * never wider than that.
 */
export function holdsNul(value: unknown): boolean {
  const stack: unknown[] = [value]
  while (stack.length) {
    const v = stack.pop()
    if (typeof v === 'string') {
      if (v.includes('\0')) return true
    } else if (Array.isArray(v)) {
      for (const item of v) if (typeof item === 'string' || (item !== null && typeof item === 'object')) stack.push(item)
    } else if (v !== null && typeof v === 'object') {
      for (const key in v) {
        if (key.includes('\0')) return true
        const item = (v as Record<string, unknown>)[key]
        if (typeof item === 'string' || (item !== null && typeof item === 'object')) stack.push(item)
      }
    }
  }
  return false
}

/**
 * The same, read from JSON's text before it's parsed (0.10.0, for live events: lib/socketParser.ts): each list's length
 * (its commas), each object's keys (its colons) and all of them together, outside strings, one pass with no allocation
 * but a stack of counts. Text that isn't JSON is left for JSON.parse to refuse.
 */
export function jsonTooLong(text: string, most = { list: LIST_MOST, keys: KEYS_MOST, values: VALUES_MOST }): boolean {
  const counts: number[] = []
  const lists: boolean[] = []
  let values = 0, inString = false
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (inString) {
      if (c === 92) i++ // a backslash: the next character is escaped
      else if (c === 34) inString = false
      continue
    }
    if (c === 34) inString = true
    else if (c === 91 || c === 123) {
      // [ counts its first element now (an empty list counts one too: never fewer than there are), { its keys at their colons
      counts.push(c === 91 ? 1 : 0)
      lists.push(c === 91)
      if (c === 91 && ++values > most.values) return true
    } else if (c === 93 || c === 125) {
      counts.pop()
      lists.pop()
    } else if ((c === 44 && lists[lists.length - 1]) || (c === 58 && lists[lists.length - 1] === false)) {
      const n = ++counts[counts.length - 1]
      if (n > (c === 44 ? most.list : most.keys) || ++values > most.values) return true
    }
  }
  return false
}
