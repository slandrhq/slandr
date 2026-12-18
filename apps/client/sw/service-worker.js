/* Slandr's service worker (0.7.1): the installed app.
 *
 * - The app's own files are cached when a release is first opened, so it
 *   opens at once and works out what to show while offline. API responses,
 *   uploads and the socket are never cached.
 * - A new release waits until the page says so ("Slandr was updated:
 *   Reload"), instead of changing under someone mid-conversation.
 * - Push notifications: who and where, never the message.
 *
 * Built by vite.config.ts, which fills in VERSION and PRECACHE (the build's
 * files). In development both are empty and nothing is cached.
 */
/// <reference lib="webworker" />
/** @type {ServiceWorkerGlobalScope} */
const sw = /** @type {any} */ (self)

const VERSION = '__SLANDR_VERSION__'
/** @type {string[]} */
const PRECACHE = /** @type {any} */ ('__SLANDR_PRECACHE__')
const DEV = VERSION === 'dev'
const CACHE = `slandr-app-${VERSION}`
// Never from the cache: the server's own paths, and the licence's text (1.0.0, fix round 1: /source's "Open it as plain
// text" opens it in a tab, a navigation the app's page would otherwise answer)
const NETWORK_ONLY = ['/api/', '/auth/', '/socket.io/', '/media/', '/livekit/', '/desktop/', '/LICENSE.txt']

sw.addEventListener('install', (event) => {
  if (DEV) { sw.skipWaiting(); return }
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)))
})

sw.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith('slandr-app-') && name !== CACHE) await caches.delete(name)
    // The first install takes over open pages at once, so push works
    // without a reload. Later ones only start when the page asks (below).
    await sw.clients.claim()
  })())
})

sw.addEventListener('message', (event) => {
  if (event.data?.type === 'skip-waiting') sw.skipWaiting()
})

