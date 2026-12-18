import { useLayoutEffect, useRef } from 'react'

const EDGE = 8
const within = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max))

/**
 * Where a popup of this size goes beside its button, as `position: fixed`
 * coordinates: under the button when that fits in the window, above it when
 * only that does, and inside the window either way. For a popup opened from
 * inside a dialog, where one placed against its button made the dialog
 * scroll to reach it, or ran past a phone's edge.
 */
export function placeBeside(button: DOMRect, size: { width: number; height: number }, gap = 6) {
  const width = Math.min(size.width, window.innerWidth - 2 * EDGE)
  const below = button.bottom + gap, above = button.top - gap - size.height
  const top = below + size.height <= window.innerHeight - EDGE ? below : above >= EDGE ? above : within(below, EDGE, window.innerHeight - EDGE - size.height)
  return { left: within(button.left, EDGE, window.innerWidth - EDGE - width), top: Math.max(EDGE, top), width }
}

/**
 * Keeps a popup that opens beside its button where it can be seen: moved
 * sideways until it's inside `within` (when it fits there; the window
 * otherwise), and down if its top would be above the window's. It's measured
 * as drawn, so it follows the popup's own size (the GIF picker is taller with
 * a search field), and again when that or the window changes. Put the ref on
 * the positioned wrapper, and any opening animation on something inside it.
 */
export function useKeptInside<T extends HTMLElement>(open: boolean, within?: () => Element | null | undefined) {
  const ref = useRef<T>(null)
  const bounds = useRef(within)
  bounds.current = within
  useLayoutEffect(() => {
    const el = ref.current
    if (!open || !el) return
    const place = () => {
      el.style.transform = ''
      const r = el.getBoundingClientRect()
      let min = EDGE, max = window.innerWidth - EDGE
      const box = bounds.current?.()?.getBoundingClientRect()
      if (box && box.width >= r.width) { min = Math.max(min, box.left); max = Math.min(max, box.right) }
      const x = r.left < min ? min - r.left : r.right > max ? max - r.right : 0
      const y = r.top < EDGE ? EDGE - r.top : 0
      if (x || y) el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`
    }
    place()
    window.addEventListener('resize', place)
    // Its size, not its place: moving it doesn't call this again.
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    watch?.observe(el)
    return () => { window.removeEventListener('resize', place); watch?.disconnect() }
  }, [open])
  return ref
}
