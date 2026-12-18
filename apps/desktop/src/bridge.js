// What the pages may ask the shell (0.9.7), over IPC; the page's side is
// preload.cjs (window.slandrDesktop). Since 0.10.0 (DA) each channel answers only
// the pages its table allows (callers.js), and refuses the rest with a log line.
import { app, dialog, ipcMain, net, session } from 'electron'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import * as instances from './instances.js'
import * as views from './views.js'
import * as prefs from './prefs.js'
import * as shortcuts from './shortcuts/index.js'
import * as startup from './startup.js'
import * as tray from './tray.js'
import * as zoom from './zoom.js'
import * as links from './links.js'
import * as share from './share.js'
import { sanitizeDevices, tokensFor } from './shareDevices.js'
import * as keystore from './keystore.js'
import * as updater from './updater.js'
import { forgetPolicy } from './client.js'
import { hasOwnPages } from './marker.js'
import { ringWindow } from './ring.js'
import { mediaState } from './permissions.js'
import { SIGN_OUT_TIMEOUT_MS, ownCookies, signOutRequest, withoutInstanceTheme } from './removal.js'
import { PREF_SECTIONS, callerOf, maySetPref, ownThemesOnly, pagesOf, question, reach, refusals, shortcutTarget, usedJustNow, whereFrom } from './callers.js'

// (0.10.0 P1 slice 3) `plugins`: its client has pages of its own (marker.js); `pages`: the person's answer about them
// ('instance', its own; 'copy', the app's own; null, not asked yet)
const pub = (i) => ({ id: i.id, origin: i.origin, host: new URL(i.origin).host, name: i.name, version: i.version, plugins: hasOwnPages(i.client), pages: i.pages === 'instance' || i.pages === 'copy' ? i.pages : null })
const hostOf = (origin) => { try { return new URL(origin).host } catch { return '' } }

// The questions the shell puts to one page: only that page answers them, once (0.10.0 DA)
const linkQuestion = question('cancel')
/** Asks a page about a link to an instance this computer doesn't know; resolves with 'add' | 'browser' | 'cancel'. */
export const askAboutLink = (webContents, link) => new Promise((resolve) => { linkQuestion.ask(webContents.id, resolve); webContents.send('link:unknown', link) })
const closeQuestion = question(null)
/** Waits for the page's answer to the closing question. */
export const askToClose = (webContents) => new Promise((resolve) => { closeQuestion.ask(webContents.id, resolve); webContents.send('close:ask') })

/**
 * Who sent a message (callers.js): the main frame of an instance's view, on a client path of the origin the view is
 * bound to, or the welcome page. Anything else, or a frame that's gone, is nobody.
 */
/** The caller a view's main frame is, as it stands (for what the shell sends it unasked). */
function callerOfContents(contents) {
  try {
    if (!contents || contents.isDestroyed()) return null
    const id = views.instanceIdOf(contents)
    const inst = id ? instances.get(id) : null
    return callerOf({ frameUrl: contents.mainFrame?.url ?? contents.getURL(), isMainFrame: true, view: inst ? { instanceId: id, origin: inst.origin, kind: views.kindOf(contents) } : null, welcome: views.isWelcome(contents) })
  } catch { return null }
}

function callerFor(event) {
  try {
    const frame = event.senderFrame
    const contents = event.sender
    if (!frame || frame.detached || !contents || contents.isDestroyed()) return null
    const main = contents.mainFrame
    const isMainFrame = !frame.parent && frame.processId === main.processId && frame.routingId === main.routingId
    const id = views.instanceIdOf(contents)
    const inst = id ? instances.get(id) : null
    return callerOf({ frameUrl: frame.url, isMainFrame, view: inst ? { instanceId: id, origin: inst.origin, kind: views.kindOf(contents) } : null, welcome: views.isWelcome(contents) })
  } catch { return null }
}
const logRefusal = refusals()
// The two the preload asks for and waits on: refused, they still get an answer
const SYNC = new Set(['prefs:get', 'keys:backend-sync', 'share:caps-sync'])
/** A refused message: nothing done, null back (and for a sync message too), one log line a minute per channel. */
function refuse(channel, event, why = '') {
  let url = null
  try { url = event.senderFrame?.url ?? null } catch { /* gone */ }
  if (logRefusal(channel)) console.log(`bridge: refused ${channel} from ${whereFrom(url)}${why ? ` (${why})` : ''}`)
  if (SYNC.has(channel)) event.returnValue = null
  return null
}
/**
 * An instance's own pages act on the window only while they're the one on screen (0.10.0 P1): a page behind another
 * instance can't switch the window, open the app's add page over it or put the removal question up. (Its window.show,
 * for a notification's click, still brings its own instance up first, as DA left it.)
 */
