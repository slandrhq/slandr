import { createContext, useCallback, useContext, useEffect, useRef, useState, type RefObject } from 'react'
import { fullStage } from './fullscreen'

/*
 * Dialogs, sheets and the drawer are drawn on the page itself (0.9.13), not
 * inside whatever opened them: one element at the end of <body> holds them
 * all, so a dialog opened from a sheet, the drawer or someone's card outlives
 * it and stands in front of it. While a call's picture is full screen the
 * browser draws that one element and nothing else, so the layer moves into it
 * (lib/fullscreen) and back; what is open goes with it and keeps its state.
 */
let layer: HTMLElement | null = null

function place() {
  if (!layer) return
  const host = fullStage() ?? document.body
  if (layer.parentNode === host) return
  // Moving an element takes the keyboard off whatever is inside it
  const held = layer.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null
  host.appendChild(layer)
  // Into the page or out of it: whether the page can stay inert behind a dialog changed with it
  if (modals > 0) settleBehind()
  held?.focus({ preventScroll: true })
}

/** Where overlays are drawn: createPortal(…, overlayLayer()). */
export function overlayLayer(): HTMLElement {
  if (!layer) {
    layer = document.createElement('div')
    layer.setAttribute('data-overlays', '')
    // A call's full screen gives its notices no pointer; what is drawn in here takes it
    layer.style.pointerEvents = 'auto'
    document.addEventListener('fullscreenchange', place)
  }
  place()
  return layer
}

/*
 * One overlay at a time. A sheet or dialog opened from inside the drawer or
 * another sheet (the server menu from the channel list, someone's card from
 * the member list) takes its place: the one underneath steps out while it is
 * up, still mounted so its state and scroll stay, and is back when it closes.
 * React's context passes through a portal, so nothing that opens one says so.
 */
export const Underneath = createContext<(() => () => void) | null>(null)

/** For a drawer or sheet: whether something opened from it is up, and what that calls to say so. */
export function useSteppedOut(root: RefObject<HTMLElement>) {
  const [covers, setCovers] = useState(0)
  const cover = useCallback(() => {
    setCovers((n) => n + 1)
    return () => setCovers((n) => n - 1)
  }, [])
  const out = covers > 0
  // Out of the keyboard's and a screen reader's reach while it is out of sight
  useEffect(() => { root.current?.toggleAttribute('inert', out) }, [out, root])
  return [out, cover] as const
}

// Open overlays, the newest last: Escape and Tab belong to the last one alone
const open: symbol[] = []
// How many modal overlays are up: while any is, the page behind is inert (0.9.18, 5d). The page, not what is drawn
// over dialogs on purpose (a call ringing you, notices, the update toast: fixed above the dialogs' layer) nor the
// app's live region: each of the app's top-level parts is made inert by itself, and a part drawn while a dialog is up
// (a page turning) too.
let modals = 0
let watching: MutationObserver | null = null
const overDialogs = (el: HTMLElement) => {
  if (el.matches('[data-spoken]')) return true
  const style = getComputedStyle(el)
  return style.position === 'fixed' && Number(style.zIndex) > 50
}
function settleBehind() {
  const page = document.getElementById('root')
  if (!page) return
  // (not while a call is full screen: the overlays' layer is inside the page then, lib/fullscreen)
  const on = modals > 0 && !page.contains(layer)
  for (const part of page.children) {
    if (!(part instanceof HTMLElement)) continue
    if (on && !part.inert && !overDialogs(part)) { part.inert = true; part.dataset.behindDialog = '' }
    else if (!on && part.dataset.behindDialog !== undefined) { part.inert = false; delete part.dataset.behindDialog }
  }
  if (on && !watching) { watching = new MutationObserver(settleBehind); watching.observe(page, { childList: true }) }
  else if (!on && watching) { watching.disconnect(); watching = null }
}
/** The app's top-level part an element is in (a child of #root), or null */
const partOf = (el: Element) => { let at: Element | null = el; while (at && at.parentElement?.id !== 'root') at = at.parentElement; return at instanceof HTMLElement ? at : null }
/** The parts drawn over dialogs on purpose and left within reach: a call ringing you, notices, the update bar */
const overParts = () => [...(document.getElementById('root')?.children ?? [])].filter((p): p is HTMLElement => p instanceof HTMLElement && p.dataset.behindDialog === undefined && !p.matches('[data-spoken]') && overDialogs(p))
function behind(on: boolean) {
  modals = Math.max(0, modals + (on ? 1 : -1))
  settleBehind()
}
// What had the keyboard lately, the newest last. A dialog is often opened from something that goes away as it opens (a
// menu's row, a sheet's, someone's card): the keyboard then goes back to what led there (the menu's button, the member's row).
const trail: HTMLElement[] = []
// What has left the page is let go of (0.10.2): kept, an element holds the whole part it was in, and a gallery viewer's
// dialog, closed, kept its 200 replies and their 200 avatars in memory
const forget = () => { for (let i = trail.length - 1; i >= 0; i--) if (!trail[i].isConnected) trail.splice(i, 1) }
document.addEventListener('focusin', (e) => {
  const el = e.target
  if (!(el instanceof HTMLElement)) return
  forget()
  const i = trail.indexOf(el)
  if (i >= 0) trail.splice(i, 1)
  trail.push(el)
  if (trail.length > 8) trail.shift()
}, true)

