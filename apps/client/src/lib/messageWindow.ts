import { useEffect, useReducer, useRef, type RefObject } from 'react'

/*
 * The rows a long list of messages draws (0.9.18, 5e: channels far past 3,000 messages).
 *
 * A list draws a window of what is loaded, never all of it: about SIZE rows, STEP more added at a drawn end
 * as its reader comes within a screen of it, and rows more than two screens past the other end let go once
 * there are more than SIZE. Drawing 3,000 rows took a second at every change (a message arriving, a page
 * loading, opening the channel); a window costs the same with 50 messages loaded as with 1,000. There are no
 * spacers: the list scrolls over what is drawn, and rows drawn or let go above the reader are paid back by
 * putting the reader's line where it was (keep). What is kept in memory is capped by the store (messageStore:
 * KEEP).
 *
 * The window is held by the ids at its ends, so pages loading and messages arriving or going leave it on the
 * same messages. An end of null is the end of the list: a window that reaches the newest message keeps
 * reaching it as new ones arrive. A start of '' is the start of the list (a page of older ones loading is
 * drawn as it comes); a start of null follows the end, SIZE rows back from it (the list as it opens).
 *
 * What a window leaves out is not in the page: the browser's own find (Ctrl+F) finds only the rows drawn, the
 * messages a few screens either side of where you are (Search finds the rest). The keyboard is not held by
 * it: Up from the first row drawn, Down from the last, Home and End ask the window to move
 * (lib/messageKeys.ts, the message-window event).
 */

// About how many rows are drawn, and how many are added at a drawn end the reader comes near
export const SIZE = 150
export const STEP = 50

/** What the keyboard asks at a drawn end; `target` is filled in when the window moves for it: the row to go to. */
// `pending` (0.10.0): End with newer messages than any loaded (the newest were let go of, or a search jumped into the past):
// they're fetched, and the promise names the newest once it's drawn (null when they couldn't be)
export interface WindowAsk { to: 'prev' | 'next' | 'first' | 'last'; from: string; target: string; pending?: Promise<string | null> }

type Item = { id: string }
// start: an id, '' for the first loaded, null for SIZE rows back from the end; end: an id, null for the newest
type Ends = { start: string | null; end: string | null }

export interface MessageWindow {
  lo: number
  hi: number
  // Changes with the window, for the list's layout effect to run on
  version: number
  // Whether the drawn rows reach the oldest and the newest loaded
  atStart: boolean
  atEnd: boolean
  // The reader scrolled, or the list placed itself (after a commit, at the end of its layout effect): the
  // reader's line is noted, and the ends looked at in the next frame
  noted: (el: HTMLElement) => void
  // Rows were drawn or let go above the reader: the line the reader was on is put back where it was. Whether it moved.
  keep: (el: HTMLElement) => boolean
  // Draw the rows around this message (a jump to it), or the newest
  around: (id: string) => void
  toEnd: () => void
}

/**
 * The first row whose bottom is under the list's top edge, how far under that edge its bottom is, and where the list was
 * scrolled: the reader's line. By its bottom: what changes in a row as rows come or go above it is that row's own (the
 * first row drawn has its day and its name, which go once it isn't first), and everything under it stays where it was,
 * as the list's own height kept it before 0.9.18.
 */
function lineOf(el: HTMLElement): { id: string; at: number; scroll: number } | null {
  const rows = el.querySelectorAll<HTMLElement>('[data-row]')
  if (!rows.length) return null
  const edge = el.getBoundingClientRect().top
  let lo = 0, hi = rows.length - 1
  while (lo < hi) { const mid = (lo + hi) >> 1; if (rows[mid].getBoundingClientRect().bottom > edge) hi = mid; else lo = mid + 1 }
  return { id: rows[lo].dataset.row ?? '', at: rows[lo].getBoundingClientRect().bottom - edge, scroll: el.scrollTop }
}

const endsOf = (items: Item[], lo: number, hi: number): Ends => ({ start: lo > 0 ? items[lo]?.id ?? '' : '', end: hi < items.length ? items[hi - 1]?.id ?? null : null })
/** `lead` rows above this one, the rest under it */
const centred = (items: Item[], at: number, lead = SIZE >> 1) => {
  const lo = Math.max(0, Math.min(at - lead, items.length - SIZE))
  return endsOf(items, lo, Math.min(items.length, lo + SIZE))
}

