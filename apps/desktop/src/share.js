// Screen share (0.9.7): what a page's getDisplayMedia gets. On Linux under
// Wayland the desktop portal shows its own picker and desktopCapturer
// returns the one source chosen (none when cancelled). Windows and X11
// return every screen and window, so the app shows a picker of its own,
// a small dialog over the window with the windows and the screens to choose
// from, and on Windows the computer's sound to go with it (loopback; nothing
// else can capture it). The dialog opens at once and fills as the sources
// arrive (listing the windows takes a while on Windows), windows first,
// since a window is the usual choice. One request at a time: another while
// the dialog is up gets nothing and the dialog comes to the front.
// Devices (0.10.2): the page that asks may offer its cameras and capture cards just before (share:devices, through
// bridge.js); they're listed after the screens, and choosing one tells that page which (share:picked { device }) and
// ends the request as a cancel: the page opens the device itself, in its own dialog.
// The share's sound on Windows 10 (0.10.2 win10-sound): Windows' loopback there carries the call, so where the helper
// (shareSound.js, slandr-share-sound.exe) works and the page takes its sound (share.onSound), a share with sound goes
// out with the picture alone from Chromium and the helper's sound, which leaves the app's own process tree out, on a
// port for the page to publish (share:picked { sound: 'app', soundId }, then share:sound-port with the port). The
// helper failing at the start sends the picture alone (sound: 'none'), never Windows' loopback with the call in it.
import { BrowserWindow, desktopCapturer, ipcMain, screen, webContents } from 'electron'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as views from './views.js'
import { deviceFor, isDeviceToken, sanitizeDevices, tokensFor } from './shareDevices.js'
import { createShareSound, helperPath, wanted } from './shareSound.js'
import { shareSoundSwitch } from './env.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const PRELOAD = path.join(here, 'share', 'preload.cjs')
const isWindows = process.platform === 'win32'
// Windows 10 (builds before 22000): the computer's sound can't be captured without the call itself in it
// (restrictOwnAudio needs Windows 11), so everyone watching a share with sound would hear themselves.
const soundCarriesCall = isWindows && Number(os.release().split('.')[2] ?? 0) < 22000
// How often the dialog looks for windows again while it's open: a game switched to borderless, or started since
const LOOK_AGAIN_MS = 5000
// The dialog's top bar is the app's own on Windows: no title bar of the system's, the dialog's heading is what
// it's dragged by, and its close button is drawn by the page in the page's colors. Linux keeps its desktop's bar,
// as the app's main window does there. SLANDR_SHARE_OWN_BAR=1 tries it anywhere.
const ownBar = isWindows || process.env.SLANDR_SHARE_OWN_BAR === '1'
// A Wayland session: the portal picks, so the app's dialog isn't needed.
const portalPicks = process.platform === 'linux' && !!process.env.WAYLAND_DISPLAY
const THUMBNAIL = { width: 320, height: 200 }
// How long a page's offered devices wait for its share request
const DEVICES_MS = 30_000

let pending = null

// The share's sound (0.10.2 win10-sound), as setUpSound left it at app start: whether Windows' loopback is offered here
// and carries the call (Windows 10), and the helper's supervisor where it's wanted. `simulated`: the Node stand-in in
// the helper's place on a system that isn't Windows (an app run from source, for the e2e), where the share's sound acts
// as on Windows 10 (offered; Windows 10's box when the stand-in doesn't work; no loopback to fall back on).
const sound = { windows: isWindows, carriesCall: soundCarriesCall, helper: null, simulated: false, log: (line) => console.log(`share-sound: ${line}`) }
// The pages (by webContents id) that said they take the helper's sound (preload's share.onSound, once as they start):
// one that never did, an instance's own pages from before 0.10.2, gets Windows 10's box as before, so no helper runs
// for a page that would never stop it
const takers = new Set()
const watchedForSound = new WeakSet()
// The share the helper's sound is for: { contents, frame, id }; one at a time (the helper is one at a time)
let session = null
let sessions = 0

/** For the preload, as a page starts: does this app show its own picker (and so take devices)? Not on Wayland's portal. */
export const caps = () => ({ ownPicker: !portalPicks })

