import { useEffect } from 'react'
import { create } from 'zustand'
import type { Navigator } from 'react-router-dom'
import { desktop } from './desktop'

// Leaving a page with unsaved changes asks first (0.9.13). A save bar that is
// showing says so here (SaveBar); every way of going somewhere else in the app
// passes through guardNavigator (links, navigate(), <Navigate>), the browser's
// Back and Forward through the popstate listener below, and closing or
// reloading the tab through beforeunload (the browser's own words). With no
// bar showing nothing is held, and beforeunload isn't listened for (a page that
// listens for it is kept out of the browser's back/forward cache).

interface Pending {
  // Goes where the person was going
  go: () => void
  // What had the focus when the question came up: it gets it back on "Keep editing"
  from: Element | null
}

export const useLeaveGuard = create<{
  /** Save bars showing now. */
  unsaved: number
  /** Of those, the ones saving now: the question waits for the save to end. */
  saving: number
  /** Where someone was going when they were stopped. */
  pending: Pending | null
}>(() => ({ unsaved: 0, saving: 0, pending: null }))

const state = () => useLeaveGuard.getState()

// Inside withoutAsking
let free = false
// Back or Forward steps that "Leave without saving" sent: they pass
let passing = 0
let passTimer: ReturnType<typeof setTimeout> | undefined
// The save that was running when the person was stopped went through
let landed = false
// This entry's place in the tab's history, as the router numbers it (history.state.idx)
let here: number | null = null

const idxOf = (s: unknown) => {
  const idx = (s as { idx?: unknown } | null)?.idx
  return typeof idx === 'number' ? idx : null
}

// The browser asks in its own words. (Chromium before 119 needs returnValue as well.)
const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true }

// What asks before the tab closes or the desktop app quits or restarts for an update: save bars and pages that save
// with their own button, and (0.9.18, 5d) a page with something that is shown only once (Backups' key). One count for
// all: the browser's question is listened for and the app told while any holds, so one letting go never takes the
// question from another (each had its own add and remove of the same listener, and the first to go removed it for both).
let holds = 0
function holdQuit(on: boolean) {
  holds = Math.max(0, holds + (on ? 1 : -1))
  if (on ? holds !== 1 : holds !== 0) return
  if (on) window.addEventListener('beforeunload', warn)
  else window.removeEventListener('beforeunload', warn)
  desktop?.window.holding?.(on)
}

/**
 * Back and Forward can't be refused, only undone: the step is taken back before the
 * router hears of it (so the page, its fields and its scroll stay as they were) and
 * the question is asked. Nothing is added to the history and nothing is lost from
 * it: "Leave without saving" takes the same step again.
 */
function onPop(e: PopStateEvent) {
  if (state().unsaved === 0) return
  const idx = idxOf(e.state)
  if (passing > 0) { passing--; here = idx ?? here; return }
  // Not an entry the router made (a #link on the page): nothing to hold
  if (idx === null || here === null) return
  // Back on the page: the step taken back arriving
  if (idx === here) { e.stopImmediatePropagation(); return }
  if (free) { here = idx; return }
  e.stopImmediatePropagation()
  const delta = idx - here
  window.history.go(-delta)
  askToLeave(() => step(delta))
}
// Listened for from the start, before the router is drawn: at the window, Chromium runs listeners in the order they
// were added (capturing or not), and this one has to hear a step before the router does. It does nothing at rest.
window.addEventListener('popstate', onPop, true)

function step(delta: number, go: (delta: number) => void = (d) => window.history.go(d)) {
  if (state().unsaved > 0) {
    passing++
    // A step with nowhere to go (Back on the first entry) never arrives
    clearTimeout(passTimer)
    passTimer = setTimeout(() => { passing = 0 }, 1500)
  }
  go(delta)
}

/** A save bar is showing. Returns what to call when it goes. */
export function markUnsaved(): () => void {
  if (state().unsaved === 0) {
    here = idxOf(window.history.state)
    passing = 0
    // Closing the tab asks, and the desktop app's Quit and an update's restart too (0.9.18): it can't hear beforeunload's question
    holdQuit(true)
  }
  useLeaveGuard.setState((s) => ({ unsaved: s.unsaved + 1 }))
  let done = false
  return () => {
    if (done) return
    done = true
    const unsaved = state().unsaved - 1
    useLeaveGuard.setState({ unsaved })
    if (unsaved > 0) return
    holdQuit(false)
    if (!state().pending) return
    // Nothing is unsaved any more with someone waiting to leave. The save they were waiting for: they go.
    if (landed) return leaveNow()
    // Otherwise the page went by itself (the server was deleted): the question goes with it. A save
    // that lands in this same step says so (saveLanded) before this runs.
    queueMicrotask(() => { if (state().unsaved === 0 && state().pending) keepEditing(false) })
  }
}

