import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'

const ITEMS = '[role^="menuitem"]:not([disabled]):not([aria-disabled="true"])'
/** The items of the menu drawn inside `root` (none while a phone's sheet carries it: the sheet is outside). */
const itemsOf = (root: HTMLElement | null) => [...(root?.querySelector('[role="menu"]')?.querySelectorAll<HTMLElement>(ITEMS) ?? [])]
/** Where Up, Down, Home and End take the keyboard in a list of items; -1 when the key is none of them or the keyboard is not in the list. */
const step = (key: string, rows: HTMLElement[]) => {
  const at = rows.indexOf(document.activeElement as HTMLElement)
  if (at < 0) return -1
  return key === 'ArrowDown' ? Math.min(at + 1, rows.length - 1) : key === 'ArrowUp' ? Math.max(at - 1, 0) : key === 'Home' ? 0 : key === 'End' ? rows.length - 1 : -1
}
/** The button a menu opened from: the expanded one beside it. */
const openerOf = (around: HTMLElement | null) => {
  for (let el = around, up = 0; el && up < 3; el = el.parentElement, up++) {
    const button = el.querySelector<HTMLElement>('[aria-expanded="true"]')
    if (button) return button
  }
  return null
}

/**
 * Open/close state for a popup menu that closes on outside click or Escape. A menu drawn inside the element
 * (role="menu") takes the keyboard as it opens, as the message's More list does: the first item has it, Up and Down,
 * Home and End move through the items, and Escape puts it back on the button that opened the menu.
 */
export function useMenu<T extends HTMLElement>() {
  const [open, setOpen] = useState(false)
  const ref = useRef<T>(null)

  useEffect(() => {
    if (!open) return
    const items = itemsOf(ref.current)
    if (items.length && !ref.current?.querySelector('[role="menu"]')?.contains(document.activeElement)) items[0].focus({ preventScroll: true })
    const onDown = (e: MouseEvent) => {
      // A phone shows the menu as a sheet, outside this element.
      if ((e.target as Element).closest?.('[data-sheet], [data-context-menu]')) return
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        // The keyboard was inside: back to the button it came from
        const el = ref.current
        if (el && el.contains(document.activeElement) && document.activeElement !== el) openerOf(el)?.focus({ preventScroll: true })
        return
      }
      // A menu that moves the keyboard itself (the More list) has prevented the key by now
      if (e.defaultPrevented) return
      const rows = itemsOf(ref.current)
      const to = step(e.key, rows)
      if (to >= 0) { e.preventDefault(); rows[to]?.focus() }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return { open, setOpen, ref }
}

/**
 * Whether a key was pressed inside an open menu, or on the button that opened it: its Escape is the menu's alone, not
 * also the panel's under it (Pinned, a thread, Threads you follow, whose rows have More).
 */
export const inOpenMenu = (e: KeyboardEvent) => !!(e.target instanceof Element && e.target.closest('[role="menu"], [aria-haspopup="menu"][aria-expanded="true"]'))

/**
 * A list placed absolutely under its button (a menu, or a small panel like a person's servers in Instance admin) that
 * would run past the window's bottom: opens above the button instead, or, with too little room either way, keeps to the
 * roomier side and scrolls, so every row stays reachable. A sheet or a fixed menu is left as it is. Put it on the
 * list's ref; takeMenu does it too.
 */
export function fitBelow(el: HTMLElement | null) {
  if (!el || getComputedStyle(el).position !== 'absolute') return
  const M = 8, vh = window.innerHeight, r = el.getBoundingClientRect()
  if (r.bottom <= vh - M) return
  const anchor = (el.offsetParent as HTMLElement | null)?.getBoundingClientRect()
  if (!anchor) return
  const below = vh - M - r.top, above = anchor.top - M - 8
  if (above > below) Object.assign(el.style, { top: 'auto', bottom: '100%', marginTop: '0', marginBottom: '8px', maxHeight: `${above}px` })
  else el.style.maxHeight = `${below}px`
  el.style.overflowY = 'auto'
}

/** For a menu drawn without the hook (a `<ul role="menu">` beside its button): put this on the list's ref so the keyboard goes in as it opens (and it stays inside the window: fitBelow). */
export const takeMenu = (el: HTMLElement | null) => { fitBelow(el); el?.querySelector<HTMLElement>(ITEMS)?.focus({ preventScroll: true }) }

/**
 * For a menu whose closing is something else's (a phone's sheet, an overlay): Up, Down, Home and End move through its
 * items. From the menu itself, where the keyboard is as a sheet opens, Down and Home go to the first and Up and End to the last.
 */
export function menuArrows(e: ReactKeyboardEvent<HTMLElement>) {
  const menu = e.currentTarget
  const rows = [...menu.querySelectorAll<HTMLElement>(ITEMS)]
  const to = document.activeElement === menu
    ? (e.key === 'ArrowDown' || e.key === 'Home' ? 0 : e.key === 'ArrowUp' || e.key === 'End' ? rows.length - 1 : -1)
    : step(e.key, rows)
  if (to >= 0) { e.preventDefault(); rows[to]?.focus() }
}

/**
 * And this on its onKeyDown: Up, Down, Home and End move through the items; Escape and Tab close it and put the keyboard
 * back on its button. `back`: what it was opened from, for a menu that has no button beside it (a channel's own menu).
 */
export function menuKeys(e: ReactKeyboardEvent<HTMLElement>, close: () => void, back?: HTMLElement | null) {
  const menu = e.currentTarget
  if (e.key === 'Escape' || e.key === 'Tab') {
    e.preventDefault()
    e.stopPropagation()
    const button = back === undefined ? openerOf(menu.parentElement) : back
    close()
    button?.focus({ preventScroll: true })
    return
  }
  const rows = [...menu.querySelectorAll<HTMLElement>(ITEMS)]
  const to = step(e.key, rows)
  if (to >= 0) { e.preventDefault(); rows[to]?.focus() }
}
