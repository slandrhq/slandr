// The window and what it shows (0.9.7): one web view per instance, made
// when first shown and kept after (its socket stays up, so its notifications
// and calls go on), the app's own welcome page when no instance is known,
// and on Windows a thin strip at the top that is the title bar: the app
// draws it, Windows overlays its buttons at its right. In full screen
// (0.10.2) the strip goes and the page fills the screen (frame.js).
import { BrowserWindow, Menu, WebContentsView, app, clipboard, dialog, nativeTheme, screen, shell } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as instances from './instances.js'
import * as links from './links.js'
import * as zoom from './zoom.js'
import { originOf, outsideKind } from './outside.js'
import { isClientPath, mayNavigate, sameOriginRefused } from './paths.js'
import { menuFor } from './contextmenu.js'
import { pagesOf } from './callers.js'
import { release, settle, standInWait } from './served.js'
import { devSwitch } from './env.js'
import { hasOwnPages } from './marker.js'
import { STRIP, frameOf } from './frame.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const PRELOAD = path.join(here, 'preload.cjs')
export { STRIP }
// The overlaid buttons stop one pixel short of the strip, so its line at the bottom runs under them.
const BUTTONS = STRIP - 1
// The strip and the overlaid buttons: on Windows; for the suites (SLANDR_TEST_STRIP, an app run from source only,
// env.js) on Linux too, so the full-screen e2e can run the Windows layout under xvfb
const testStrip = process.platform !== 'win32' && !!devSwitch('SLANDR_TEST_STRIP', app.isPackaged)
const withStrip = process.platform === 'win32' || testStrip

let win = null
let strip = null
let welcome = null
let appVersion = ''
const views = new Map()
// The kind of page each view was made to show (0.10.0 P1, callers.js): fixed for the view's life (served.js)
const kinds = new Map()
// When the person last clicked or tapped in each view (fix round 1), as the main process saw it: a page can't make this
// up. Clicks and taps only, never keys (read round 2): typing in a page must never let it carry the next keys elsewhere
const inputAt = new WeakMap()
const PERSON = new Set(['mouseDown', 'mouseUp', 'gestureTap', 'touchStart', 'touchEnd'])
let shown = null
// The page's theme once it reported it (the client's SHELL_THEME_TOKENS as hex, every platform): the strip and the app's own dialogs use it; the system's light or dark until then.
let theme = null

// Full screen (0.10.2): the window's own (F11, the menu, a restart after an update that was full screen), or a page's
// (the stage's Full screen, a video's): the pages in HTML full screen now. While either holds, the strip is hidden with
// no height and the pages fill the window; the overlaid buttons' colors wait until it ends (paintStrip)
const htmlFull = new Set()
let full = false
// The strip's latest colors, and whether the buttons' were held back while full screen
let stripColors = null
let overlayHeld = false

const light = { background: '#f6f3ec', line: '#e0d9ca', symbol: '#23211d' }
const dark = { background: '#1f1f1f', line: '#303030', symbol: '#dcdcdc' }

/** `bounds`, `maximized`, `fullScreen`: where the window was before an update (updating.js), else the usual size, centered. */
export function createWindow(version, { hidden = false, bounds = null, maximized = false, fullScreen = false } = {}) {
  appVersion = version
  const colors = nativeTheme.shouldUseDarkColors ? dark : light
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    ...(bounds ?? {}),
    minWidth: 640,
    minHeight: 480,
    title: 'Slandr',
    icon: path.join(here, '../assets/icon.png'),
    backgroundColor: colors.background,
    autoHideMenuBar: true,
    show: !hidden,
    ...(withStrip ? { titleBarStyle: 'hidden', titleBarOverlay: { color: colors.background, symbolColor: colors.symbol, height: BUTTONS } } : {}),
  })
  // Full screen's events, before anything can put the window in full screen (a restart that was full screen, below).
  // The window's own say when it starts and ends; a page's come from each view (watchFull); and every resize reads the
  // window again, for a window manager that resizes before or without them
  win.on('enter-full-screen', layout)
  // The window has left full screen, whatever a page still thinks of its own (F11 while a share was full screen)
  win.on('leave-full-screen', () => { htmlFull.clear(); layout() })
  win.on('resize', layout)
  if (withStrip) {
    strip = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } })
    win.contentView.addChildView(strip)
    strip.webContents.loadURL('slandr-app://strip/')
    strip.webContents.on('did-finish-load', () => { void paintStrip(theme ? stripColorsOf(theme) : colors) })
  }
  if (maximized && !hidden) win.maximize()
  if (fullScreen && !hidden) win.setFullScreen(true)
  win.on('closed', () => { win = null })
  // Closing the window is main's decision (the tray keeps the app running).
  win.on('close', (event) => { if (closeHandler && !quitting) closeHandler(event) })
  layout()
  return win
}

