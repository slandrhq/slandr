import { useEffect, useRef, type RefObject } from 'react'
import type { WindowAsk } from './messageWindow'

/*
 * The keyboard in a message list (0.9.13, the accessibility audit's K01 and K02).
 *
 * The list is one stop. Tab lands on the current message (the newest, until
 * one is chosen); Up and Down go from message to message, Home and End to the
 * first and the last that are loaded, Page Up and Page Down by a screen. The
 * message with the keyboard shows its toolbar; Tab goes into the message
 * (its links, its reactions, then its tools) and on out of the list; Enter
 * opens its full list of actions (the ^ of its toolbar, or the sheet where
 * there is no toolbar: a phone); Escape anywhere inside a message puts the
 * keyboard back on it.
 *
 * How: real focus on the row, with a roving tabindex (the current row 0, the
 * others -1), not aria-activedescendant. Real focus is what every browser and
 * screen reader follows (a row read as it is reached, its tools reached by
 * Tab as any control is), aria-activedescendant on a scrolling region is not
 * (Firefox and VoiceOver lose it); and the toolbar already watches for the
 * keyboard inside its row (MessageTools: focusin), so a focused row shows it
 * with nothing more. What is pressable inside a row (a link, a reaction, a
 * tool) is in the Tab order only while the keyboard is in that row, so the
 * list is one stop from either side.
 *
 * The stop follows the reader. While the keyboard is somewhere else, the
 * current message is the newest when the list is at its end, and otherwise
 * the first whole message in view: Tab into the list never moves it (a
 * channel held at its "New" line stays there, a reader further up stays
 * where they are).
 *
 * A row is any element with data-message (its id); the two lists (a
 * channel's, a conversation's bubbles) mark theirs. The list scrolls
 * vertically only, by its own scrollTop: scrollIntoView could ask the
 * clipped width to move, and the list never slides sideways.
 *
 * A list draws only the rows around its reader (0.9.18, lib/messageWindow.ts).
 * Up from the first row drawn, Down from the last, Page Up and Page Down at
 * either, Home and End ask it for more (a message-window event on the list,
 * WindowAsk): when it draws more, it names the row to go to, and the keyboard
 * goes there once it's drawn. Home and End still go to the first and last
 * message loaded.
 */

const ROW = '[data-message]'
// What Tab reaches inside a row, or will once it is no longer disabled (a poll's choices while it loads). Text fields (an edit box) keep their own place.
// (A stop by its tabindex alone, a message's time, is found again by the mark it was taken out with.)
// A playing link preview's frame and a video's own controls too (0.9.18, 5d): each was a Tab stop in its row while the keyboard was elsewhere
const INSIDE = 'a[href], button, [role="button"], [tabindex="0"], [data-roving], iframe, video[controls], audio[controls]'
// Room above a message for its toolbar, which sits in the gap over it, and under it for its ring
const ABOVE = 32, BELOW = 8

const rowsOf = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>(ROW)]

/** The pressable things in a row are reachable by Tab (on) or not (off): told apart by data-roving, so what was never in the order is left alone. */
function arm(row: HTMLElement, on: boolean) {
  for (const c of row.querySelectorAll<HTMLElement>(INSIDE)) {
    if (c.matches('input, textarea, select, [contenteditable]')) continue
    if (on) { if (c.dataset.roving !== undefined) { c.tabIndex = 0; delete c.dataset.roving } }
    else if (c.tabIndex === 0) { c.tabIndex = -1; c.dataset.roving = '' }
  }
}

/** Bring a row into the list's view, the list's own way (never sideways). */
function show(list: HTMLElement, row: HTMLElement) {
  const frame = list.getBoundingClientRect(), at = row.getBoundingClientRect()
  const top = at.top - frame.top, bottom = at.bottom - frame.top
  const was = list.scrollTop
  if (top < ABOVE) list.scrollTop += top - ABOVE
  else if (bottom > list.clientHeight - BELOW) list.scrollTop += bottom - (list.clientHeight - BELOW)
  // The list hears of the move now, not at the next frame's scroll event (0.9.18): rows drawn meanwhile would otherwise
  // find it still "at its end" and take it back there, away from the row the keyboard just went to
  if (list.scrollTop !== was) list.dispatchEvent(new Event('scroll'))
}

/** Put the keyboard on a message by its id (after a delete: the next one; a link to a message: that one). `still` leaves the list where it is. */
export function focusMessage(id: string | null | undefined, list?: HTMLElement | null, still = false) {
  if (!id) return
  requestAnimationFrame(() => {
    const row = (list ?? document).querySelector<HTMLElement>(`[data-message="${CSS.escape(id)}"]`)
    if (!row) return
    row.focus({ preventScroll: true })
    const scroller = row.closest<HTMLElement>('.chat-scroll')
    if (scroller && !still) show(scroller, row)
  })
}