const onScreen = (caller) => caller.kind !== 'network' || views.shownInstance() === caller.instanceId
/** A handler that runs only for a caller its channel allows: `fn(event, caller, reach, ...args)`. */
const allowed = (channel, fn) => (event, ...args) => {
  const caller = callerFor(event)
  const r = reach(channel, caller)
  if (!r) return refuse(channel, event)
  return fn(event, caller, r, ...args)
}
const handle = (channel, fn) => ipcMain.handle(channel, allowed(channel, fn))
const on = (channel, fn) => ipcMain.on(channel, allowed(channel, fn))

/** Removing another instance than the page's own: the app asks first, in its own words (This computer lists them all). */
async function mayRemoveOther(inst, caller) {
  const host = hostOf(inst.origin), from = hostOf(caller.origin)
  const win = views.window()
  const box = {
    type: 'question', buttons: ['Remove', 'Keep it'], defaultId: 1, cancelId: 1, noLink: true,
    title: 'Slandr', message: `Remove ${host} from this computer?`,
    detail: `The page of ${from} asks to remove it. You’re signed out of ${host} here, and the keys this app kept for it are deleted.`,
  }
  const { response } = await (win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box))
  return response === 0
}

/**
 * An instance's own pages removing their instance (0.10.0 P1): the app asks first, in the words of the copy's own dialog
 * (InstanceMenu.tsx), since what the page showed was the instance's to draw.
 */
async function mayRemoveOwn(inst) {
  const host = hostOf(inst.origin)
  const win = views.window()
  const box = {
    type: 'question', buttons: [`Remove ${host}`, 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
    title: 'Slandr', message: `Remove ${host} from this computer?`,
    detail: `This app forgets ${host}: you’re signed out, here and on ${host} if it answers, and the keys it kept for you on this computer are deleted. Your account, servers and messages stay, and your phone and your other devices keep working.`,
  }
  const { response } = await (win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box))
  return response === 0
}

/**
 * What this computer kept of an instance, gone (0.10.0 DA, S106 d): the session ended on the instance too when it
 * answers (DA-D5: its cookies are read first and go with the request, and nothing waits for the answer), then the
 * origin's storage (cookies, local storage, IndexedDB, service workers, caches), the HTTP and code caches (one for every
 * instance: the others' pictures are fetched again once), the policy kept for it, its theme, and its keys. The device's
 * mark stays (keystore.forget), so adding the instance again sends the same one.
 */
// Removals not finished yet (fix round 2): written before an instance leaves instances.json, gone once its storage,
// cookies and keys are, so one cut short (a crash, the power) is finished at the next start (finishRemovals)
const removalsFile = () => path.join(app.getPath('userData'), 'removing.json')
function removalsPending() {
  try { const list = JSON.parse(readFileSync(removalsFile(), 'utf8')); return Array.isArray(list) ? list.filter((o) => typeof o === 'string') : [] } catch { return [] }
}
function setRemovals(list) {
  try { if (list.length) writeFileSync(removalsFile(), JSON.stringify(list), { mode: 0o600 }); else rmSync(removalsFile(), { force: true }) } catch (err) { console.error('bridge: the list of removals under way:', err?.message ?? err) }
}
/** At start, before any view: removals a crash cut short are finished (an origin that's in the list again is kept). */
export async function finishRemovals() {
  const left = removalsPending()
  for (const origin of left) {
    if (instances.byOrigin(origin)) continue
    console.log(`bridge: finishing the removal of ${hostOf(origin)} (cut short last time)`)
    keystore.beginForget(origin)
    await forgetInstance(origin)
  }
  if (left.length) setRemovals([])
}

