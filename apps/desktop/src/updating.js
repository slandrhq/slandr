// Updating, the way it looks (0.9.18): when an update installs, the app's
// window gives way to a small window of the app's own, in the page's colors
// like the screen share picker, with the mark, "Updating Slandr to 0.9.18…"
// and a spinner, where the window was. Nothing of the installer shows: it
// runs silently (relaunch.js says what electron-builder does with that). On
// Windows the app must quit before its files can be replaced, so a stand-in
// (updating/splash.ps1) takes the small window's place for that time. The
// new version opens where the old one was, on the same instance and page,
// from a note the old one leaves (relaunch.json in the data folder), and
// removes the note once its window is up, which tells the stand-in to go.
import { BrowserWindow, app, ipcMain, screen } from 'electron'
import { spawn } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as views from './views.js'
import * as instances from './instances.js'
import { createRun, forLog, note, readNote, withTimeout } from './relaunch.js'
import { appIdFrom } from './identity.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const PRELOAD = path.join(here, 'updating', 'preload.cjs')
const isWindows = process.platform === 'win32'
const SIZE = { width: 380, height: 232 }
// How long the stand-in may take to come up before the install goes ahead without it
const STAND_IN_WAIT_MS = 8000

const noteFile = () => path.join(app.getPath('userData'), 'relaunch.json')
// The stand-in's temp folder, one per build (a test build beside the real app has its own)
const standInDir = () => path.join(app.getPath('temp'), `slandr-updating-${appIdFrom(app.getAppPath())}`)
export { forLog }
const HEX = /^#[0-9a-f]{6}$/i

/** A line in the updates log (the logs folder: %APPDATA%\Slandr\logs, ~/.config/Slandr/logs): what an update did, for when it didn't. */
export function log(line) {
  console.log(line)
  try {
    const dir = app.getPath('logs')
    mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'updates.log')
    // Kept small: started afresh past 512 KB
    try { if (statSync(file).size > 512 * 1024) rmSync(file) } catch { /* not there yet */ }
    appendFileSync(file, `${new Date().toISOString()} ${line}\n`)
  } catch { /* no log, then */ }
}
export const logFile = () => path.join(app.getPath('logs'), 'updates.log')

let pending = null

/** Where the small window goes: centered over the app's window, on its display. */
function placeOver(win) {
  const b = win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() ? win.getBounds() : null
  const area = (b ? screen.getDisplayMatching(b) : screen.getPrimaryDisplay()).workArea
  const c = b ?? area
  const x = Math.round(Math.min(Math.max(c.x + (c.width - SIZE.width) / 2, area.x), area.x + area.width - SIZE.width))
  const y = Math.round(Math.min(Math.max(c.y + (c.height - SIZE.height) / 2, area.y), area.y + area.height - SIZE.height))
  return { x, y }
}

/** The note for the new version: the window's place and size, and the instance and page on screen. */
function leaveNote(to) {
  const win = views.window()
  const current = instances.current()
  const contents = current ? views.webContentsOf(current.id) : null
  const record = note({
    version: app.getVersion(), to,
    bounds: win && !win.isDestroyed() ? win.getNormalBounds() : null,
    maximized: win?.isMaximized(), fullScreen: win?.isFullScreen(),
    instanceId: current?.id, url: contents && !contents.isDestroyed() ? contents.getURL() : null,
  })
  try { writeFileSync(noteFile(), JSON.stringify(record, null, 2)) } catch (err) { log(`updates: couldn't leave the note: ${err?.message ?? err}`) }
  return record
}

/** The note the old version left, if this start follows an update (fresh and well formed), or null. Kept until done() removes it. */
export function readLeftNote() {
  try { return readNote(JSON.parse(readFileSync(noteFile(), 'utf8'))) } catch { return null }
}

/** The new version's window is up: the note goes, and with it the stand-in. */
export function done() {
  try { rmSync(noteFile(), { force: true }) } catch { /* fine */ }
}

