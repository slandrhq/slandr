import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'

/**
 * Masonry's places (0.9.18): each card goes into the shortest column so far, the leftmost of equals, so what reads
 * across stays close to the order given. Its height is the one drawn once known, else worked out from its shape.
 */
export function masonry(heights: number[], columns: number, gap: number) {
  const ends = new Array(columns).fill(0)
  const places = heights.map((h) => {
    let at = 0
    for (let i = 1; i < columns; i++) if (ends[i] < ends[at] - 0.5) at = i
    const top = ends[at]
    ends[at] += h + gap
    return { column: at, top }
  })
  return { places, height: Math.max(0, ...ends.map((e) => e - gap)) }
}

/**
 * The masonry itself, a gallery's and the Media view's. The cards stay in the given order in the page, so the keyboard
 * and a screen reader meet the first one first, then the second; each is placed in its column where it's drawn, and
 * placed again once its height is measured. `mark`: each card's data-<mark> carries its id (tests read it).
 */
export function Masonry<T extends { id: string }>({ items, columns, width, gap, estimate, card, mark, className = '' }: {
  items: T[]; columns: number; width: number; gap: number; estimate: (item: T, columnWidth: number) => number; card: (item: T) => ReactNode; mark: string; className?: string
}) {
  const columnWidth = (width - gap * (columns - 1)) / columns
  const [drawn, setDrawn] = useState<Record<string, number>>({})
  // Made with the list, so the cards drawn first are watched from the start
  const [watch] = useState(() => new ResizeObserver((entries) => setDrawn((d) => {
    let next = d
    for (const e of entries) {
      const id = (e.target as HTMLElement).dataset.id!, h = (e.target as HTMLElement).offsetHeight
      if (Math.abs((d[id] ?? -1) - h) >= 1) next = { ...next, [id]: h }
    }
    return next
  })))
  useEffect(() => () => watch.disconnect(), [watch])
  // Each card drawn is watched, and one taken away no longer is
  const list = useRef<HTMLUListElement>(null)
  const watching = useRef(new Set<Element>())
  useLayoutEffect(() => {
    const now = new Set(list.current?.children ?? [])
    for (const el of watching.current) if (!now.has(el)) { watch.unobserve(el); watching.current.delete(el) }
    for (const el of now) if (!watching.current.has(el)) { watch.observe(el); watching.current.add(el) }
  })
  const { places, height } = masonry(items.map((it) => drawn[it.id] ?? estimate(it, columnWidth)), columns, gap)
  return (
    <ul ref={list} className={`relative ${className}`} style={{ height }} data-masonry={columns}>
      {items.map((it, i) => (
        <li key={it.id} data-id={it.id} {...{ [`data-${mark}`]: it.id }} data-column={places[i].column} className="absolute"
          style={{ width: columnWidth, left: places[i].column * (columnWidth + gap), top: places[i].top }}>{card(it)}</li>
      ))}
    </ul>
  )
}