/**
 * `items` is the whole loaded list, oldest first; each drawn one is a [data-row] element (its id) in the list.
 * `open` changes when the list is opened anew (a channel's open count): the window is placed then at `openAt`
 * (its "New" line) or at the newest. `onStart`/`onEnd` are asked when the reader is within a screen of a drawn
 * end that is the end of what's loaded (a page let go of there is fetched again).
 */
export function useMessageWindow(items: Item[], scroller: RefObject<HTMLElement | null>, { key, open, openAt, onStart, onEnd, onNewest }: {
  key: string
  open?: number
  openAt?: string
  onStart?: () => void
  onEnd?: () => void
  /** End when newer messages than any loaded exist (0.10.0): fetch them and land at the newest; null when there are none */
  onNewest?: () => Promise<string | null> | null
}): MessageWindow {
  const newest = useRef(onNewest)
  newest.current = onNewest
  const [version, redraw] = useReducer((n: number) => n + 1, 0)
  const win = useRef<Ends>({ start: null, end: null })
  // The indexes last drawn, for when the message at an end has gone (deleted, or let go of by the store)
  const last = useRef({ lo: 0, hi: 0 })
  const placed = useRef<{ key: string; open: number | undefined } | null>(null)
  // The first loaded as last drawn: a page of older ones loaded while the window reached the first is drawn too (its place
  // is where the reader is: at the top, having pressed Load earlier messages)
  const first = useRef<string | undefined>(undefined)
  const n = items.length
  if (win.current.start === null && last.current.lo === 0 && first.current && items[0]?.id !== first.current) {
    // (a page, or a step's worth more above it if many came at once: the rest is drawn as the reader goes up)
    const was = items.findIndex((m) => m.id === first.current)
    if (was > 0) win.current = { ...win.current, start: was <= STEP ? '' : items[was - STEP].id }
  }
  first.current = items[0]?.id
  // A list opened anew, or another list in the same place: placed once, as it's drawn
  if (!placed.current || placed.current.key !== key || placed.current.open !== open) {
    const fresh = !placed.current || placed.current.key !== key
    placed.current = { key, open }
    const at = openAt ? items.findIndex((m) => m.id === openAt) : -1
    if (at !== -1) win.current = centred(items, at, 30)
    else if (fresh || open !== undefined) win.current = { start: null, end: null }
  }
  const { start, end } = win.current
  const endAt = end === null ? -1 : items.findIndex((m) => m.id === end)
  let hi = end === null ? n : endAt !== -1 ? endAt + 1 : Math.min(n, last.current.hi)
  const startAt = !start ? -1 : items.findIndex((m) => m.id === start)
  let lo = start === null ? Math.max(0, hi - SIZE) : start === '' ? 0 : startAt !== -1 ? startAt : Math.min(last.current.lo, Math.max(0, hi - 1))
  // A window that came out thin (the messages at its ends went, the list was replaced) is filled back up from its end
  if (hi - lo < Math.min(n, STEP)) lo = Math.max(0, Math.min(lo, hi - SIZE))
  if (hi <= lo) { hi = n; lo = Math.max(0, n - SIZE) }
  // An end whose message has gone (deleted, let go of): held from now on by the messages now at the indexes kept
  if ((end !== null && endAt === -1) || (start && startAt === -1)) win.current = endsOf(items, lo, hi)
  last.current = { lo, hi }

  // What the handlers and frames below read: the latest render's
  const now = useRef({ items, lo, hi, onStart, onEnd })
  now.current = { items, lo, hi, onStart, onEnd }
  const line = useRef<{ id: string; at: number; scroll: number } | null>(null)
  const frame = useRef(0)
  // The row the keyboard was just sent to (WindowAsk): kept drawn until it has the keyboard
  const sent = useRef<{ id: string; until: number } | null>(null)

  const set = (ends: Ends) => {
    if (ends.start === win.current.start && ends.end === win.current.end) return
    win.current = ends
    redraw()
  }
  const grow = (dir: -1 | 1) => {
    const { items, lo, hi } = now.current
    set(endsOf(items, dir < 0 ? Math.max(0, lo - STEP) : lo, dir > 0 ? Math.min(items.length, hi + STEP) : hi))
  }
  // Near a drawn end: more rows there (at the end of what's loaded, more asked for). Grown past SIZE: the rows
  // more than two screens past the far end let go
  const look = (el: HTMLElement) => {
    const { items, lo, hi, onStart, onEnd } = now.current
    const screen = el.clientHeight || 1
    const above = el.scrollTop, below = el.scrollHeight - el.scrollTop - el.clientHeight
    if (above < screen) { if (lo > 0) return grow(-1); onStart?.() }
    if (below < screen) { if (hi < items.length) return grow(1); onEnd?.() }
    if (hi - lo <= SIZE) return
    const view = el.getBoundingClientRect()
    const far = (i: number) => {
      const row = el.querySelector(`[data-row="${CSS.escape(items[i]?.id ?? '')}"]`)?.getBoundingClientRect()
      return !!row && (above < below ? row.top > view.bottom + 2 * screen : row.bottom < view.top - 2 * screen)
    }
    // (never the row the keyboard is in: it would lose the keyboard to wherever the reader is)
    const held = document.activeElement instanceof HTMLElement && el.contains(document.activeElement) ? document.activeElement.closest<HTMLElement>('[data-row]') : null
    const going = sent.current && sent.current.until > Date.now() ? sent.current.id : null
    const heldAt = going ? items.findIndex((m) => m.id === going) : held ? items.findIndex((m) => m.id === held.dataset.row) : -1
    if (above < below) { if (far(lo + SIZE) && heldAt < lo + SIZE) set(endsOf(items, lo, lo + SIZE)) }
    else if (far(hi - SIZE - 1) && (heldAt === -1 || heldAt >= hi - SIZE)) set(endsOf(items, hi - SIZE, hi))
  }
  // (and forgotten: React's strict mode runs this as if the list were taken away and drawn again)
  useEffect(() => () => { cancelAnimationFrame(frame.current); frame.current = 0 }, [])

  // The keyboard at a drawn end (lib/messageKeys.ts): the window moves, and the row to go to is named
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const onAsk = (e: Event) => {
      const ask = (e as CustomEvent<WindowAsk>).detail
      const { items, lo, hi } = now.current
      const at = items.findIndex((m) => m.id === ask.from)
      // (End past what's loaded, 0.10.0: the newest fetched, as Jump to present does; the keyboard follows once they're drawn)
      const fetching = ask.to === 'last' ? newest.current?.() ?? null : null
      if (fetching) ask.pending = fetching
      else if (ask.to === 'first' && lo > 0) { ask.target = items[0].id; set(endsOf(items, 0, Math.min(items.length, SIZE))) }
      else if (ask.to === 'last' && hi < items.length) { ask.target = items[items.length - 1].id; set({ start: null, end: null }) }
      // (near the drawn end, not at it: a blocked message's row there has no place for the keyboard)
      else if (ask.to === 'prev' && at > 0 && lo > 0 && at - lo < 5) { ask.target = items[at - 1].id; grow(-1) }
      else if (ask.to === 'next' && at !== -1 && hi < items.length && hi - at < 6) { ask.target = items[at + 1].id; grow(1) }
      if (ask.target) sent.current = { id: ask.target, until: Date.now() + 1000 }
    }
    el.addEventListener('message-window', onAsk)
    return () => el.removeEventListener('message-window', onAsk)
  }, [scroller]) // eslint-disable-line react-hooks/exhaustive-deps

  return {
    lo, hi, version,
    atStart: lo === 0,
    atEnd: hi === n,
    noted: (el) => {
      line.current = lineOf(el)
      if (frame.current) return
      frame.current = requestAnimationFrame(() => { frame.current = 0; if (el.isConnected) look(el) })
    },
    keep: (el) => {
      const was = line.current
      const row = was && el.querySelector<HTMLElement>(`[data-row="${CSS.escape(was.id)}"]`)
      if (!was || !row) return false
      // Where the reader's own scrolling since the line was noted would have put it (a trackpad's momentum goes on
      // between the note and the rows being drawn, in Safari past a paint), against where it is: the difference is what
      // the rows drawn or let go above it moved it, and only that is put back. The browser doesn't hold the line itself
      // (overflow-anchor: none on the list), so this is the one correction. Under a pixel nothing is written: each write
      // of scrollTop stops a phone's momentum.
      const expected = was.at - (el.scrollTop - was.scroll)
      const moved = row.getBoundingClientRect().bottom - el.getBoundingClientRect().top - expected
      if (Math.abs(moved) < 1) return false
      el.scrollTop += moved
      return true
    },
    around: (id) => {
      const { items } = now.current
      const at = items.findIndex((m) => m.id === id)
      if (at !== -1) set(centred(items, at))
    },
    toEnd: () => set({ start: null, end: null }),
  }
}
