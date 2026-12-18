import i18n from 'i18next'
import { desktop, instancePages } from './desktop'
import { create } from 'zustand'
import { api } from './api'
import { blockedHelpFor, blockedPlaceOf, looksLikeIos } from './blockedMedia'
import { useInstanceStore } from '../stores/instanceStore'

// The installed app (0.7.1): the service worker, a new release waiting,
// installing, and push notifications on this device.

/** The browser's install prompt (Chrome, Edge, Samsung Internet). */
interface InstallPrompt extends Event {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

interface PwaState {
  // A new release is downloaded and waits for "Reload"
  updateReady: boolean
  // The browser offered to install; null once used or where it never does
  installPrompt: InstallPrompt | null
}

export const usePwaStore = create<PwaState>(() => ({ updateReady: false, installPrompt: null }))

/** Running as the installed app, without the browser's controls. */
export const isStandalone = () =>
  matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true

/** Already an app: installed from the browser, or the desktop app. Nothing left to install, so the offers to are hidden. */
export const isInstalledApp = () => desktop !== null || isStandalone()

/** An iPhone or iPad, where only Add to Home Screen installs (and push needs it). */
export const isIos = () => looksLikeIos(navigator.userAgent, navigator.platform, navigator.maxTouchPoints)

/** Where this device is, for a blocked microphone's or camera's steps (lib/blockedMedia). */
export const blockedPlace = () => blockedPlaceOf({
  userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints, standalone: isStandalone(), desktopPlatform: desktop?.platform ?? null,
  brave: 'brave' in navigator,
})

/** What to do about a blocked microphone or camera here; null in a browser, where the notice keeps its own words. The
 * installed app is called by the instance's name, as its manifest names it (routes/instance's manifest.webmanifest). */
export const blockedHelp = (device: 'microphone' | 'camera') => blockedHelpFor(device, blockedPlace(), {
  host: window.location.host, name: useInstanceStore.getState().info?.name ?? 'Slandr', ownPages: instancePages,
})

let registration: ServiceWorkerRegistration | null = null
let reloading = false
// How long after the page has loaded the service worker starts (see startServiceWorker)
const REGISTER_WAIT = 5000

/** Where a clicked notification goes, given by the app's router. */
let openPath: (path: string) => void = (path) => { location.href = path }
export const setNotificationOpener = (open: (path: string) => void) => { openPath = open }
/** A page of the app, opened by the router from outside a component that has it (a link in a message's menu, 0.9.18). */
export const openInApp = (path: string) => openPath(path)

/**
 * Start the service worker. A release already waiting, or one that finishes
 * downloading later, shows "Slandr was updated". Long-open tabs check for
 * one when they come back into view, and every half hour.
 */
export function startServiceWorker() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    usePwaStore.setState({ installPrompt: e as InstallPrompt })
  })
  window.addEventListener('appinstalled', () => usePwaStore.setState({ installPrompt: null }))
  if (!('serviceWorker' in navigator)) return
  // The desktop app (0.9.7) carries its own copy of the client and updates itself; no worker there.
  if (desktop) return

  const hadController = !!navigator.serviceWorker.controller
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // The first install taking over isn't a new release.
    if (!hadController || reloading) return
    reloading = true
    location.reload()
  })
  navigator.serviceWorker.addEventListener('message', (e: MessageEvent<{ type?: string; url?: string }>) => {
    if (e.data?.type === 'open' && e.data.url) openPath(e.data.url)
  })

  // Not while the page is opening (0.9.13): a first visit's worker fetches every file of the release at once, and on a
  // slow connection that took the line from the page itself. Once the page's own files are in, and a moment after.
  const register = () => navigator.serviceWorker.register('/sw.js').then((reg) => {
    registration = reg
    // A new release, downloaded and waiting behind the one this page runs
    // on. Never in development, where each one starts at once.
    const watch = (worker: ServiceWorker | null) => {
      if (!worker || !import.meta.env.PROD || !hadController) return
      const ready = () => { if (worker.state === 'installed' && reg.waiting === worker && reg.active && reg.active !== worker) usePwaStore.setState({ updateReady: true }) }
      ready()
      worker.addEventListener('statechange', ready)
    }
    watch(reg.waiting)
    reg.addEventListener('updatefound', () => watch(reg.installing))
    const check = () => { void reg.update().catch(() => {}) }
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check() })
    setInterval(check, 30 * 60_000)
    if (import.meta.env.PROD) void checkStillServed(reg)
  }).catch(() => {})
  const soon = () => setTimeout(register, REGISTER_WAIT)
  if (document.readyState === 'complete') soon()
  else window.addEventListener('load', soon, { once: true })
}

/**
 * A server gone back to a release without this service worker answers
 * /sw.js with the app's page instead: let go of the cache and load that
 * release from the network (once per tab, in case it keeps happening).
 */
async function checkStillServed(reg: ServiceWorkerRegistration) {
  const res = await fetch('/sw.js', { cache: 'no-store' }).catch(() => null)
  if (!res?.ok || /javascript/.test(res.headers.get('Content-Type') ?? '')) return
  try {
    if (sessionStorage.getItem('slandr:sw-gone')) return
    sessionStorage.setItem('slandr:sw-gone', '1')
  } catch {
    return
  }
  for (const name of await caches.keys()) if (name.startsWith('slandr-app-')) await caches.delete(name)
  await reg.unregister()
  location.reload()
}