export const window = () => win
let closeHandler = null
let quitting = false
/** What happens when the window is closed: the handler calls event.preventDefault() to keep it. */
export const onClose = (fn) => { closeHandler = fn }
/** The app is quitting: the window may close for real. */
export const letClose = () => { quitting = true }
/** The quit didn't happen after all (an update that failed to start): closing goes back to its usual rule. */
export const holdClose = () => { quitting = false; leaving = false }

/*
 * Leaving a page with unsaved changes (0.9.18). While a save bar shows, the page listens for beforeunload (client
 * lib/leaveGuard.ts), which a browser answers with its own question and Electron with nothing: the reload or the quit
 * just doesn't happen. So the app asks, in the page's own words: a reload (or anything else that would unload the
 * page) through will-prevent-unload, and a quit or an update's restart before it starts, asking each instance's page.
 */
let leaving = false
const LEAVE = { title: 'Leave without saving?', body: 'You have changes on this page that aren’t saved.', cancel: 'Keep editing' }
// The pages that say they hold unsaved changes (the bridge's window.holding; a client from before 0.9.18 never says,
// and its reload still asks through will-prevent-unload). Not by firing beforeunload at them: LiveKit hears that as
// the page leaving and ends the call.
// A page that goes (a reload let go, another document, a crash) takes its word with it: the views forget it (makeView).
const holding = new Set()
export function setHolding(contents, on) {
  if (on) {
    if (!holding.has(contents.id)) contents.once('destroyed', () => holding.delete(contents.id))
    holding.add(contents.id)
  } else holding.delete(contents.id)
}
const holds = (contents) => !!contents && !contents.isDestroyed() && holding.has(contents.id)
/** Whether any instance's page holds unsaved changes now (a quit then waits to ask). */
export const anyHolding = () => [...views.values()].some((v) => holds(v.webContents))
// A question about leaving on screen: a second Quit meanwhile (the tray again) doesn't open another
let asking = false
export const askingNow = () => asking

/** Asked before a page unloads while it holds (a reload): true to leave without saving. */
function leaveAnyway() {
  if (leaving || !win) return true
  const answer = dialog.showMessageBoxSync(win, {
    type: 'question', buttons: [LEAVE.cancel, 'Leave without saving'], defaultId: 0, cancelId: 0, noLink: true,
    title: 'Slandr', message: LEAVE.title, detail: LEAVE.body,
  })
  return answer === 1
}

/**
 * Before quitting or an update's restart (`doing`): every instance's page with unsaved changes is shown and asked
 * about, one at a time. False when someone keeps editing; true when nothing holds or every one was let go (and from
 * then on nothing asks again, so the quit goes through).
 */
export async function mayLeaveAll(doing = 'quit') {
  if (leaving) return true
  if (asking) return false
  asking = true
  try {
    for (const [id, v] of views) {
      if (!holds(v.webContents)) continue
      showWindow(id)
      const host = (() => { try { return new URL(instances.get(id)?.origin ?? '').host } catch { return '' } })()
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', buttons: [LEAVE.cancel, doing === 'update' ? 'Update without saving' : 'Quit without saving'], defaultId: 0, cancelId: 0, noLink: true,
        title: 'Slandr', message: doing === 'update' ? 'Update without saving?' : 'Quit without saving?',
        detail: `You have changes${host ? ` on ${host}` : ''} that aren’t saved.`,
      })
      if (response !== 1) return false
    }
  } finally {
    asking = false
  }
  leaving = true
  return true
}
/** Whether a quit was already let go (nothing holds, or the person said so). */
export const leavingNow = () => leaving
/** A quit or restart that didn't happen after all: asking comes back. */
export const stayAfterAll = () => { leaving = false }

