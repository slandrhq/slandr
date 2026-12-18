// The Slandr desktop app (0.9.7): an Electron shell that carries its own copy
// of the web client and shows it for each instance this computer knows,
// under that instance's own origin (client.js), one web view per instance
// (views.js), with the list kept in the app's data folder (instances.js) and
// a small bridge for the pages (bridge.js, preload.cjs).
//
// Built so far: several instances, the first run, preferences on the device,
// global shortcuts, the tray and closing to it, slandr:// links, keys in the
// keychain, updates, the zoom (zoom.js). Packaging: scripts/package.mjs. See README.md.
import { MessageChannelMain, Notification, app, dialog, screen, session, shell, webContents } from 'electron'
import * as client from './client.js'
import * as instances from './instances.js'
import * as views from './views.js'
import { askToClose, finishRemovals, installBridge } from './bridge.js'
import * as prefs from './prefs.js'
import * as tray from './tray.js'
import * as links from './links.js'
import * as updater from './updater.js'
import { askAboutLink } from './bridge.js'
import * as shortcuts from './shortcuts/index.js'
import * as share from './share.js'
import * as zoom from './zoom.js'
import { asker, judge, mediaState } from './permissions.js'
import * as updating from './updating.js'
import { appIdFrom, claim, repairComplete, repairDue, repairShortcuts, shortcutFolders } from './identity.js'
import { fitBounds, justUpdated, pathOn, waitForLock } from './relaunch.js'
import { DRIVING_SWITCHES, DRIVING_VARIABLES, devSwitch, ignoredSwitches } from './env.js'
import * as keystore from './keystore.js'
import * as spelling from './spelling.js'
import { readdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'

// A packaged app can't be driven from outside (0.10.0 DA, S90): Chromium's DevTools switches go before it starts its
// server (env.js), named in the log once the app is up
const droppedSwitches = app.isPackaged ? DRIVING_SWITCHES.filter((s) => app.commandLine.hasSwitch(s)) : []
for (const s of droppedSwitches) app.commandLine.removeSwitch(s)
const droppedVariables = app.isPackaged ? DRIVING_VARIABLES.filter((v) => process.env[v] !== undefined) : []
for (const v of droppedVariables) delete process.env[v]
// Who the app is to Windows (identity.js), before anything opens: the window, the tray's notifications and the
// shortcuts the installer made are one app, so a pin holds the window and survives an update.
const APP_ID = appIdFrom(app.getAppPath())
claim(app, APP_ID)
// The new version, started again by an update (relaunch.js): it may start before the old one has quite gone.
const updated = justUpdated(process.argv, process.env)
delete process.env.APPIMAGE_SILENT_INSTALL

// Linux: Wayland natively in a Wayland session (X11 otherwise), and screen
// capture through PipeWire and the desktop portal rather than X11 grabs.
app.commandLine.appendSwitch('ozone-platform-hint', 'auto')
app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer')
client.registerSchemes()
// SLANDR_DATA_DIR: another data folder (its own instance list and storage), for tests and the spike.
if (process.env.SLANDR_DATA_DIR) app.setPath('userData', process.env.SLANDR_DATA_DIR)
// The app's own English dictionary, in place before the session starts (0.10.0 DA, decision 4: spelling.js)
spelling.placeDictionary()

// One running app: a second launch (a slandr:// link later) focuses it. Started by an update, the app waits a
// little for the old version to let go rather than quitting.
let locked = app.requestSingleInstanceLock()
if (!locked && !updated) app.quit()

/**
 * The repair for installs made before 0.9.18, once: the person's own
 * shortcuts to the app (the Start menu, the desktop, the taskbar's pins)
 * get the app's id where they carry Electron's old default, so a pin made
 * from the window holds the window again.
 */
function repairOnce() {
  const done = prefs.get().repairs?.aumid
  if (!repairDue({ platform: process.platform, packaged: app.isPackaged, done, id: APP_ID })) return
  const links = []
  const lnks = (dir, write, depth) => {
    let entries
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isFile() && e.name.toLowerCase().endsWith('.lnk')) links.push({ path: full, write })
      else if (e.isDirectory() && depth > 0) lnks(full, write, depth - 1)
    }
  }
  for (const f of shortcutFolders({ appData: app.getPath('appData'), desktop: app.getPath('desktop'), programData: process.env.ProgramData })) lnks(f.dir, f.write, 1)
  const results = repairShortcuts({
    links, exe: process.execPath, id: APP_ID,
    read: (link) => shell.readShortcutLink(link),
    write: (link, details) => shell.writeShortcutLink(link, 'update', details),
  })
  for (const r of results) updating.log(`identity: ${r.link}: ${r.result}${r.was !== undefined ? ` (was "${r.was}")` : ''}`)
  // Tells the shell the repaired shortcuts changed, so the Start menu and the taskbar may read them again
  const repaired = results.filter((r) => r.result === 'repaired').map((r) => r.link)
  if (repaired.length) {
    const notify = "Add-Type -Namespace Slandr -Name Shell -MemberDefinition '[DllImport(\"shell32.dll\", CharSet = CharSet.Unicode)] public static extern void SHChangeNotify(int e, uint f, string a, IntPtr b);'; foreach ($p in $env:SLANDR_REPAIRED.Split('|')) { [Slandr.Shell]::SHChangeNotify(0x2000, 0x0005, $p, [IntPtr]::Zero) }"
    try {
      spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', notify], { stdio: 'ignore', windowsHide: true, env: { ...process.env, SLANDR_REPAIRED: repaired.join('|') } })
        .on('error', () => {})
    } catch { /* the next sign-in reads them anyway */ }
  }
  updating.log(`identity: ${APP_ID}; ${results.filter((r) => r.result === 'repaired').length} of ${results.length} shortcuts to this app repaired`)
  // Tried again at the next start if a shortcut that should have been written wasn't
  if (repairComplete(results)) prefs.set('repairs', { ...(prefs.get().repairs ?? {}), aumid: APP_ID })
}