/** The stand-in (Windows): the small window's picture at its place, until the new version opens. Resolves once it shows, or after a wait. */
async function standIn(win, spinner, installer, admin) {
  const dir = standInDir()
  mkdirSync(dir, { recursive: true })
  const script = path.join(dir, 'splash.ps1')
  const image = path.join(dir, 'card.png')
  const ready = path.join(dir, 'ready')
  rmSync(ready, { force: true })
  // Out of the app's archive, so nothing holds a file in the app's folder while the installer replaces it
  writeFileSync(script, readFileSync(path.join(here, 'updating', 'splash.ps1')))
  win.webContents.send('updating:spinner', false)
  await new Promise((r) => setTimeout(r, 120))
  // A capture that never answers mustn't hold the install up: past the wait, it goes ahead without a stand-in
  const picture = await withTimeout(win.webContents.capturePage(), STAND_IN_WAIT_MS + 2000, null)
  if (win.isDestroyed()) return false
  win.webContents.send('updating:spinner', true)
  if (!picture || picture.isEmpty()) { log('updates: no picture of the window for the stand-in; installing without it'); return false }
  writeFileSync(image, picture.toPNG())
  // The picture is in physical pixels; so are the stand-in's place and the spinner's
  const scale = picture.getSize().width / win.getContentBounds().width
  const at = screen.dipToScreenRect(win, win.getContentBounds())
  const theme = views.themeColors()
  const dark = views.isDark()
  const size = picture.getSize()
  const n = (v) => (Number.isFinite(v) ? Math.round(v) : 0)
  const config = path.join(dir, 'splash.json')
  writeFileSync(config, JSON.stringify({
    image, x: n(at.x), y: n(at.y), width: size.width, height: size.height,
    spinX: n(spinner.x * scale), spinY: n(spinner.y * scale), spinSize: n(spinner.size * scale),
    accent: HEX.test(theme?.accent ?? '') ? theme.accent : (dark ? '#e3a8cb' : '#7b1b4e'), paper: HEX.test(theme?.paper ?? '') ? theme.paper : (dark ? '#1f1f1f' : '#f6f3ec'),
    marker: noteFile(), ready, installer: installer ? path.basename(installer) : '', app: process.execPath, log: logFile(),
    // Installed for everyone: Windows asks first, and while it does only electron-updater's elevate.exe is running
    admin: !!admin, elevate: path.join(process.resourcesPath ?? '', 'elevate.exe'),
  }, null, 2))
  log(`updates: the stand-in at ${n(at.x)},${n(at.y)} ${size.width}x${size.height}`)
  // Two steps, because a PowerShell started detached (no console) exits without running anything, and one that isn't
  // detached is ended with the app (Node keeps its children in a job that closes when it quits): a short-lived
  // PowerShell starts the stand-in hidden with Start-Process, which leaves that job, and ends. The paths go by the
  // environment, so nothing in them needs quoting twice.
  const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const launch = "Start-Process -FilePath $env:SLANDR_SPLASH_PS -WindowStyle Hidden -ArgumentList ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"' + $env:SLANDR_SPLASH_SCRIPT + '\" -Config \"' + $env:SLANDR_SPLASH_CONFIG + '\"')"
  try {
    const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', launch], {
      cwd: dir, stdio: 'ignore', windowsHide: true,
      env: { ...process.env, SLANDR_SPLASH_PS: powershell, SLANDR_SPLASH_SCRIPT: script, SLANDR_SPLASH_CONFIG: config },
    })
    child.on('error', (err) => log(`updates: no stand-in: ${err?.message ?? err}`))
    child.on('exit', (code) => { if (code) log(`updates: the stand-in's launcher ended with ${code}`) })
  } catch (err) { log(`updates: no stand-in: ${err?.message ?? err}`); return false }
  const until = Date.now() + STAND_IN_WAIT_MS
  while (Date.now() < until) {
    try { statSync(ready); return true } catch { /* not yet */ }
    await new Promise((r) => setTimeout(r, 100))
  }
  log('updates: the stand-in took too long; installing without it')
  return false
}

/**
 * Shows the small window, leaves the note, puts the stand-in up (Windows),
 * then calls `install()`, which quits the app. `installer`: the downloaded
 * installer's path, which the stand-in watches; `admin`: Windows will ask
 * first. The run's steps and their failures are createRun's (relaunch.js).
 */
