import { Component, createElement, type RefObject } from 'react'
import type { Motion } from '../../lib/media'

// The numbers of a thing moving between two places (--normal, --ease-in-out) and of a card arriving (--slow,
// --ease-out, --trip's share of its own width), from index.css
export const MOVE_MS = 240, MOVE_EASE = 'cubic-bezier(.65, 0, .35, 1)'
const ARRIVE_MS = 340, ARRIVE_EASE = 'cubic-bezier(.2, .8, .2, 1)'

interface Props { grid: RefObject<HTMLDivElement | null>; layout: string; motion: Motion }
interface Before {
  /** Where each card stood in the grid, as seen (a move under way included) */
  at: Map<string, { x: number; y: number }>
  /** The card the keyboard was in, and which of its controls */
  focus: { card: string; index: number } | null
}

const sectionsOf = (grid: HTMLElement) => [...grid.querySelectorAll<HTMLElement>('section[data-card]')]
// Still on its way in as Home opens (index.css's home-card-in)
const arriving = (s: HTMLElement) => s.getAnimations().some((a) => a instanceof CSSAnimation && a.animationName === 'home-card-in' && a.playState !== 'finished')
const controlsOf = (section: HTMLElement) => [...section.querySelectorAll<HTMLElement>('a[href], button, input, [tabindex]')]

/*
 * Home's cards laid out again (0.9.14): a card came (Live now started) or went (the last call ended, one pushed
 * away), and since only the cards that show are laid out (registry.ts, columnsOf), the ones after it take new
 * places, often in another column. Just before React changes the page, where each card stands is kept; once the new
 * places are on the page, before it's painted:
 *   - Motion Full: each card that moved glides there from where it was (--normal, ease-in-out), on `translate`. A
 *     card still arriving as Home opens (the cards that only show with news come in its first moments, as their
 *     answers do) takes its new place at once and goes on arriving there: gliding as well, the cards crossed each
 *     other half seen. A card that wasn't there comes in from the left, as the cards do when Home opens.
 *   - Calm: a card that changed column fades in at its new place, and one that arrives fades in; a card that stays in
 *     its column moves at once.
 *   - Off: all at once.
 * A card drawn in another column is a new element (a column is its own list), so the keyboard, if it was in one, is
 * put back on the same control there.
 */
class Moves extends Component<Props> {
  getSnapshotBeforeUpdate(was: Props): Before | null {
    const grid = this.props.grid.current
    if (was.layout === this.props.layout || !grid) return null
    const box = grid.getBoundingClientRect()
    const at = new Map<string, { x: number; y: number }>()
    for (const s of sectionsOf(grid)) {
      const r = s.getBoundingClientRect()
      at.set(s.dataset.card!, { x: r.left - box.left, y: r.top - box.top })
    }
    const active = document.activeElement
    const host = active instanceof HTMLElement ? active.closest<HTMLElement>('section[data-card]') : null
    const focus = host && grid.contains(host) ? { card: host.dataset.card!, index: controlsOf(host).indexOf(active as HTMLElement) } : null
    return { at, focus }
  }

  componentDidUpdate(_was: Props, _state: unknown, before: Before | null) {
    const grid = this.props.grid.current
    if (!before || !grid) return
    const { motion } = this.props
    const sections = sectionsOf(grid)
    // A move still under way is where it was measured from: it ends now, and the new one starts from there
    for (const s of sections) for (const a of s.getAnimations()) if (a.id === 'home-move') a.cancel()
    const box = grid.getBoundingClientRect()
    const trip = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--trip')) / 100 || 0.28
    for (const s of sections) {
      const was = before.at.get(s.dataset.card!)
      if (motion === 'off') continue
      if (!was) {
        // Arriving: unless it's arriving already, as Home opens (arrival.ts)
        if (s.classList.contains('home-card')) continue
        const from = motion === 'full' ? [{ opacity: 0, transform: `translateX(${-trip * s.offsetWidth}px)` }, { opacity: 1, transform: 'none' }] : [{ opacity: 0 }, { opacity: 1 }]
        s.animate(from, { duration: ARRIVE_MS, easing: ARRIVE_EASE, id: 'home-arrive' })
        continue
      }
      if (arriving(s)) continue
      const r = s.getBoundingClientRect()
      const dx = was.x - (r.left - box.left), dy = was.y - (r.top - box.top)
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue
      if (motion === 'full') s.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: MOVE_MS, easing: MOVE_EASE, id: 'home-move' })
      else if (Math.abs(dx) >= 1) s.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MOVE_MS, easing: MOVE_EASE, id: 'home-move' })
    }
    // The keyboard was in a card that is now drawn elsewhere: back onto the same control
    const lost = !document.activeElement || document.activeElement === document.body
    if (before.focus && lost) {
      const s = sections.find((x) => x.dataset.card === before.focus!.card)
      const to = s && (controlsOf(s)[before.focus.index] ?? s.querySelector<HTMLElement>(`#card-${before.focus.card}`))
      to?.focus({ preventScroll: true })
    }
  }

  render() { return null }
}

/** Plays Home's cards into their new places when the layout (`layout`, the cards in each column) changes. */
export function CardMoves(props: Props) {
  return createElement(Moves, props)
}
