import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { motionNow, useDesktop } from '../../lib/media'

/*
 * A drag opens the channel drawer on a phone (0.9.14), and closes it again.
 *
 * It starts anywhere in the left half of the page except the edge itself, the
 * first EDGE px, which is the phone's own (Android's back gesture, Safari's
 * swipe back, and the installed web app's on an iPhone): a drag from there
 * opened the drawer and went back a page at once (found 2026-11-27). Once a
 * finger has moved 10 px, mostly sideways (twice as far across as down) and to
 * the right, the drawer comes out under it, as far as the finger has gone, and
 * the dimming darkens with it; let go past a third of the drawer's width, or
 * with a flick (0.4 px/ms), and it opens, otherwise it slides back. The open
 * drawer goes the same way, dragged left anywhere on it or the dimming.
 *
 * A move that is mostly up or down stays the page's scroll: index.css leaves the
 * browser only the vertical scroll (and zoom) where this listens, so a sideways
 * move is never its. Not a drag either when it starts on what moves sideways or
 * needs the touch itself: anything scrolling sideways (a code block, a row of
 * files), a field and the composer, a slider, a call's tiles and picture (and
 * whatever wears `data-no-swipe`), or while a sheet, menu or dialog is up; nor a finger that
 * rested for a menu's hold (550 ms) before it moved.
 *
 * The finish is the vocabulary's: --normal on the arrival curve; with Motion
 * on Less or Off the drawer still follows the finger (it is under it) and the
 * finish is at once. The button stays the way to it, for the keyboard and a
 * screen reader; this is extra. Pointer events, so nothing here waits on the
 * page's scrolling.
 */

const START = 10
// The screen's edge strip, in CSS px, left to the system's back gesture (iOS's starts within about 20 pt of the edge)
const EDGE = 24
const FLICK = 0.4
const HOLD = 550
const NOT_MINE = 'input, textarea, select, form, [contenteditable]:not([contenteditable=false]), [role=slider], .call-tile, [data-picture], [data-no-swipe]'
const OVERLAY = '[data-sheet], [role=dialog][aria-modal=true], [role=menu]'

/** What the drawer is handed: whether a drag is bringing it out, and where it gives its element. */
export type DrawerPull = { pulling: boolean; attach: (root: HTMLElement | null) => void }

// Something between the finger and the page that scrolls sideways has the move
function scrollsSideways(from: Element, upTo: Element) {
  for (let el: Element | null = from; el && el !== upTo; el = el.parentElement) {
    if (el.scrollWidth <= el.clientWidth + 1) continue
    const o = getComputedStyle(el).overflowX
    if (o === 'auto' || o === 'scroll') return true
  }
  return false
}
// A sheet, menu or dialog is up (the drawer itself aside), or a call's picture is full screen
function overlayUp(drawer?: HTMLElement | null) {
  if (document.fullscreenElement) return true
  return [...document.querySelectorAll(OVERLAY)].some((el) => !el.closest('[data-leaving]') && !(drawer && (el === drawer || el.parentElement === drawer)))
}
const millis = (v: string) => (v.trim().endsWith('ms') ? parseFloat(v) : parseFloat(v) * 1000) || 0

/**
 * For a page with the channel drawer: `shown` whether to draw it (open, or on
 * its way out under a finger), `pull` for the Drawer. The page's content wears
 * `data-drawer-swipe` (AppShell's `drawerSwipe`): that is where a drag starts.
 */
