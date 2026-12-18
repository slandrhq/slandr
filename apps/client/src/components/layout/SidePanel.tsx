import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { motionNow, useMediaQuery } from '../../lib/media'
import { useTranslation } from 'react-i18next'
import { useMenu } from './useMenu'
import { useHeadMediaShown } from '../../lib/headMedia'

/*
 * A panel never covers the messages (0103-first-hour, option B; from 0.9.13,
 * boards 15.4 and 15.8, it covered the ends of the lines and the content
 * never changed width).
 *
 * Where the window has room the chat sits across from the channel list with
 * a matching margin at the right (from 1280 px), and narrower than that it
 * has the whole width. The panels (members, a thread, pins, threads you
 * follow, a group's people) are a column at the right, with a shadow, from
 * the top of the page's header down. A panel first takes the margin, and the
 * messages keep their width while it fits there; only what it needs beyond
 * the margin narrows them, and they wrap at its edge: re-wrapped as a panel
 * opens, changes or closes, the reader's place kept (keepPlace below). The
 * column covers the header's buttons, so it has them itself, in a row under
 * its title (PanelRow), and the header's own fade out behind it.
 *
 * How the parts meet (the rules are in index.css, under the same heading):
 *   .chat-frame   the page beside the channel list; it knows the margin
 *                 (--chat-margin) and how wide the open panel is (--panel-w)
 *   .side-slot    where a panel floats: the frame, from the header's top down
 *   .head-tools   the header's buttons: gone while a panel covers them
 *   .side-head    a panel's title bar, as tall as the header; .side-row under it
 *   .chat-scroll  the message list: it stops at the panel's edge, so its
 *                 scrollbar is never under a panel
 *   .chat-measure the messages inside it: as wide as the frame less the
 *                 margin, or the list's own width once a panel reaches
 *                 past the margin; a clip, so the list has nowhere to slide
 *                 to sideways
 *   .chat-shows   a message's body, .chat-words its words, .chat-bubbles a
 *   .chat-words   row of bubbles: they kept what a message carries clear of
 *   .chat-bubbles a panel that covered it, and now that none does (no
 *                 --panel-over) only the bubbles' rules that look for
 *                 --panel-w in the frame's own style, which useSidePanel
 *                 below sets and removes, still change anything
 *   .chat-clear   the message box: it stops at the panel's edge (15.19), so
 *                 Send is never under a panel
 *   .side-clear   a page that is not a chat (a forum, a pages channel): it
 *                 gives way to the panel, as it did
 * Below `from` a panel is a full page or a sheet, as it was.
 */

/*
 * The reader's place. A panel coming or going moves the list's right edge, and what is laid out in the width that
 * shows re-flows with it (a poll, a preview, a row of reactions gains or loses a line), so everything under it moves
 * by as much, and no browser keeps the place every time. Called before the frame's --panel-w is changed (and before
 * the channel list's width, Resizable.tsx, which moves the list's left edge): the first
 * whole message in view is remembered, and put back where it was once every change of this step is made, before
 * anything is drawn. One panel giving way to another is two changes and one correction: the layout between them is
 * never asked for (a list at its end would be cut short in it). A list at its end is left alone: it keeps its end
 * by itself (80 px is the list's own word for "at the end").
 */
const keeping = new WeakSet<HTMLElement>()
export function keepPlace(frame: HTMLElement) {
  if (keeping.has(frame)) return
  keeping.add(frame)
  const held = [...frame.querySelectorAll<HTMLElement>('.chat-scroll')].flatMap((list) => {
    if (list.scrollHeight - list.scrollTop - list.clientHeight < 80) return []
    const edge = list.getBoundingClientRect().top
    // Something in the list being pressed this instant is what must hold still (the click would miss it); else the first whole message
    const pressed = list.querySelectorAll<HTMLElement>(':active')
    const row = pressed[pressed.length - 1] ?? [...list.querySelectorAll<HTMLElement>('[id^="message-"]')].find((m) => m.getBoundingClientRect().top >= edge)
    return row ? [{ list, row, top: row.getBoundingClientRect().top }] : []
  })
  queueMicrotask(() => {
    keeping.delete(frame)
    for (const { list, row, top } of held) {
      // Whole pixels: not every browser scrolls by less
      const moved = row.isConnected ? Math.round(row.getBoundingClientRect().top - top) : 0
      if (!moved) continue
      list.scrollTop += moved
      // …and the list hears of it now (a scroll event of its own), not with the browser's at the next frame: a list
      // that draws or lets go rows before then puts back what they moved from the line it noted last (MessageList's
      // watcher, lib/messageWindow.ts's keep), which, unheard, is this same distance a second time. A narrower panel
      // arrives in the middle of a frame (its move's end), after the frame's scroll events: where the messages
      // re-wrap, the list lost the line by the whole re-wrap (1002 px at 1024 wide; 105 before 0103-first-hour, from
      // the polls alone).
      list.dispatchEvent(new Event('scroll'))
    }
  })
}