/** Brings the window up, on an instance when asked. */
export function showWindow(instanceId) {
  if (!win) return
  if (instanceId && instances.get(instanceId)) { instances.setCurrent(instanceId); show(instanceId) }
  if (!win.isVisible()) win.show()
  if (win.isMinimized()) win.restore()
  win.focus()
}
export function hideWindow() { win?.hide() }
export const isVisible = () => !!win && win.isVisible()

/** Whether the window is in full screen now: its own, or a page's. */
const fullNow = () => !!win && !win.isDestroyed() && (win.isFullScreen() || htmlFull.size > 0)

/**
 * The window's size: its content's, in full screen too (Windows resizes the window before its full-screen event; on
 * X11 and Wayland the window manager or compositor keeps it true, and on Wayland getBounds() is always at 0,0, so the
 * window's screen can't be told from it). One exception, for the full-screen e2e only (SLANDR_TEST_STRIP, an
 * unpackaged app, not Windows): under xvfb there's no window manager, and the content size reads as the size from
 * before full screen whenever it's read outside the window's own full-screen event, so there full screen is the
 * screen's size.
 */
function sizeNow() {
  if (!full || !testStrip) return win.getContentSize()
  const { width, height } = screen.getDisplayMatching(win.getBounds()).bounds
  return [width, height]
}

function layout() {
  if (!win || win.isDestroyed()) return
  full = fullNow()
  const [w, h] = sizeNow()
  const frame = frameOf({ width: w, height: h, strip: !!strip, full })
  if (strip) {
    // Hidden and no height: a strip merely covered could still take clicks at the top of the page (its drag region)
    strip.setBounds(frame.strip.bounds)
    strip.setVisible(frame.strip.visible)
  }
  for (const v of views.values()) v.setBounds(frame.page)
  welcome?.setBounds(frame.page)
  // Full screen over: the buttons take the colors a page reported meanwhile
  if (!full && overlayHeld && stripColors) void paintStrip(stripColors)
}

/** A view's page in HTML full screen and out of it (each instance's view and the welcome page). */
function watchFull(contents) {
  contents.on('enter-html-full-screen', () => { htmlFull.add(contents); layout() })
  contents.on('leave-html-full-screen', () => { htmlFull.delete(contents); layout() })
  contents.once('destroyed', () => { if (htmlFull.delete(contents)) layout() })
}

/**
 * An address the app won't show itself (0.9.18): a web or mail address goes to the system's browser or mail
 * program, a slandr:// link to the app's own handling, anything else nowhere, with a line in the log. Every
 * address that leaves the app goes through here.
 */
export function openOutside(url) {
  const kind = outsideKind(url)
  if (kind === 'open') return void shell.openExternal(url).catch((err) => console.error('links:', err))
  const link = kind === 'app' ? links.parse(url) : null
  if (link) return void links.open(link)
  console.log(`links: not opened outside the app: ${JSON.stringify(String(url).slice(0, 100))}`)
}

/**
 * Where a view's main frame may go (0.10.0 DA): an instance's view only to the copy (a client path on its own origin,
 * paths.js), so the instance's own answers (its API, media, sign-in, packages) never run as a page beside the bridge;
 * they open in the system browser. Asked by the page (a link, a form, the address set), redirected on the way, or
 * landed on some other way (a reload of an address the page set itself): each is held to it. The app's own pages
 * (the welcome page) keep their rule: nothing leaves them for another address. Frames inside the page are the
 * policy's to decide (frame-src) and the sandbox's (client.js).
 */