async function forgetInstance(origin) {
  const ses = session.defaultSession
  const host = hostOf(origin)
  // Only this instance's cookies (removal.js): a same-host twin's stay, and its token never goes with this sign-out
  let own = [], toSignOut = []
  try {
    const others = instances.list().map((i) => i.origin)
    const sent = await ses.cookies.get({ url: `${origin}/api/auth/sign-out` })
    const seen = new Set()
    own = ownCookies(origin, [...sent, ...(await ses.cookies.get({ domain: new URL(origin).hostname }))], others).filter((c) => { const k = `${c.domain} ${c.path} ${c.name}`; return !seen.has(k) && seen.add(k) })
    toSignOut = ownCookies(origin, sent, others)
  } catch { /* none, then */ }
  try {
    const request = signOutRequest(origin, toSignOut)
    if (request) {
      net.fetch(request.url, { ...request.init, signal: AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS) })
        .then(async (res) => { await res.arrayBuffer().catch(() => {}); console.log(`bridge: ${host} removed; its sign-out answered ${res.status}`) })
        .catch((err) => console.log(`bridge: ${host} removed; its sign-out wasn’t answered (${err?.name ?? 'error'})`))
    }
  } catch (err) { console.log(`bridge: ${host}: no sign-out sent (${err?.message ?? err})`) }
  // The origin's storage but its cookies, which are by host (a twin's too), then this instance's cookies one by one
  await ses.clearStorageData({ origin, storages: ['filesystem', 'indexdb', 'localstorage', 'shadercache', 'websql', 'serviceworkers', 'cachestorage'] }).catch(() => {})
  for (const c of own) await ses.cookies.remove(`${new URL(origin).protocol}//${String(c.domain ?? new URL(origin).hostname).replace(/^\./, '')}${c.path ?? '/'}`, c.name).catch(() => {})
  await ses.clearCache().catch(() => {})
  await ses.clearCodeCaches({}).catch(() => {})
  forgetPolicy(origin)
  const look = withoutInstanceTheme(prefs.get().appearance, origin)
  if (look) prefs.set('appearance', look)
  keystore.forget(origin)
  setRemovals(removalsPending().filter((o) => o !== origin))
}