// The latest list each page offered (by its webContents' id), sanitized, with when: one per page, replaced by the next
const offered = new Map()
const watched = new WeakSet()
/**
 * A page's devices for its next share (bridge.js 'share:devices', from an instance's page's main frame only). Nothing is
 * kept on Wayland, where the portal picks and no page is given share.devices; an empty list clears what was there.
 */
export function offerDevices(contents, list) {
  if (portalPicks || !contents || contents.isDestroyed()) return
  const devices = sanitizeDevices(list)
  if (!devices.length) { offered.delete(contents.id); return }
  offered.set(contents.id, { devices, at: Date.now() })
  if (!watched.has(contents)) { watched.add(contents); contents.once('destroyed', () => offered.delete(contents.id)) }
}
/**
 * The devices offered by the page a request comes from, taken (so they're offered for one request only): the
 * request's frame must be its page's main frame, and the list offered no more than 30 s before the request came
 * (`asked`). Anything else: none.
 */
function takeDevices(frame, asked) {
  let contents = null
  try { contents = frame ? webContents.fromFrame(frame) : null } catch { /* gone */ }
  if (!contents || contents.isDestroyed()) return []
  let main = null
  try { main = contents.mainFrame } catch { /* gone */ }
  // A frame inside the page neither gets the page's list nor takes it away
  if (!main || frame.parent || frame.processId !== main.processId || frame.routingId !== main.routingId) return []
  const kept = offered.get(contents.id)
  offered.delete(contents.id)
  return kept && asked - kept.at <= DEVICES_MS ? kept.devices : []
}

const describe = (s) => ({
  id: s.id, name: s.name, kind: s.id.startsWith('screen:') ? 'screen' : 'window',
  thumbnail: s.thumbnail?.isEmpty() ? '' : s.thumbnail.toDataURL(), appIcon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
})

/**
 * The handler on a session: the portal's answer on Wayland, the app's dialog elsewhere. `mayCapture(frame)` (main.js,
 * 0.10.0 DA) says first whether the frame that asks may share the screen at all: only the copy's own page, once the
 * person allowed it for that instance. Anything else gets nothing, with no picker.
 */
