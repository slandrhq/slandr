import { useEffect, useLayoutEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { motionNow } from '../../lib/media'

/**
 * Skeletons (0.9.13, board 15.6): while something loads, the shape of what is
 * coming instead of "Loading…" in the middle of an empty page, and what
 * replaces it settles in left to right.
 *
 * `Bones` is the region: it says what is loading to a screen reader (a status,
 * busy, named; the words are still there for whoever reads the page) and its
 * bones are hidden from one. They are drawn only after BONES_WAIT of waiting
 * (index.css, .bones), so an answer that comes at once shows no flash of
 * them, and they hold their place from the first frame, so nothing shifts.
 * A bone is the size of what replaces it: give `BoneRows` the row's own classes.
 *
 * Motion: Off stills the shimmer and plays no settle; Calm settles in place
 * (a fade). The message list never moves: bones there are replaced as they are.
 */
export const BONES_WAIT = 150
const SETTLE_FOR = 800

/** One bone. Its size comes from the classes (h-3 w-24) or the style. */
export function Bone({ className = '', style }: { className?: string; style?: CSSProperties }) {
  return <span className={`bone ${className}`} style={style} />
}

/** The loading region: `label` is what "Loading…" said, with what ("Loading members"). */
export function Bones({ label, className = '', atOnce = false, children }: { label: string; className?: string; atOnce?: boolean; children: ReactNode }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className={className}>
      <span className="sr-only">{label}…</span>
      <div aria-hidden="true" className="bones" style={atOnce ? { animation: 'none' } : undefined}>{children}</div>
    </div>
  )
}

// Board 15.6's three rows: how wide the two lines are
const LINES = [['42%', '70%'], ['36%', '58%'], ['48%', '64%']]

/**
 * Rows with a round picture and one or two lines (a person, a message). `row` is the classes of the row each stands
 * for: its height, padding and gap. `picture` 0 leaves the picture out (an invite, a log entry); `tile` draws a
 * server's tile instead of a circle; `end` is the classes of a button at the row's end (its height and width).
 */
export function BoneRows({ rows = 3, row, picture = 36, lines = 2, tile = false, end }: { rows?: number; row: string; picture?: number; lines?: 1 | 2; tile?: boolean; end?: string }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={`flex ${row}`}>
          {picture > 0 && <Bone className="shrink-0" style={{ width: picture, height: picture, borderRadius: tile ? '32%' : '50%' }} />}
          <span className="min-w-0 flex-1 self-center">
            <Bone className="h-3" style={{ width: LINES[i % 3][0] }} />
            {lines === 2 && <Bone className="mt-1.5 h-2.5" style={{ width: LINES[i % 3][1] }} />}
          </span>
          {end && <Bone className={`shrink-0 self-center ${end}`} />}
        </div>
      ))}
    </>
  )
}

/** Cards in a column (a pinned message, a followed thread): `card` is the card's own classes, its height included. */
export function BoneCards({ rows = 3, card }: { rows?: number; card: string }) {
  return (
    <>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className={card}>
          <Bone className="h-3" style={{ width: LINES[i % 3][0] }} />
          <Bone className="mt-2.5 h-2.5" style={{ width: LINES[i % 3][1] }} />
          <Bone className="mt-2.5 h-2.5" style={{ width: '30%' }} />
        </div>
      ))}
    </>
  )
}

/** A channel, a thread or a conversation on its way: messages from the foot up, as the list draws them (`top`: from the top, as a thread starts). Nothing here settles. */
export function MessageBones({ label, top = false }: { label?: string; top?: boolean }) {
  const { t } = useTranslation()
  return (
    <Bones label={label ?? t('Loading messages')} className={`flex min-h-0 flex-1 flex-col overflow-hidden px-4 py-4 md:px-9 ${top ? '' : 'justify-end'}`}>
      <BoneRows rows={4} picture={40} row="mt-2 gap-4 px-3 py-2" />
    </Bones>
  )
}

/** Lines of text on their way (a page's words, a card's sentence). */
export function BoneLines({ lines = 3, className = '' }: { lines?: number; className?: string }) {
  return (
    <div className={className}>
      {Array.from({ length: lines }, (_, i) => (
        <Bone key={i} className={i ? 'mt-3 h-3' : 'h-3'} style={{ width: ['64%', '92%', '78%', '85%', '50%'][i % 5] }} />
      ))}
    </div>
  )
}

/** A settings form on its way: a heading and its sentence, then fields under their labels, at a form's width. */
export function BoneForm({ fields = 3 }: { fields?: number }) {
  return (
    <div className="max-w-[560px]">
      <Bone className="h-5" style={{ width: '38%' }} />
      <Bone className="mt-3 h-3" style={{ width: '80%' }} />
      {Array.from({ length: fields }, (_, i) => (
        <div key={i} className="mt-7">
          <Bone className="h-3" style={{ width: LINES[i % 3][0] }} />
          <Bone className="mt-2.5 h-11 w-full" />
        </div>
      ))}
    </div>
  )
}

/** Tiles in a grid (GIFs, the soundboard's buttons, emoji): `grid` is the grid's own classes, `tile` a tile's, its height included. */
export function BoneTiles({ tiles = 6, grid, tile }: { tiles?: number; grid: string; tile: string }) {
  return (
    <div className={grid}>
      {Array.from({ length: tiles }, (_, i) => <Bone key={i} className={tile} />)}
    </div>
  )
}