export function installBridge() {
  // Every page of the app's and every instance's page hears of them all (0.10.0 P1, decision 3: an instance's own pages
  // too, for their menu): names, addresses and versions, never what the app keeps about them (callers.js)
  // (fix round 2) …though an instance's own pages hear of the others only what the strip says, their name and address;
  // of their own instance what the copy hears
  const named = (i) => ({ id: i.id, origin: i.origin, host: new URL(i.origin).host, name: i.name })
  handle('instances:list', (_e, caller) => ({ instances: instances.list().map((i) => (caller.kind === 'network' && i.id !== caller.instanceId ? named(i) : pub(i))), current: instances.current()?.id ?? null }))
  handle('instances:probe', (_e, _c, _r, address) => instances.probe(address))
  handle('instances:add', async (_e, _c, _r, address) => {
    const found = await instances.probe(address)
    if (!found.ok) return found
    if (found.tooOld) return { ...found, ok: false, reason: 'too-old' }
    // Not while its removal is still under way (fix round 1): its storage and keys are being deleted
    if (keystore.forgettingNow(found.origin)) return { ...found, ok: false, reason: 'removing' }
    const inst = instances.add(found)
    // What its client build says of itself (0.10.0 P1), in the background: kept for its view's next start
    void instances.refreshClient(inst, { force: true })
    views.show(inst.id)
    links.instanceAdded(inst)
    return { ok: true, instance: pub(inst) }
  })
  // The app's own page for adding an instance (0.10.0 P1): an instance's own pages can't look up or add an address
  // themselves, so their menu's Add opens this; nothing they send goes into it
  handle('instances:openAdd', (event, caller) => {
    if (!onScreen(caller)) return refuse('instances:openAdd', event, 'not on screen')
    views.showWelcome(undefined, { adding: true })
    return true
  })
  // The person's answer about an instance's own pages (0.10.0 P1 slice 3), from the app's copy (its strip, This computer):
  // kept in instances.json, and the view made again when what it should show changed (the kind is fixed per view)
  handle('instances:pages', (event, caller, _r, answer) => {
    if (answer !== 'instance' && answer !== 'copy') return refuse('instances:pages', event, 'not an answer')
    const inst = instances.get(caller.instanceId)
    if (!inst) return false
    if (answer === 'instance' && !hasOwnPages(inst.client)) return refuse('instances:pages', event, 'no pages of its own')
    instances.remember(inst, { pages: answer })
    console.log(`client: ${hostOf(inst.origin)}: ${answer === 'instance' ? 'its own pages' : 'the app’s own pages'}, as the person chose`)
    const now = views.kindOf(event.sender)
    if (now !== pagesOf(inst)) {
      const at = views.pathOf(event.sender)
      // (after this answer has gone back to the page that asked, which goes with its view)
      setImmediate(() => views.remake(inst.id, { at }))
    }
    return true
  })
  // This computer on the app's copy, opened from an instance's own pages (0.10.0 P1 slice 3): those pages can't change
  // the computer or their own answer, so their rows say "Open the app's own pages"; the view is made again as the copy
  // for now (the next one is its own pages again, unless the answer changes there)
  handle('instances:openAppPages', (event, caller) => {
    if (!onScreen(caller)) return refuse('instances:openAppPages', event, 'not on screen')
    setImmediate(() => views.remake(caller.instanceId, { at: '/settings/computer', copy: true }))
    return true
  })
  handle('instances:switch', (event, caller, _r, id) => {
    if (!onScreen(caller)) return refuse('instances:switch', event, 'not on screen')
    // …and only just after the person used that page (fix round 1): its menu's switch, not one of its own choosing
    if (caller.kind === 'network' && !usedJustNow(views.lastInputAt(event.sender))) return refuse('instances:switch', event, 'not just after a click')
    if (!instances.get(id)) return false
    instances.setCurrent(id)
    // …and the keyboard stays where it was (read round 2): what the person types next doesn't land in the other
    // instance until they click there
    views.show(id, { focus: caller.kind !== 'network' })
    return true
  })
  handle('instances:remove', async (event, caller, r, id) => {
    const inst = instances.get(String(id))
    if (!inst) return false
    // An instance's own pages: their own instance only, once the person says so in the app's own question (0.10.0 P1)
    if (r === 'own' && inst.id !== caller.instanceId) return refuse('instances:remove', event, 'another instance')
    if (!onScreen(caller)) return refuse('instances:remove', event, 'not on screen')
    if (caller.kind === 'network' && !(await mayRemoveOwn(inst))) {
      console.log(`bridge: ${hostOf(inst.origin)} kept (removing it from its own page wasn’t confirmed)`)
      return false
    }
    if (inst.id !== caller.instanceId && !(await mayRemoveOther(inst, caller))) {
      console.log(`bridge: ${hostOf(inst.origin)} kept (removing it from ${hostOf(caller.origin)}’s page wasn’t confirmed)`)
      return false
    }
    // (its claim on an older keys folder is written down before it leaves the list, keystore.js)
    keystore.beginForget(inst.origin)
    setRemovals([...new Set([...removalsPending(), inst.origin])])
    if (!instances.remove(inst.id)) { keystore.forget(inst.origin); setRemovals(removalsPending().filter((o) => o !== inst.origin)); return false }
    views.drop(inst.id)
    await forgetInstance(inst.origin)
    const next = instances.current()
    if (next) views.show(next.id)
    else views.showWelcome()
    return true
  })
  // The microphone, camera and screen, per instance (0.10.0 DA): what was answered, for This computer, and a reset to
  // asking again. Nothing here can allow them: only the app's own question does.
  handle('media:list', (_e, caller, r) => Object.fromEntries(instances.list().filter((i) => r === 'all' || i.id === caller.instanceId).map((i) => [i.id, mediaState(i)])))
  handle('media:reset', (_e, _c, _r, id) => {
    const inst = instances.get(String(id))
    if (!inst) return false
    if (inst.media !== undefined) { delete inst.media; instances.remember(inst, {}) }
    return true
  })
  // The page's colors, from the page on screen; another instance's, behind it, doesn't paint the window (every page
  // reports its look when it changes, so that one is let go without a word)
  on('theme:set', (_e, caller, _r, theme) => {
    if ((caller.kind === 'welcome' ? null : caller.instanceId) === views.shownInstance()) void views.setTheme(theme)
  })
  // Preferences on the device: read once as a page starts (sync, so the
  // page's first paint has them), set from an instance's page (the sections its kind may set, callers.js), and told to
  // every page when they change.
  on('prefs:get', (event) => { event.returnValue = prefs.get() })
  handle('prefs:set', (event, caller, _r, section, value) => {
    if (!maySetPref(caller, section, value)) return refuse('prefs:set', event, `the ${typeof section === 'string' ? section.slice(0, 20) : 'unnamed'} section`)
    return prefs.set(section, caller.kind === 'network' && section === 'appearance' ? ownThemesOnly(value, prefs.get().appearance, caller.origin) : value)
  })
  handle('prefs:read', () => prefs.get())
  // A change goes only to the pages that may read it (fix round 1): the copy's pages and the welcome page; an instance's
  // own pages (network) only the sections they may set themselves (callers.js); nothing to a page the bridge refuses
  prefs.onChange((section, value) => views.sendWhere((contents) => {
    const caller = callerOfContents(contents)
    const r = reach('prefs:get', caller)
    return !!r && (caller.kind !== 'network' || PREF_SECTIONS.network.includes(section))
  }, 'prefs:changed', section, value))
  // Global shortcuts: what's bound and how it works here; a change rebinds; a press or release reaches the page in a
  // call, or the one on screen when there's none (never every page).
  handle('shortcuts:get', () => ({ bindings: shortcuts.bindings(), ...shortcuts.status() }))
  handle('shortcuts:set', async (_e, _c, _r, name, binding) => ({ bindings: shortcuts.bindings(), ...(await shortcuts.set(name, binding)) }))
  // A call on the app's copy counts before one an instance's own pages report (fix round 1): the tray, its menu and the
  // shortcuts go to it
  tray.rankCalls((id) => (views.kindOf(views.webContentsOf(id)) === 'network' ? 1 : 0))
  shortcuts.events.on('shortcut', (name, state) => {
    const id = shortcutTarget(tray.callNow()?.instanceId, views.shownInstance())
    if (id) views.webContentsOf(id)?.send('shortcut', name, state)
  })
  // Starting with the computer.
  handle('startup:get', () => startup.get())
  handle('startup:set', (_e, _c, _r, change) => { const r = startup.set(change && typeof change === 'object' ? change : {}); tray.refresh(); return r })
  // What the tray shows: each page reports what waits for you and the call it's in, for the instance its view is bound to.
  on('state:unread', (_e, caller, _r, n) => { tray.update(caller.instanceId, { unread: Math.max(0, Math.min(1e6, Number(n) || 0)) }) })
  // Signed in on each instance (0.9.19, part twelve): Help → Report a problem… is offered for the one on screen only then
  const signedIn = new Map()
  const offerReport = () => zoom.setReportOffered(!!signedIn.get(instances.current()?.id))
  on('state:signed-in', (_e, caller, _r, yes) => { signedIn.set(caller.instanceId, !!yes); offerReport() })
  instances.onChange(offerReport)
  on('state:call', (_e, caller, _r, call) => { tray.update(caller.instanceId, { call: call && typeof call === 'object' ? { channel: String(call.channel ?? ''), server: String(call.server ?? ''), muted: !!call.muted, deafened: !!call.deafened } : null }) })
  // A call ringing you on one of the instances (0.9.18): the tray changes, and the window comes forward without the keyboard
  // A window brought out of the tray for a ring goes back there when it stops unanswered here
  let rang = []
  on('state:ring', (_e, caller, _r, ring, ended) => {
    const id = caller.instanceId
    const was = !!tray.ringNow()
    tray.update(id, { ring: ring && typeof ring === 'object' ? { from: String(ring.from ?? ''), video: !!ring.video } : null })
    const now = !!tray.ringNow()
    if (now && !was) {
      // An instance that isn't the one in front: the window shows that one (without the keyboard), but only when
      // nobody is using the window: never under someone typing in another instance
      const win = views.window()
      const idle = !win || !win.isVisible() || win.isMinimized() || !win.isFocused()
      if (idle && instances.current()?.id !== id && instances.get(id)) { instances.setCurrent(id); views.show(id, { focus: false }) }
      rang = ringWindow(win, true)
    } else if (!now && was) {
      rang = ringWindow(views.window(), false, { answeredHere: ended === 'answered' })
    }
  })
  // The window: a page brings it up on its own instance (a notification was clicked), or answers a question it was asked.
  // An instance's own pages only while the window isn't in use (fix round 1): a notification's click comes when it's
  // hidden or behind another program, never under someone typing in another instance (or theirs already on screen)
  on('window:show', (event, caller) => {
    const win = views.window()
    if (caller.kind === 'network' && win && win.isVisible() && !win.isMinimized() && win.isFocused() && views.shownInstance() !== caller.instanceId) return refuse('window:show', event, 'the window is in use')
    views.showWindow(caller.instanceId)
  })
  on('window:holding', (event, _c, _r, yes) => views.setHolding(event.sender, yes === true))
  on('close:answer', (event, _c, _r, answer) => { if (!closeQuestion.answer(event.sender.id, answer)) refuse('close:answer', event, 'not asked') })
  on('link:answer', (event, _c, _r, answer) => { if (!linkQuestion.answer(event.sender.id, answer)) refuse('link:answer', event, 'not asked') })
  // Keys in the system keychain: the encryption's records, per instance, sealed by the shell; the copy's page asks
  // for its own instance's (the view's bound origin), and nobody else asks.
  handle('keys:backend', () => keystore.backend())
  on('keys:backend-sync', (event) => { event.returnValue = keystore.backend() })
  const own = (caller) => caller.origin
  handle('keys:get', (_e, caller, _r, store, key) => keystore.get(own(caller), store, String(key)))
  handle('keys:put', (_e, caller, _r, store, key, value) => keystore.put(own(caller), store, String(key), value))
  handle('keys:remove', (_e, caller, _r, store, key) => keystore.remove(own(caller), store, String(key)))
  handle('keys:removePrefix', (_e, caller, _r, store, prefix) => keystore.removePrefix(own(caller), store, String(prefix)))
  // Screen share (0.10.2): whether this app shows its own picker (the preload asks as the page starts), and a page's
  // cameras and capture cards for that picker, kept for the page that sent them (share.js)
  on('share:caps-sync', (event) => { event.returnValue = share.caps() })
  on('share:devices', (event, _c, _r, list) => share.offerDevices(event.sender, list))
  // (0.10.2 win10-sound) The page takes the helper's sound; the page stops its own share's (an id of its share, or any)
  on('share:sound-ready', (event) => share.takesSound(event.sender))
  on('share:sound-stop', (event, _c, _r, id) => share.stopSound({ contents: event.sender, id: Number.isSafeInteger(id) ? id : null }))
  // For the tests, in an unpackaged app only (S87): the tray, a link as the computer would hand it over, the picker.
  if (!app.isPackaged) {
    handle('debug:tray', () => ({ tray: tray.available(), unread: tray.unreadTotal(), call: tray.callNow(), ring: tray.ringNow(), rang, visible: views.isVisible(), focused: !!views.window()?.isFocused() }))
    handle('debug:link', (_e, _c, _r, url) => { const link = links.parse(url); return link ? links.open(link) : 'not a link' })
    // The screen share picker with made-up sources (and made-up devices, as a page would offer them); answers with what was chosen.
    handle('debug:share', (_e, _c, _r, made) => share.pick({ audio: true, load: (offer) => {
      offer('window', [{ id: 'window:1:0', name: 'A window', kind: 'window', thumbnail: '', appIcon: null }])
      offer('screen', [{ id: 'screen:0:0', name: 'Screen 1', kind: 'screen', thumbnail: '', appIcon: null }, { id: 'screen:1:0', name: 'Screen 2', kind: 'screen', thumbnail: '', appIcon: null }])
      const devices = sanitizeDevices(made?.devices)
      if (devices.length) offer('device', tokensFor(devices))
    },
    // Looked for again: a game that has since been switched to borderless is there now.
    again: () => [
      { id: 'window:1:0', name: 'A window', kind: 'window', thumbnail: '', appIcon: null },
      { id: 'window:2:0', name: 'A game, now borderless', kind: 'window', thumbnail: '', appIcon: null },
    ] }))
  }
  // Updates: the state for the pages, a check or a download on request, the restart that installs.
  handle('updates:get', () => updater.getState())
  handle('updates:check', () => updater.check())
  handle('updates:download', () => updater.download())
  // An update's restart asks about unsaved changes first (0.9.18, views.js), as quitting does
  handle('updates:restart', async () => {
    if (views.askingNow() || !(await views.mayLeaveAll('update'))) return false
    const started = updater.restart()
    if (!started) views.stayAfterAll()
    return started
  })
  updater.events.on('state', (state) => views.broadcast('updates:state', state))
  instances.onChange(() => { views.broadcast('instances:changed'); tray.refresh() })
}
