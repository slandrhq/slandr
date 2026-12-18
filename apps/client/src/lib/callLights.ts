/**
 * Who's talking over a share watched in full screen (0.10.2): the row of small avatars at the screen's top right
 * (components/voice/FullLights). Which people it shows, in what order, and how many fold into "+N". Pure, so the
 * rules are tested on their own (test/unit/call-lights.test.mjs).
 *
 * You are in it, first, whenever you're in the call (the owner's choice: it doubles as a check that your
 * microphone picks you up). The others follow in call order, the order the call's people arrive in (who joined first),
 * so nobody moves about as people talk. Past the most the row holds, the last place is "+N" for the rest, and the
 * places go to whoever is talking now, then whoever talked last, then call order: a folded person who starts
 * talking takes the place of the one quiet longest, so a speaker is always in sight.
 */

/** The most the row holds (avatars and the "+N" together): six where the full-screen box is 640 px wide or more, four below. */
export const lightsMax = (width: number) => (width >= 640 ? 6 : 4)

/** An avatar's size in the row and the room between two, by the same width. */
export const lightsSize = (width: number) => (width >= 640 ? { avatar: 28, gap: 6 } : { avatar: 24, gap: 4 })

export interface LightsInput {
  // The call's people in call order; may include you, and may (for a moment) name someone twice
  order: readonly string[]
  // You, when signed in
  me?: string
  // Who is talking now
  talking: ReadonlySet<string>
  // When each person last talked (any clock; a larger number is later). Nobody in it never talked
  lastTalk: ReadonlyMap<string, number>
  // The others the row showed last time, so a place changes hands only by the rules above
  kept: readonly string[]
  // The most the row holds (lightsMax)
  max: number
}

export interface LightsRow {
  // Whether you are in it (first)
  you: boolean
  // The others it shows, in call order
  shown: string[]
  // How many are folded into "+N" (0: no chip)
  more: number
}

export function lightsRow({ order, me, talking, lastTalk, kept, max }: LightsInput): LightsRow {
  const seen = new Set<string>()
  const others: string[] = []
  for (const id of order) if (id !== me && !seen.has(id)) { seen.add(id); others.push(id) }
  const you = !!me && order.includes(me)
  const room = Math.max(0, Math.floor(max) - (you ? 1 : 0))
  if (others.length <= room) return { you, shown: others, more: 0 }

  const place = new Map(others.map((id, i) => [id, i]))
  // How recently each talked: talking now above all; never, below all
  const heard = (id: string) => (talking.has(id) ? Infinity : lastTalk.get(id) ?? -Infinity)
  // The one quiet longest; of those never heard, the latest to join (the first to join keep their places)
  const quietest = (ids: string[]) => ids.reduce((a, b) => (heard(b) < heard(a) || (heard(b) === heard(a) && place.get(b)! > place.get(a)!) ? b : a))

  const slots = Math.max(0, room - 1)
  const picked: string[] = []
  for (const id of kept) if (place.has(id) && !picked.includes(id)) picked.push(id)
  // Fewer places than last time (a narrower screen): the quiet longest go first
  while (picked.length > slots) picked.splice(picked.indexOf(quietest(picked)), 1)
  // Places left empty (someone left): talking now, then talked last, then call order
  const rest = others.filter((id) => !picked.includes(id))
    .sort((a, b) => heard(b) - heard(a) || place.get(a)! - place.get(b)!)
  while (picked.length < slots && rest.length) picked.push(rest.shift()!)
  // Someone folded who talks now takes the place of the one quiet longest who isn't talking
  for (const id of rest) {
    if (!talking.has(id)) continue
    const quiet = picked.filter((p) => !talking.has(p))
    if (!quiet.length) break
    picked[picked.indexOf(quietest(quiet))] = id
  }
  const shown = others.filter((id) => picked.includes(id))
  return { you, shown, more: others.length - shown.length }
}

/** What the row keeps from one drawing to the next: when each person last talked, who talked at the last drawing, and
 * who had the places then. */
export interface LightsMemory { last: Map<string, number>; was: string[]; kept: string[] }

export const lightsMemory = (): LightsMemory => ({ last: new Map(), was: [], kept: [] })

/**
 * One drawing of the row: remembers who talks now and who has just stopped, folded or not (so the first fold keeps
 * whoever just talked), then lightsRow with the places kept from the last drawing. `now` is any clock that only grows.
 */
export function lightsStep(memory: LightsMemory, { order, me, talking, max, now }: {
  order: readonly string[]; me?: string; talking: ReadonlySet<string>; max: number; now: number
}): LightsRow {
  for (const id of memory.was) if (!talking.has(id)) memory.last.set(id, now)
  for (const id of talking) memory.last.set(id, now)
  memory.was = [...talking]
  const row = lightsRow({ order, me, talking, lastTalk: memory.last, kept: memory.kept, max })
  memory.kept = row.shown
  return row
}
