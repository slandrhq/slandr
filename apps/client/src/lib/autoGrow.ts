import { useEffect, useLayoutEffect, type RefObject } from 'react'

/**
 * Makes a text box as tall as what's in it, up to its CSS max-height; past
 * that it scrolls. Its CSS min-height (or rows) is the least it gets.
 */
export function fitHeight(el: HTMLTextAreaElement) {
  // Measuring means letting go of the height for a moment. What holds the box
  // keeps its own height meanwhile, so nothing around it moves: a message
  // list beside or around it would lose its place at the bottom.
  const holder = el.parentElement
  if (holder) holder.style.minHeight = `${holder.offsetHeight}px`
  el.style.height = 'auto'
  // scrollHeight leaves the borders out.
  const full = el.scrollHeight + el.offsetHeight - el.clientHeight
  el.style.height = `${full}px`
  if (holder) holder.style.minHeight = ''
  // No scrollbar until the max-height holds it back.
  const held = full > el.offsetHeight + 1
  el.style.overflowY = held ? 'auto' : 'hidden'
  // Writing at the end: show the last line with the space under it (browsers bring only the line into view).
  if (held && el.selectionEnd === el.value.length) el.scrollTop = el.scrollHeight
}

/** A text box that grows as it's written in, and again when its width changes how the text wraps. */
export function useAutoGrow(ref: RefObject<HTMLTextAreaElement>, value: string) {
  useLayoutEffect(() => { if (ref.current) fitHeight(ref.current) }, [ref, value])
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let width = el.clientWidth
    let frame = 0
    const watch = new ResizeObserver(() => {
      if (el.clientWidth === width) return
      width = el.clientWidth
      // On the next frame: resizing what's being watched from inside the watcher is a loop to the browser.
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => fitHeight(el))
    })
    watch.observe(el)
    return () => { cancelAnimationFrame(frame); watch.disconnect() }
  }, [ref])
}