/**
 * The list's part. `onEnter` is asked when Enter is pressed on a row that has
 * no toolbar (touch): it opens the row's actions its own way.
 */
export function useMessageKeys(list: RefObject<HTMLElement | null>, onEnter?: (id: string) => void) {
  // The caller's (a new function each render): read when Enter is pressed, so the listeners are set once
  const enter = useRef(onEnter)
  enter.current = onEnter
  useEffect(() => {
    const el = list.current
    if (!el) return
    const current = () => el.querySelector<HTMLElement>(`${ROW}[tabindex="0"]`)
    // Where the reader is: the newest message at the list's end (80 px is the list's own word for it), else the first whole one in view
    const reading = (all: HTMLElement[]) => {
      if (!all.length) return null
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) return all[all.length - 1]
      const edge = el.getBoundingClientRect().top
      // The rows run down the list: the first whose top is under the edge, by halves
      let lo = 0, hi = all.length - 1
      while (lo < hi) { const mid = (lo + hi) >> 1; if (all[mid].getBoundingClientRect().top >= edge) hi = mid; else lo = mid + 1 }
      return all[lo]
    }
    // Every row the keyboard is not in is out of the Tab order, and so is everything inside it; one row is the stop
    const settle = () => {
      const all = rowsOf(el)
      const inside = document.activeElement instanceof HTMLElement && el.contains(document.activeElement) ? document.activeElement : null
      const held = inside?.closest<HTMLElement>(ROW) ?? null
      const stop = held ?? reading(all)
      for (const r of all) {
        const want = r === stop ? 0 : -1
        if (r.tabIndex !== want) r.tabIndex = want
        if (r !== held) arm(r, false)
      }
    }
    settle()
    // The reader scrolls: the stop goes with them (once a frame, not while the keyboard is in a message, and only the two rows it concerns)
    let scrolled = 0
    const onScroll = () => {
      if (scrolled) return
      scrolled = requestAnimationFrame(() => {
        scrolled = 0
        // (the list itself can have the focus, from a click on its empty part: that is not the keyboard in a message)
        if (document.activeElement !== el && el.contains(document.activeElement)) return
        const was = current(), now = reading(rowsOf(el))
        if (!now || now === was) return
        if (was) was.tabIndex = -1
        now.tabIndex = 0
      })
    }
    // Rows come and go (a message arrives, older ones load, an edit box opens): settled again, once a frame
    let queued = 0
    // The row the keyboard was last in, and where it stood: a message someone else deletes while it has the keyboard
    // hands it to the one now in its place, not to the page's body (0.9.18, 5d)
    let had: { row: HTMLElement; at: number } | null = null
    const handOn = () => {
      if (!had || had.row.isConnected || (document.activeElement && document.activeElement !== document.body)) return
      const all = rowsOf(el)
      let next: HTMLElement | null | undefined = all[Math.min(had.at, all.length - 1)]
      // Not in view: the row went because the list stopped drawing it (the reader scrolled far from it, 0.9.18), not
      // because it was deleted where the reader is. The keyboard goes where the reader is.
      const frame = el.getBoundingClientRect(), at = next?.getBoundingClientRect()
      if (at && (at.bottom < frame.top || at.top > frame.bottom)) next = reading(all)
      had = null
      next?.focus({ preventScroll: true })
    }
    const watch = new MutationObserver(() => { handOn(); if (!queued) queued = requestAnimationFrame(() => { queued = 0; settle() }) })
    watch.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] })

    const onFocusIn = (e: FocusEvent) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>(ROW)
      if (!row || !el.contains(row)) return
      const was = current()
      if (was && was !== row) { was.tabIndex = -1; arm(was, false) }
      row.tabIndex = 0
      arm(row, true)
      had = { row, at: rowsOf(el).indexOf(row) }
    }
    const onFocusOut = (e: FocusEvent) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>(ROW)
      const to = e.relatedTarget as Node | null
      if (row && !(to && row.contains(to))) arm(row, false)
      // Out of the list on purpose (to something else, or a press on nothing while the row stays): no longer the keyboard's place
      if (to && !el.contains(to)) had = null
    }
    const byScreen = (all: HTMLElement[], at: number, dir: 1 | -1) => {
      const from = all[at].getBoundingClientRect().top, h = el.clientHeight
      let to = at
      for (let i = at + dir; i >= 0 && i < all.length; i += dir) { if (Math.abs(all[i].getBoundingClientRect().top - from) > h) break; to = i }
      return to === at ? Math.max(0, Math.min(all.length - 1, at + dir)) : to
    }
    // Whether the last thing done in the list was a press of the pointer (asked of the list, not of :focus-visible: a browser
    // calls a pressed button keyboard-focused as soon as any key goes down, Escape among them)
    let pointed = false
    const onPointer = () => { pointed = true }
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      const row = target.closest<HTMLElement>(ROW)
      if (!row || !el.contains(row)) return
      if (target !== row) {
        // Inside a message the keys are its controls' own (the toolbar's arrows, the More list's); Escape comes back to the message.
        // Not from a text field or anywhere in an edit box (it closes itself and puts the keyboard where it was; 0.10.2: its
        // pictures' handles are in it), nor while something of the message's
        // is open (its More list, the reaction picker: each closes itself on Escape, and the next Escape comes back here;
        // the owner's tag shown open isn't one of those, 0103-first-hour-2: it stays open, and Escape comes back as ever).
        // Only where the keyboard brought itself: after a press with the pointer (a picture, "3 replies") the key is what
        // that opened's to hear, and so it is while a dialog is up (the picture viewer listens on the document and never
        // takes the keyboard).
        if (e.key === 'Escape' && !pointed && !target.matches('input, textarea, select') && !target.closest('[data-edit-box]') && !row.querySelector('[aria-expanded="true"]:not([data-owner-tag])') && !document.querySelector('[aria-modal="true"]')) { e.preventDefault(); e.stopPropagation(); row.focus({ preventScroll: true }) } // i18n-english: a selector
        if (e.key !== 'Escape') pointed = false
        return
      }
      pointed = false
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      const all = rowsOf(el), at = all.indexOf(row)
      // At a drawn end, the list is asked to draw further (0.9.18): when it does, the keyboard goes to the row it names
      // once that's drawn (or, if that one has no row, a hidden message's, to the next one there is)
      const further = (to: WindowAsk['to']) => {
        const ask: WindowAsk = { to, from: row.dataset.message ?? '', target: '' }
        el.dispatchEvent(new CustomEvent<WindowAsk>('message-window', { detail: ask }))
        // Newer messages than any loaded (End, 0.10.0): fetched first; the keyboard goes to the newest once it's drawn
        if (ask.pending) {
          e.preventDefault()
          void ask.pending.then((id) => {
            if (!id) return
            let waits = 60
            const land = () => {
              const target = el.querySelector<HTMLElement>(`${ROW}[data-message="${CSS.escape(id)}"]`)
              if (!target && waits-- > 0) return void requestAnimationFrame(land)
              const rows = rowsOf(el), next = target ?? rows[rows.length - 1]
              if (!next) return
              next.focus({ preventScroll: true })
              show(el, next)
            }
            requestAnimationFrame(land)
          })
          return true
        }
        if (!ask.target) return false
        e.preventDefault()
        let tries = 30
        const go = () => {
          const target = el.querySelector<HTMLElement>(`${ROW}[data-message="${CSS.escape(ask.target)}"]`)
          if (!target && tries-- > 0) return void requestAnimationFrame(go)
          const now = rowsOf(el), i = now.indexOf(row)
          const next = target ?? (to === 'first' ? now[0] : to === 'last' ? now[now.length - 1] : i === -1 ? null : now[i + (to === 'prev' ? -1 : 1)])
          if (!next) return
          next.focus({ preventScroll: true })
          show(el, next)
        }
        requestAnimationFrame(go)
        return true
      }
      let to: number
      switch (e.key) {
        case 'ArrowUp': if (at === 0 && further('prev')) return; to = Math.max(0, at - 1); break
        case 'ArrowDown': if (at === all.length - 1 && further('next')) return; to = Math.min(all.length - 1, at + 1); break
        case 'Home': if (further('first')) return; to = 0; break
        case 'End': if (further('last')) return; to = all.length - 1; break
        case 'PageUp': to = byScreen(all, at, -1); if (to === at && further('prev')) return; break
        case 'PageDown': to = byScreen(all, at, 1); if (to === at && further('next')) return; break
        case 'Enter': {
          e.preventDefault()
          // The ^ of its toolbar opens the full list with the keyboard inside it (MessageTools: a click with no detail is the keyboard's)
          const more = row.querySelector<HTMLElement>('[role="toolbar"] [aria-haspopup="menu"]')
          if (more) more.click()
          else enter.current?.(row.dataset.message ?? '')
          return
        }
        default: return
      }
      e.preventDefault()
      const next = all[to]
      if (!next || next === row) return
      next.focus({ preventScroll: true })
      show(el, next)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('focusin', onFocusIn)
    el.addEventListener('focusout', onFocusOut)
    el.addEventListener('keydown', onKey)
    el.addEventListener('pointerdown', onPointer, true)
    return () => {
      watch.disconnect()
      if (queued) cancelAnimationFrame(queued)
      if (scrolled) cancelAnimationFrame(scrolled)
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('focusin', onFocusIn)
      el.removeEventListener('focusout', onFocusOut)
      el.removeEventListener('keydown', onKey)
      el.removeEventListener('pointerdown', onPointer, true)
    }
  }, [list])
}