function guard(contents, origin) {
  const instance = !!origin && /^https?:\/\//.test(origin)
  const allowed = (url) => (instance ? mayNavigate(url, origin) : originOf(url) === origin)
  // One navigation can be seen twice (will-frame-navigate, then will-navigate): it opens outside once
  let last = { url: '', at: 0 }
  const refuse = (url, how) => {
    if (last.url === url && Date.now() - last.at < 1000) return
    last = { url, at: Date.now() }
    if (instance && sameOriginRefused(url, origin)) console.log(`links: ${how} to the instance's own ${JSON.stringify(new URL(url).pathname.slice(0, 100))} kept out of the app's window; opened outside`)
    openOutside(url)
  }
  contents.setWindowOpenHandler(({ url }) => {
    if (!origin || originOf(url) !== origin || (instance && !allowed(url))) openOutside(url)
    return { action: 'deny' }
  })
  contents.on('will-navigate', (event, url) => {
    if (allowed(url)) return
    event.preventDefault()
    refuse(url, 'a page’s navigation')
  })
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || allowed(event.url)) return
    event.preventDefault()
    refuse(event.url, 'a page’s navigation')
  })
  contents.on('will-redirect', (event) => {
    if (!event.isMainFrame || allowed(event.url)) return
    event.preventDefault()
    refuse(event.url, 'a redirect')
  })
  // Anything that got there all the same (a reload, the back button, a start the shell made): the copy's front page
  contents.on('did-navigate', (_event, url) => {
    if (!instance || allowed(url)) return
    console.log(`links: the window showed the instance's own ${JSON.stringify(String(url).slice(0, 100))}; back to the app's page`)
    contents.loadURL(`${origin}/`, { httpReferrer: `${origin}/` })
  })
}

// What the right-click menu's items do (contextmenu.js names them), on the page that was clicked.
const menuActions = {
  ...Object.fromEntries(['cut', 'copy', 'paste', 'pasteAndMatchStyle', 'selectAll'].map((edit) => [edit, (contents) => contents[edit]()])),
  replaceMisspelling: (contents, word) => contents.replaceMisspelling(word),
  addWord: (contents, word) => contents.session.addWordToSpellCheckerDictionary(word),
  copyText: (_contents, text) => clipboard.writeText(text).catch((err) => console.error('clipboard:', err)),
  openOutside: (_contents, url) => openOutside(url),
  copyImageAt: (contents, x, y) => contents.copyImageAt(x, y),
  // The instance's own image goes with its own page as the referrer, so it's asked for signed in (forward.js); anyone
  // else's image with none
  downloadURL: (contents, url, origin) => contents.downloadURL(url, originOf(url) === origin && /^https?:/.test(String(origin)) ? { headers: { Referer: `${origin}/` } } : {}),
  inspect: (contents, x, y) => contents.inspectElement(x, y),
}

/** The app's own menu on a right click the page left alone (it cancels the click where it draws its own). */
function contextMenu(view, origin) {
  const contents = view.webContents
  contents.on('context-menu', (_event, params) => {
    const items = menuFor(params, { origin, packaged: app.isPackaged })
    if (!items.length || !win) return
    const template = items.map(({ run, ...item }) => (run ? { ...item, registerAccelerator: false, click: () => menuActions[run[0]](contents, ...run.slice(1), origin) } : item))
    // From the keyboard (the menu key, Shift+F10) at the place the page gave; from the mouse at the pointer.
    const { x, y } = view.getBounds()
    const at = params.menuSourceType === 'keyboard' ? { x: x + params.x, y: y + params.y } : {}
    Menu.buildFromTemplate(template).popup({ window: win, frame: params.frame ?? undefined, ...at })
  })
}

function makeView(args, origin, { debug = false } = {}) {
  // The test bridge (debug.*) only in an unpackaged app, and never beside an instance's own pages (0.10.0 DA, S87)
  if (debug && !app.isPackaged) args = [...args, '--slandr-debug=1']
  const view = new WebContentsView({
    // No throttling in the background: a hidden view keeps its socket and its call.
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: true, backgroundThrottling: false, additionalArguments: [`--slandr-version=${appVersion}`, `--slandr-oldest=${instances.OLDEST_INSTANCE}`, ...args] },
  })
  guard(view.webContents, origin)
  contextMenu(view, origin)
  // A page holding its unsaved changes (above): asked, and let go on "Leave without saving"
  view.webContents.on('will-prevent-unload', (event) => { if (leaveAnyway()) event.preventDefault() })
  // …and a page that went (a reload let go, another document) or crashed holds nothing: its next page says again
  view.webContents.on('did-navigate', () => holding.delete(view.webContents.id))
  view.webContents.on('render-process-gone', () => holding.delete(view.webContents.id))
  watchFull(view.webContents)
  win.contentView.addChildView(view)
  return view
}

