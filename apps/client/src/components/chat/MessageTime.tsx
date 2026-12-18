import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { dateTimeWords } from '../../lib/clock'

// How long the pointer rests on a time before its date shows (the keyboard's shows at once)
const REST_MS = 300
// The tooltip's distance from the time, and from the window's edges
const GAP = 6, EDGE = 8

/**
 * A message's time (0.9.15): the clock time as the row shows it, with the full date and time in words ("Wednesday,
 * October 14, 2026 at 12:32 AM") as its name and as a tooltip while the pointer rests on it or the keyboard is on
 * it. Inside a message row it's one of the row's stops (lib/messageKeys: Tab reaches it once the row has the
 * keyboard). The tooltip is drawn on the page's top layer, not in the list, so the list's edge never cuts it; it
 * goes when the list scrolls or Escape is pressed.
 */
export function MessageTime({ when, className, children }: { when: string; className?: string; children: ReactNode }) {
  const words = dateTimeWords(when)
  const own = useRef<HTMLTimeElement>(null)
  const tip = useRef<HTMLSpanElement>(null)
  const [shown, setShown] = useState(false)
  const rest = useRef<ReturnType<typeof setTimeout>>()
  const hide = () => { clearTimeout(rest.current); setShown(false) }
  useEffect(() => () => clearTimeout(rest.current), [])
  useEffect(() => {
    if (!shown) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShown(false) }
    const away = () => setShown(false)
    document.addEventListener('keydown', onKey)
    document.addEventListener('scroll', away, true)
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('scroll', away, true) }
  }, [shown])
  // Above the time, centered on it and kept inside the window; below it when there's no room above
  useLayoutEffect(() => {
    const el = own.current, t = tip.current
    if (!shown || !el || !t) return
    const at = el.getBoundingClientRect(), size = t.getBoundingClientRect()
    const left = Math.min(Math.max(EDGE, at.left + at.width / 2 - size.width / 2), innerWidth - EDGE - size.width)
    const top = at.top - GAP - size.height >= EDGE ? at.top - GAP - size.height : at.bottom + GAP
    t.style.left = `${left}px`
    t.style.top = `${top}px`
    t.style.visibility = ''
  }, [shown])
  return (
    <>
      <time ref={own} dateTime={when} tabIndex={0} aria-label={words} className={className}
        onPointerEnter={(e) => { if (e.pointerType === 'mouse') { clearTimeout(rest.current); rest.current = setTimeout(() => setShown(true), REST_MS) } }}
        onPointerLeave={() => { if (!own.current?.matches(':focus-visible')) hide() }}
        // A tap on a phone focuses it too: only the keyboard's focus shows the date (the tap opens the message's actions)
        onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setShown(true) }}
        onBlur={hide}>
        {children}
      </time>
      {shown && createPortal(
        <span ref={tip} data-time-tip aria-hidden="true" style={{ visibility: 'hidden' }}
          className="pointer-events-none fixed z-50 w-max max-w-[min(320px,calc(100vw-16px))] animate-tip rounded-10 bg-ink px-3 py-2 text-[13px] font-medium leading-snug text-paper shadow-lift-1">
          {words}
        </span>,
        document.body,
      )}
    </>
  )
}