export function install(ses, { mayCapture = async () => false } = {}) {
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      const asked = Date.now()
      // The page's offered devices go with this request only: taken as the dialog lists them (after the windows and
      // screens, so a page's offer sent just before its request has long arrived), or dropped when there's no dialog.
      let devices = []
      if (!(await mayCapture(request.frame).catch(() => false))) { takeDevices(request.frame, asked); return callback({}) }
      if (portalPicks) {
        const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } })
        // The portal's own picker chose; the page says what kind of thing it is, since there's no dialog of ours to name it in.
        return callback(sources.length ? { video: sources[0] } : {})
      }
      if (pending) { takeDevices(request.frame, asked); pending.win.focus(); return callback({}) }
      // What the sound row offers (the helper's --check, cached for the run, runs while the dialog opens and lists)
      const planned = soundFor({ requested: request.audioRequested, contents: contentsOf(request.frame) })
      // The app's own window is offered too (to show someone Slandr): the
      // call never shows your own share, so sharing it doesn't repeat itself.
      const found = new Map()
      const load = async (offer) => {
        const windows = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: THUMBNAIL, fetchWindowIcons: true })
        for (const s of windows) found.set(s.id, s)
        offer('window', windows.map(describe))
        const screens = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: THUMBNAIL })
        for (const s of screens) found.set(s.id, s)
        offer('screen', screens.map(describe))
        // A picker already closed (cancelled while it listed) takes nothing: the page may have offered again for a newer
        // request since (Share pressed again), whose picker would otherwise find no Devices row
        if (pending?.load !== load) return
        devices = takeDevices(request.frame, asked)
        if (devices.length) offer('device', tokensFor(devices))
      }
      const choice = await pick({
        sound: planned,
        load,
        // The windows again, while the dialog is open: new ones are added and gone ones leave.
        again: async () => {
          const windows = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: THUMBNAIL, fetchWindowIcons: true })
          for (const s of windows) found.set(s.id, s)
          return windows.map(describe)
        },
      })
      // A device: the page that asked is told which (it opens the device in its own dialog), and the request ends as a
      // cancel, so the page's getDisplayMedia is refused as when nothing was chosen. A token this request didn't offer: nothing.
      if (choice?.device) {
        const device = deviceFor(devices, choice.device)
        if (device) try { request.frame?.send('share:picked', { ownWindow: false, device }) } catch { /* the frame is gone */ }
        return callback({})
      }
      const source = choice && found.get(choice.id)
      if (!source) return callback({})
      // The page learns when it's this window itself: the stage won't show that share back.
      // …and what others are told the share is (the name as the person sharing left it), and whether its sound carries the call.
      const ownWindow = source.id.startsWith('window:') && source.name === views.window()?.getTitle()
      const plan = await planned
      const withSound = !!choice.audio && plan.offered
      // Windows 10 with the helper: the picture from Chromium, the sound from the helper on a port (or none, said so)
      if (withSound && plan.helper) {
        const started = await startSound(request.frame)
        try {
          request.frame?.send('share:picked', { ownWindow, name: choice.name, echo: false, sound: started ? 'app' : 'none', ...(started ? { soundId: started.id } : {}) })
          if (started) request.frame.postMessage('share:sound-port', { id: started.id }, [started.port])
        } catch {
          // the frame is gone: so is the share
          if (started) stopSound({ id: started.id })
          return callback({})
        }
        return callback({ video: source })
      }
      // Windows' own loopback (Windows 11; Windows 10 where the helper can't be used, its call in it, as the box said)
      const loopback = withSound && sound.windows
      try {
        request.frame?.send('share:picked', {
          ownWindow, name: choice.name, echo: loopback && sound.carriesCall,
          // (the stand-in that didn't work, off Windows: nothing to fall back on)
          ...(withSound && !loopback ? { sound: 'none' } : {}),
        })
      } catch { /* the frame is gone */ }
      callback({ video: source, ...(loopback ? { audio: 'loopback' } : {}) })
    } catch (err) {
      console.error('screen share:', err)
      callback({})
    }
  })
  ipcMain.handle('share:open', async (event) => {
    if (!pending || event.sender !== pending.win.webContents) return null
    const p = pending
    const offer = (kind, sources) => { if (pending === p && !p.win.isDestroyed()) p.win.webContents.send('share:offer', { kind, sources }) }
    Promise.resolve(p.load(offer)).catch((err) => console.error('screen share:', err)).then(() => { if (pending === p && !p.win.isDestroyed()) p.win.webContents.send('share:done') })
    // Looking again is only for a dialog that's still up.
    if (p.again) {
      // One look at a time: listing the windows takes a while on Windows.
      let looking = false
      p.timer = setInterval(() => {
        if (pending !== p || p.win.isDestroyed()) return clearInterval(p.timer)
        if (looking) return
        looking = true
        Promise.resolve(p.again())
          .then((sources) => { if (pending === p && !p.win.isDestroyed()) p.win.webContents.send('share:windows', { sources }) })
          .catch(() => {})
          .finally(() => { looking = false })
      }, LOOK_AGAIN_MS)
    }
    // The sound row: known at once once the helper's first --check has answered (at app start), else at most 1.5 s
    const s = await p.sound
    if (pending !== p) return null
    return { audio: s.offered, soundCarriesCall: s.carriesCall, ownBar, dark: views.isDark(), theme: views.themeColors() }
  })
  ipcMain.on('share:choose', (event, choice) => {
    if (!pending || event.sender !== pending.win.webContents) return
    // A device's token stands alone: no sound or name go with it (the page's own dialog asks for its sound)
    if (isDeviceToken(choice?.id)) return settle({ device: choice.id })
    const name = typeof choice?.name === 'string' ? choice.name.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
    settle(choice && typeof choice.id === 'string' ? { id: choice.id, audio: !!choice.audio, name } : null)
  })
  ipcMain.on('share:cancel', (event) => { if (pending && event.sender === pending.win.webContents) settle(null) })
}