/** "Reload": the waiting release takes over, and the page reloads with it. */
export function applyUpdate() {
  const waiting = registration?.waiting
  if (!waiting) { location.reload(); return }
  reloading = false
  waiting.postMessage({ type: 'skip-waiting' })
  // controllerchange reloads
}

/**
 * "Reload" after Slandr was updated from Instance admin (0.9.18): this page is the old release's, whose files are gone
 * from the server, and the installed worker would serve it again on a plain reload. So the new release's worker is
 * fetched first and takes over (the waiting-release path above); where there's no worker (the desktop app, a browser
 * without one, development) or it doesn't come within 10 seconds, a plain reload.
 */
export async function reloadForNewRelease() {
  const reg = registration
  // No worker controls this page (its first visit, a hard reload): nothing would take over, and a plain reload loads
  // the new release from the server
  if (reg && navigator.serviceWorker?.controller) {
    try {
      await reg.update()
      const worker = reg.installing ?? reg.waiting
      if (worker && worker.state !== 'installed') {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 10_000)
          worker.addEventListener('statechange', () => { if (worker.state === 'installed' || worker.state === 'redundant') { clearTimeout(t); resolve() } })
        })
      }
    } catch {
      // Not reached: a plain reload below
    }
    if (reg.waiting) {
      applyUpdate()
      // The worker's controllerchange reloads; if it hasn't in a few seconds, a reload anyway
      setTimeout(() => location.reload(), 4000)
      return
    }
  }
  location.reload()
}

/** The browser's own install prompt; false if there isn't one here. */
export async function promptInstall() {
  const prompt = usePwaStore.getState().installPrompt
  if (!prompt) return false
  await prompt.prompt()
  const { outcome } = await prompt.userChoice
  if (outcome === 'accepted') usePwaStore.setState({ installPrompt: null })
  return true
}

/** The unread count on the app's icon (the Badging API, where there is one). */
export function setAppBadge(count: number) {
  const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> }
  if (!nav.setAppBadge) return
  void (count > 0 ? nav.setAppBadge(count) : nav.clearAppBadge?.())?.catch(() => {})
}

// ------------------------------------------------------------------
// Push notifications on this device
// ------------------------------------------------------------------

/**
 * Where push stands here: unsupported (no Push API), needs-install (an
 * iPhone or iPad in Safari: Add to Home Screen first), denied (blocked in
 * the browser's settings), off or on.
 */
export type PushState = 'unsupported' | 'needs-install' | 'denied' | 'off' | 'on'

const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined'

async function currentSubscription() {
  // Not .ready: that waits forever where the worker never registered.
  const reg = await navigator.serviceWorker.getRegistration()
  return reg ? reg.pushManager.getSubscription() : null
}

export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return isIos() && !isStandalone() ? 'needs-install' : 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  if (Notification.permission !== 'granted') return 'off'
  const sub = await currentSubscription()
  if (!sub) return 'off'
  // The server may have dropped it (signed out elsewhere, new keys).
  const { on } = await api.post<{ on: boolean }>('/api/push/subscriptions/check', { endpoint: sub.endpoint })
  return on ? 'on' : 'off'
}

const keyBytes = (base64url: string) => {
  const raw = atob(base64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (base64url.length % 4)) % 4))
  return Uint8Array.from(raw, (c) => c.charCodeAt(0))
}
const sameKey = (a: ArrayBuffer | null, b: Uint8Array) => !!a && a.byteLength === b.length && new Uint8Array(a).every((x, i) => x === b[i])

// Whether push was turned on in this browser, so signing out only asks the
// push manager when there's something to undo (some browsers block on it).
const PUSH_ON_KEY = 'slandr:push-on'
const rememberPush = (on: boolean) => {
  try {
    if (on) localStorage.setItem(PUSH_ON_KEY, '1')
    else localStorage.removeItem(PUSH_ON_KEY)
  } catch {
    // Private windows can refuse storage.
  }
}
const pushWasOn = () => {
  try {
    return localStorage.getItem(PUSH_ON_KEY) === '1'
  } catch {
    return true
  }
}

/** Push on for this device: asks the browser, subscribes, tells the server. */
export async function enablePush(): Promise<PushState> {
  if (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted') return pushState()
  const { publicKey } = await api.get<{ publicKey: string }>('/api/push/key')
  const key = keyBytes(publicKey)
  const reg = await navigator.serviceWorker.ready
  let sub = await reg.pushManager.getSubscription()
  // One made for other keys can't be used.
  if (sub && !sameKey(sub.options.applicationServerKey, key)) { await sub.unsubscribe(); sub = null }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
  await api.post('/api/push/subscriptions', sub.toJSON())
  rememberPush(true)
  return 'on'
}

/**
 * Push off for this device. Signing out only does it if push was turned on
 * here; the Notifications switch always does (`always`).
 */
export async function disablePush({ always = false } = {}) {
  if (!pushSupported() || (!always && !pushWasOn())) return
  rememberPush(false)
  const sub = await currentSubscription().catch(() => null)
  if (!sub) return
  await api.delete('/api/push/subscriptions', { endpoint: sub.endpoint }).catch(() => {})
  await sub.unsubscribe().catch(() => {})
}

/** A test notification to this device. */
export async function testPush() {
  const sub = await currentSubscription()
  if (!sub) throw new Error(i18n.t('Push notifications are off on this device.'))
  await api.post('/api/push/test', { endpoint: sub.endpoint })
}