/**
 * What an instance's pages may use (0.10.0 DA, permissions.js): judged by the frame that asks. The microphone, camera
 * and screen are asked about once per instance (the answer kept in instances.json); anything from another page or
 * frame gets nothing.
 */
function setUpPermissions(ses) {
  const bound = (contents) => {
    const id = contents ? views.instanceIdOf(contents) : null
    const inst = id ? instances.get(id) : null
    return inst ? { id, origin: inst.origin, topUrl: contents.getURL() } : null
  }
  const media = asker({
    read: (id) => instances.get(id),
    ask: async (inst) => {
      const host = new URL(inst.origin).host
      const win = views.window()
      const box = {
        type: 'question', buttons: ['Allow', 'Don’t allow'], defaultId: 1, cancelId: 1, noLink: true,
        title: 'Slandr', message: `Let ${host} use your microphone, camera and screen?`,
        detail: `Calls on ${host} need them. You can change this in Settings → This computer.`,
      }
      if (win && !win.isVisible()) views.showWindow(inst.id)
      const { response } = await (win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box))
      const allowed = response === 0
      const now = instances.get(inst.id)
      if (now) instances.remember(now, { media: allowed ? 'allowed' : 'refused' })
      console.log(`permissions: microphone, camera and screen for ${host} ${allowed ? 'allowed' : 'not allowed'}`)
      return allowed
    },
  })
  /** For share.js: may this frame share the screen (asking if it's the first time)? */
  const mayCapture = (frame) => {
    let contents = null
    try { contents = frame ? webContents.fromFrame(frame) : null } catch { /* gone */ }
    const view = bound(contents)
    if (!view || !frame) return Promise.resolve(false)
    const verdict = judge({ permission: 'display-capture', origin: view.origin, topUrl: view.topUrl, requestingUrl: frame.url, isMainFrame: !frame.parent })
    return verdict === 'media' ? media(view.id) : Promise.resolve(verdict === 'grant')
  }
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const view = bound(contents)
    const verdict = view ? judge({ permission, origin: view.origin, topUrl: view.topUrl, requestingUrl: details?.requestingUrl, isMainFrame: details?.isMainFrame }) : 'refuse'
    if (verdict !== 'media') return callback(verdict === 'grant')
    media(view.id).then((yes) => callback(yes), () => callback(false))
  })
  // A check (device names, navigator.permissions) asks nothing: the microphone, camera and screen read as allowed only
  // once they are. Its origin comes as a URL ("https://kestrel.lan/"), and a check may carry no frame address.
  ses.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    const view = bound(contents)
    if (!view) return false
    const verdict = judge({ permission, origin: view.origin, topUrl: view.topUrl, requestingUrl: details?.requestingUrl ?? requestingOrigin, isMainFrame: details?.isMainFrame, embeddingOrigin: details?.embeddingOrigin })
    return verdict === 'grant' || (verdict === 'media' && mediaState(instances.get(view.id)) === 'allowed')
  })
  // Screen share: the picker in share.js, once mayCapture says yes.
  share.install(ses, { mayCapture })
}

