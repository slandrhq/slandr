/* eslint-disable @typescript-eslint/no-require-imports -- a sandboxed preload is CommonJS */
// What the page can see of the shell: window.slandrDesktop. Sandboxed:
// CommonJS, no Node modules. The instance this view shows arrives in the
// process arguments (additionalArguments in views.js).
const { contextBridge, ipcRenderer } = require('electron')

const arg = (name) => {
  const found = process.argv.find((a) => a.startsWith(`--${name}=`))
  return found ? found.slice(name.length + 3) : ''
}

// The copy's pages, or the app's own, and nothing else (0.10.0 DA): an instance's own answer that got into the window
// some way (its API, media, sign-in) finds no bridge. paths.js holds the rule; the window doesn't go there either (views.js).
// paths:begin (preload.cjs carries this block as it is: test/paths.test.mjs compares the two)
/**
 * The path as an instance's server might read it: percent-decoded (a few times over at most), backslashes as slashes,
 * repeated slashes as one, dot segments resolved, in lower case (a server's routes may ignore case).
 * @param {string} pathname
 */
function canonicalPath(pathname) {
  let p = String(pathname)
  for (let i = 0; i < 4; i++) {
    let d
    try { d = decodeURIComponent(p) } catch { break }
    if (d === p) break
    p = d
  }
  p = p.replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  try { p = new URL(p.startsWith('/') ? p : `/${p}`, 'http://x').pathname } catch { /* kept as it is */ }
  return p.toLowerCase()
}
const instancePath = (p) => ['/sw.js'].includes(p) || ['/api/', '/auth/', '/media/', '/socket.io/', '/livekit/', '/desktop/'].some((pre) => p.startsWith(pre) || p === pre.slice(0, -1))
/** Is this path the copy's to answer (the page, its files, a route of the app), or the instance's? Any reading of it counts. */
function isClientPath(pathname) {
  const p = String(pathname)
  return !instancePath(p) && !instancePath(p.toLowerCase()) && !instancePath(canonicalPath(p))
}
/**
 * The sign-up check's frame page (0.10.0 k4d), by any reading of it: a page of the copy, but one an outside provider's
 * script runs in, so only ever a sandboxed frame inside the copy's page, never a main frame beside the bridge (read
 * round 1, B1).
 */
function isFramePage(pathname) {
  const p = String(pathname)
  return [p, p.toLowerCase(), canonicalPath(p)].some((q) => q.startsWith('/sign-up-check.html'))
}
// paths:end
const here = (() => { try { return new URL(window.location.href) } catch { return null } })()
const ownPage = !!here && (here.protocol === 'slandr-app:' || ((here.protocol === 'https:' || here.protocol === 'http:') && here.origin === arg('slandr-origin') && isClientPath(here.pathname) && !isFramePage(here.pathname)))

// The share's sound (0.10.2 win10-sound): the port main sends with a share is handed to the page as Electron documents
// for an isolated page, a window message to the page itself (a page that forges one only feeds itself its own sound)
let soundTaken = false
if (ownPage) ipcRenderer.on('share:sound-port', (event, info) => {
  window.postMessage({ slandrShareSound: 1, id: Number.isSafeInteger(info?.id) ? info.id : null }, window.location.origin, event.ports)
})

