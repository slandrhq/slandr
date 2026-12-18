import { useLayoutEffect, useRef } from 'react'

/*
 * A banner takes a row of its page and gives it back (a call's on a phone, a
 * lockdown's). Whatever scrolls under it would move by the banner's height
 * both times. So the scroller's place is moved by the same height in the same
 * frame, and what was being read stays where it was: the banner comes down
 * over the top of it and goes back up (0.9.13, board 15.1).
 */
const scrolls = (el: Element) => {
  const way = getComputedStyle(el).overflowY
  return (way === 'auto' || way === 'scroll') && el.scrollHeight > el.clientHeight
}

type Place = { el: Element; parent: Element; prev: Element | null; next: Element | null; height: number; sticky: boolean }

/** What scrolls under a banner, and whether the banner is inside it: the page it sticks to the top of, or else the first scroller after it (looked for a few levels down, never inside one). */
function under(at: Place): [Element, boolean] | null {
  if (!at.parent.isConnected) return null
  if (at.sticky) {
    for (let el: Element | null = at.parent; el; el = el.parentElement) if (scrolls(el)) return [el, true]
    const page = document.scrollingElement
    if (page && page.scrollHeight > page.clientHeight) return [page, true]
  }
  // What comes after it, also once it has gone (and whatever was beside it has gone too)
  const here = (el: Element | null) => el?.parentElement === at.parent
  const first = here(at.el) ? at.el.nextElementSibling : here(at.next) ? at.next : here(at.prev) ? at.prev!.nextElementSibling : at.parent.firstElementChild
  let row: Element[] = []
  for (let el = first; el; el = el.nextElementSibling) row.push(el)
  for (let depth = 0; depth < 6 && row.length; depth++) {
    const found = row.find(scrolls)
    if (found) return [found, false]
    row = row.flatMap((el) => [...el.children])
  }
  return null
}

function move(at: Place, by: number) {
  const found = under(at)
  // At the top of a page it sticks to there is nothing above to cover: the page makes room, as it did
  if (found && !(by > 0 && found[1] && found[0].scrollTop <= 0)) found[0].scrollTop += by
}

/**
 * For a banner that is in its page's flow. Put `ref` on it and spread `arrives`
 * on it too: it marks a banner that came while the page was open (one that was
 * there already does not play its way in). `known`: false while what decides
 * the banner is still loading.
 */
export function useBannerRoom<T extends HTMLElement>(shown: boolean, known = true) {
  const ref = useRef<T>(null)
  const was = useRef(shown)
  const away = useRef(false)
  const place = useRef<Place | null>(null)
  if (known && !shown) away.current = true
  useLayoutEffect(() => {
    const el = ref.current, before = place.current
    place.current = shown && el?.parentElement
      ? { el, parent: el.parentElement, prev: el.previousElementSibling, next: el.nextElementSibling, height: el.offsetHeight, sticky: getComputedStyle(el).position === 'sticky' }
      : null
    if (was.current !== shown) {
      was.current = shown
      const at = place.current ?? before
      if (at) move(at, shown ? at.height : -at.height)
    }
    if (!shown || !el || typeof ResizeObserver === 'undefined') return
    // Its height can change while it is there (a lockdown's words wrap, a first layout settles a line shorter): the place under it follows, by the difference
    const watch = new ResizeObserver(() => {
      const at = place.current, height = el.offsetHeight
      if (!at || !el.isConnected || height === at.height) return
      move(at, height - at.height)
      at.height = height
    })
    watch.observe(el)
    return () => watch.disconnect()
  }, [shown])
  return { ref, arrives: shown && away.current ? { 'data-arrives': '' } : {} }
}