// The panel a frame had last, and its width; and which panel's width the frame carries now
const last = new WeakMap<HTMLElement, { el: HTMLElement | null; width: number }>()
const owner = new WeakMap<HTMLElement, object>()
// The frames a panel has left in this very step: the one that comes now is taking its place
const left = new WeakSet<HTMLElement>()

/** A floating panel's own part: its place in the frame, the keyboard's way in and back out. */
export function useSidePanel(width: number, from: 'md' | 'lg' = 'lg') {
  const ref = useRef<HTMLElement>(null)
  const openedBy = useRef<HTMLElement | null>(null)
  const floating = useMediaQuery(from === 'md' ? '(min-width: 768px)' : '(min-width: 1024px)')
  // The frame learns how wide it is: the message box, a message's tools and the way to the newest message keep clear.
  useLayoutEffect(() => {
    const frame = ref.current?.closest<HTMLElement>('.chat-frame')
    // A full page or a sheet below `from`: a swap it once made is over (it does not play again when the window grows)
    if (!floating) ref.current?.removeAttribute('data-swap')
    if (!frame || !floating) return
    keepPlace(frame)
    const mine = {}
    owner.set(frame, mine)
    // The header's buttons are behind the panel: out of the keyboard's and a screen reader's reach from the first
    // moment (they fade for a moment longer, index.css). After this step, so the one that opened the panel is still
    // the one with the keyboard when the effect below looks.
    const tools = frame.querySelector<HTMLElement>('.head-tools')
    const cover = (on: boolean) => { if (tools) { tools.inert = on; if (on) tools.setAttribute('aria-hidden', 'true'); else tools.removeAttribute('aria-hidden') } }
    queueMicrotask(() => { if (owner.get(frame) === mine) cover(true) })
    const el = ref.current
    // There when the page opened: it does not slide in (index.css)
    if (frame.hasAttribute('data-arriving')) el?.setAttribute('data-there', '')
    // Taking another panel's place, it moves by the difference in width only: how wide the one before it was
    const before = last.get(frame)
    if (before && before.el !== el) frame.style.setProperty('--side-was', `${before.width}px`)
    // …and it says so itself (index.css, [data-swap]), for as long as it is there: told by the copy on its way out,
    // the move began again as a slide from off the screen the moment the copy was gone
    if (before && before.el !== el && left.has(frame)) el?.setAttribute('data-swap', '')
    // A narrower one taking a wider one's place starts where the wider one's edge was and travels to its own
    // (index.css): the chat keeps the wider width until it is there, so nothing you press is under the column on the
    // way, and then takes its own, the reader's place kept. Asked of the panel's own move, which is the same however
    // often this runs (the dev build runs it twice); not if it was closed, or another took its place, on the way.
    const trip = el?.hasAttribute('data-swap') && motionNow() === 'full' ? el.getAnimations().find((a) => a instanceof CSSAnimation && a.animationName === 'side-swap' && a.playState === 'running') : undefined
    const was = parseFloat(frame.style.getPropertyValue('--side-was'))
    const narrows = !!trip && was > width
    frame.style.setProperty('--panel-w', `${narrows ? was : width}px`)
    let live = true
    if (trip && narrows) {
      const there = () => { if (live && owner.get(frame) === mine && !!el?.isConnected && !el.closest('[data-leaving]')) { keepPlace(frame); frame.style.setProperty('--panel-w', `${width}px`) } }
      void trip.finished.then(there, there)
    }
    return () => {
      live = false
      // The width is taken off once this step is done, and only if no other panel has put its own there: a panel
      // giving way to another leaves no moment without one (laid out, that moment cuts short a list at its end;
      // the keyboard leaving a panel as it goes asks for it). Queued before the place is kept: it is done first.
      // (not from a page put back as the still you leave, lib/pageMotion.ts: it is drawn as it was at the press)
      queueMicrotask(() => { if (owner.get(frame) === mine && !frame.closest('[data-leaving]')) { frame.style.removeProperty('--panel-w'); cover(false) } })
      keepPlace(frame)
      // How wide it shows, which is its width unless it goes in the middle of a move: the next one starts from there
      const slot = el?.isConnected ? el.parentElement : null
      const shows = el && slot ? Math.round(slot.getBoundingClientRect().right - el.getBoundingClientRect().left) : 0
      last.set(frame, { el, width: shows > 0 ? shows : width })
      left.add(frame)
      queueMicrotask(() => left.delete(frame))
    }
  }, [width, floating])
  // Opened from the keyboard, the keyboard goes in with it; closed with the keyboard inside, it goes back to
  // whatever opened it. A panel that was simply there (the members, as they were left) takes nothing.
  useLayoutEffect(() => {
    const el = ref.current
    const active = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    // (the dev build runs this twice: the second time the keyboard is already inside, and what opened it is remembered)
    const opener = active && el?.contains(active) ? openedBy.current : active
    openedBy.current = opener
    // The panel covers the header's buttons and has the same ones in its row: the keyboard lands on the one that
    // stands for this panel (a thread has none: on the panel then, as before)
    // Pressed with the pointer, the header's button would take the focus away with it as it goes: its twin has it
    // (a panel with no row, a group's People: the panel itself, or the button going inert drops the keyboard on the body)
    const mine = el?.querySelector<HTMLElement>('.side-row [aria-pressed="true"]')
    if (el && opener && !el.contains(opener) && (opener.matches(':focus-visible') || opener.closest('.head-tools'))) (mine ?? el).focus({ preventScroll: true })
    return () => {
      if (!el || !el.contains(document.activeElement)) return
      const frame = el.closest<HTMLElement>('.chat-frame')
      const home = mine ? frame?.querySelector<HTMLElement>(`.head-tools [title="${mine.title}"]`) : null
      // A change pressed in the row keeps the keyboard in the row of whatever takes this panel's place
      const fromRow = !!el.querySelector('.side-row')?.contains(document.activeElement)
      // Once this step is done (never between one panel going and the next coming: the layout is not to be asked
      // for there), the keyboard goes back to what opened the panel, or to the header's own button for it. With
      // another panel in its place the header's buttons are still covered: the keyboard stays in the row then.
      // (lib/leave.ts may have put the panel back as its leaving copy by then: that is not the panel still being here)
      queueMicrotask(() => {
        if (el.isConnected && !el.hasAttribute('data-leaving')) return
        const next = frame?.querySelector<HTMLElement>('.side-slot > aside:not([data-leaving])')
        const inRow = next ? next.querySelector<HTMLElement>('.side-row [aria-pressed="true"]') ?? next : null
        const free = (b?: HTMLElement | null) => !!b?.isConnected && !(next && b.closest('.head-tools'))
        const to = fromRow && inRow ? inRow : free(opener) ? opener : free(home) ? home : inRow
        to?.focus({ preventScroll: true })
      })
    }
  }, [])
  return { ref, floating }
}

