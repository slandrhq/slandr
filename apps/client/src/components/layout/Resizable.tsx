import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { create } from 'zustand'
import { onFaceChange } from '../ui/FitText'
import { useDesktop, useWide } from '../../lib/media'
import { keepPlace } from './SidePanel'

// Column widths you've dragged to, on this device (per column).
const KEY = 'slandr:column-widths'
function saved(): Record<string, number> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') } catch { return {} }
}
function save(id: string, width: number | null) {
  const all = saved()
  if (width === null) delete all[id]; else all[id] = width
  try { localStorage.setItem(KEY, JSON.stringify(all)) } catch { /* private mode */ }
}

export interface ColumnWidth {
  id: string
  width: number
  min: number
  max: number
  fallback: number
  set: (width: number, keep?: boolean) => void
  reset: () => void
  // For the column: its width, from the breakpoint where it shows as a column
  style: CSSProperties
}

/**
 * A column's width: what you last dragged it to, else its usual width. The limits may move (0.9.18: the list column's
 * come from what its header and the message box beside it need): a width kept from before that's now out of them is
 * shown within them, and kept as it was, so it comes back where there's room for it again.
 */
export function useColumnWidth(id: string, fallback: number, min: number, most: number): ColumnWidth {
  const max = Math.max(min, most)
  const clamp = (w: number) => Math.round(Math.min(max, Math.max(min, w)))
  const [chosen, setChosen] = useState(() => saved()[id] ?? fallback)
  const set = useCallback((w: number, keep = true) => {
    const next = Math.round(Math.min(max, Math.max(min, w)))
    setChosen(next)
    if (keep) save(id, next)
  }, [id, min, max])
  const reset = useCallback(() => { setChosen(fallback); save(id, null) }, [id, fallback])
  const width = clamp(chosen)
  return { id, width, min, max, fallback, set, reset, style: { '--column-w': `${width}px` } as CSSProperties }
}

// The list column at its narrowest whatever its header measures: its old fixed least, where its rows and your account
// at its foot were drawn and checked (a header that needs more raises it)
const LIST_MIN_FLOOR = 200
// Room between the header's name and its button
const HEADER_GAP = 8

/*
 * How much room the chat's message box has to spare (0.9.18): the page's own box (a channel's or a conversation's,
 * never a thread's) measures it whenever it changes size, with what it was measured beside, so the columns that
 * squeeze it can stop before its row (the text and its buttons) would be cut. Its row needs its buttons and Send side
 * by side: the text goes above them when there's no room beside them (Composer's placeTools).
 */
interface ChatRoom {
  // The box's width less what its row needs
  spare: number
  // The list column's width then, the margin across from it (the same as the column's from 1280 px: `tracks`) and an
  // open panel's width (0 when none floats)
  column: number
  margin: number
  tracks: boolean
  panel: number
}
const useRoom = create<{ room: ChatRoom | null; owner: object | null; listMin: number }>(() => ({ room: null, owner: null, listMin: LIST_MIN_FLOOR }))

/** Whether the box would still have its row's room with the list column at `column` and a panel `panel` wide. */
function fits(room: ChatRoom, column: number, panel: number) {
  const margin = (c: number) => (room.tracks ? c : room.margin)
  // The box is as wide as the page beside the column less the larger of the margin and the panel (index.css, .chat-clear)
  const lost = (column - room.column) + Math.max(margin(column), panel) - Math.max(margin(room.column), room.panel)
  return room.spare - lost >= -0.5
}

