/*
 * Things leave as they came: a menu, card, dialog, panel, sheet or drawer
 * that popped, faded or slid in plays the same animation in reverse when
 * it closes.
 *
 * React removes it at once, so the removed element is put back where it
 * was for the length of the animation: inert, hidden from screen readers,
 * out of the layout (fixed where it stood), then taken out for good. It
 * applies to elements with one of the entrance classes below, or to a
 * wrapper marked `data-leave` (a sheet's backdrop and panel together).
 */
import { motionNow } from './media'

// How long each takes on its way out. The stylesheet says (index.css, the vocabulary's lengths), and is
// asked once the element is back on the page; these are for a browser that will not say.
const ENTRANCES: Record<string, number> = {
  'animate-pop': 150,
  'animate-fade': 150,
  'animate-panel': 200,
  // A panel at the chat's right (0.9.13): --side-leave in index.css, the panels' own 180 ms
  'animate-side': 180,
  'animate-sheet': 240,
  'animate-drawer': 240,
  'animate-rise': 150,
  // A dialog and the dimming behind an overlay (0.9.13): on their way out, --quick and --exit
  'animate-dialog': 150,
  'animate-scrim': 200,
  // A banner and a toast (0.9.13): out in --exit
  'animate-banner': 200,
  'animate-toast': 200,
  // A menu, popover or card, by the side it came from (0.9.13): --quick
  'animate-from-top': 150,
  'animate-from-bottom': 150,
  'animate-from-left': 150,
  'animate-from-right': 150,
}
const SELECTOR = Object.keys(ENTRANCES).map((c) => `.${c}`).join(', ')

function leaves(node: Node): node is HTMLElement {
  if (!(node instanceof HTMLElement)) return false
  return node.hasAttribute('data-leave') || node.matches(SELECTOR)
}

/*
 * One of a thing at a time (0.9.13). An overlay closed and opened again before
 * its copy has gone would be drawn twice, one leaving and one arriving. So the
 * copy goes the moment the same overlay (the same role and name) arrives, and
 * the arrival starts as far along as the copy had got on its way out: opened,
 * closed and opened inside 300 ms, it turns round where it is.
 * A menu, popover, card or toast has no name every time: it is the same thing
 * when it comes back to the same place looking the same (by its label when it
 * has one; a toast by what it says). Panels and the rest keep their own ways.
 */
const going = new Map<string, { el: HTMLElement; since: number; ms: number }>()
const NAMELESS = '.animate-from-top, .animate-from-bottom, .animate-from-left, .animate-from-right, .animate-toast'
function nameOf(el: HTMLElement) {
  const part = el.matches('[role=dialog], [role=menu]') ? el : el.querySelector('[role=dialog], [role=menu]')
  if (!el.hasAttribute('data-sheet')) return el.matches(NAMELESS) || (el.hasAttribute('data-leave') && el.querySelector(NAMELESS)) ? `${el.className}: ${el.getAttribute('aria-label') ?? (el.matches('[role=status], [role=alert]') ? el.textContent?.slice(0, 120) : '') ?? ''}` : null
  if (!part) return null
  const by = part.getAttribute('aria-labelledby')
  return `${part.getAttribute('role')}: ${part.getAttribute('aria-label') ?? (by ? el.querySelector(`#${CSS.escape(by)}`)?.textContent : null) ?? ''}`
}
function arrives(el: HTMLElement) {
  const name = nameOf(el), copy = name ? going.get(name) : undefined
  if (!name || !copy || (!el.hasAttribute('data-sheet') && copy.el.parentNode !== el.parentNode)) return
  going.delete(name)
  copy.el.remove()
  const done = Math.min(1, (performance.now() - copy.since) / copy.ms)
  for (const a of el.getAnimations({ subtree: true })) {
    const whole = Number(a.effect?.getComputedTiming().duration) || 0
    a.currentTime = (1 - done) * whole
  }
}

function playOut(el: HTMLElement, parent: Node, before: Node | null) {
  const name = nameOf(el)
  const leaving: [HTMLElement, number][] = []
  // Closed while it was stepped out (the drawer, when the menu opened from it leaves the page), or dragged out of sight
  // (the drawer, data-gone: components/ui/useDrawerSwipe.ts): it is out of sight already, so it has no way out to
  // play. Put back, it would be seen coming in again only to leave.
  if (el.hasAttribute('data-aside') || el.hasAttribute('data-gone')) return
  for (const node of [el, ...el.querySelectorAll<HTMLElement>(SELECTOR)]) {
    for (const [name, ms] of Object.entries(ENTRANCES)) {
      if (!node.classList.contains(name)) continue
      node.classList.replace(name, `${name}-out`)
      leaving.push([node, ms])
    }
  }
  if (!leaving.length) return
  // Its ids and marks belong to whatever opens next.
  for (const node of [el, ...el.querySelectorAll('[id], [data-sheet]')]) {
    node.removeAttribute('id')
    node.removeAttribute('data-sheet')
  }
  el.removeAttribute('data-leave')
  // A copy on its way out: nothing gives the keyboard back to something inside it (lib/overlays)
  el.setAttribute('data-leaving', '')
  el.inert = true
  el.setAttribute('aria-hidden', 'true')
  el.style.pointerEvents = 'none'
  parent.insertBefore(el, before && before.parentNode === parent ? before : null)
  // A panel held its place in a row: the row closes up now, while it slides away above.
  // (a banner that sticks under a page's header holds a row too)
  const position = getComputedStyle(el).position
  if (position === 'static' || position === 'relative' || position === 'sticky') {
    const r = el.getBoundingClientRect()
    Object.assign(el.style, {
      position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, margin: '0', zIndex: '20',
    })
  }
  let longest = 0
  for (const [node, ms] of leaving) {
    const said = parseFloat(getComputedStyle(node).animationDuration) * 1000
    longest = Math.max(longest, Number.isFinite(said) && said > 0 ? said : ms)
  }
  if (name) going.set(name, { el, since: performance.now(), ms: longest })
  setTimeout(() => { el.remove(); if (name && going.get(name)?.el === el) going.delete(name) }, longest + 30)
}

/** Watch the page for things closing (once, at start). */
export function startLeaving() {
  new MutationObserver((records) => {
    // Motion off (the person's choice, or the device's until they make one): things are simply gone
    if (motionNow() === 'off') return
    for (const record of records) {
      // Only what left a place still on the page (not everything under a page that went away).
      if (!record.target.isConnected) continue
      for (const node of record.removedNodes) {
        // Moved, not removed.
        if (node.isConnected || !leaves(node)) continue
        playOut(node, record.target, record.nextSibling)
      }
      for (const node of record.addedNodes) if (node instanceof HTMLElement && node.isConnected && !node.hasAttribute('data-leaving') && going.size) arrives(node)
    }
  }).observe(document.body, { childList: true, subtree: true })
}
