import { useEffect, useMemo, type RefObject } from 'react'
import { columnsOf, packColumns, type HomeCard } from './registry'

// The gap between two cards in a column on a computer (Home's md:gap-[18px])
const GAP = 18
// A card not measured yet (it has never shown on this device), until it has
const GUESS = 220
// Each card's height as last measured on this device: kept in memory for the visit, and in localStorage (best effort)
// for the next one
const STORE = 'slandr:home-card-heights'
let remembered: Record<string, number> = (() => {
  try { return JSON.parse(localStorage.getItem(STORE) ?? '{}') ?? {} } catch { return {} }
})()
const remember = (seen: Record<string, number>) => {
  remembered = { ...remembered, ...seen }
  try { localStorage.setItem(STORE, JSON.stringify(remembered)) } catch { /* private window or storage blocked: memory only */ }
}

/**
 * Home's columns by the cards' heights (2026-10-29): packColumns, for the shortest page, laid out from the heights
 * measured the last time each card showed on this device. Home never lays the cards out again by itself: only when a
 * card comes or goes, or the number of columns changes, which moves the others anyway (CardMoves plays it). So cards
 * never shuffle while you look at them, and their arrival as Home opens (every card from the left) is never cut into.
 * A first visit, with nothing measured yet, starts across and then down (columnsOf); the next one opens packed. One
 * column (a phone): in order, as always.
 */
export function usePackedColumns(grid: RefObject<HTMLDivElement | null>, drawn: HomeCard[], cols: number): HomeCard[][] {
  const ids = drawn.map((c) => c.id).join(' ')
  // Every card's section in the grid, measured as it changes size (its own content, not where it stands), for the next
  // layout. After every render: a card drawn in another column is a new element
  useEffect(() => {
    const el = grid.current
    if (!el || cols <= 1 || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      const seen: Record<string, number> = {}
      for (const e of entries) {
        const id = (e.target as HTMLElement).dataset.card, h = Math.round((e.target as HTMLElement).offsetHeight)
        if (id && h && Math.abs((remembered[id] ?? 0) - h) >= 2) seen[id] = h
      }
      if (Object.keys(seen).length) remember(seen)
    })
    for (const s of el.querySelectorAll<HTMLElement>('section[data-card]')) ro.observe(s)
    return () => ro.disconnect()
  })
  // Laid out once for each set of cards and number of columns, from the heights known at that moment
  return useMemo(() => {
    if (cols <= 1) return columnsOf(drawn, cols)
    const heights = remembered
    if (!drawn.some((c) => heights[c.id] > 0)) return columnsOf(drawn, cols)
    return packColumns(drawn, cols, (c) => heights[c.id] || GUESS, GAP)
  }, [ids, cols]) // eslint-disable-line react-hooks/exhaustive-deps -- `drawn` is new each render; its ids are what count
}