/** The message box's half: measures its room and says so while it's the page's own (`on`). */
export function useChatRoom(tools: RefObject<HTMLElement | null>, on: boolean) {
  useLayoutEffect(() => {
    const row = tools.current
    const form = row?.closest('form')
    const frame = form?.closest<HTMLElement>('.chat-frame')
    if (!on || !row || !form || !frame || form.closest('.side-slot')) return
    const mine = {}
    const px = (s: CSSStyleDeclaration, ...keys: ('paddingLeft' | 'paddingRight' | 'marginLeft' | 'marginRight')[]) => keys.reduce((n, k) => n + (parseFloat(s[k]) || 0), 0)
    const measure = () => {
      // Not in a page that's leaving (lib/pageMotion.ts keeps its still), and nothing to say while it isn't drawn
      if (frame.closest('[data-leaving]') || !form.isConnected) return
      const box = form.getBoundingClientRect().width
      if (!box) return
      // The row: its buttons and Send at their own widths (the room before Send gives way), its padding and the box's edge
      let need = px(getComputedStyle(row), 'paddingLeft', 'paddingRight') + (form.offsetWidth - form.clientWidth)
      for (const el of row.children) {
        const s = getComputedStyle(el)
        if (s.display === 'none' || s.position === 'absolute' || s.position === 'fixed') continue
        need += px(s, 'marginLeft', 'marginRight') + (parseFloat(s.flexGrow) > 0 ? 0 : el.getBoundingClientRect().width)
      }
      const column = parseFloat(document.documentElement.style.getPropertyValue('--channels-w')) || 0
      const margin = parseFloat(getComputedStyle(frame).getPropertyValue('--chat-margin')) || 0
      const room = { spare: box - need, column, margin, tracks: margin > 0 && Math.abs(margin - column) < 0.5, panel: parseFloat(frame.style.getPropertyValue('--panel-w')) || 0 }
      const was = useRoom.getState().room
      if (was && useRoom.getState().owner === mine && Object.keys(room).every((k) => Math.abs(Number(room[k as keyof ChatRoom]) - Number(was[k as keyof ChatRoom])) < 0.5)) return
      useRoom.setState({ room, owner: mine })
    }
    const watch = new ResizeObserver(measure)
    const watchParts = () => { watch.disconnect(); watch.observe(form); for (const el of row.children) watch.observe(el) }
    watchParts()
    // A button coming or going (Attach once the box may take files, Send's countdown)
    const parts = new MutationObserver(() => { watchParts(); measure() })
    parts.observe(row, { childList: true })
    measure()
    return () => {
      watch.disconnect()
      parts.disconnect()
      // Only its own: the next page's box may have spoken first (a page's still leaves after the new one is drawn)
      if (useRoom.getState().owner === mine) useRoom.setState({ room: null, owner: null })
    }
  }, [tools, on])
}

/** What a column's header row needs whole: its parts at their own widths (a name as its text), the gap, the paddings. */
function headerNeed(row: HTMLElement) {
  const px = (el: Element, a: 'paddingLeft' | 'marginLeft', b: 'paddingRight' | 'marginRight') => { const s = getComputedStyle(el); return (parseFloat(s[a]) || 0) + (parseFloat(s[b]) || 0) }
  let need = px(row, 'paddingLeft', 'paddingRight') + (row.parentElement ? px(row.parentElement, 'paddingLeft', 'paddingRight') : 0)
  let parts = 0
  const text = document.createRange()
  for (const el of row.children) {
    const s = getComputedStyle(el)
    if (s.display === 'none' || s.position === 'absolute' || s.position === 'fixed') continue
    // A name is measured as its text (a theme's display zoom included), not its box, which a narrow column overflows
    if (!el.children.length && el.textContent?.trim()) text.selectNodeContents(el)
    need += (el.children.length || !el.textContent?.trim() ? el.getBoundingClientRect().width : text.getBoundingClientRect().width) + px(el, 'marginLeft', 'marginRight')
    parts++
  }
  return Math.ceil(need + HEADER_GAP * Math.max(0, parts - 1))
}

/**
 * The list beside the page (a server's channels, or your conversations): one
 * width for both, so the page does not shift between a DM and a server, and
 * the page knows it, because the chat's right margin matches it (0.9.13).
 * Its limits (0.9.18): no narrower than its header needs at the theme worn
 * (`header`, measured again as the theme, its fonts or what the header holds
 * change), and no wider than leaves the message box beside it its row.
 */
export const LIST_COLUMN = ['channels', 236, LIST_MIN_FLOOR, 360] as const
export function useListColumn(on = true, header?: RefObject<HTMLElement | null>): ColumnWidth {
  const [, fallback, , most] = LIST_COLUMN
  const [min, setMin] = useState<number>(LIST_COLUMN[2])
  useLayoutEffect(() => {
    const row = header?.current
    if (!on || !row) return
    const measure = () => {
      // Not drawn (a hidden column): nothing to measure; the observer measures when it shows
      if (!row.getBoundingClientRect().width) return
      const need = Math.min(most, Math.max(LIST_MIN_FLOOR, headerNeed(row)))
      setMin(need)
      useRoom.setState({ listMin: need })
    }
    const sizes = new ResizeObserver(measure)
    const watchParts = () => { sizes.disconnect(); sizes.observe(row); for (const el of row.children) sizes.observe(el) }
    watchParts()
    // A part coming or going (the + once you may add channels, another server's header)
    const parts = new MutationObserver(() => { watchParts(); measure() })
    parts.observe(row, { childList: true })
    measure()
    document.fonts.addEventListener('loadingdone', measure)
    const unwatchFace = onFaceChange(measure)
    return () => {
      sizes.disconnect()
      parts.disconnect()
      document.fonts.removeEventListener('loadingdone', measure)
      unwatchFace()
    }
  }, [on, header, most])
  const room = useRoom((s) => s.room)
  let max: number = most
  while (room && max > min && !fits(room, max, room.panel)) max--
  const column = useColumnWidth(LIST_COLUMN[0], fallback, min, max)
  // The chat beside the column changes width with it, and its messages re-wrap (0103-first-hour: a group's People from
  // 768 px narrows the list until the message box's row no longer fits, and this column gives way), so the reader's
  // place is kept: the column takes its width from --channels-w, which changes only here, after the place is noted
  // (a width of its own in its style would be laid out before any effect runs, the list already re-wrapped and cut
  // short at its end)
  useLayoutEffect(() => {
    if (!on) return
    const width = `${column.width}px`
    if (document.documentElement.style.getPropertyValue('--channels-w') !== width) for (const frame of document.querySelectorAll<HTMLElement>('.chat-frame')) keepPlace(frame)
    document.documentElement.style.setProperty('--channels-w', width)
  }, [on, column.width])
  return on ? { ...column, style: { '--column-w': `var(--channels-w, ${column.width}px)` } as CSSProperties } : column
}