/** A showing save bar is saving. Returns what to call when the save ends. */
export function markSaving(): () => void {
  useLeaveGuard.setState((s) => ({ saving: s.saving + 1 }))
  let done = false
  return () => {
    if (done) return
    done = true
    useLeaveGuard.setState((s) => ({ saving: s.saving - 1 }))
  }
}

/** A save bar's save went through. Someone stopped while it ran goes where they were going. */
export function saveLanded() {
  if (!state().pending) return
  if (state().unsaved === 0) leaveNow()
  else landed = true
}

/** `go` now when nothing is unsaved; otherwise after "Leave without saving" (or after the save that is running). */
export function askToLeave(go: () => void) {
  if (free || state().unsaved === 0) return go()
  const { pending } = state()
  if (!pending) landed = false
  // Stopped a second time before answering (Back again): the newest place, and the focus of the first
  useLeaveGuard.setState({ pending: { go, from: pending ? pending.from : document.activeElement } })
}

/** For a page that goes by itself (it was deleted, the session ended): `fn` navigates without the question. */
export function withoutAsking<T>(fn: () => T): T {
  const was = free
  free = true
  try { return fn() } finally { free = was }
}

/** "Leave without saving": where the person was going, once. */
export function leaveNow() {
  const { pending } = state()
  if (!pending) return
  landed = false
  useLeaveGuard.setState({ pending: null })
  withoutAsking(pending.go)
}

/**
 * For something that stays up until the page it navigated to is drawn (0103-first-hour-2: Create a server, Join with an
 * invite): `stayed` runs once it's clear the step wasn't taken, so it never waits for a page that isn't coming. That is
 * when the person, asked about unsaved changes, chose "Keep editing", or when `arrived()` is still false `wait` ms on
 * with no question up. Returns a function that stops watching (for an unmount).
 */
export function unlessArrived(arrived: () => boolean, stayed: () => void, wait = 1000): () => void {
  let off: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const settle = () => {
    timer = undefined
    if (arrived()) return
    // Asked: wait for the answer ("Leave without saving" takes the step, just after the question goes)
    if (state().pending) {
      off = useLeaveGuard.subscribe((s) => { if (!s.pending) { off?.(); off = undefined; timer = setTimeout(settle, 0) } })
      return
    }
    stayed()
  }
  timer = setTimeout(settle, wait)
  return () => { if (timer !== undefined) clearTimeout(timer); off?.() }
}

/** "Keep editing": everything as it was, the focus back where it was. */
export function keepEditing(refocus = true) {
  const { pending } = state()
  if (!pending) return
  landed = false
  useLeaveGuard.setState({ pending: null })
  if (refocus && pending.from instanceof HTMLElement && pending.from.isConnected) pending.from.focus({ preventScroll: true })
}

/** The router's navigator, asking first. A step to the same address (a #link, a repeat) is not leaving. */
export function guardNavigator(n: Navigator): Navigator {
  const elsewhere = (to: Parameters<Navigator['push']>[0]) => {
    const url = new URL(n.createHref(to), window.location.href)
    return url.pathname !== window.location.pathname || url.search !== window.location.search
  }
  const then = () => { here = idxOf(window.history.state) ?? here }
  return {
    createHref: (to) => n.createHref(to),
    encodeLocation: n.encodeLocation ? (to) => n.encodeLocation!(to) : undefined,
    push: (to, s, opts) => { if (elsewhere(to)) askToLeave(() => { n.push(to, s, opts); then() }); else { n.push(to, s, opts); then() } },
    replace: (to, s, opts) => { if (elsewhere(to)) askToLeave(() => n.replace(to, s, opts)); else n.replace(to, s, opts) },
    go: (delta) => askToLeave(() => step(delta, (d) => n.go(d))),
  }
}

/**
 * For a page or a form that saves with its own button rather than the save bar (0.9.18, 5d: the word filter editor,
 * Instance admin → Email, an emoji or a sound being added, a webhook, a forum's tags): while `dirty`, leaving asks
 * as the bar does, and so do closing the tab and the desktop app's Quit.
 */
export function useUnsaved(dirty: boolean) {
  useEffect(() => (dirty ? markUnsaved() : undefined), [dirty])
}

/**
 * Something on the page that can't be had again once it goes (Backups' one-time key, 0.9.18, 5d): closing the tab
 * asks in the browser's words, and the desktop app's Quit and an update's restart ask first, while `on`. Moving
 * about the app isn't held (what shows it holds the page itself).
 */
export function useHoldQuit(on: boolean) {
  useEffect(() => (on ? holdQuitNow() : undefined), [on])
}

/** The same, outside a component: held until what it returns is called (once). */
export function holdQuitNow(): () => void {
  holdQuit(true)
  let done = false
  return () => { if (!done) { done = true; holdQuit(false) } }
}
