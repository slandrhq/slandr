import { createContext, useCallback, useContext, useState, type CSSProperties } from 'react'

// The cards arrive 40 ms apart as Home opens (M7a, board 15.3: --slow, the trip's share of their own width; a fade
// in Calm, at once in Off), from the side the page came from (decided 2026-10-13): from the right when you
// come back to Home, which is going back from anywhere (lib/pageMotion.ts), and from the left when Home is the first
// page of a visit and no page moves. A card takes the side as it first draws and wears it (--card-from), so it never
// changes on the way, though the page's own --page-from is gone once the page has arrived. One that comes later (the
// first mention arriving live) plays nothing here: Home plays its arrival, from the left, as it lays the cards out
// again (moves.ts, 0.9.14). A card drawn again in another column while it arrives (one before it came or went) goes
// on from where it had got to.
let arrivalsUntil = 0
let arrivalsFrom: -1 | 1 = -1
// When each card's arrival began (its delay included), this visit of Home
const arrivalsAt = new Map<string, number>()
// The cards whose "Show N more" is open, this visit of Home: one drawn again in another column keeps it open
const allShown = new Set<string>()
/** Home opened, its page coming from `from` (null: no page moved): cards drawn in the next while arrive from there. */
export const openArrivals = (from: -1 | 1 | null = null) => {
  arrivalsUntil = performance.now() + 1500
  arrivalsFrom = from ?? -1
  arrivalsAt.clear()
  allShown.clear()
  return arrivalsUntil
}

/**
 * A card's place in the order, from the slot Home draws it in; and (0.9.14) pushing it away: `push` draws the
 * arrow in its head, `leaving` slides it out.
 */
export const CardSlot = createContext<{ place: number; push?: () => void; leaving?: boolean } | null>(null)

/**
 * What a card's section wears to arrive: its class and delay, decided once, when it first draws. Drawn again (in
 * another column) while it's arriving, it goes on from where it had got to rather than starting over.
 */
export function useCardArrival(id: string) {
  const slot = useContext(CardSlot)
  const place = slot?.place ?? null
  const [delay] = useState(() => {
    const now = performance.now()
    if (place === null || now >= arrivalsUntil) return null
    const at = arrivalsAt.get(id) ?? now + place * 40
    arrivalsAt.set(id, at)
    return at - now
  })
  return delay !== null ? { className: 'home-card', style: { animationDelay: `${delay}ms`, '--card-from': arrivalsFrom } as CSSProperties } : { className: '', style: undefined }
}

/** A card's "Show N more" (Live now, Coming up): open or not, kept while Home is open though the card is drawn again elsewhere. */
export function useShowAll(id: string): [boolean, (all: boolean) => void] {
  const [all, setAll] = useState(() => allShown.has(id))
  const set = useCallback((on: boolean) => { if (on) allShown.add(id); else allShown.delete(id); setAll(on) }, [id])
  return [all, set]
}

/** The slot a card is drawn in: its place, and pushing it away. */
export const useCardSlot = () => useContext(CardSlot)

/** The same for anything drawn at a place of its own (a first visit's cards); null arrives nowhere. */
export function useArrival(place: number | null) {
  const [from] = useState(() => (place !== null && performance.now() < arrivalsUntil ? arrivalsFrom : null))
  return from ? { className: 'home-card', style: { animationDelay: `${place! * 40}ms`, '--card-from': from } as CSSProperties } : { className: '', style: undefined }
}