/**
 * No service worker in the app (0.10.0 DA): the copy has none, and one an instance put there would answer for its
 * pages from then on. The handler refuses their scripts (client.js); any kept from an earlier version go at start, and
 * one that registers all the same goes at once.
 */
async function noServiceWorkers(ses) {
  const clear = (origin, why) => ses.clearStorageData({ origin, storages: ['serviceworkers'] })
    .then(() => { if (why) console.log(`client: a service worker for ${origin} ${why}; removed`); return true })
    .catch((err) => { console.error(`client: service workers for ${origin}:`, err); return false })
  ses.serviceWorkers.on('registration-completed', (_event, { scope }) => {
    let origin
    try { origin = new URL(scope).origin } catch { return }
    void clear(origin, 'registered')
  })
  // Any left by an older version are gone before a view loads (fix round 1: a worker answers its origin's loads itself,
  // before the app's handler); one that can't be removed, tried twice, keeps that instance's view closed (views.js)
  const kept = []
  for (const i of instances.list()) if (!(await clear(i.origin)) && !(await clear(i.origin))) kept.push(i.origin)
  views.workersChecked(kept)
  return kept
}

// A second launch: a slandr:// link handed over by the computer, or just a click on the app.
app.on('second-instance', (_event, argv) => {
  // During an update the old version stays out of the way (an AppImage's new version knocks while it waits for the lock)
  if (updating.updatingNow()) return
  const link = links.fromArgv(argv)
  if (link) void links.open(link)
  else views.showWindow()
})

// Quitting: a page with unsaved changes asks first (before-quit, below), and the window closes for real once it goes
function quit() {
  app.quit()
}

/**
 * Closing the window (board 10.6). What's chosen under This computer:
 * keep running in the tray (the default), or quit. Not chosen yet and in a
 * call: the page asks, and the answer can be kept. Without a tray, closing
 * quits. Hiding with a call running says so once.
 */
let saidHiding = false
async function closeWindow() {
  if (!tray.available()) return quit()
  let mode = prefs.get().closing?.mode
  const call = tray.callNow()
  if (!mode && call) {
    const contents = views.webContentsOf(call.instanceId)
    const answer = contents ? await askToClose(contents) : null
    if (!answer) return
    mode = answer.mode === 'quit' ? 'quit' : 'tray'
    if (answer.remember) prefs.set('closing', { mode })
  }
  if (mode === 'quit') return quit()
  views.hideWindow()
  if (call && !saidHiding && Notification.isSupported()) {
    saidHiding = true
    const note = new Notification({ title: 'Slandr keeps running in the tray', body: `You’re still in ${call.channel} on ${call.server}. Open or quit it from the tray icon.`, silent: true })
    note.on('click', () => views.showWindow(call.instanceId))
    note.show()
  }
}