// What a page shows when there's no network and nothing cached for it, under a policy of its own (0.10.0 K6): nothing
// but its own style and its one script, which vite.config.ts hashes into OFFLINE_SCRIPT_HASH from this text as it
// fills in VERSION, so the two can't drift apart. It had no policy at all before.
const OFFLINE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>You're offline</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font:15px/1.5 system-ui,sans-serif;background:#f6f3ec;color:#5c574f;text-align:center;padding:16px}@media (prefers-color-scheme:dark){body{background:#1f1f1f;color:#b5b0a8}}</style></head>
<body><div><p style="font-size:20px;font-weight:600;margin:0 0 4px">You're offline</p><p style="margin:0">Slandr will open when you're back online.</p></div>
<script>addEventListener('online',()=>location.reload())</script></body></html>`
const OFFLINE_SCRIPT_HASH = '__SLANDR_OFFLINE_SCRIPT_HASH__'
const OFFLINE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; script-src '${OFFLINE_SCRIPT_HASH}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
}

// The cached page with the security headers the server sends now (0.9.4: the policy; 0.10.0 K6: all six). The
// policy names a LiveKit elsewhere (deploy/voice.sh elsewhere), which changes without a release: the one saved with the
// page would refuse the new address, and nobody could join voice until the next release; and a header tightened on
// the server reaches an installed app the next time it opens, not with its next release. Offline, or when the server
// takes longer than this, the saved ones are used.
const POLICY_WAIT = 1500
const CURRENT_HEADERS = ['Content-Security-Policy', 'Permissions-Policy', 'Referrer-Policy', 'Cross-Origin-Opener-Policy', 'X-Frame-Options', 'X-Content-Type-Options']
/** @param {Response} cached */
async function withCurrentHeaders(cached) {
  const stop = new AbortController()
  const timer = setTimeout(() => stop.abort(), POLICY_WAIT)
  try {
    const fresh = await fetch('/index.html', { method: 'HEAD', cache: 'no-store', signal: stop.signal })
    // (only from a page that has its policy: a stand-in's answer, a captive portal's, keeps the saved ones)
    if (!fresh.ok || !fresh.headers.get('Content-Security-Policy')) return cached
    const headers = new Headers(cached.headers)
    let changed = false
    for (const name of CURRENT_HEADERS) {
      const value = fresh.headers.get(name)
      if (value === headers.get(name)) continue
      if (value === null) headers.delete(name)
      else headers.set(name, value)
      changed = true
    }
    if (!changed) return cached
    return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers })
  } catch {
    return cached
  } finally {
    clearTimeout(timer)
  }
}

sw.addEventListener('fetch', (event) => {
  const request = event.request
  if (DEV || request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== sw.location.origin || NETWORK_ONLY.some((p) => url.pathname.startsWith(p))) return

  // Opening any page of the app: the cached app, which then finds its way.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cached = await caches.match('/index.html', { cacheName: CACHE, ignoreVary: true })
      if (cached) return withCurrentHeaders(cached)
      try {
        return await fetch(request)
      } catch {
        return new Response(OFFLINE, { headers: OFFLINE_HEADERS })
      }
    })())
    return
  }

  // The app's files: from this release's cache, else the network. ignoreVary:
  // a proxy may add "Vary: Origin", and module scripts and fonts are asked
  // for with an Origin the cached copies weren't.
  event.respondWith((async () => {
    const cached = await caches.match(request, { cacheName: CACHE, ignoreVary: true })
    return cached ?? fetch(request)
  })())
})

// ------------------------------------------------------------------
// Push notifications
// ------------------------------------------------------------------

sw.addEventListener('push', (event) => {
  /** @type {{ title: string, body: string, tag: string, url: string, icon: string | null, kind?: 'ring' | 'ring-end', silent?: boolean, brief?: boolean, channelId?: string, video?: boolean, answerToken?: string, userId?: string, words?: { answer?: string, decline?: string } }} */
  let data
  try {
    data = event.data.json()
  } catch {
    data = null
  }
  if (!data || typeof data !== 'object' || typeof data.title !== 'string') data = { title: 'Slandr', body: 'Something new', tag: 'slandr', url: '/', icon: null }
  // Every push shows a notification, whatever it is and whether or not Slandr is on screen: one that shows nothing
  // makes Safari take push away from the app (messages too), and Chrome and Firefox spend the site's allowance on it
  // Anything going wrong on the way (the windows can't be asked, an option a browser refuses) still shows something
  event.waitUntil(showFor(data).catch(() => sw.registration.showNotification(data.title, { body: data.body, tag: data.tag, icon: '/icon-192.png', data: { url: data.url } })))
})

/** How long a ring-end's note stays before it goes by itself. */
const BRIEF_MS = 4000

/** The notification a push shows. @param {any} data */
async function showFor(data) {
  // A call ringing you (0.9.18): with Decline and Answer where the system shows buttons (Android, computers), a tap
  // where it doesn't (an iPhone); its sound unless the conversation is muted. With Slandr open on screen it's quiet
  // there, since the app's own card is ringing; it still shows, as every push must.
  if (data.kind === 'ring') {
    const quiet = !!data.silent || (await onScreen())
    await sw.registration.showNotification(data.title, {
      body: data.body, tag: data.tag, renotify: !quiet, requireInteraction: true, silent: quiet,
      icon: data.icon ?? '/icon-192.png', badge: '/badge-96.png',
      ...(!quiet && { vibrate: [400, 200, 400, 200, 400] }),
      // Its buttons in the language of whoever it rings (0.9.20: the server sends them; an older server's, English)
      actions: [{ action: 'decline', title: data.words?.decline || 'Decline' }, { action: data.video ? 'answer-video' : 'answer', title: data.words?.answer || 'Answer' }],
      data: { url: data.url, ring: true, channelId: data.channelId, video: !!data.video, answerToken: data.answerToken, userId: data.userId },
    })
    return
  }
  // It stopped: the ring's notification is replaced (its tag) by a short one, "Answered on your phone", "Call
  // declined", "Call ended" or a muted conversation's "Missed call", which goes by itself; a missed call stays
  if (data.kind === 'ring-end') {
    const quiet = !!data.silent || (await onScreen())
    await sw.registration.showNotification(data.title, {
      body: data.body, tag: data.tag, renotify: !quiet, silent: quiet,
      icon: data.icon ?? '/icon-192.png', badge: '/badge-96.png', data: { url: data.url },
    })
    if (data.brief) {
      await new Promise((done) => setTimeout(done, BRIEF_MS))
      for (const n of await sw.registration.getNotifications({ tag: data.tag })) if (n.title === data.title) n.close()
    }
    return
  }
  // A dot on the app's icon until the app opens and counts properly.
  if ('setAppBadge' in navigator) await navigator.setAppBadge().catch(() => {})
  await sw.registration.showNotification(data.title, {
    body: data.body,
    tag: data.tag,
    renotify: true,
    icon: data.icon ?? '/icon-192.png',
    badge: '/badge-96.png',
    data: { url: data.url },
  })
}

/** Whether a window of Slandr is open on screen now (it rings there itself). */
async function onScreen() {
  const windows = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true })
  return windows.some((w) => w.visibilityState === 'visible' && new URL(w.url).origin === sw.location.origin)
}

sw.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const data = event.notification.data ?? {}
  // A ring's Decline: said to the server, signed in as the app is, for the account it rang, and nothing opens
  if (data.ring && event.action === 'decline') {
    event.waitUntil(fetch(`/api/dms/${data.channelId}/call/decline`, {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: data.userId }),
    }).catch(() => {}))
    return
  }
  // Answer: the app opens straight into the call with the ring's one-time token; a tap on the ring opens the call's
  // page without joining (a link alone never joins a call)
  const answering = data.ring && (event.action === 'answer' || event.action === 'answer-video') && data.answerToken
  const url = data.ring
    ? `/dms/${data.channelId}/call${answering ? `?answer=${encodeURIComponent(data.answerToken)}${event.action === 'answer-video' ? '&video=1' : ''}` : ''}`
    : data.url ?? '/'
  event.waitUntil((async () => {
    const windows = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const open = windows.find((w) => new URL(w.url).origin === sw.location.origin)
    if (open) {
      // The page moves there itself, keeping a call and what's loaded.
      await open.focus()
      open.postMessage({ type: 'open', url })
      return
    }
    await sw.clients.openWindow(url)
  })())
})

// The browser replaced the subscription (expired keys, a push service's
// own reasons): tell the server, signed in as before.
sw.addEventListener('pushsubscriptionchange', (event) => {
  const change = /** @type {any} */ (event)
  event.waitUntil((async () => {
    const old = change.oldSubscription
    const options = old?.options ?? (await fetch('/api/push/key').then((r) => r.json()).then((k) => ({ userVisibleOnly: true, applicationServerKey: k.publicKey })))
    const next = change.newSubscription ?? (await sw.registration.pushManager.subscribe(options))
    await fetch('/api/push/subscriptions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(next.toJSON()) })
    if (old) await fetch('/api/push/subscriptions', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: old.endpoint }) })
  })().catch(() => {}))
})