const usable = (el: Element | null): el is HTMLElement =>
  el instanceof HTMLElement && el !== document.body && el.isConnected && !el.closest('[data-leaving]')
// A field takes the keyboard back only if it had it as the overlay opened: further back, it would bring a phone's keyboard up from nowhere
const typed = (el: HTMLElement) => el.matches('input, textarea, select, [contenteditable]')

const TABBABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable]:not([contenteditable=false])'
const tabbable = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>(TABBABLE)].filter((t) => t.tabIndex >= 0 && t.getClientRects().length > 0 && !t.closest('[inert]'))

// A column or a list the pointer pressed on, which takes the keyboard in some engines only (Chromium): not something
// else taking it, so the keyboard goes back to the opener there too, as in Firefox and WebKit (0.9.18, 5d)
const pressedFrame = (el: Element | null) => el instanceof HTMLElement && el.tabIndex < 0 && !layer?.contains(el) && el.matches('aside, main, [role="region"], .chat-scroll')
function giveBack(was: HTMLElement[], tries = 8) {
  // Something else took the keyboard meanwhile (the next dialog, a field the page focused)
  if (usable(document.activeElement) && !pressedFrame(document.activeElement)) return
  const el = was.find(usable)
  if (!el) return
  // What it was opened from is still out (the drawer on its way back): next frame
  if (el.closest('[inert]')) {
    if (tries > 0) requestAnimationFrame(() => giveBack(was, tries - 1))
    return
  }
  el.focus({ preventScroll: true })
}

/**
 * What every overlay does. Escape closes the newest one alone (a question
 * inside a dialog, a sheet opened from the drawer: one press, one layer).
 * Tab stays inside it. What it was opened from steps out if that is the
 * drawer or a sheet. And the keyboard goes back to where it was when it
 * closes, once that is back in reach; if the opener went away as this opened
 * (a menu's row, a sheet's), to what had the keyboard before that.
 * `onClose` null: Escape does nothing (the steps after joining).
 * `takeFocus`: the keyboard goes to its first stop as it opens, for an overlay that does not place it itself.
 */