app.whenReady().then(async () => {
  // A second launch that isn't an update quits (above) and does nothing more
  if (!locked && !updated) return
  if (!locked && !(locked = await waitForLock(() => app.requestSingleInstanceLock()))) { updating.log('updates: started again, but another Slandr is running; quitting'); return app.quit() }
  // A packaged app ignores the development switches (0.10.0 DA, env.js), and says which it was given
  for (const name of ignoredSwitches(app.isPackaged)) updating.log(`switches: ${name} is set, but only an app run from source reads it; ignored`)
  for (const s of droppedSwitches) updating.log(`switches: --${s} would let another program drive or watch the app; ignored`)
  for (const v of droppedVariables) updating.log(`switches: ${v} would let another program watch the app; ignored`)
  // The keys folder is the person's own (0.10.0 DA, DA-D6): 0700, its files 0600, for installs made before too
  keystore.tighten()
  // Spelling from the app's own English dictionary, never one downloaded (0.10.0 DA, decision 4), before any view
  spelling.setUp(session.defaultSession)
  setUpPermissions(session.defaultSession)
  client.installHandlers(session.defaultSession)
  const workersKept = noServiceWorkers(session.defaultSession)
  installBridge()
  // The share's sound on Windows 10 (0.10.2 win10-sound): the helper's first check, early, where it's wanted (share.js)
  share.setUpSound({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, switchValue: devSwitch('SLANDR_TEST_SHARE_SOUND', app.isPackaged), makeChannel: () => new MessageChannelMain() })
  // Zoom (0.9.16): the menu's items and the keys step through Appearance's zooms; and (0.9.19, part eleven) Help → Report
  // a problem…, which opens the dialog in the instance on screen (its page asks for nothing else of the shell)
  zoom.install({ reportProblem: () => { const cur = instances.current(); if (cur) { views.showWindow(cur.id); views.webContentsOf(cur.id)?.send('report-problem') } } })
  updating.setUp()
  // After an update: the note the old version left (the window's place, the instance and page), if it's fresh.
  const after = updating.readLeftNote()
  if (after) updating.log(`updates: started again${updated ? ' by the update' : ''} as ${app.getVersion()} (from ${after.from ?? '?'}), id ${process.platform === 'win32' ? APP_ID : '-'}`)
  else updating.clearStandIn()
  if (process.platform === 'win32' && app.isPackaged) updating.log(`identity: ${APP_ID}`)
  const bounds = after ? fitBounds(after.bounds, screen.getAllDisplays().map((d) => d.workArea)) : null
  // --hidden (the start at login, when asked to): only the tray until opened.
  views.createWindow(app.getVersion(), { hidden: process.argv.includes('--hidden') && !after, bounds, maximized: after?.maximized, fullScreen: after?.fullScreen })
  tray.create({
    open: (id) => views.showWindow(id),
    settings: () => { const cur = instances.current(); if (cur) { views.showWindow(cur.id); views.webContentsOf(cur.id)?.send('navigate', '/settings/computer') } },
    mute: (id) => views.webContentsOf(id)?.send('tray:action', 'mute'),
    deafen: (id) => views.webContentsOf(id)?.send('tray:action', 'deafen'),
    leave: (id) => views.webContentsOf(id)?.send('tray:action', 'leave'),
    quit: () => quit(),
  })
  views.onClose((event) => { event.preventDefault(); void closeWindow() })
  // SLANDR_INSTANCE (development, the spike; an app run from source only, env.js): that instance is added, or
  // refreshed, and shown.
  const devInstance = devSwitch('SLANDR_INSTANCE', app.isPackaged)
  if (devInstance) {
    const found = await instances.probe(devInstance)
    if (found.ok && !found.tooOld) instances.add(found)
    else console.error(`SLANDR_INSTANCE ${devInstance}: ${found.ok ? 'too old (' + found.version + ')' : found.reason}`)
  }
  links.register()
  links.setAsker(askAboutLink)
  // The instance and page that were on screen before an update, if it's still known
  if (after?.instanceId && instances.get(after.instanceId)) instances.setCurrent(after.instanceId)
  const current = instances.current()
  const at = after && current && after.instanceId === current.id && after.url ? pathOn(after.url, current.origin) : undefined
  // (the start's service-worker cleanup first: views.js loads no instance before it)
  await workersKept
  // (a removal a crash cut short is finished first: bridge.js)
  await finishRemovals().catch((err) => console.error('bridge: finishing removals:', err?.message ?? err))
  const view = current ? views.show(current.id, { at }) : views.showWelcome()
  // What each instance's client build says of itself (0.10.0 P1, marker.js), read again in the background once the
  // first page has loaded (the one on screen reads its own as it loads: views.js); not beside that first load, whose
  // answer from the app's handler then sometimes failed in Electron's own fetch as it was first set up
  const readMarkers = () => { for (const inst of instances.list()) void instances.refreshClient(inst) }
  if (view?.webContents?.isLoading()) view.webContents.once('did-stop-loading', readMarkers)
  else setImmediate(readMarkers)
  if (after) {
    // The window is up: the note goes, and with it the stand-in that kept the window's place (updating.js)
    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      updating.done()
      const w = views.window()
      updating.log(`updates: open again on ${current ? updating.forLog(current.origin + (at ?? '/')) : 'the welcome page'}, the window at ${JSON.stringify(w?.getNormalBounds() ?? null)}${w?.isMaximized() ? ' (maximized)' : ''}`)
    }
    if (view?.webContents && view.webContents.isLoading()) view.webContents.once('did-stop-loading', finish)
    else finish()
    setTimeout(finish, 15000)
  }
  // Windows: the person's own shortcuts carry the app's id (once, for installs made before 0.9.18)
  try { repairOnce() } catch (err) { updating.log(`identity: the repair failed: ${err?.message ?? err}`) }
  updater.start()
  // Started by a slandr:// link.
  const link = links.fromArgv(process.argv)
  if (link) void links.open(link)
  // Global shortcuts: what's stored, bound the way this desktop allows.
  void shortcuts.apply().then((st) => console.log(`shortcuts: ${st.how}${st.error ? ' (' + st.error + ')' : ''}`))
  // The spike's self-test (SLANDR_SPIKE_OUT set, an app run from source): drives the page through a
  // call and writes a report. Not part of the app.
  if (devSwitch('SLANDR_SPIKE_OUT', app.isPackaged) && current) (await import('../spike/driver.js')).drive({ webContents: view.webContents })
})

// An update that failed before its quit began keeps the app (updating.js): its window comes back instead. Any other
// quit (the tray, the menu, the window with closing set to quit, the system) first asks about unsaved changes
// (0.9.18, views.js): held, it waits for the answer and starts again on "Quit without saving".
app.on('before-quit', (event) => {
  if (!updating.updatingNow() && !views.leavingNow() && (views.anyHolding() || views.askingNow())) {
    event.preventDefault()
    // (a second Quit while the question is up waits for that answer)
    if (!views.askingNow()) void views.mayLeaveAll('quit').then((go) => { if (go) app.quit() })
    return
  }
  // A quit refused after all (an update that failed before its quit began) asks again next time
  if (updating.quitStarting(event) !== 'kept') views.letClose()
  else views.stayAfterAll()
})
app.on('will-quit', () => { shortcuts.close(); tray.destroy(); updater.stop(); share.stopSound() })
// The window closes only to the tray (above); a last window closing for real means quitting.
app.on('window-all-closed', () => app.quit())
