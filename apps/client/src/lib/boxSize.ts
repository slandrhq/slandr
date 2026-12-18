import { useLayoutEffect, useState } from 'react'

/**
 * The room inside an element in px: what its children can use, so without
 * its padding or a scrollbar. Give the element the ref; the size follows it
 * as it resizes (the window, a column dragged wider, a notice appearing
 * below). It is { w: 0, h: 0 } until measured, which is before the first paint.
 */
export function useBoxSize<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useLayoutEffect(() => {
    if (!el) return
    const measure = () => {
      const style = getComputedStyle(el)
      const w = Math.max(0, Math.floor(el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)))
      const h = Math.max(0, Math.floor(el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)))
      setSize((was) => (was.w === w && was.h === h ? was : { w, h }))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [el])
  return [setEl, size] as const
}