/** Where the dialog goes: centered over the app's window, kept on that window's display (Electron would center it on the main one). */
function overParent(parent, { width, height }) {
  if (!parent || parent.isDestroyed() || !parent.isVisible()) return {}
  const b = parent.getBounds()
  const area = screen.getDisplayMatching(b).workArea
  const frame = ownBar ? 0 : 40 // about what the system's title bar adds to the dialog's content size
  const x = Math.round(Math.min(Math.max(b.x + (b.width - width) / 2, area.x), area.x + area.width - width))
  const y = Math.round(Math.min(Math.max(b.y + (b.height - height - frame) / 2, area.y), area.y + area.height - height - frame))
  return { x, y }
}

function settle(choice) {
  const p = pending
  if (!p) return
  pending = null
  clearInterval(p.timer)
  p.resolve(choice)
  if (!p.win.isDestroyed()) p.win.close()
}

/**
 * The share's sound for a request (0.10.2 win10-sound): `offered` (the dialog's sound row), `carriesCall` (Windows 10's
 * box: unticked, with its line) and `helper` (the sound comes from the helper). The helper only for a page that takes
 * its sound and only once its --check said it works (waited for 1.5 s at most). `debug`: the test picker
 * (bridge.js debug:share), which offers the row anywhere, as it did before.
 */
export async function soundFor({ requested = false, contents = null, debug = false } = {}) {
  const offered = !!requested && (debug || sound.windows || sound.simulated)
  const carriesCall = sound.carriesCall || sound.simulated
  if (!offered) return { offered, carriesCall, helper: false }
  const taker = debug || (!!contents && takers.has(contents.id))
  if (sound.helper && taker && (await sound.helper.available().catch(() => false))) return { offered, carriesCall: false, helper: true }
  return { offered, carriesCall, helper: false }
}

const contentsOf = (frame) => { try { return frame ? webContents.fromFrame(frame) : null } catch { return null } }

/**
 * At app start (main.js): the helper's supervisor where a share's sound needs it (Windows 10, or the development switch
 * SLANDR_TEST_SHARE_SOUND, `switchValue`, which only an app run from source is given: env.js), and its first --check,
 * so a picker rarely waits on it. `makeChannel` gives the port pair (Electron's MessageChannelMain, from main.js);
 * `platform` and `release` for the tests. Returns the supervisor, or null.
 */
export function setUpSound({ packaged, resourcesPath, switchValue, makeChannel, platform = process.platform, release = os.release(), log = sound.log } = {}) {
  sound.log = log
  sound.helper?.stop()
  sound.helper = null
  sound.simulated = false
  sound.windows = platform === 'win32'
  sound.carriesCall = sound.windows && Number(String(release).split('.')[2] ?? 0) < 22000
  const sw = packaged ? null : shareSoundSwitch(switchValue, log)
  const mode = sw?.mode
  if (!wanted({ platform, release, mode })) return null
  const stub = mode === 'stub'
  sound.helper = createShareSound({
    command: stub ? process.execPath : helperPath({ packaged, resourcesPath }),
    prefix: stub ? [sw.stub] : [],
    // (the stand-in runs under the app's own binary as Node; only unpackaged, where that fuse is still on)
    env: stub ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : undefined,
    // Main's own tree, which holds the call's playback; 'everything' (the helper's own process only) is the control
    // for the no-echo checks, in an app run from source only
    exclude: mode === 'everything' && !packaged ? 'self' : process.pid,
    parent: process.pid,
    makeChannel,
    log,
  })
  sound.simulated = stub && !sound.windows
  if (mode) log(`SLANDR_TEST_SHARE_SOUND=${mode}${stub ? ` (${sw.stub})` : ''}`)
  void sound.helper.prime()
  return sound.helper
}

/** A page says it takes the helper's sound (bridge.js share:sound-ready, from the preload's share.onSound). */
export function takesSound(contents) {
  if (!contents || contents.isDestroyed()) return
  takers.add(contents.id)
  watchForSound(contents)
}