/** The view for an instance, made on first use; `at`, a path on the instance to open first (the page before an update). */
// Service workers (fix round 1): no instance's view loads before the start's cleanup has finished (main.js), and never
// one whose workers couldn't be removed: a worker left by an older version would answer the view's first load itself
let workersCleared = false
const workersKept = new Set()
/** The start's cleanup is done; these origins still have workers, so their views stay closed until the next start. */
export function workersChecked(kept = []) {
  workersCleared = true
  for (const origin of kept) workersKept.add(origin)
}

/**
 * `copy` (0.10.0 P1): the app's copy for this view even where the instance's own pages were chosen; for This computer
 * opened from those pages (instances.openAppPages), which can't change the computer themselves. Not kept: the next
 * view made for the instance is its own pages again.
 */
// While the copy stands in for an instance's own pages (slice 4), how often the instance is looked at again
export const STAND_IN_CHECK_MS = Number(devSwitch('SLANDR_TEST_STANDIN_MS', app.isPackaged)) || 30_000
// (fix round 2) Each instance's next wait, and the instances whose own pages just came back from a stand-in and haven't
// loaded yet: failing then doubles the wait (served.js standInWait); loading resets it
const standInWaits = new Map()
const justBack = new Set()
export function viewFor(id, at = '/', { copy = false, standIn = false } = {}) {
  if (views.has(id)) return views.get(id)
  const inst = instances.get(id)
  if (!inst) return null
  if (!workersCleared || workersKept.has(inst.origin)) {
    console.error(`client: ${inst.origin} not shown: ${workersCleared ? 'its service workers couldn’t be removed' : 'the start’s service-worker cleanup hasn’t finished'}`)
    return null
  }
  // The copy, or the instance's own pages (0.10.0 P1), decided now for as long as this view lives: the handler answers
  // its client paths so (served.js), its page is told which (the preload's instance.pages), and the bridge treats it so
  const kind = copy || standIn ? 'copy' : pagesOf(inst)
  settle(inst.origin, kind)
  if (kind === 'network') console.log(`client: ${new URL(inst.origin).host}: its own pages (its client has plugins)`)
  const view = makeView([`--slandr-instance=${id}`, `--slandr-origin=${inst.origin}`, `--slandr-pages=${kind === 'network' ? 'instance' : 'copy'}`, ...(standIn ? ['--slandr-standin=1'] : [])], inst.origin, { debug: kind === 'copy' })
  views.set(id, view)
  kinds.set(id, { kind, origin: inst.origin, contents: view.webContents })
  view.webContents.on('input-event', (_event, input) => { if (PERSON.has(input.type)) inputAt.set(view.webContents, Date.now()) })
  // The kept zoom (0.9.16), on this view's pages alone
  zoom.watch(view.webContents)
  // What the instance's client build says of itself (0.10.0 P1), read again as its page loads (at most every 30 s)
  view.webContents.on('did-finish-load', () => { const now = instances.get(id); if (now) void instances.refreshClient(now) })
  if (kind === 'network') standInWhenDown(id, view, inst.origin)
  if (standIn) lookAgain(id, view, inst.origin)
  // Only a page of the copy (0.10.0 DA): the place kept from before an update could be any address of the instance
  // …with its own front page as the referrer, so a page from the network is asked for signed in (forward.js)
  view.webContents.loadURL(inst.origin + (typeof at === 'string' && at.startsWith('/') && isClientPath(new URL(at, inst.origin).pathname) ? at : '/'), { httpReferrer: `${inst.origin}/` })
  return view
}

