import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { labelList } from '../../lib/clock'
import i18n from 'i18next'
import { useTranslation } from 'react-i18next'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import { overlayLayer } from '../../lib/overlays'
import { useDesktop } from '../../lib/media'
import { Sheet } from './Sheet'
import { Modal, secondaryButton } from './Modal'
import { SwitchTrack } from './Switch'
import { ApiError } from '../../lib/api'
import { say } from '../../lib/spoken'

/*
 * The app's one right-click menu (0.9.18, boards 18.29–18.32): at the pointer, kept on screen (it opens below and to
 * the right, to the left near the right edge, above near the bottom), 264 px wide with rows of 34, in the theme's look.
 * To a keyboard and a screen reader it is a menu: the arrows, Home and End, typing a label's first letters, Enter,
 * Escape (back to what opened it), and → and ← into and out of a submenu. Shift+F10 or the menu key on a focused item
 * opens it there, the first entry focused. A click outside, a scroll, the window's size changing or another page close
 * it. On a phone the same entries rise as a sheet with rows of 52, from a long press where the item has none of its own.
 * Where the page draws this menu it cancels the click, and the desktop app's own menu stays out (apps/desktop).
 */

// The boards' glyphs (PartMenu), drawn at 16 px in a menu and 20 in a sheet
const PATHS = {
  reply: 'M9 7L4 12l5 5M4 12h11a5 5 0 0 1 5 5v1',
  thread: 'M4 5h16v11H9l-5 4zM8 9h8M8 12h5',
  edit: 'M4 20h4L19 9l-4-4L4 16zM14 6l4 4',
  forward: 'M15 7l5 5-5 5M20 12H9a5 5 0 0 0-5 5v1',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  open: 'M14 4h6v6M20 4l-9 9M18 14v6H4V6h6',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9h.01',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  pin: 'M9 4h6l-1 6 4 3v2H6v-2l4-3zM12 15v6',
  unread: 'M4 6h16v12H4zM4 7l8 6 8-6',
  report: 'M5 21V4h11l-1.5 4L16 12H5',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.6-7 8-7s8 3 8 7',
  message: 'M4 5h16v11H9l-5 4z',
  friend: 'M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21c0-4 3.1-7 7-7s7 3 7 7M19 8v6M16 11h6',
  mention: 'M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0zM16 12v1.5a2.5 2.5 0 0 0 5 0V12a9 9 0 1 0-3.5 7.1',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  tag: 'M4 20h4L19 9l-4-4L4 16z',
  leave: 'M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10',
  ban: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM5.6 5.6l12.8 12.8',
  block: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM6.5 6.5l11 11',
  read: 'M4 12.5l4.5 4.5L18 7.5M12 16l1 1 9-9.5',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4',
  // A palette (0.9.18, part ten: a server's Use my theme here)
  palette: 'M12 3a9 9 0 1 0 0 18c1.1 0 1.8-.8 1.8-1.7 0-.5-.2-.9-.5-1.2-.3-.3-.5-.7-.5-1.2 0-.9.8-1.7 1.8-1.7H17a4 4 0 0 0 4-4c0-4.4-4-8.2-9-8.2zM7.5 11.5h.01M10 7.5h.01M14.5 7.5h.01',
  mute: 'M6 16V11a6 6 0 0 1 9.5-4.9M18 11v5l2 2H8M10 21h4M3 3l18 18',
  micOff: 'M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3M5 11a7 7 0 0 0 11.3 5.5M19 11a7 7 0 0 1-.5 2.6M12 18v3M3 3l18 18',
  deaf: 'M4 14v-2a8 8 0 0 1 13.7-5.6M20 12v2M3 14h4v6H3zM17 14h4v6h-4zM3 3l18 18',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  // Sensitive pictures (0.9.18)
  eyeOff: 'M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.8 9.8 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2',
  screenOff: 'M3 4h18v12H3zM8 20h8M12 16v4M3 3l18 18',
  speakerOff: 'M4 9h4l5-4v14l-5-4H4zM17 9l4 6M21 9l-4 6',
  move: 'M15 7l5 5-5 5M20 12H9a5 5 0 0 0-5 5v1',
  invite: 'M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21c0-4 3.1-7 7-7s7 3 7 7M19 8v6M16 11h6',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  close: 'M6 6l12 12M18 6L6 18',
  broom: 'M14 4l6 6M4 20l7-7M8 13l3 3-4 4H4v-3z',
  status: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 14s1.3 1.5 3.5 1.5 3.5-1.5 3.5-1.5M9 9.5h.01M15 9.5h.01',
  // Calls in DMs and groups (0.9.18, part two): Call, and a video call
  call: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z',
  video: 'M3 7h12v10H3zM15 10.5l6-3v9l-6-3z',
  // The dashboard (0.9.19): two columns of cards, tall over short beside short over tall; the server menu's first
  // item and the phone drawer's first row
  dashboard: 'M5 4h4a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM5 16h4a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-2a1 1 0 0 1 1-1zM15 4h4a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM15 11h4a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1z',
  // Badges (0.9.19, part nine): a rosette, Instance admin → Badges, Server settings → Badges and a card's Give a badge…
  badge: 'M12 3a6 6 0 1 1 0 12a6 6 0 1 1 0-12M8.6 13.9L7 21l5-2.6 5 2.6-1.6-7.1',
} as const
export type MenuIcon = keyof typeof PATHS

