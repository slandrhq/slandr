import { useLayoutEffect, useRef } from 'react'
import { motionNow } from './media'

// The marks due to breathe, gathered while the page is drawn once and then played together; and when the last ones played.
let due: HTMLElement[] = []
let played: number[] = []
function play() {
  // Only a mark that is on the screen: a list that is in the page but not shown (the channel column and the conversation
  // column under 768 px) and a dot hidden under the pointer have nothing to play, must not count, and must not keep the
  // class for the day they are shown. With Motion off nothing plays, so nothing is worn.
  const seen = motionNow() === 'off' ? [] : due.filter((el) => el.getClientRects().length > 0)
  due = []
  // More than two in a second is not something arriving while you watch: it is a reconnect, a list read on another
  // device, or a busy server. Nothing plays then; the dots are simply there.
  const at = performance.now()
  played = played.filter((t) => at - t < 1000)
  if (played.length + seen.length > 2) return
  for (const el of seen) {
    played.push(at)
    el.classList.add('breathe')
    // Off again once it has played, or been cut short (the pointer crossed its row: the dot is display: none under
    // it, which cancels the breath and ends nothing): a dot that hides and comes back does not breathe again.
    const off = () => {
      el.classList.remove('breathe')
      el.removeEventListener('animationend', off)
      el.removeEventListener('animationcancel', off)
    }
    el.addEventListener('animationend', off)
    el.addEventListener('animationcancel', off)
  }
}

/**
 * A mark that breathes once for something that arrives while you watch (0.9.13, board 15.6): an unread dot. Call
 * `breathe(id, has)` for every row, and give the row's mark what it returns as its `ref`. `has` is whether the row
 * has something unread, NOT whether its mark is drawn: a muted row has it and draws nothing, so unmuting it (or a
 * timed mute running out) shows the mark and plays nothing, because nothing arrived. Where the mark's element is
 * always in the page (the rail's), `shown` says whether it is drawn. A mark breathes when the drawing before knew
 * its row without anything unread, so a list drawn with its dots plays nothing.
 *
 * One arrival breathes one mark, the one a person would look at. A row that is not drawn (a channel folded away in
 * its category) is still told to `breathe(id, has)`, with nowhere to give the ref; the mark that stands for such
 * rows (the folded category's dot) takes `breathe.forAny(ids)` and breathes when one of them has just got
 * something. A row that is drawn (the channel you are in keeps its row in a folded category) breathes its own mark
 * and is left out of those ids. Folding and unfolding change which rows are drawn, never what they have: no breath.
 * What a breath looks like, and what Calm and Off make of it, is index.css's (.breathe).
 */
export function useBreathe() {
  // What each row showed at the last drawing that reached the page, and what it shows in this one. The marks' refs are
  // given their elements before this effect runs, so they still read the drawing before.
  const was = useRef<Record<string, boolean> | null>(null)
  const now = useRef<Record<string, boolean>>({})
  // One per drawing: in the dev build StrictMode runs a mount's effects twice with no drawing between, and the second
  // run would put the emptied record in the first one's place (the row's next change would then play nothing).
  const drawing = {}
  const last = useRef<object | null>(null)
  useLayoutEffect(() => {
    if (last.current === drawing) return
    last.current = drawing
    was.current = now.current
    now.current = {}
  })
  const queue = (el: HTMLElement) => {
    if (!due.length) queueMicrotask(play)
    due.push(el)
  }
  // Asked as the marks are given their elements: this drawing's rows are all noted, the one before is still in `was`
  const came = (id: string) => now.current[id] === true && was.current?.[id] === false
  const breathe = (id: string, has: boolean, shown = has) => {
    now.current[id] = has
    return (el: HTMLElement | null) => { if (el && shown && came(id)) queue(el) }
  }
  return Object.assign(breathe, { forAny: (ids: string[]) => (el: HTMLElement | null) => { if (el && ids.some(came)) queue(el) } })
}