if (ownPage) contextBridge.exposeInMainWorld('slandrDesktop', {
  platform: process.platform,
  /** The app's version, which is also its copy of the client's. */
  version: arg('slandr-version'),
  /** The oldest instance this copy of the client can talk to. */
  oldestInstance: arg('slandr-oldest'),
  /**
   * The instance this window shows (empty on the app's own pages), and (0.10.0 P1) whose pages these are: 'copy', the
   * app's own copy of the client, or 'instance', the instance's own (its plugins), which may ask the app for less.
   * `standIn` (slice 4): the copy shown while the instance whose own pages were chosen can't be reached.
   */
  instance: { id: arg('slandr-instance'), origin: arg('slandr-origin'), pages: arg('slandr-pages') === 'instance' ? 'instance' : 'copy', standIn: arg('slandr-standin') === '1' },
  /** What this bridge offers (0.10.0 P1: 1); a page reads it to leave out what an older app doesn't have. */
  bridgeVersion: 1,
  instances: {
    list: () => ipcRenderer.invoke('instances:list'),
    probe: (address) => ipcRenderer.invoke('instances:probe', address),
    add: (address) => ipcRenderer.invoke('instances:add', address),
    remove: (id) => ipcRenderer.invoke('instances:remove', id),
    switchTo: (id) => ipcRenderer.invoke('instances:switch', id),
    /** Shows the app's own page for adding an instance (0.10.0 P1: an instance's own pages add one there). */
    openAdd: () => ipcRenderer.invoke('instances:openAdd'),
    /** Whose pages this instance shows (0.10.0 P1): 'instance', its own, or 'copy', the app's own. The app's copy only. */
    setPages: (answer) => ipcRenderer.invoke('instances:pages', answer),
    /** Shows This computer on the app's own pages (0.10.0 P1), for what an instance's own pages can't change. */
    openAppPages: () => ipcRenderer.invoke('instances:openAppPages'),
    /** The list changed (added, removed, another one current). Returns a function that stops listening. */
    onChange: (callback) => {
      const handler = () => callback()
      ipcRenderer.on('instances:changed', handler)
      return () => ipcRenderer.off('instances:changed', handler)
    },
  },
  /** The microphone, camera and screen per instance (0.10.0 DA): 'allowed', 'refused' or 'ask' by instance id, and a reset to asking again. */
  media: {
    list: () => ipcRenderer.invoke('media:list'),
    reset: (id) => ipcRenderer.invoke('media:reset', id),
  },
  /** Preferences on the device: appearance, voice, notifications, for every instance. */
  prefs: {
    initial: ipcRenderer.sendSync('prefs:get'),
    set: (section, value) => ipcRenderer.invoke('prefs:set', section, value),
    read: () => ipcRenderer.invoke('prefs:read'),
    onChange: (callback) => {
      const handler = (_event, section, value) => callback(section, value)
      ipcRenderer.on('prefs:changed', handler)
      return () => ipcRenderer.off('prefs:changed', handler)
    },
  },
  /** The page's colors (its theme and accent): the Windows title strip and the app's own dialogs follow them. */
  setTheme: (theme) => ipcRenderer.send('theme:set', theme),
  /** Global shortcuts: push to talk, mute, deafen in any window. A binding is { ctrl, shift, alt, super, key }. */
  shortcuts: {
    get: () => ipcRenderer.invoke('shortcuts:get'),
    set: (name, binding) => ipcRenderer.invoke('shortcuts:set', name, binding),
    /** A shortcut was pressed ("down") or released ("up"). Returns a function that stops listening. */
    onEvent: (callback) => {
      const handler = (_event, name, state) => callback(name, state)
      ipcRenderer.on('shortcut', handler)
      return () => ipcRenderer.off('shortcut', handler)
    },
  },
  /** The window and the tray. */
  window: {
    /** Brings the window up on this instance (a notification was clicked). */
    show: () => ipcRenderer.send('window:show'),
    /** The window is being closed during a call and the app doesn't know yet whether to stay in the tray. */
    onCloseAsk: (callback) => { const h = () => callback(); ipcRenderer.on('close:ask', h); return () => ipcRenderer.off('close:ask', h) },
    closeAnswer: (answer) => ipcRenderer.send('close:answer', answer),
    /** The page has changes it hasn't saved, or no longer (0.9.18, a save bar): quitting and updating ask first. */
    holding: (on) => ipcRenderer.send('window:holding', !!on),
    /** The tray's menu asked for something in this page's call: "mute", "deafen", "leave". */
    onTrayAction: (callback) => { const h = (_e, name) => callback(name); ipcRenderer.on('tray:action', h); return () => ipcRenderer.off('tray:action', h) },
    /** The shell wants this page somewhere (the tray's settings item). */
    onNavigate: (callback) => { const h = (_e, path) => callback(path); ipcRenderer.on('navigate', h); return () => ipcRenderer.off('navigate', h) },
    /** Help → Report a problem… (0.9.19, part eleven): the page opens its Report a problem dialog. */
    onReportProblem: (callback) => { const h = () => callback(); ipcRenderer.on('report-problem', h); return () => ipcRenderer.off('report-problem', h) },
  },
  /** What this page reports for the tray: what waits for you, and the call you're in. */
  state: {
    unread: (n) => ipcRenderer.send('state:unread', n),
    call: (call) => ipcRenderer.send('state:call', call),
    /** A call ringing you ({ from, video }), or it stopped (null): the window comes forward, flashing, and the tray changes. */
    ring: (ring, ended) => ipcRenderer.send('state:ring', ring, ended),
    /** Signed in or not (0.9.19, part twelve): Help → Report a problem… is offered only while the instance on screen is. */
    signedIn: (on) => ipcRenderer.send('state:signed-in', !!on),
  },
  /** slandr:// links: a link to an instance this computer doesn't know asks the page; the answer is 'add', 'browser' or 'cancel'. */
  links: {
    onUnknown: (callback) => { const h = (_e, link) => callback(link); ipcRenderer.on('link:unknown', h); return () => ipcRenderer.off('link:unknown', h) },
    answer: (answer) => ipcRenderer.send('link:answer', answer),
  },
  /** Keys in the system keychain: the encryption's records for this instance, sealed by the shell. Values are plain JSON.
   * 1.0.0: kept for a later version; the page only reads them, and removes them at sign-out when asked to. */
  keys: {
    /** What seals the records, known as the page starts: a keyring name, or 'none' (then the page keeps its keys itself, as a browser does). */
    backend: ipcRenderer.sendSync('keys:backend-sync'),
    get: (store, key) => ipcRenderer.invoke('keys:get', store, key),
    put: (store, key, value) => ipcRenderer.invoke('keys:put', store, key, value),
    remove: (store, key) => ipcRenderer.invoke('keys:remove', store, key),
    removePrefix: (store, prefix) => ipcRenderer.invoke('keys:removePrefix', store, prefix),
  },
  /** Updates: { status: idle|checking|none|available|downloading|ready|error, version, progress, error, checkedAt, current }. */
  /**
   * The screen share picker's choice (share.js): whether it's this window itself, or (0.10.2) the device chosen in its
   * Devices row. `devices.offer(list)`, only where the app shows its own picker (Windows, X11; not Wayland's portal):
   * the page's cameras and capture cards, sent just before it asks for a share, for that picker to list.
   * (0.10.2 win10-sound) The share's sound from the app's Windows 10 helper: `onSound(callback)`, called once as the
   * page starts, says the page takes that sound (a page that never calls it gets Windows 10's box as before) and gets
   * { id, ended: true, reason } when a share's sound ends by itself; a share with it is picked as { sound: 'app',
   * soundId }, and its port comes as a window message { slandrShareSound: 1, id } carrying the port. `stopSound(id)`
   * stops the page's own share's sound (no channel starts it).
   */
  share: {
    onPicked: (callback) => { const h = (_e, info) => callback(info); ipcRenderer.on('share:picked', h); return () => ipcRenderer.off('share:picked', h) },
    onSound: (callback) => {
      if (!soundTaken) { soundTaken = true; ipcRenderer.send('share:sound-ready') }
      const h = (_e, info) => callback(info)
      ipcRenderer.on('share:sound', h)
      return () => ipcRenderer.off('share:sound', h)
    },
    stopSound: (id) => ipcRenderer.send('share:sound-stop', Number.isSafeInteger(id) ? id : null),
    ...(ipcRenderer.sendSync('share:caps-sync')?.ownPicker === true ? { devices: { offer: (list) => ipcRenderer.send('share:devices', list) } } : {}),
  },
  updates: {
    get: () => ipcRenderer.invoke('updates:get'),
    check: () => ipcRenderer.invoke('updates:check'),
    download: () => ipcRenderer.invoke('updates:download'),
    restart: () => ipcRenderer.invoke('updates:restart'),
    onState: (callback) => { const h = (_e, state) => callback(state); ipcRenderer.on('updates:state', h); return () => ipcRenderer.off('updates:state', h) },
  },
  /** For the tests, in an unpackaged app only: what the tray knows, a link as the computer would hand it over, the picker (with made-up devices: { devices }). */
  ...(arg('slandr-debug') === '1' ? { debug: { tray: () => ipcRenderer.invoke('debug:tray'), link: (url) => ipcRenderer.invoke('debug:link', url), share: (made) => ipcRenderer.invoke('debug:share', made) } } : {}),
  /** Starting with the computer. */
  startup: {
    get: () => ipcRenderer.invoke('startup:get'),
    set: (change) => ipcRenderer.invoke('startup:set', change),
  },
})