export function useDrawerSwipe(open: boolean, setOpen: (open: boolean) => void) {
  const desktop = useDesktop()
  const [pulling, setPulling] = useState(false)
  const now = useRef({ open, setOpen })
  now.current = { open, setOpen }
  // The drawer's element while it is drawn, its dimming and its panel
  const drawn = useRef<{ root: HTMLElement; scrim: HTMLElement; panel: HTMLElement } | null>(null)
  // How far out the panel is, in px (0 shut, its width open), while a finger has it
  const out = useRef(0)
  const width = () => drawn.current?.panel.offsetWidth || Math.min(innerWidth * 0.86, 340)
  // The finger on the page now: where it went down, which way it may go, and its last moments for the flick
  const gesture = useRef<{ id: number; x: number; y: number; t: number; closing: boolean; moving: boolean; trail: [number, number][] } | null>(null)
  // On its way to open or shut after the finger left: the next finger waits for it
  const settling = useRef(false)

  const place = useCallback(() => {
    const d = drawn.current
    if (!d) return
    const w = width(), at = Math.max(0, Math.min(w, out.current))
    d.panel.style.transition = d.scrim.style.transition = 'none'
    d.panel.style.transform = `translateX(${at - w}px)`
    d.scrim.style.opacity = String(at / w)
  }, [])
  const attach = useCallback((root: HTMLElement | null) => {
    const scrim = root?.firstElementChild, panel = root?.querySelector(':scope > [role=dialog]')
    drawn.current = root && scrim instanceof HTMLElement && panel instanceof HTMLElement ? { root, scrim, panel } : null
    // Drawn under a finger: where the finger is, from its first frame
    if (drawn.current && gesture.current?.moving) place()
  }, [place])

  useEffect(() => {
    if (desktop) return
    // The end: open or shut, from where the finger left it
    const settle = (opened: boolean) => {
      const d = drawn.current
      settling.current = true
      const done = () => {
        settling.current = false
        if (opened) {
          // Where it ends is taken first (the stylesheet's own transition for a drawer stepping aside would otherwise carry it
          // there again from wherever it was last drawn), then it is the stylesheet's again
          if (d) for (const el of [d.panel, d.scrim]) { void getComputedStyle(el).transform; el.style.transition = ''; el.style.transform = ''; el.style.opacity = '' }
        } else {
          // Out of sight already: nothing to play on its way out (lib/leave.ts)
          d?.root.setAttribute('data-gone', '')
        }
        setPulling(false)
        now.current.setOpen(opened)
      }
      if (!d) return done()
      const smooth = motionNow() === 'full'
      const ms = smooth ? millis(getComputedStyle(document.documentElement).getPropertyValue('--normal')) : 0
      for (const el of [d.panel, d.scrim]) el.style.transition = ms ? `transform ${ms}ms var(--ease-out), opacity ${ms}ms var(--ease-out)` : 'none'
      d.panel.style.transform = opened ? 'translateX(0px)' : `translateX(${-width()}px)`
      d.scrim.style.opacity = opened ? '1' : '0'
      if (!ms) return done()
      setTimeout(done, ms + 20)
    }
    // A click after a drag is not a tap (on the dimming, it would close what was just dragged open)
    const swallowClick = () => {
      const eat = (e: Event) => { e.preventDefault(); e.stopPropagation() }
      window.addEventListener('click', eat, { capture: true, once: true })
      setTimeout(() => window.removeEventListener('click', eat, { capture: true }), 400)
    }
    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') return
      // A second finger (a pinch): whatever the first was doing goes back
      if (!e.isPrimary) {
        const g = gesture.current
        gesture.current = null
        if (g?.moving) settle(g.closing)
        return
      }
      gesture.current = null
      const at = e.target
      if (settling.current || !(at instanceof Element) || at.closest(NOT_MINE)) return
      const d = drawn.current
      if (now.current.open) {
        if (!d || !d.root.contains(at) || d.root.hasAttribute('data-aside') || overlayUp(d.root) || scrollsSideways(at, d.root)) return
        gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, closing: true, moving: false, trail: [] }
        return
      }
      const page = at.closest('[data-drawer-swipe]')
      if (!page || e.clientX < EDGE || e.clientX >= innerWidth / 2 || overlayUp() || scrollsSideways(at, page)) return
      gesture.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, closing: false, moving: false, trail: [] }
    }
    const move = (e: PointerEvent) => {
      const g = gesture.current
      if (!g || e.pointerId !== g.id) return
      const dx = e.clientX - g.x, dy = e.clientY - g.y
      if (!g.moving) {
        if (Math.hypot(dx, dy) < START) return
        // Mostly sideways, the right way, and not after a hold or with something come up meanwhile (a menu's hold)
        const sideways = Math.abs(dx) > 2 * Math.abs(dy) && (g.closing ? dx < 0 : dx > 0)
        if (!sideways || e.timeStamp - g.t >= HOLD || overlayUp(g.closing ? drawn.current?.root : null)) { gesture.current = null; return }
        g.moving = true
        if (!g.closing) setPulling(true)
      }
      g.trail.push([e.timeStamp, e.clientX])
      while (g.trail.length > 2 && e.timeStamp - g.trail[0][0] > 100) g.trail.shift()
      out.current = g.closing ? width() + dx : dx
      place()
    }
    const up = (e: PointerEvent) => {
      const g = gesture.current
      if (!g || e.pointerId !== g.id) return
      gesture.current = null
      if (!g.moving) return
      swallowClick()
      if (e.type === 'pointercancel') return settle(g.closing)
      const [t0, x0] = g.trail[0] ?? [g.t, g.x]
      const speed = e.timeStamp > t0 ? (e.clientX - x0) / (e.timeStamp - t0) : 0
      const w = width(), at = Math.max(0, Math.min(w, out.current))
      // A flick decides by its way; otherwise where it was let go
      settle(Math.abs(speed) >= FLICK ? speed > 0 : g.closing ? w - at < w / 3 : at > w / 3)
    }
    const opts = { capture: true, passive: true }
    document.addEventListener('pointerdown', down, opts)
    document.addEventListener('pointermove', move, opts)
    document.addEventListener('pointerup', up, opts)
    document.addEventListener('pointercancel', up, opts)
    return () => {
      document.removeEventListener('pointerdown', down, opts)
      document.removeEventListener('pointermove', move, opts)
      document.removeEventListener('pointerup', up, opts)
      document.removeEventListener('pointercancel', up, opts)
      gesture.current = null
    }
  }, [desktop, place])

  const pull = useMemo<DrawerPull>(() => ({ pulling, attach }), [pulling, attach])
  return { shown: open || pulling, pull }
}