/**
 * The instance can't be reached (0.10.0 P1 slice 4): its own pages' load failed, or the instance answered 502, 503 or
 * 504 (nginx's own answer while Slandr restarts). The app's copy stands in at once, at the same place, and says so (the
 * preload's instance.standIn); the person's answer stays its own pages.
 */
const DOWN = new Set([502, 503, 504])
function standInWhenDown(id, view, origin) {
  const contents = view.webContents
  const down = (why) => setImmediate(() => {
    if (views.get(id) !== view || contents.isDestroyed()) return
    const failedAgain = justBack.delete(id)
    const wait = standInWait(standInWaits.get(id), failedAgain, STAND_IN_CHECK_MS, 20 * STAND_IN_CHECK_MS)
    standInWaits.set(id, wait)
    console.log(`client: ${new URL(origin).host} can’t be reached (${why}); the app’s own pages stand in, looking again in ${Math.round(wait / 1000)} s`)
    remake(id, { at: pathOf(contents), standIn: true })
  })
  // (-3: a load the window itself stopped, such as a navigation the guard refused)
  contents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => { if (isMainFrame && code !== -3) down(`its page didn’t load: ${code}`) })
  contents.on('did-navigate', (_event, _url, status) => {
    if (DOWN.has(status)) return down(`it answered ${status}`)
    // Its own pages loaded: the next stand-in waits the usual time again
    justBack.delete(id)
    standInWaits.delete(id)
  })
}
/**
 * …and while the copy stands in, the instance is looked at every 30 seconds: its front page must answer (not 502, 503
 * or 504), and then its /client.json (marker.js). With plugins, its own pages come back by themselves; without them, the
 * copy stays without the strip (what's read is kept); no answer to either, and the copy goes on standing in.
 */
function lookAgain(id, view, origin) {
  const contents = view.webContents
  // (fix round 2) Every `wait`: 30 s, or longer after its own pages came back and failed again (standInWaits)
  const wait = standInWaits.get(id) ?? STAND_IN_CHECK_MS
  let timer = null
  const look = async () => {
    if (views.get(id) !== view || contents.isDestroyed()) return
    const read = (await instances.frontPageAnswers(origin)) ? await instances.clientOf(origin) : null
    if (views.get(id) !== view || contents.isDestroyed()) return
    if (!read) { timer = setTimeout(look, wait); return }
    const inst = instances.get(id)
    if (inst) instances.remember(inst, { client: { version: read.version, plugins: read.plugins } })
    console.log(`client: ${new URL(origin).host} answers again${hasOwnPages(read) ? '; its own pages come back' : ', with no pages of its own'}`)
    if (hasOwnPages(read)) justBack.add(id)
    remake(id, { at: pathOf(contents) })
  }
  timer = setTimeout(look, wait)
  contents.once('destroyed', () => clearTimeout(timer))
}

/** Shows one instance, hiding the rest and the welcome page. */
export function show(id, { focus = true, at, copy, standIn } = {}) {
  const view = viewFor(id, at, { copy, standIn })
  if (!view) return showWelcome()
  for (const [vid, v] of views) v.setVisible(vid === id)
  welcome?.setVisible(false)
  shown = id
  layout()
  if (focus) view.webContents.focus()
  return view
}

/**
 * The app's welcome page: the first run, a link's address looked up, or (0.10.0 P1, `adding`) adding another instance
 * for an instance's own pages, which can't look up or add one themselves; it can go back to the instance then.
 */
export function showWelcome(address, { adding = false } = {}) {
  const query = address ? `?address=${encodeURIComponent(address)}` : adding ? '?adding=1' : ''
  if (!welcome) {
    welcome = makeView(['--slandr-instance=', '--slandr-origin='], 'slandr-app://welcome', { debug: true })
    welcome.webContents.loadURL('slandr-app://welcome/' + query)
  } else if (query || welcome.webContents.getURL() !== 'slandr-app://welcome/') welcome.webContents.loadURL('slandr-app://welcome/' + query)
  for (const v of views.values()) v.setVisible(false)
  welcome.setVisible(true)
  shown = null
  layout()
  welcome.webContents.focus()
}