export function MenuGlyph({ icon, size = 16, className = '' }: { icon: MenuIcon; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`} aria-hidden="true">
      <path d={PATHS[icon]} />
    </svg>
  )
}

/** An item: what it says, and what choosing it does. `stay` keeps the menu open (a check that is turned on and off). */
export interface MenuAction { kind?: 'item'; label: string; icon?: MenuIcon; sub?: string; hint?: string; danger?: boolean; disabled?: boolean; muted?: boolean; name?: string; stay?: boolean; onSelect: () => void }
export type MenuEntry =
  | MenuAction
  // One of a set (a notification level): a tick on the one chosen
  | { kind: 'radio'; label: string; sub?: string; checked: boolean; onSelect: () => void }
  // On or off (Mute for me), the menu staying open
  | { kind: 'toggle'; label: string; icon?: MenuIcon; sub?: string; checked: boolean; disabled?: boolean; onSelect: () => void }
  // More beside it (a server's Notifications, Mute conversation, Move to…)
  | { kind: 'submenu'; label: string; icon?: MenuIcon; hint?: string; items: MenuEntries }
  | { kind: 'head'; label: string }
  | { kind: 'sep' }
  // A message's recent reactions in a row, then the picker
  | { kind: 'react'; emoji: [string, string][]; onReact: (emoji: string) => void; onMore: () => void }
  // A value to slide (someone's volume in a call)
  | { kind: 'slider'; label: string; value: number; min: number; max: number; step: number; text: string; disabled?: boolean; onChange: (value: number) => void }
export type MenuEntries = (MenuEntry | false | null | undefined | '' | 0)[]

/** Where a menu opens: the pointer, or (from the keyboard) the item's start; and what to give the keyboard back to. */
export interface MenuAt { x: number; y: number; opener: HTMLElement | null; keyboard: boolean }

/** No separator first, last or twice, and no heading over nothing. */
function tidy(entries: MenuEntries): MenuEntry[] {
  const list = entries.filter((e): e is MenuEntry => !!e)
  const out: MenuEntry[] = []
  for (const e of list) {
    if (e.kind === 'sep' && (out.length === 0 || out[out.length - 1].kind === 'sep')) continue
    out.push(e)
  }
  while (out.length && (out[out.length - 1].kind === 'sep' || out[out.length - 1].kind === 'head')) out.pop()
  return out.filter((e, i) => !(e.kind === 'head' && i > 0 && (out[i + 1]?.kind === 'sep' || !out[i + 1])))
}

const ITEMS = '[role^="menuitem"]:not([aria-disabled="true"])'
// (by its mark, not its label: the label is in the reader's language)
const REACTIONS = '[role="group"][data-reactions]'
const itemsIn = (el: HTMLElement | null) => [...(el?.querySelectorAll<HTMLElement>(ITEMS) ?? [])]
const labelOf = (el: HTMLElement) => (el.dataset.label ?? el.textContent ?? '').trim().toLowerCase()
const WIDTH = 264
const MARGIN = 8

/** Kept on screen: below and right of the point, left of it near the right edge, above it when it won't fit below. */
function placeAt(x: number, y: number, w: number, h: number) {
  const vw = window.innerWidth, vh = window.innerHeight
  let left = x + 2
  if (left + w > vw - MARGIN) left = x - w - 2
  left = Math.max(MARGIN, Math.min(left, vw - w - MARGIN))
  let top = y + 2
  if (top + h > vh - MARGIN) top = y - h - 2 >= MARGIN ? y - h - 2 : Math.max(MARGIN, vh - h - MARGIN)
  return { left, top }
}

/**
 * Right click, the keyboard and a long press, for the things in a list (messages, people, servers): one menu at a time,
 * for whichever was asked. Spread `bind(target)` on each one's element; render the menu while `menu` is set.
 * A right click in a field, or on something that already drew its own menu, is left to the browser.
 */
export function useContextMenu<T>() {
  const [menu, setMenu] = useState<{ target: T; at: MenuAt; sheet: boolean; extra: MenuClick } | null>(null)
  const desktop = useDesktop()
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null)
  const swallow = useRef(false)
  const keyed = useRef(0)
  // When a long press last opened a menu: the contextmenu a phone's browser sends for the same press is that one
  const pressed = useRef(0)
  const close = useCallback(() => setMenu(null), [])

  const open = useCallback((target: T, at: MenuAt, extra: MenuClick = {}) => setMenu({ target, at, sheet: !desktop, extra }), [desktop])

  const bind = (target: T, { longPress = true }: { longPress?: boolean } = {}) => ({
    onContextMenu: (e: ReactMouseEvent<HTMLElement>) => {
      if (e.defaultPrevented || inField(e.target)) return
      // A finger held down (a phone's browser makes that a contextmenu too): left to what the item does with a press of its own
      if (!longPress && (e.nativeEvent as PointerEvent).pointerType === 'touch') return
      // Words selected across several messages, and the click outside them: the browser's own menu (the app's, in the
      // desktop app) has Copy for them; ours would hide it
      const sel = selectionAt(e.target as Element, e.currentTarget)
      if (sel.beyond && !sel.inside) return
      e.preventDefault()
      e.stopPropagation()
      // The keyboard opened it a moment ago (Shift+F10 and the menu key can bring a contextmenu after their keydown),
      // or a long press did (the phone's own contextmenu for that press)
      if (Date.now() - keyed.current < 600 || Date.now() - pressed.current < 1000) return
      // The phone's contextmenu came before the long press's own time: it opens now, as a long press would
      const held = press.current
      if (held && longPress && !desktop) {
        clearTimeout(held.timer)
        press.current = null
        swallow.current = true
        pressed.current = Date.now()
        open(target, { x: held.x, y: held.y, opener: e.currentTarget, keyboard: false }, clickOf(e.target as Element, e.currentTarget))
        return
      }
      const fromKeys = e.clientX === 0 && e.clientY === 0
      const at = fromKeys ? startOf(e.currentTarget) : { x: e.clientX, y: e.clientY, opener: e.currentTarget, keyboard: false }
      open(target, at, clickOf(e.target as Element, e.currentTarget))
    },
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.target !== e.currentTarget || !(e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) return
      e.preventDefault()
      e.stopPropagation()
      keyed.current = Date.now()
      open(target, startOf(e.currentTarget))
    },
    // A long press (a phone): the menu as a sheet, and the tap that ends it does nothing else
    ...(longPress && !desktop && {
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
        // A new press, of any kind: whatever the last long press left to swallow (a tap that never came) is forgotten
        swallow.current = false
        if (e.pointerType !== 'touch' || inField(e.target)) return
        const el = e.currentTarget, x = e.clientX, y = e.clientY
        const clicked = clickOf(e.target as Element, el)
        if (press.current) clearTimeout(press.current.timer)
        press.current = { x, y, timer: setTimeout(() => { press.current = null; swallow.current = true; pressed.current = Date.now(); open(target, { x, y, opener: el, keyboard: false }, clicked) }, 500) }
      },
      onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
        const p = press.current
        if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) { clearTimeout(p.timer); press.current = null }
      },
      onPointerUp: () => { if (press.current) { clearTimeout(press.current.timer); press.current = null } },
      onPointerCancel: () => { if (press.current) { clearTimeout(press.current.timer); press.current = null } },
      onClickCapture: (e: ReactMouseEvent<HTMLElement>) => { if (swallow.current) { swallow.current = false; e.preventDefault(); e.stopPropagation() } },
    }),
  })

  useEffect(() => () => { if (press.current) clearTimeout(press.current.timer) }, [])
  return { menu, open, close, bind }
}

/** What was under the pointer: the words selected there, a link, a picture. */
export interface MenuClick { selection?: string; link?: string; image?: string }
/**
 * Words selected where the click was: whether there are any, whether the click landed inside them, and whether they
 * run past the item clicked (several messages). The menu offers Copy for them when the click is inside them.
 */
function selectionAt(target: Element, within: HTMLElement) {
  const sel = window.getSelection()
  const text = sel?.toString().trim() ?? ''
  if (!sel || !text || !sel.rangeCount) return { text: '', inside: false, beyond: false }
  const range = sel.getRangeAt(0)
  const inside = (() => { try { return range.intersectsNode(target) } catch { return false } })()
  return { text, inside, beyond: !within.contains(range.commonAncestorContainer) }
}
function clickOf(target: Element, within: HTMLElement): MenuClick {
  const out: MenuClick = {}
  const sel = selectionAt(target, within)
  if (sel.text && (sel.inside || !sel.beyond)) out.selection = sel.text
  const a = target.closest?.('a[href]') as HTMLAnchorElement | null
  if (a && within.contains(a)) out.link = a.href
  const img = target.closest?.('img') as HTMLImageElement | null
  if (img && within.contains(img) && img.currentSrc) out.image = img.currentSrc
  return out
}
const inField = (target: EventTarget) => target instanceof Element && !!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') // i18n-english: a selector
/** From the keyboard: at the item's start, the first entry focused. */
export const startOf = (el: HTMLElement): MenuAt => {
  const r = el.getBoundingClientRect()
  return { x: r.left + 12, y: r.top + Math.min(r.height, 36), opener: el, keyboard: true }
}
/** A pointer's place as a menu's (a click that opens one: someone's tile in a call), or the item's start from the keyboard. */
export const atPointer = (e: ReactMouseEvent<HTMLElement>): MenuAt =>
  e.detail === 0 && e.clientX === 0 && e.clientY === 0 ? startOf(e.currentTarget) : { x: e.clientX, y: e.clientY, opener: e.currentTarget, keyboard: false }

/**
 * The keyboard back on what opened a menu; where that can't take it (a name, a picture), on the nearest thing around it
 * that can (the message, the row).
 */
function focusBack(el: HTMLElement | null) {
  if (!el?.isConnected) return
  el.focus({ preventScroll: true })
  if (document.activeElement === el) return
  el.closest<HTMLElement>('a[href], button, input, [tabindex], [data-message]')?.focus({ preventScroll: true })
}

/**
 * The menu itself. `label` names it to a screen reader; `head` heads its sheet on a phone (a picture and two lines, as
 * the boards draw it). `onClose(back)`: back is true when the keyboard should return to what opened it.
 */
export function ContextMenu({ label, at, items, sheet, head, onClose }: {
  label: string
  at: MenuAt
  items: MenuEntries
  sheet?: boolean
  head?: ReactNode
  onClose: () => void
}) {
  const entries = tidy(items)
  // Closed by Escape or Tab: the keyboard goes back to what opened it. By choosing an item ('auto'): back there too, unless
  // the item put the keyboard somewhere itself (a dialog, another page, the message box)
  const close = useCallback((back: boolean | 'auto' = false) => {
    onClose()
    if (back === true) focusBack(at.opener)
    else if (back === 'auto') requestAnimationFrame(() => requestAnimationFrame(() => {
      const now = document.activeElement
      if (!now || now === document.body || !now.isConnected) focusBack(at.opener)
    }))
  }, [onClose, at.opener])
  // Another page: gone
  const { key } = useLocation()
  const [startKey] = useState(key)
  useEffect(() => { if (key !== startKey) onClose() }, [key, startKey, onClose])

  if (sheet) return <MenuSheet label={label} head={head} entries={entries} onClose={() => close(false)} />
  return <MenuPanels label={label} at={at} entries={entries} close={close} />
}

/** A computer's menu, and the one submenu that may be open beside it. */
function MenuPanels({ label, at, entries, close }: { label: string; at: MenuAt; entries: MenuEntry[]; close: (back?: boolean | 'auto') => void }) {
  const root = useRef<HTMLDivElement>(null)
  const subRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const [sub, setSub] = useState<{ index: number; left: number; top: number; keyboard: boolean } | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined)

  // Placed as it opens, and again whenever it grows or shrinks (an item that arrives a moment later: what you may do there)
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const place = () => {
      const next = placeAt(at.x, at.y, WIDTH, Math.min(el.scrollHeight + 2, window.innerHeight - 2 * MARGIN))
      setPos((was) => (was && was.left === next.left && was.top === next.top ? was : next))
    }
    place()
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    watch?.observe(el)
    const rows = new MutationObserver(place)
    rows.observe(el, { childList: true, subtree: true })
    return () => { watch?.disconnect(); rows.disconnect() }
  }, [at.x, at.y])
  // The keyboard goes in: to the first item when the keyboard opened it, else to the menu (the arrows then go in)
  useEffect(() => {
    if (!pos) return
    // (The first item under a message's reactions, as the boards draw it: the reactions are a row the arrows reach from there)
    if (at.keyboard) (itemsIn(root.current).find((el) => !el.closest(REACTIONS)) ?? itemsIn(root.current)[0])?.focus({ preventScroll: true })
    else root.current?.focus({ preventScroll: true })
    // Once, as it's placed
  }, [pos === null]) // eslint-disable-line react-hooks/exhaustive-deps

  // A click outside, scrolling the page (a wheel or a finger; not the page moving by itself, as a chat does when a
  // message arrives), the window's size: closed
  const closing = useRef(close)
  useEffect(() => { closing.current = close })
  useEffect(() => {
    const inside = (t: EventTarget | null) => t instanceof Node && (!!root.current?.contains(t) || !!subRef.current?.contains(t))
    const outside = (e: Event) => { if (!inside(e.target)) closing.current() }
    const resize = () => closing.current()
    const events = ['mousedown', 'touchstart', 'wheel', 'touchmove'] as const
    for (const name of events) document.addEventListener(name, outside, { capture: true, passive: true })
    window.addEventListener('resize', resize)
    return () => {
      for (const name of events) document.removeEventListener(name, outside, { capture: true })
      window.removeEventListener('resize', resize)
    }
  }, [])
  useEffect(() => () => clearTimeout(hoverTimer.current), [])

  const openSub = (index: number, keyboard: boolean) => {
    const trigger = root.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)
    const box = root.current?.getBoundingClientRect()
    if (!trigger || !box) return
    const r = trigger.getBoundingClientRect()
    setSub({ index, keyboard, left: box.right - 6, top: r.top - 6 })
  }
  const subEntries = sub ? tidy((entries[sub.index] as Extract<MenuEntry, { kind: 'submenu' }>).items) : []

  const onRootKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation()
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); close(true); return }
    const active = document.activeElement as HTMLElement | null
    if (e.key === 'ArrowRight' && active?.getAttribute('aria-haspopup') === 'menu') {
      e.preventDefault()
      openSub(Number(active.dataset.index), true)
      return
    }
    move(e, root.current)
  }
  const onSubKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation()
    if (e.key === 'Escape' || e.key === 'ArrowLeft') {
      e.preventDefault()
      const index = sub?.index
      setSub(null)
      root.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)?.focus({ preventScroll: true })
      return
    }
    if (e.key === 'Tab') { e.preventDefault(); close(true); return }
    move(e, subRef.current)
  }

  return createPortal(
    <>
      <div ref={root} data-context-menu role="menu" aria-label={label} tabIndex={-1} onKeyDown={onRootKey} {...kept}
        style={pos ? { left: pos.left, top: pos.top, width: WIDTH } : { left: -9999, top: 0, width: WIDTH }}
        className={`fixed z-[70] max-h-[calc(100vh-16px)] overflow-y-auto rounded-12 border border-line bg-surface p-1.5 text-[14px] text-ink shadow-lift-1 outline-none ${pos && pos.top < at.y ? 'animate-from-bottom' : 'animate-from-top'}`}>
        <Rows entries={entries} size="menu" close={close} openSub={(i, keyboard) => openSub(i, keyboard)} subOpen={sub?.index ?? null}
          onHover={(i, isSub) => {
            clearTimeout(hoverTimer.current)
            if (isSub) hoverTimer.current = setTimeout(() => openSub(i, false), 120)
            else if (sub) hoverTimer.current = setTimeout(() => setSub(null), 200)
          }} />
      </div>
      {sub && (
        <SubPanel key={sub.index} panel={subRef} label={(entries[sub.index] as { label: string }).label} at={sub} entries={subEntries} onKey={onSubKey}
          close={close} onEnter={() => clearTimeout(hoverTimer.current)} />
      )}
    </>,
    overlayLayer(),
  )
}

function SubPanel({ panel, label, at, entries, onKey, close, onEnter }: {
  panel: React.RefObject<HTMLDivElement>
  label: string
  at: { left: number; top: number; keyboard: boolean }
  entries: MenuEntry[]
  onKey: (e: ReactKeyboardEvent<HTMLDivElement>) => void
  close: (back?: boolean | 'auto') => void
  onEnter: () => void
}) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    const el = panel.current
    if (!el) return
    const vw = window.innerWidth, vh = window.innerHeight, h = Math.min(el.offsetHeight, vh - 2 * MARGIN)
    // Beside the menu on its right, or its left where the right has no room
    const left = at.left + WIDTH > vw - MARGIN ? Math.max(MARGIN, at.left - 2 * WIDTH + 12) : at.left
    setPos({ left, top: Math.max(MARGIN, Math.min(at.top, vh - h - MARGIN)) })
  }, [at.left, at.top, panel])
  useEffect(() => {
    if (pos && at.keyboard) itemsIn(panel.current)[0]?.focus({ preventScroll: true })
  }, [pos === null]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={panel} data-context-menu role="menu" aria-label={label} tabIndex={-1} onKeyDown={onKey} onMouseEnter={onEnter} {...kept}
      style={pos ? { left: pos.left, top: pos.top, width: WIDTH } : { left: -9999, top: 0, width: WIDTH }}
      className="fixed z-[71] max-h-[calc(100vh-16px)] overflow-y-auto rounded-12 border border-line bg-surface p-1.5 text-[14px] text-ink shadow-lift-1 outline-none animate-fade">
      <Rows entries={entries} size="menu" close={close} />
    </div>
  )
}

/** A click inside is the menu's: React hands events up to whatever drew it, even from the page's layer. */
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()
const kept = { onClick: stop, onContextMenu: (e: ReactMouseEvent) => { e.preventDefault(); e.stopPropagation() }, onMouseDown: stop, onPointerDown: stop, onDoubleClick: stop }

// Typing a label's first letters goes to it (reset after half a second without a key)
let typed = '', typedAt = 0
function move(e: ReactKeyboardEvent<HTMLElement>, panel: HTMLElement | null) {
  const rows = itemsIn(panel)
  if (!rows.length) return
  const at = rows.indexOf(document.activeElement as HTMLElement)
  let to = -1
  if (e.key === 'ArrowDown') to = at < 0 ? 0 : (at + 1) % rows.length
  else if (e.key === 'ArrowUp') to = at < 0 ? rows.length - 1 : (at - 1 + rows.length) % rows.length
  else if (e.key === 'Home') to = 0
  else if (e.key === 'End') to = rows.length - 1
  else if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const now = Date.now()
    typed = now - typedAt > 500 ? e.key.toLowerCase() : typed + e.key.toLowerCase()
    typedAt = now
    const order = [...rows.slice(at + 1), ...rows.slice(0, at + 1)]
    const found = order.find((r) => labelOf(r).startsWith(typed)) ?? (typed.length > 1 ? undefined : order.find((r) => labelOf(r).startsWith(typed[0])))
    if (found) to = rows.indexOf(found)
  }
  if (to >= 0) { e.preventDefault(); rows[to].focus({ preventScroll: true }) }
}

/** The rows, for a computer's menu (34 px) or a phone's sheet (52 px). */
function Rows({ entries, size, close, openSub, subOpen = null, onHover }: {
  entries: MenuEntry[]
  size: 'menu' | 'sheet'
  close: (back?: boolean | 'auto') => void
  openSub?: (index: number, keyboard: boolean) => void
  subOpen?: number | null
  onHover?: (index: number, isSub: boolean) => void
}) {
  const { t } = useTranslation()
  const sheet = size === 'sheet'
  const row = sheet
    ? 'flex min-h-[52px] w-full items-center gap-3.5 rounded-12 px-3 text-left text-[16px] font-medium outline-none focus-visible:bg-hover active:bg-hover'
    : 'flex min-h-[34px] w-full items-center gap-2.5 rounded-9 px-2.5 text-left text-[14px] font-medium outline-none hover:bg-hover focus:bg-hover focus-visible:shadow-[inset_0_0_0_2px_rgb(var(--accent))]'
  const icon = sheet ? 20 : 16
  const focusHere = (e: ReactMouseEvent<HTMLElement>) => { if (!sheet) e.currentTarget.focus({ preventScroll: true }) }
  const one = (entry: MenuEntry, i: number): ReactNode => {
        switch (entry.kind) {
          case 'sep':
            return <div key={i} role="separator" className={sheet ? 'mx-3 my-1 h-px bg-line' : 'mx-1.5 my-[5px] h-px bg-line'} />
          case 'head':
            return <div key={i} aria-hidden="true" className="truncate px-2.5 pb-[5px] pt-[7px] text-[12px] font-semibold uppercase tracking-[.06em] text-muted">{entry.label}</div>
          case 'react':
            return (
              <div key={i} role="group" data-reactions="" aria-label={t('React')} className={sheet ? 'flex justify-between px-2 pb-2 pt-1' : 'flex items-center gap-0.5 px-0.5 pb-1 pt-0.5'}>
                {entry.emoji.map(([e, name]) => (
                  <button key={e} type="button" role="menuitem" aria-label={t('React with {{emoji}}', { emoji: name })} data-label={name} onMouseEnter={focusHere}
                    onClick={() => { entry.onReact(e); close('auto') }}
                    className={sheet ? 'h-[46px] w-[46px] rounded-pill bg-hover text-[22px] outline-none focus-visible:shadow-[inset_0_0_0_2px_rgb(var(--accent))]' : 'flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-9 text-[19px] leading-none outline-none hover:bg-hover focus:bg-hover focus-visible:shadow-[inset_0_0_0_2px_rgb(var(--accent))]'}>{e}</button>
                ))}
                <button type="button" role="menuitem" aria-label={t('More reactions')} data-label={t('More reactions').toLowerCase()} onMouseEnter={focusHere} onClick={() => { entry.onMore(); close('auto') }}
                  className={sheet ? 'flex h-[46px] w-[46px] items-center justify-center rounded-pill bg-hover text-ink-soft outline-none' : 'ml-auto flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-9 text-muted outline-none hover:bg-hover focus:bg-hover focus-visible:shadow-[inset_0_0_0_2px_rgb(var(--accent))]'}>
                  <svg width={sheet ? 20 : 18} height={sheet ? 20 : 18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="12" r="8" /><path d="M8 14s1.2 1.6 3 1.6 3-1.6 3-1.6M8.5 9.5h.01M13.5 9.5h.01M19 3v5M16.5 5.5h5" /></svg>
                </button>
              </div>
            )
          case 'slider':
            return <SliderItem key={i} entry={entry} sheet={sheet} onHover={() => onHover?.(i, false)} />
          case 'radio':
            return (
              <button key={i} type="button" role="menuitemradio" aria-checked={entry.checked} data-label={entry.label} onMouseEnter={(e) => { focusHere(e); onHover?.(i, false) }}
                onClick={() => { entry.onSelect(); close('auto') }} className={`${row} ${entry.sub ? (sheet ? 'py-1.5' : 'min-h-[44px]') : ''}`}>
                <span className="min-w-0 flex-1"><span className="block truncate">{entry.label}</span>{entry.sub && <span className="block text-[12px] font-normal text-muted">{entry.sub}</span>}</span>
                {entry.checked && <svg width={icon} height={icon} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-accent" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>}
              </button>
            )
          case 'toggle':
            return (
              <button key={i} type="button" role="menuitemcheckbox" aria-checked={entry.checked} aria-disabled={entry.disabled || undefined} data-label={entry.label} onMouseEnter={(e) => { focusHere(e); onHover?.(i, false) }}
                onClick={entry.disabled ? undefined : entry.onSelect} className={`${row} ${entry.sub ? (sheet ? 'py-1.5' : 'py-1') : ''} ${entry.disabled ? 'cursor-default' : ''}`}>
                {entry.icon && <MenuGlyph icon={entry.icon} size={icon} className="text-muted" />}
                <span className="min-w-0 flex-1"><span className={`block truncate ${entry.disabled ? 'text-muted' : ''}`}>{entry.label}</span>{entry.sub && <span className="block text-[12px] font-normal leading-snug text-muted">{entry.sub}</span>}</span>
                <span className={`flex shrink-0 ${entry.disabled ? 'opacity-50' : ''}`}><SwitchTrack on={entry.checked} small /></span>
              </button>
            )
          case 'submenu':
            return (
              <button key={i} type="button" role="menuitem" aria-haspopup="menu" aria-expanded={subOpen === i} data-index={i} data-label={entry.label}
                onMouseEnter={(e) => { focusHere(e); onHover?.(i, true) }} onClick={() => openSub?.(i, false)}
                className={`${row} ${subOpen === i ? 'bg-hover' : ''}`}>
                {entry.icon && <MenuGlyph icon={entry.icon} size={icon} className="text-muted" />}
                <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                {entry.hint && <span className="ml-3 text-[12px] font-medium text-muted">{entry.hint}</span>}
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-muted" aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
              </button>
            )
          default: {
            const off = !!entry.disabled
            return (
              <button key={i} type="button" role="menuitem" aria-disabled={off || undefined} aria-label={entry.name} data-label={entry.label}
                onMouseEnter={(e) => { if (!off) focusHere(e); onHover?.(i, false) }}
                onClick={() => { if (off) return; entry.onSelect(); if (!entry.stay) close('auto') }}
                className={`${row} ${entry.sub ? (sheet ? 'py-1.5' : 'min-h-[44px]') : ''} ${off ? 'cursor-default text-muted hover:bg-transparent focus:bg-transparent' : entry.danger ? 'text-danger hover:bg-danger-soft focus:bg-danger-soft' : ''}`}>
                {entry.icon && <MenuGlyph icon={entry.icon} size={icon} className={entry.danger && !off ? '' : 'text-muted'} />}
                <span className="min-w-0 flex-1">
                  <span className={`block truncate ${entry.muted ? 'text-muted' : ''}`}>{entry.label}</span>
                  {entry.sub && <span className="block truncate text-[12px] font-normal text-muted">{entry.sub}</span>}
                </span>
                {entry.hint && <span className="ml-3 shrink-0 text-[12px] font-medium text-muted">{entry.hint}</span>}
              </button>
            )
          }
        }
  }
  // A heading under the first (a person's Moderate) names the items under it, up to the next line, as a group
  const out: ReactNode[] = []
  let group: { label: string; key: number; children: ReactNode[] } | null = null
  const flush = () => { if (group) out.push(<div key={`group-${group.key}`} role="group" aria-label={group.label}>{group.children}</div>); group = null }
  entries.forEach((entry, i) => {
    if (entry.kind === 'sep') { flush(); out.push(one(entry, i)); return }
    if (entry.kind === 'head' && i > 0) { flush(); group = { label: entry.label, key: i, children: [one(entry, i)] }; return }
    if (group) group.children.push(one(entry, i))
    else out.push(one(entry, i))
  })
  flush()
  return <>{out}</>
}

/**
 * A value to slide (someone's volume in a call), as one item of the menu: a menu may hold only its items, so it is a
 * menuitem whose name carries the value ("Volume, 80%"), drawn as a bar. With the keyboard on it, Left and Right move it a
 * step, Page Up and Page Down four (Up and Down still move through the menu, and Home and End to its ends: a call's menu
 * opens on this item, where End would otherwise mean "as loud as it goes"); each change from the keyboard is said through
 * the app's live region, since not every screen reader reads a focused item's new name. With the pointer, press or drag
 * along the bar.
 */
function SliderItem({ entry, sheet, onHover }: { entry: Extract<MenuEntry, { kind: 'slider' }>; sheet: boolean; onHover: () => void }) {
  const bar = useRef<HTMLSpanElement>(null)
  const fromKeys = useRef(false)
  useEffect(() => {
    if (!fromKeys.current) return
    fromKeys.current = false
    say(labelList([entry.label, entry.text]))
  }, [entry.text, entry.label])
  const set = (v: number) => {
    const next = Math.min(entry.max, Math.max(entry.min, Math.round(v / entry.step) * entry.step))
    if (next !== entry.value) entry.onChange(next)
  }
  const fromPointer = (x: number) => {
    const r = bar.current?.getBoundingClientRect()
    if (r && r.width) set(entry.min + ((x - r.left) / r.width) * (entry.max - entry.min))
  }
  const share = ((entry.value - entry.min) / (entry.max - entry.min)) * 100
  return (
    <button type="button" role="menuitem" aria-label={`${entry.label}, ${entry.text}`} aria-disabled={entry.disabled || undefined} data-label={entry.label}
      onMouseEnter={(e) => { if (!sheet && !entry.disabled) e.currentTarget.focus({ preventScroll: true }); onHover() }}
      onKeyDown={(e) => {
        if (entry.disabled) return
        const by = { ArrowLeft: -entry.step, ArrowRight: entry.step, PageDown: -4 * entry.step, PageUp: 4 * entry.step } as Record<string, number>
        if (!(e.key in by)) return
        fromKeys.current = true
        set(entry.value + by[e.key])
        e.preventDefault()
        e.stopPropagation()
      }}
      className={`block w-full rounded-9 text-left outline-none focus:bg-hover focus-visible:shadow-[inset_0_0_0_2px_rgb(var(--accent))] ${sheet ? 'px-3 pb-3 pt-2' : 'px-2.5 pb-2 pt-1.5'} ${entry.disabled ? 'cursor-default' : ''}`}>
      <span className="flex items-center text-[13px] font-semibold"><span className="flex-1">{entry.label}</span><span className="font-medium text-muted">{entry.text}</span></span>
      <span ref={bar} aria-hidden="true" className={`relative mt-2 block h-1.5 touch-none rounded-full bg-track ${entry.disabled ? 'opacity-50' : 'cursor-pointer'}`}
        onPointerDown={(e) => { if (entry.disabled) return; e.currentTarget.setPointerCapture(e.pointerId); fromPointer(e.clientX) }}
        onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) fromPointer(e.clientX) }}>
        <span className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: `${share}%` }} />
        <span className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,.35)]" style={{ left: `${share}%` }} />
      </span>
    </button>
  )
}

/** A phone's sheet: a head naming what was pressed, then the same entries; a submenu takes the sheet's place, with a way back. */
function MenuSheet({ label, head, entries, onClose }: { label: string; head?: ReactNode; entries: MenuEntry[]; onClose: () => void }) {
  const [sub, setSub] = useState<number | null>(null)
  const inner = sub !== null ? (entries[sub] as Extract<MenuEntry, { kind: 'submenu' }>) : null
  return (
    <Sheet role="menu" label={inner ? inner.label : label} onClose={onClose}>
      {inner ? (
        <>
          <button type="button" role="menuitem" onClick={() => setSub(null)} className="flex min-h-[52px] w-full items-center gap-3.5 rounded-12 px-3 text-left text-[16px] font-semibold outline-none focus-visible:bg-hover active:bg-hover">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-muted" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
            {inner.label}
          </button>
          <div className="mx-3 my-1 h-px bg-line" />
          <Rows entries={tidy(inner.items)} size="sheet" close={onClose} />
        </>
      ) : (
        <>
          {head && <div className="flex items-center gap-3 px-3 pb-2.5 pt-0.5">{head}</div>}
          {/* The sheet's head names it: not the menu's small heading too */}
          <Rows entries={head && entries[0]?.kind === 'head' ? entries.slice(1) : entries} size="sheet" close={onClose} openSub={(i) => setSub(head && entries[0]?.kind === 'head' ? i + 1 : i)} />
        </>
      )}
    </Sheet>
  )
}

/** A sheet's head: a picture, a name and a line under it. */
export function SheetHead({ picture, name, sub }: { picture: ReactNode; name: string; sub?: string }) {
  return (
    <>
      <span className="flex shrink-0">{picture}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[17px] font-semibold">{name}</span>
        {sub && <span className="block truncate text-[13px] text-muted">{sub}</span>}
      </span>
    </>
  )
}

/**
 * What a menu's action that failed says (0.9.18): a small dialog with the server's own words (a 429's "That was a lot at
 * once…"), since the menu it came from is gone by then.
 */
export function MenuError({ title, message, onClose }: { title: string; message: string; onClose: () => void }) {
  const { t } = useTranslation()
  return (
    <Modal title={title} onClose={onClose}>
      <p role="alert" className="text-[15px] text-muted">{message}</p>
      <div className="mt-6 flex justify-end"><button className={secondaryButton} onClick={onClose}>{t('OK')}</button></div>
    </Modal>
  )
}
/** The words for a failed action: the server's, else a plain line. */
// (outside a component: the app's i18next itself, read when it's called)
export const errorWords = (err: unknown, fallback?: string) => (err instanceof ApiError && err.message ? err.message : fallback ?? i18n.t('That didn’t work. Try again.'))
