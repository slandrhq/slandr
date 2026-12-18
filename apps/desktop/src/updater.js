// Updates (0.9.7, board 10.11): the app checks for a new release a little
// after it starts and every six hours, downloads it in the background when
// the preference says so (the default), and tells the pages: a strip offers
// to restart, and This computer shows the state. The releases come from one
// fixed address (electron-builder.yml's publish settings: latest.yml,
// latest-linux.yml and their signatures, signed by scripts/upload.mjs,
// naming the packages), never from the instance the app is signed in to; or
// from SLANDR_UPDATE_URL, another such folder, for trying it out (in an app run from source only, since 0.10.0 DA). Only a packaged app updates; in development nothing runs.
// An AppImage and the Windows installer update themselves. A .deb downloads
// the new .deb (checked the same way) and, when the app quits or restarts,
// installs it with dpkg through pkexec or sudo, which asks for the computer's
// password (electron-updater's DebUpdater).
//
// From 1.0.0 the built-in feed is https://slandr.dev/desktop, open to anyone, and its update files name the packages
// by absolute URL on Slandr's GitHub release (electron-updater takes an absolute url as it is, and follows the release's
// redirect). Nothing goes with the requests but electron-updater's own headers: no session, no cookies, no per-install
// id (updateSession.js), so requestHeaders stays null, and electron-updater adds ?noCache=<time> to the update file and
// its .sig. 0.9.21 to 0.10.x sent the app's slandr.app session to that folder; a 401 is now an ordinary error.
//
// Signed (0.10.0 K10): every update file, from the built-in folder or SLANDR_UPDATE_URL, must carry a signature by a key
// in updateKeys.js, newer than the last one this install took and than the app's own build, and under 120 days old;
// otherwise nothing is downloaded, the log says why and This computer says so (state.unverified: the reason). There is
// no "install anyway": for an unsigned file the way out is the Install page, by hand. updateProvider.js has the checks.
// A refused check is logged once (the error event's line; check() doesn't log the same error again).
//
// Installing (0.9.18): silently, starting the app again after, into the same
// folder with the shortcuts and the taskbar pin left alone, behind the app's
// own "Updating Slandr" window (updating.js; relaunch.js has what
// electron-builder does with each piece). An install for everyone (Program
// Files) needs an administrator, so Windows asks once, and such an install
// doesn't also install by itself on quitting.
import { app } from 'electron'
import { EventEmitter } from 'node:events'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import * as prefs from './prefs.js'
import { installOnQuit, installUpdate } from './relaunch.js'
import * as updating from './updating.js'
import { feedUrl as feedFrom, hostOf, withoutInstallId } from './updateSession.js'
import { devEnv, devSwitch } from './env.js'
import { UPDATE_KEYS } from './updateKeys.js'
import { validSignedAt } from './updateSignature.js'

// Where this app looks (updateSession.js): SLANDR_UPDATE_URL only in an app run from source (0.10.0 DA, env.js), else the
// built-in folder
const feedUrl = () => feedFrom(devEnv(app.isPackaged))

export const events = new EventEmitter()
let autoUpdater = null
let state = { status: 'idle', version: null, progress: null, error: null, checkedAt: null, current: app.getVersion(), admin: false, unverified: null, stale: null, feedHost: null }
let timer = null
// The last error the updater's error event put in the state: check() and download() don't set (and log) it twice
let reported = null

const auto = () => prefs.get().updates?.auto !== false

function setState(change) {
  const was = state.status
  state = { ...state, ...change }
  // The log keeps the steps, not every percent of a download
  if (state.status === 'downloading' && was === 'downloading') return void events.emit('state', state)
  updating.log(`updates: ${state.status}${state.version ? ' ' + state.version : ''}${state.progress != null ? ' ' + state.progress + '%' : ''}${state.error ? ' (' + state.error + ')' : ''}`)
  events.emit('state', state)
}
export const getState = () => state

/**
 * Whether installing here needs an administrator (Windows, installed for
 * everyone in Program Files): the app's own folder can't be written to.
 */
function needsAdmin() {
  if (process.platform !== 'win32' || !app.isPackaged) return false
  const probe = path.join(path.dirname(process.execPath), `.slandr-write-check-${process.pid}`)
  try {
    writeFileSync(probe, '')
    rmSync(probe, { force: true })
    return false
  } catch { return true }
}

/**
 * An error as the state has it: a refused update file (0.10.0 K10) carries its reason, the feed's host and, when it was
 * too old, its age in days. Anything else (a 401 included, since 1.0.0) is its words alone.
 */
const failed = (err) => ({
  status: 'error', error: String(err?.message ?? err),
  unverified: typeof err?.unverified === 'string' ? err.unverified : null, stale: Number.isInteger(err?.days) ? err.days : null,
  feedHost: typeof err?.unverified === 'string' ? hostOf(feedUrl()) : null,
})

/** When this app was built (package.mjs writes it into the packaged package.json), or null (a development run). */
function builtAt() {
  try {
    const at = JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')).slandrBuiltAt
    return validSignedAt(at) ? at : null
  } catch { return null }
}

/** A verified update file's age in days past the warning (updateProvider.js), for This computer; else null. */
const staleOf = (info, SIGNED) => (Number.isInteger(info?.[SIGNED]?.stale) ? info[SIGNED].stale : null)