export function useOverlay(root: RefObject<HTMLElement>, onClose: (() => void) | null, takeFocus = false) {
  // Read while drawing: a field inside that asks for the keyboard itself gets it before any effect here runs.
  // The newest first: what had the keyboard as this opened, then what had it before that
  const [was] = useState(() => {
    const at = document.activeElement
    return [...new Set([at, ...[...trail].reverse()])].filter((el): el is HTMLElement => el instanceof HTMLElement && el !== document.body && (el === at || !typed(el)))
  })
  const close = useRef(onClose)
  useEffect(() => { close.current = onClose })
  const cover = useContext(Underneath)
  useEffect(() => cover?.(), [cover])
  useEffect(() => {
    const id = Symbol('overlay')
    open.push(id)
    const el = root.current
    // The page behind a modal one is out of a screen reader's reach, and the pointer's and the keyboard's: aria-modal
    // alone is not honoured by every reader, and the friend link's dialog stood over Home, where the Friends card has a
    // button with the dialog's own name
    const modal = !!el && (el.matches('[aria-modal="true"]') || !!el.querySelector('[aria-modal="true"]'))
    if (modal) behind(true)
    if (takeFocus && el && !el.contains(document.activeElement)) tabbable(el)[0]?.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (open[open.length - 1] !== id) return
      // In a part drawn over the dialog (a ring's Answer, a notice's Undo): its keys are its own, and Tab goes round the
      // dialog and those parts together, so they are within the keyboard's reach while a dialog is up (0.9.18, 5d)
      const at = document.activeElement
      const over = modal ? overParts() : []
      const inOver = at instanceof HTMLElement && over.some((p) => p.contains(at))
      if (e.key === 'Escape') { if (!inOver) close.current?.(); return }
      const el = root.current
      if (e.key !== 'Tab' || !el) return
      const stops = [...tabbable(el), ...over.flatMap(tabbable)]
      // With parts over the dialog, the order is the app's own: the dialog's stops, then theirs, round again
      const overStops = stops.length - tabbable(el).length
      if (overStops > 0) {
        e.preventDefault()
        const i = stops.indexOf(at as HTMLElement)
        ;(i < 0 ? stops[e.shiftKey ? stops.length - 1 : 0] : stops[(i + (e.shiftKey ? -1 : 1) + stops.length) % stops.length])?.focus()
        return
      }
      if (!el.contains(at) && !inOver) {
        // In something of its own on the page (a picture opened large): left alone. Anywhere behind: back inside
        if (at instanceof Element && at.closest('[data-sheet]')) return
        e.preventDefault()
        ;(e.shiftKey ? stops[stops.length - 1] : stops[0])?.focus()
        return
      }
      if (stops.length === 0) { e.preventDefault(); return }
      const first = stops[0], last = stops[stops.length - 1]
      // From the last stop round to the first, and back; from the panel itself (it has the keyboard as a sheet opens), back is the last
      const i = stops.indexOf(at as HTMLElement)
      if (e.shiftKey ? i <= 0 : i === stops.length - 1) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
      }
    }
    // Something behind a modal one took the keyboard while it is up (a column drawn after it opened, a page's own
    // arrival): it comes back inside, where it was (0.9.18, 5d: the steps after joining sometimes began with the
    // keyboard on the Members column behind them). Not what is drawn in the overlays' layer: another overlay, a notice
    let inside: HTMLElement | null = null
    const onFocusIn = (e: FocusEvent) => {
      const el = root.current, to = e.target
      if (!el || !(to instanceof HTMLElement)) return
      if (el.contains(to)) { inside = to; return }
      if (open[open.length - 1] !== id || layer?.contains(to) || to.closest('[data-sheet]')) return
      // A part left within reach over the dialog (a ring, a notice, the update bar) keeps what it was given: only what is behind comes back
      if (partOf(to)?.dataset.behindDialog === undefined) return
      const dialog = el.querySelector<HTMLElement>('[aria-modal="true"]')
      if (!dialog) return
      const back = inside?.isConnected ? inside : dialog.querySelector<HTMLElement>('h2[tabindex]') ?? tabbable(dialog)[0] ?? (dialog.tabIndex >= -1 && dialog.hasAttribute('tabindex') ? dialog : null)
      back?.focus({ preventScroll: true })
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('focusin', onFocusIn)
      open.splice(open.indexOf(id), 1)
      if (modal) behind(false)
      // A frame on: what opens as this closes has taken the keyboard by then, and what this covered has been drawn again
      requestAnimationFrame(() => { forget(); giveBack(was) })
    }
    // Once, as it opens: `was` and `root` never change
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
}

// A click in a dialog is the dialog's. React hands an event to the parents of the component that drew it even from
// the page's layer, so without this a row, a tile or a link that drew a dialog would hear every click inside it.
const mine = (e: { stopPropagation: () => void }) => e.stopPropagation()
export const keptInside = { onClick: mine, onDoubleClick: mine, onContextMenu: mine }
