import { tk } from '@slandr/shared'

// Whose turn it is at a heavy filter reading (0.10.0, S9). lib/filters.ts says what's heavy; this says how many run. A
// reading can take seconds and one account may start two a second, so without this, work arrives faster than it's done.

// At once in all, and one to a server, so one server's backlog is its own
export const HEAVY_AT_ONCE = 2
// Reading and waiting, for one server; waiting, in all; and how long a wait lasts
export const HEAVY_EACH_SERVER = 4
export const HEAVY_WAITING_MOST = 64
export const HEAVY_WAIT_MS = 20_000

/** Too much is being read in this server: what was written wasn't read, so it doesn't go. Every path stops here: nothing catches this and carries on. */
export class ReadingsBusy extends Error {
  readonly code = 'FILTERS_BUSY'
  constructor() { super('Too many heavy filter readings') }
}
export const READINGS_BUSY = tk('This server’s filters are busy. Try again in a moment.')
export const READINGS_RETRY_SECONDS = 5

const readingIn = new Map<string, number>()
const inFlight = new Map<string, number>()
const waiting: { serverId: string; go: () => void; givenUp: ReturnType<typeof setTimeout> }[] = []
let readingNow = 0

function count(map: Map<string, number>, key: string, by: number) {
  const n = (map.get(key) ?? 0) + by
  if (n > 0) map.set(key, n)
  else map.delete(key)
}
const mayRead = (serverId: string) => readingNow < HEAVY_AT_ONCE && !readingIn.has(serverId)
function begin(serverId: string) {
  readingNow++
  count(readingIn, serverId, 1)
}
function nextTurn() {
  for (let i = 0; i < waiting.length;) {
    if (!mayRead(waiting[i].serverId)) { i++; continue }
    const [turn] = waiting.splice(i, 1)
    clearTimeout(turn.givenUp)
    begin(turn.serverId)
    turn.go()
  }
}

/** Waits for a turn at a heavy reading, or refuses (ReadingsBusy). What it returns ends the turn. */
export async function heavyTurn(serverId: string) {
  if ((inFlight.get(serverId) ?? 0) >= HEAVY_EACH_SERVER || waiting.length >= HEAVY_WAITING_MOST) throw new ReadingsBusy()
  count(inFlight, serverId, 1)
  if (mayRead(serverId)) begin(serverId)
  else {
    await new Promise<void>((go, refuse) => {
      const turn = {
        serverId, go,
        givenUp: setTimeout(() => {
          waiting.splice(waiting.indexOf(turn), 1)
          count(inFlight, serverId, -1)
          refuse(new ReadingsBusy())
        }, HEAVY_WAIT_MS),
      }
      waiting.push(turn)
    })
  }
  return () => {
    readingNow--
    count(readingIn, serverId, -1)
    count(inFlight, serverId, -1)
    nextTurn()
  }
}