// One whole-page wait hands over to the next (the session, the page's code, then what the page is about): a shape
// that is already on screen stays, instead of going away for another 150 ms at every step.
const HANDOVER = 100
let pagesShown = 0
let pageGoneAt = -Infinity

/** A whole page on its way (the app starting, a page's code arriving, a page waiting for what it is about): a title and two lines, where "Loading…" stood. `label` says which. */
export function PageBones({ label, className = '' }: { label?: string; className?: string }) {
  const { t } = useTranslation()
  const [atOnce] = useState(() => pagesShown > 0 || performance.now() - pageGoneAt < HANDOVER)
  useEffect(() => {
    let shown = atOnce
    if (shown) pagesShown++
    const timer = shown ? undefined : setTimeout(() => { shown = true; pagesShown++ }, BONES_WAIT)
    return () => {
      clearTimeout(timer)
      if (shown) { pagesShown--; pageGoneAt = performance.now() }
    }
  }, [atOnce])
  return (
    <Bones label={label ?? t('Loading')} atOnce={atOnce} className={`loading ${className}`}>
      <div className="w-64 max-w-[70vw]">
        <Bone className="h-4" style={{ width: '48%' }} />
        <Bone className="mt-3 h-2.5" style={{ width: '100%' }} />
        <Bone className="mt-2 h-2.5" style={{ width: '72%' }} />
      </div>
    </Bones>
  )
}

// When each list last settled: one that still wears the class is not played a second time
const settledAt = new WeakMap<Element, number>()

/**
 * Plays the settle on the rows every `settle-rows` list has now, a row 40 ms after the one before (the eighth and
 * the rest together). The class only marks the list and the stylesheet gives its rows nothing: a rule there also
 * caught a row that arrived while the class was still worn (someone coming online, a pin landing, a thread
 * answered), and started a row over whenever the list was sorted again and React moved it. Played from here, the
 * rows that are there settle once and one that comes later just appears. A list that is not on screen (behind a
 * tab) plays nothing, then or when it is shown. The look is still the stylesheet's: --normal, --ease-out and
 * --slides (Calm: a fade in place), and nothing with Motion off.
 */
function settleRows() {
  if (motionNow() === 'off') return
  const at = performance.now()
  const root = getComputedStyle(document.documentElement)
  const duration = parseFloat(root.getPropertyValue('--normal')) || 240
  const easing = root.getPropertyValue('--ease-out').trim() || 'ease-out'
  const from = { offset: 0, opacity: 0, transform: `translateX(${-28 * (parseFloat(root.getPropertyValue('--slides')) || 0)}%)` }
  for (const list of document.querySelectorAll('.settle-rows')) {
    if (at - (settledAt.get(list) ?? -Infinity) < SETTLE_FOR) continue
    settledAt.set(list, at)
    // Nor one in the still of a page being left (lib/pageMotion.ts), or in a panel on its way out (lib/leave.ts)
    if (!list.getClientRects().length || list.closest('[data-leaving]')) continue
    Array.from(list.children).forEach((row, i) => row.animate([from], { duration, easing, delay: Math.min(i, 7) * 40, fill: 'backwards' }))
  }
}

/**
 * Whether the page may read the event it is running in. Firefox can run a due timer of the page inside an event that
 * is not the page's: a video player in a frame starts, Firefox sets up Picture-in-Picture for it, waits there on a
 * script of its own, and the page's timers fire meanwhile. React ranks an update by `window.event.type`, Firefox
 * refuses the page that read ("Permission denied to access property "type""), and a state set from that timer throws.
 */
function ownTurn() {
  try { void window.event?.type; return true } catch { return false }
}

/** A timer that sets state: `run` waits for a turn of the page's own (ownTurn). Returns what clears it. */
function later(run: () => void, ms: number) {
  let t = setTimeout(function turn() {
    if (ownTurn()) run()
    else t = setTimeout(turn, 16)
  }, ms)
  return () => clearTimeout(t)
}

/**
 * True for a moment once `ready` turns true after the bones had come up: what
 * is drawn then takes the class `settle` (one thing) or its list `settle-rows`
 * (each row in its turn, 40 ms apart). An answer that beat the bones, and
 * rows that come later, just appear.
 *
 * A timer runs only while there is something to wait for: the bones coming up
 * (BONES_WAIT of waiting), then the settle ending (SETTLE_FOR). What is ready
 * from the start, or beat its bones, arms none: it used to arm one that set
 * nothing, on every list and on each message's reactions (a hundred as a
 * channel opened), and those were the timers Firefox met.
 */
export function useSettle(ready: boolean): boolean {
  const [waited, setWaited] = useState(false)
  useEffect(() => {
    if (ready) return
    setWaited(false) // waiting again: only bones that come up this time earn a settle
    return later(() => setWaited(true), BONES_WAIT)
  }, [ready])
  const settling = ready && waited
  // The settle is over: what arrives from here on just appears
  useEffect(() => {
    if (settling) return later(() => setWaited(false), SETTLE_FOR)
  }, [settling])
  // Before the rows are painted, so each starts unseen and comes from there
  useLayoutEffect(() => { if (settling) settleRows() }, [settling])
  return settling
}