// One load at a time (the first check and a "Check now" can meet): a failed one is tried again at the next check
let loading = null
const load = () => (loading ??= setUp().catch((err) => { loading = null; throw err }))

async function setUp() {
  // The signed provider first, and the updater kept only once its feed is set: if either fails, there is no updater
  // (every check is an error), never electron-updater's own unverified one
  const { SIGNED, SignedProvider, TRUST_FILE, floorFor, raiseFloor, readTrust } = await import('./updateProvider.js')
  const mod = await import('electron-updater')
  const u = (mod.default ?? mod).autoUpdater
  // No per-install id on its requests (fix round 1, B2): electron-updater's x-user-staging-id is for staged rollouts,
  // which Slandr doesn't use (updateSession.js)
  withoutInstallId(u)
  u.autoDownload = false
  const admin = needsAdmin()
  state = { ...state, admin }
  u.autoInstallOnAppQuit = installOnQuit(admin)
  // electron-updater's own lines go to the updates log too: the installer's arguments, and why something failed
  const line = (level) => (msg) => updating.log(`updater ${level}: ${msg}`)
  u.logger = { info: line('info'), warn: line('warn'), error: line('error'), debug: () => {} }
  // Every feed is verified (0.10.0 K10), the built-in one (app-update.yml's url, updateSession.js) and SLANDR_UPDATE_URL
  const trustPath = path.join(app.getPath('userData'), TRUST_FILE)
  const built = builtAt()
  if (app.isPackaged && !built) updating.log('updates: this build has no build time (slandrBuiltAt), so only the newest file taken is the floor')
  u.allowDowngrade = false
  u.allowPrerelease = false
  u.setFeedURL({ provider: 'custom', updateProvider: SignedProvider, url: feedUrl(), signed: { keys: UPDATE_KEYS, trustPath, builtAt: built, log: (msg) => updating.log(`updates: ${msg}`) } })
  u.on('checking-for-update', () => setState({ status: 'checking', error: null, unverified: null, stale: null, feedHost: null }))
  u.on('update-not-available', (info) => setState({ status: 'none', checkedAt: Date.now(), stale: staleOf(info, SIGNED) }))
  u.on('update-available', (info) => {
    setState({ status: 'available', version: info.version, checkedAt: Date.now(), stale: staleOf(info, SIGNED) })
    if (auto()) void u.downloadUpdate().catch((err) => { if (err !== reported) setState(failed(err)) })
  })
  u.on('download-progress', (p) => setState({ status: 'downloading', progress: Math.round(p.percent) }))
  u.on('update-downloaded', (info) => {
    // The package arrived and matched the signed file: its time signed is now the floor for that file (never past this
    // computer's own time: updateProvider.js, raiseFloor)
    const signed = info?.[SIGNED]
    if (signed) {
      try {
        if (raiseFloor(trustPath, { file: signed.file, signedAt: signed.signedAt, key: signed.key, version: info.version, now: Date.now() })) {
          const floor = floorFor(readTrust(trustPath), signed.file)
          updating.log(`updates: newest taken for ${signed.file} is now ${floor}${floor !== signed.signedAt ? ` (signed ${signed.signedAt}, after this computer's time)` : ''}`)
        }
      } catch (err) { updating.log(`updates: couldn't keep the newest time taken (${err?.message ?? err})`) }
    }
    setState({ status: 'ready', version: info.version, progress: 100 })
  })
  u.on('error', (err) => {
    reported = err
    setState({ ...failed(err), checkedAt: Date.now() })
    // An install that failed to start (only an error after it began counts): the app's window comes back, or,
    // with the quit already under way, the app starts again after it
    const said = updating.installError(String(err?.message ?? err))
    if (updating.updatingNow() || said === 'started again') updating.log(`updates: an error during the update: ${said}`)
  })
  autoUpdater = u
  return u
}

/** Looks for a new release now. */
export async function check() {
  if (!app.isPackaged && !devSwitch('SLANDR_UPDATE_URL', app.isPackaged)) { setState({ status: 'none', checkedAt: Date.now() }); return state }
  try {
    const u = await load()
    if (!app.isPackaged) u.forceDevUpdateConfig = true
    await u.checkForUpdates()
  } catch (err) {
    if (err !== reported) setState({ ...failed(err), checkedAt: Date.now() })
  }
  return state
}

/** Downloads what check() found, when the preference didn't already. */
export async function download() {
  if (!autoUpdater || state.status !== 'available') return state
  try {
    await autoUpdater.downloadUpdate()
  } catch (err) { if (err !== reported) setState(failed(err)) }
  return state
}

/**
 * Installs what's downloaded: the "Updating Slandr" window, then the quiet
 * install, which quits the app and starts the new version where it was.
 */
export function restart() {
  if (!autoUpdater || state.status !== 'ready') return false
  const u = autoUpdater
  return updating.begin({
    version: state.version,
    installer: u.installerPath ?? null,
    admin: state.admin,
    install: () => {
      const asked = installUpdate(u, { needsAdmin: state.admin })
      updating.log(`updates: installing ${state.version} silently, starting again after${asked.admin ? ', through elevate.exe (installed for everyone: Windows asks)' : ''}`)
    },
  })
}

/** The checks: ten seconds after the start, then every six hours. */
export function start() {
  setTimeout(() => void check(), 10000)
  timer = setInterval(() => void check(), 6 * 60 * 60 * 1000)
}

export function stop() { if (timer) clearInterval(timer) }
