import { useEffect, useRef, useState, type ReactNode } from 'react'

// The list of an editor with two panes (a server's roles, the instance's, a
// channel's roles and people) as a strip above the editor (0.9.13). Between
// 1024 and 1280 px a settings page is one column beside its nav, and a list in
// a column of its own left the editor 440 px: there the list is a row of chips,
// highest first, and the editor takes the whole width. useStrip (lib/media)
// says when.

/** A chip in the strip. */
export const stripChip = (on: boolean) =>
  `inline-flex h-11 min-w-0 max-w-full items-center gap-2 whitespace-nowrap rounded-12 border pl-3 pr-2.5 text-left text-[15px] ${on ? 'border-muted bg-selected font-semibold' : 'border-edge font-medium hover:bg-hover'}`
/** A chip with a second, muted line under its name (a role that says what it is, 0103-first-hour-2): two lines need
 * more than the 44 px, so it grows to fit them (50); a row of chips centres the name-only ones beside it. */
export const stripChipLined = (on: boolean) => stripChip(on).replace('h-11', 'min-h-11 py-1')
/** How many hold a role, at the end of its chip. */
export const stripCount = 'flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-ink/10 px-1.5 text-xs font-semibold text-ink-soft'
/** For what scrolls under the strip: a control that takes the focus stops below a strip that has stuck, not behind it. */
export const underStrip = '[&_button]:scroll-mt-32 [&_input]:scroll-mt-32'

// Two rows of 44 px chips, the 6 px between them, the strip's own 12 px above
// and below, and half a row to spare (a third row adds 50). Two rows of lined
// chips (50 px each) still fit.
const TWO_ROWS = 2 * 44 + 6 + 2 * 12 + 22

/**
 * Around the list. As a strip (`on`) of one or two rows it stays at the top of
 * the page while the editor scrolls under it, with a rule and a shadow once it
 * has stuck; a longer one scrolls away with the page. Off, it is only a
 * wrapper, so the list isn't made again when the window changes width.
 */
export function Strip({ on, children }: { on: boolean; children: ReactNode }) {
  const mark = useRef<HTMLDivElement>(null)
  const bar = useRef<HTMLDivElement>(null)
  const [short, setShort] = useState(true)
  const [stuck, setStuck] = useState(false)
  // The padding of the page that scrolls (the layout's): what sticks stops that far short of the top
  // unless it is taken off, and the stuck bar reaches across it to both edges.
  const [edge, setEdge] = useState({ top: 0, side: 0 })
  // One or two rows, or more?
  useEffect(() => {
    const el = bar.current
    if (!on || !el || typeof ResizeObserver === 'undefined') return
    const measure = () => setShort(el.offsetHeight <= TWO_ROWS)
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [on])
  // Stuck once the line just above it has left the top of the page that scrolls.
  useEffect(() => {
    const el = mark.current
    if (!on || !el) { setStuck(false); return }
    let page = el.parentElement
    while (page && !/auto|scroll/.test(getComputedStyle(page).overflowY)) page = page.parentElement
    if (page) setEdge({ top: parseFloat(getComputedStyle(page).paddingTop) || 0, side: parseFloat(getComputedStyle(page).paddingLeft) || 0 })
    if (!short || typeof IntersectionObserver === 'undefined') { setStuck(false); return }
    // The last entry: a busy page can hand over more than one, and only the newest is where it is now.
    const watch = new IntersectionObserver((seen) => { const e = seen[seen.length - 1]; setStuck(!e.isIntersecting && e.boundingClientRect.top < (e.rootBounds?.top ?? 0) + 1) }, { root: page })
    watch.observe(el)
    return () => watch.disconnect()
  }, [on, short])
  return (
    <>
      <div ref={mark} aria-hidden="true" className={on ? 'h-px' : 'hidden'} />
      <div ref={bar} style={on ? { top: -edge.top, marginInline: -edge.side, paddingInline: edge.side } : undefined}
        className={on ? `-mt-px border-b py-3 ${short ? 'sticky z-10' : ''} ${stuck ? 'border-line bg-[rgb(var(--paper))] shadow-[0_10px_18px_-14px_rgba(0,0,0,.35)]' : 'border-transparent'}` : undefined}>
        {children}
      </div>
    </>
  )
}