/**
 * The page's own share's sound ends with the page: gone, crashed, or another page loaded in its place. Another page
 * loaded takes the helper's sound only once it says so itself (an instance's own pages older than 0.10.2 never do).
 */
function watchForSound(contents) {
  if (watchedForSound.has(contents)) return
  watchedForSound.add(contents)
  const id = contents.id
  const ended = () => { if (session?.contents === contents) stopSound({ contents }) }
  contents.once('destroyed', () => { takers.delete(id); ended() })
  contents.on('render-process-gone', ended)
  contents.on('did-navigate', () => { takers.delete(id); ended() })
}

/** The helper for a share from `frame`: { id, port } once it runs, else null (said in the log). Ends any share's before it. */
async function startSound(frame) {
  const contents = contentsOf(frame)
  if (!contents || contents.isDestroyed() || !sound.helper) return null
  const before = session
  if (before) { session = null; tell(before, { ended: true, reason: 'another-share' }) }
  const s = { contents, frame, id: ++sessions }
  session = s
  watchForSound(contents)
  const got = await sound.helper.start({
    onEnded: ({ reason }) => { if (session === s) { session = null; tell(s, { ended: true, reason }) } },
  })
  if (!got || session !== s) {
    if (session === s) session = null
    if (got) { try { got.port.close() } catch { /* closed */ } }
    sound.log(`the share goes out without sound: the helper didn't start${got ? ' (another share came first)' : ''}`)
    return null
  }
  return { id: s.id, port: got.port }
}

/** Tells the page whose share it was that the helper's sound ended (share:sound { id, ended, reason }). */
function tell(s, info) {
  try { if (!s.contents.isDestroyed()) s.frame.send('share:sound', { id: s.id, ...info }) } catch { /* the frame is gone */ }
}

/**
 * Stops the helper's sound: the page's own share's (bridge.js share:sound-stop: `contents` the page that asks, `id` the
 * share it means, or any of its own), or whatever runs (main.js, quitting). Nothing for a page whose share it isn't.
 */
export function stopSound({ contents = null, id = null } = {}) {
  const s = session
  if (!s || !sound.helper) return
  if (contents && s.contents !== contents) return
  if (id !== null && id !== s.id) return
  session = null
  sound.helper.stop()
}

/**
 * The picker: resolves with { id, audio, name }, { device: 'device:<n>' }
 * for a device, or null when cancelled.
 * `load` is called once the page is up with an offer(kind, sources) to fill
 * it, sources being { id, name, kind: 'screen'|'window', thumbnail (data URL
 * or ''), appIcon }, or for 'device' { id: 'device:<n>', name, kind:
 * 'device', camera } (shareDevices.js tokensFor); the page shows what's
 * there as each kind arrives.
 * `again`, if given, returns the windows afresh every few seconds while the
 * dialog is open. `name` is what the others are told the share is. `sound` (a promise of soundFor's answer) is what
 * the sound row offers; without it, the row is offered when `audio` is.
 */
export function pick({ audio = false, sound: planned, load, again }) {
  settle(null)
  const parent = views.window()
  const dark = views.isDark()
  const size = { width: 760, height: 600 }
  const win = new BrowserWindow({
    parent: parent ?? undefined, modal: !!parent, show: false,
    ...size, ...overParent(parent, size), minWidth: 560, minHeight: 420, useContentSize: true,
    title: 'Share your screen', autoHideMenuBar: true, minimizable: false, maximizable: false, fullscreenable: false,
    backgroundColor: dark ? '#1f1f1f' : '#f6f3ec',
    // No frame: Windows still gives it its shadow, its rounded corners and edges to resize by.
    ...(ownBar ? { frame: false } : {}),
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  return new Promise((resolve) => {
    pending = { win, sound: planned ?? soundFor({ requested: audio, debug: true }), load, again, resolve, timer: null }
    win.on('closed', () => { if (pending?.win === win) settle(null) })
    // Shown once the page is in (ready-to-show never fires for a hidden window on Wayland); the background color covers the load.
    win.webContents.once('did-finish-load', () => { if (!win.isDestroyed()) win.show() })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    void win.loadURL('slandr-app://share/')
  })
}