export function begin({ version, installer, admin = false, install }) {
  if (pending) return false
  const main = views.window()
  const record = leaveNote(version)
  log(`updates: updating ${record.from} to ${version}, the window at ${JSON.stringify(record.bounds)}${record.maximized ? ' (maximized)' : ''}, on ${record.url ? forLog(record.url) : 'the welcome page'}`)
  const dark = views.isDark()
  const paper = views.themeColors()?.paper
  const win = new BrowserWindow({
    ...SIZE, ...placeOver(main), useContentSize: true, show: false, frame: false, resizable: false,
    minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: false, alwaysOnTop: true,
    title: 'Updating Slandr', icon: path.join(here, '../assets/icon.png'),
    backgroundColor: HEX.test(paper ?? '') ? paper : (dark ? '#1f1f1f' : '#f6f3ec'),
    webPreferences: { preload: PRELOAD, sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  const run = createRun({
    standIn: isWindows ? (spinner) => standIn(win, spinner, installer, admin).catch((err) => { log(`updates: no stand-in: ${err?.message ?? err}`); return false }) : null,
    standInWaitMs: STAND_IN_WAIT_MS,
    install: () => {
      // Still this run's turn (a run that failed meanwhile, or a newer one, doesn't install)
      if (pending?.run !== run) throw new Error('this update was already given up')
      views.letClose()
      install()
    },
    onFail: (reason) => giveUp(run, reason),
    // An install error after the quit began: the quit can't be stopped, so the app is started again after it
    relaunch: (reason) => {
      log(`updates: the install failed as the app was quitting (${reason}); starting it again`)
      try { app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE } : undefined) } catch { /* the stand-in starts it on Windows */ }
    },
  })
  pending = { win, version, run }
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const onReady = (event, spinner) => {
    if (win.isDestroyed() || event.sender !== win.webContents) return
    ipcMain.off('updating:ready', onReady)
    const s = spinner && ['x', 'y', 'size'].every((k) => Number.isFinite(spinner[k])) ? spinner : null
    // A moment on screen before anything goes, so it reads as a step rather than a flicker
    setTimeout(() => void run.go(s), 700)
  }
  ipcMain.on('updating:ready', onReady)
  win.on('closed', () => ipcMain.off('updating:ready', onReady))
  // Shown once the page is in (ready-to-show never fires for a hidden window on Wayland); the app's window steps back.
  win.webContents.once('did-finish-load', () => {
    if (win.isDestroyed()) return
    win.show()
    main?.hide()
  })
  // Never stuck on the small window: if the page doesn't answer, the install goes ahead
  setTimeout(() => void run.go(null), 6000)
  void win.loadURL('slandr-app://updating/')
  return true
}

/** The run failed: the small window goes, the app's window comes back, the note goes (and with it a stand-in). */
function giveUp(run, reason) {
  const p = pending
  if (!p || p.run !== run) return
  pending = null
  log(`updates: the install didn't go ahead: ${reason}`)
  done()
  views.holdClose()
  if (!p.win.isDestroyed()) p.win.close()
  views.showWindow()
}

/** Whether an update is under way (a second launch is then ignored, an AppImage's new version among them). */
export const updatingNow = () => !!pending
/** The app is about to quit (before-quit): refused for an update that failed before the quit began. */
export const quitStarting = (event) => pending?.run.quitStarting(event)
/** The updater reported an error: only an error after the install began is the run's. */
export const installError = (reason) => (pending ? pending.run.installError(reason) : 'no update under way')

/** For the page: what's going in, and the colors. */
export function setUp() {
  ipcMain.handle('updating:open', (event) => {
    if (!pending || event.sender !== pending.win.webContents) return null
    return { version: pending.version, dark: views.isDark(), theme: views.themeColors(), platform: process.platform }
  })
}

/** The temp folder the stand-in ran from, left from the last update: cleared on a later start that isn't one. */
export function clearStandIn() {
  try { rmSync(standInDir(), { recursive: true, force: true }) } catch { /* in use, or gone */ }
}