/**
 * A panel at the chat's right side (members, a thread, pins, threads you follow), where it's a column (1024 px and up):
 * no wider than leaves the message box its row with the list column at its narrowest (0.9.18), so the column gives
 * way to it and never the other way round, and neither goes on giving way to the other.
 */
export function usePanelColumn(id: string, fallback: number, min: number, max: number): ColumnWidth {
  const floating = useWide()
  const room = useRoom((s) => s.room)
  const listMin = useRoom((s) => s.listMin)
  let most = max
  while (floating && room && most > min && !fits(room, listMin, most)) most--
  return useColumnWidth(id, fallback, min, most)
}

/**
 * A group's People (0103-first-hour, fix round 2), where it floats (768 px and up): `most` wide, narrower only as far as
 * the message box needs to keep its row with the list column at its narrowest (the column gives way first, as to a
 * panel above), and never under `least`, which keeps its names and Remove readable. At 768 and 800 px Send stood
 * 48 and 16 px past the box, over People, with People at 340.
 */
export function usePeopleWidth(most: number, least: number): number {
  const floating = useDesktop()
  const room = useRoom((s) => s.room)
  const listMin = useRoom((s) => s.listMin)
  let width = most
  // Only from a room measured with People open (its panel): measured before, the guess was a pixel short at 900 px,
  // and the width changed by that pixel once it opened (WebKit then reported a ResizeObserver loop)
  while (floating && room && room.panel > 0 && width > least && !fits(room, listMin, width)) width--
  return width
}

const STEP = 16

/**
 * The drag handle on a column's edge (`edge` is the side it sits on). Drag it,
 * or focus it and use the arrow keys; double-click (or Enter) puts it back.
 */
export function ResizeHandle({ column, edge, label, from = 'md' }: { column: ColumnWidth; edge: 'left' | 'right'; label: string; from?: 'md' | 'lg' }) {
  const { t } = useTranslation()
  const drag = useRef<{ x: number; width: number } | null>(null)
  // Dragging toward the column's outside makes it wider.
  const grow = edge === 'right' ? 1 : -1

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    drag.current = { x: e.clientX, width: column.width }
    document.body.classList.add('resizing')
  }
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current) return
    column.set(drag.current.width + (e.clientX - drag.current.x) * grow, false)
  }
  const onPointerUp = (e: React.PointerEvent) => {
    if (!drag.current) return
    column.set(drag.current.width + (e.clientX - drag.current.x) * grow)
    drag.current = null
    document.body.classList.remove('resizing')
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    const by = e.key === 'ArrowRight' ? STEP * grow : e.key === 'ArrowLeft' ? -STEP * grow : 0
    if (by) { e.preventDefault(); column.set(column.width + by) }
    else if (e.key === 'Home') { e.preventDefault(); column.set(column.min) }
    else if (e.key === 'End') { e.preventDefault(); column.set(column.max) }
    else if (e.key === 'Enter') { e.preventDefault(); column.reset() }
  }

  return (
    <div role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0}
      aria-valuenow={column.width} aria-valuemin={column.min} aria-valuemax={column.max}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
      onDoubleClick={column.reset} onKeyDown={onKeyDown} title={t('Drag to resize. Double-click to reset.')}
      // Beside the border, on the side with no scrollbar: a column's bar is at its right
      // edge, so the handle is to the right of the border either way (it used to straddle
      // it, over the bar's outer half).
      className={`group/handle absolute inset-y-0 z-20 hidden w-2 cursor-col-resize touch-none outline-none ${from === 'lg' ? 'lg:block' : 'md:block'} ${edge === 'right' ? '-right-2' : 'left-0'}`}>
      <span className="resize-line absolute inset-y-0 left-0 w-[3px] -translate-x-1/2 rounded-full bg-accent opacity-0 transition-opacity group-hover/handle:opacity-60 group-focus-visible/handle:opacity-100 group-active/handle:opacity-100" />
    </div>
  )
}