/**
 * The instance's view made again (0.10.0 P1): its pages changed (instances.setPages), or This computer opened from its
 * own pages (`copy`). The old page goes first, so nothing it does meets the new kind's answers (served.js). Shown where
 * it was shown, at `at`.
 */
export function remake(id, { at, copy = false, standIn = false } = {}) {
  const wasShown = shown === id
  drop(id)
  if (wasShown) return show(id, { at, copy, standIn })
  return viewFor(id, at, { copy, standIn })
}
/** The path a view's page is at, when it's a client path of its own instance (for remaking it there). */
export function pathOf(contents) {
  try { const u = new URL(contents.getURL()); return isClientPath(u.pathname) ? u.pathname + u.search : '/' } catch { return '/' }
}

/** Forgets an instance's view (its page is closed). */
export function drop(id) {
  const view = views.get(id)
  if (!view) return
  views.delete(id)
  const made = kinds.get(id)
  kinds.delete(id)
  if (made) release(made.origin)
  win?.contentView.removeChildView(view)
  view.webContents.close()
  if (shown === id) shown = null
}

export const shownInstance = () => shown
/** Whether a page's view is the app's welcome page. */
export const isWelcome = (contents) => !!welcome && !!contents && welcome.webContents === contents
export const webContentsOf = (id) => views.get(id)?.webContents ?? null
/** The instance a page's view is bound to (null for the welcome page and anything that isn't a view). */
export function instanceIdOf(contents) {
  for (const [id, v] of views) if (v.webContents === contents) return id
  return null
}
/**
 * The kind of page an instance's view was made to show (0.10.0 P1): 'copy' or 'network', fixed for that view's life;
 * null for the welcome page and anything that isn't a view.
 */
export function kindOf(contents) {
  for (const made of kinds.values()) if (made.contents === contents) return made.kind
  return null
}
/** When the person last clicked or tapped in this view (fix round 1), or null. */
export const lastInputAt = (contents) => (contents ? inputAt.get(contents) ?? null : null)
/** To each view (and the welcome page) for which `may(contents)` says yes. */
export function sendWhere(may, channel, ...args) {
  for (const v of views.values()) if (may(v.webContents)) v.webContents.send(channel, ...args)
  if (welcome && may(welcome.webContents)) welcome.webContents.send(channel, ...args)
}

export function broadcast(channel, ...args) {
  for (const v of views.values()) v.webContents.send(channel, ...args)
  welcome?.webContents.send(channel, ...args)
}

const stripColorsOf = (t) => ({ background: t.paper, line: t.line, symbol: t.ink })
/** The page's theme, whenever it reports it: on Windows the strip and the overlaid buttons take it (the buttons once full screen ends). */
export function setTheme(t) {
  if (!t || typeof t.paper !== 'string') return
  theme = t
  return paintStrip(stripColorsOf(t))
}
/** The page's theme for the app's own dialogs (null until a page reported one). */
export const themeColors = () => theme
/** Whether the page shown is dark, for the dialogs' defaults (the system's setting until a page says). */
export function isDark() {
  if (!theme) return nativeTheme.shouldUseDarkColors
  const hex = theme.paper.replace('#', '')
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return (0.299 * r + 0.587 * g + 0.114 * b) < 128
}

async function paintStrip(colors) {
  if (!strip || !win || win.isDestroyed()) return
  const { background, line, symbol } = colors
  stripColors = colors
  // Not while full screen: the buttons are gone then, and setting their colors could bring them back. Kept, and set
  // when full screen ends (layout)
  overlayHeld = fullNow()
  if (!overlayHeld) try { win.setTitleBarOverlay({ color: background, symbolColor: symbol, height: BUTTONS }) } catch { /* not on this platform */ }
  if (strip.webContents.isLoading()) return
  // On the root element itself, which beats the page's stylesheet (an inserted sheet didn't).
  await strip.webContents.executeJavaScript(`document.documentElement.style.setProperty('--bg', ${JSON.stringify(background)}); document.documentElement.style.setProperty('--line', ${JSON.stringify(line)}); 0`).catch(() => {})
}