/** Where a page's header starts under its banners: a panel is a column from there down, over the header's end. */
export function useSideSlot() {
  const head = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [top, setTop] = useState(0)
  useLayoutEffect(() => {
    const el = body.current
    const frame = el?.closest<HTMLElement>('.chat-frame')
    if (!el || !frame) return
    // (a header that is not shown, a phone's, has no place: the body's then, as it was)
    const measure = () => setTop(Math.round((head.current?.getClientRects().length ? head.current : el).getBoundingClientRect().top - frame.getBoundingClientRect().top))
    measure()
    if (typeof ResizeObserver === 'undefined') return
    // A banner coming or going above it changes its height
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [])
  return { head, body, top }
}

/**
 * One of a page's header buttons: a panel it opens and closes, or a link to a page (Search). `fold`: where there isn't
 * room for every button, the ones with it go into More, the lowest first (1 before 2); the ones without always show.
 */
export interface HeadTool { title: string; label?: string; icon: ReactNode; to?: string; pressed?: boolean; mark?: boolean; onClick?: () => void; fold?: number }

/** The header's buttons, for the panel that covers them: it shows the same ones in a row under its title. */
export const PanelTools = createContext<HeadTool[] | null>(null)

function ToolButton({ tool }: { tool: HeadTool }) {
  const className = `relative flex h-11 w-11 shrink-0 items-center justify-center rounded-pill text-ink ${tool.pressed ? 'bg-selected' : 'hover:bg-hover'}`
  const inside = (
    <>
      {tool.icon}
      {tool.mark && <span className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full border-2 border-paper bg-accent" aria-hidden="true" />}
    </>
  )
  if (tool.to) return <Link to={tool.to} aria-label={tool.label ?? tool.title} title={tool.title} className={className}>{inside}</Link>
  return <button onClick={tool.onClick} aria-label={tool.label ?? tool.title} aria-pressed={!!tool.pressed} title={tool.title} className={className}>{inside}</button>
}

// A tool button is 44 px square; the header keeps this much of its row for the channel's name, which gives way first
const TOOL = 44
const NAME_ROOM = 96

/**
 * Which of a row's buttons show, and which go into More (0.9.20): all of them where they fit in `room` (the row's
 * width, measured on `box`), else the ones marked `fold`, lowest first, until the rest and More fit. `spacers`: other
 * items in the row between them (a panel row's spacer), each taking a gap of its own. `drawn`: whether the row is there
 * to measure yet (a panel's row comes once its tools do).
 */
function useFold(tools: HeadTool[], gap: number, room: (box: HTMLElement) => number, box: () => HTMLElement | null, spacers = 0, drawn = true) {
  const [width, setWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    const el = box()
    if (!el) return
    const measure = () => setWidth(room(el))
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(el)
    return () => watch.disconnect()
  }, [box, room, drawn])
  const need = (n: number) => n * TOOL + Math.max(0, n - 1 + spacers) * gap
  const folded: HeadTool[] = []
  if (width !== null && width > 0 && need(tools.length) > width) {
    for (const tool of tools.filter((t) => t.fold).sort((a, b) => a.fold! - b.fold!)) {
      folded.push(tool)
      if (need(tools.length - folded.length + 1) <= width) break
    }
  }
  return { shown: tools.filter((t) => !folded.includes(t)), folded }
}

/**
 * More (0.9.20): the buttons a row had no room for, as a menu under it. A panel's button is a check item there, its
 * pressed state shown; a page's is a link. The ⋯ wears the dot of anything inside with news, and the pressed look while
 * the open panel's button is inside.
 */
function MoreTools({ tools }: { tools: HeadTool[] }) {
  const { t } = useTranslation()
  const { open, setOpen, ref } = useMenu<HTMLDivElement>()
  const button = useRef<HTMLButtonElement>(null)
  const pressed = tools.some((one) => one.pressed)
  // News inside (Threads you follow's new replies): the dot, and the button says so
  const news = tools.some((one) => one.mark)
  const item = 'flex min-h-11 w-full items-center gap-3 rounded-10 px-2.5 text-left text-[15px] font-medium text-ink no-underline row-bar hover:bg-hover'
  // A panel chosen: the keyboard back on More first, so the panel opening takes it from there (it goes in with the
  // keyboard, and comes back to More as the panel closes), never left on the item going away
  const choose = (tool: HeadTool) => {
    button.current?.focus({ preventScroll: true })
    setOpen(false)
    tool.onClick?.()
  }
  return (
    <div ref={ref} className="relative shrink-0">
      <button ref={button} type="button" aria-label={news ? t('More, new replies') : t('More')} title={t('More')} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}
        className={`relative flex h-11 w-11 items-center justify-center rounded-pill text-ink ${open || pressed ? 'bg-selected' : 'hover:bg-hover'}`}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="19" cy="12" r="1.8" /></svg>
        {news && <span className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full border-2 border-paper bg-accent" aria-hidden="true" />}
      </button>
      {open && (
        // Tab leaves the menu and closes it, the keyboard going on to whatever is next
        <div role="menu" aria-label={t('More')} onKeyDown={(e) => { if (e.key === 'Tab') setOpen(false) }} className="absolute right-0 top-full z-40 mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-2xl border border-edge bg-surface p-1.5 shadow-lift-1 animate-from-top">
          {tools.map((tool) => {
            const inside = (
              <>
                <span className="flex w-6 shrink-0 justify-center text-ink-soft">{tool.icon}</span>
                <span className="min-w-0 flex-1">{tool.label ?? tool.title}</span>
                {tool.mark && <span className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-hidden="true" />}
                {tool.pressed && <svg className="shrink-0 text-accent" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
              </>
            )
            return tool.to
              ? <Link key={tool.title} role="menuitem" to={tool.to} title={tool.title} onClick={() => setOpen(false)} className={item}>{inside}</Link>
              : <button key={tool.title} type="button" role="menuitemcheckbox" aria-checked={!!tool.pressed} title={tool.title} onClick={() => choose(tool)}
                  className={`${item} ${tool.pressed ? 'bg-selected' : ''}`}>{inside}</button>
          })}
        </div>
      )}
    </div>
  )
}

// The header's room for its buttons: its own width, less its padding, the gap before them and the name's share
const headRoom = (head: HTMLElement) => {
  const cs = getComputedStyle(head)
  return head.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 16 - NAME_ROOM
}
// A panel's row: its width less its padding
const rowRoom = (row: HTMLElement) => {
  const cs = getComputedStyle(row)
  return row.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
}

/**
 * The buttons at the end of a page's header. They fade out behind a panel, which has them in its row (index.css).
 * Where the window leaves too little room (0.9.20; 768 px, the channel list at its widest), the channel's name gives
 * way first, down to a little of it; past that the buttons marked `fold` go into More, after the rest.
 */
export function HeadTools({ tools }: { tools: HeadTool[] }) {
  const own = useRef<HTMLDivElement>(null)
  // (the header itself is measured: the buttons' own box changes with what folds)
  const head = useCallback(() => own.current?.parentElement ?? null, [])
  const { shown, folded } = useFold(tools, 16, headRoom, head)
  // A Media button here (shown or in More): the server menu leaves its own out (lib/headMedia)
  useHeadMediaShown(tools.some((one) => !!one.to?.endsWith('/media')))
  return (
    <div ref={own} className="head-tools flex shrink-0 items-center gap-4">
      {shown.map((one) => <ToolButton key={one.title} tool={one} />)}
      {folded.length > 0 && <MoreTools tools={folded} />}
    </div>
  )
}

/**
 * The row under a floating panel's title: the header's buttons, the open panel's shown as pressed; a link (Search) at
 * its end. A panel at its narrowest (Members, 240 px) hasn't room for all five: those marked `fold` go into More at the
 * row's end (0.9.20), as in the header.
 */
export function PanelRow() {
  const tools = useContext(PanelTools)
  const row = useRef<HTMLDivElement>(null)
  const box = useCallback(() => row.current, [])
  // (the spacer between the panels' buttons and the links takes a gap of its own; the row is measured once it's drawn)
  const { shown, folded } = useFold(tools ?? [], 4, rowRoom, box, 1, !!tools)
  if (!tools) return null
  return (
    <div ref={row} className="side-row relative flex h-14 shrink-0 items-center gap-1 border-b border-line px-3.5">
      {shown.filter((one) => !one.to).map((one) => <ToolButton key={one.title} tool={one} />)}
      <span className="flex-1" />
      {shown.filter((one) => one.to).map((one) => <ToolButton key={one.title} tool={one} />)}
      {folded.length > 0 && <MoreTools tools={folded} />}
    </div>
  )
}


/** A panel's close: a › that puts it back the way it came; a × where it is a full page or a sheet. */
export function PanelClose({ label, floating, onClick }: { label: string; floating: boolean; onClick: () => void }) {
  return (
    <button aria-label={label} onClick={onClick} className="flex h-11 w-11 items-center justify-center rounded-pill hover:bg-hover">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={floating ? 'M9 6l6 6-6 6' : 'M6 6l12 12M18 6L6 18'} />
      </svg>
    </button>
  )
}
