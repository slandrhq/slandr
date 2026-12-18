// Installing an update and opening again where you were (0.9.18): what the
// updater is asked to do, and the note the old version leaves for the new
// one (the window's place and size, the instance and page on screen). Plain
// Node, no Electron, so it's tested anywhere (test/relaunch.test.mjs);
// updating.js does the rest with Electron.
//
// What electron-builder's pieces do with it (read in their sources, 26.15 / 6.8):
// - quitAndInstall(isSilent, isForceRunAfter) runs the downloaded installer
//   with `--updated`, plus `/S` when silent and `--force-run` when it should
//   start the app after; with neither, the assisted installer shows its
//   pages (the "Windows' grey pages" this replaces) and starts nothing.
// - `--updated` is what keeps the shortcuts: the installer passes
//   `--keep-shortcuts` to the old version's uninstaller and leaves the Start
//   menu and desktop shortcuts as they are (installUtil.nsh,
//   setIsTryToKeepShortcuts: with allowToChangeInstallationDirectory only an
//   update keeps them; a new installer run by hand makes them again and
//   unpins them). The folder is the one in the registry (InstallLocation).
// - Silent with `--force-run`, the installer starts the app through the
//   Start menu shortcut with `--updated` (installSection.nsh, StartApp).
// - An AppImage is replaced in place and started again with
//   APPIMAGE_SILENT_INSTALL=true in its environment (AppImageUpdater.js).
// - An install for everyone (Program Files) needs an administrator: a silent
//   installer doesn't ask for it by itself (the install-mode page that would
//   is skipped), so the updater is told to start it through elevate.exe,
//   and Windows asks once (NsisUpdater.js, isAdminRightsRequired).

/** The note's lifetime: a note older than this is from an update that never came back, and is ignored. */
export const NOTE_MAX_AGE_MS = 10 * 60 * 1000

/** Whether this start is the new version, started again by the update. */
export function justUpdated(argv, env) {
  return argv.includes('--updated') || env.APPIMAGE_SILENT_INSTALL === 'true'
}

/**
 * Installs what's downloaded: silently, starting the app again after.
 * `needsAdmin` (installed for everyone): the installer is started through
 * elevate.exe, so Windows asks once instead of the install failing.
 * Returns what was asked, for the log.
 */
export function installUpdate(updater, { needsAdmin = false } = {}) {
  let admin = false
  if (needsAdmin) {
    // electron-updater reads the flag from the downloaded file's record (latest.yml's isAdminRightsRequired, which
    // electron-builder writes only for a per-machine-only installer); an install for everyone made with the
    // assisted installer needs it too
    const info = updater.downloadedUpdateHelper?.downloadedFileInfo
    if (info) { info.isAdminRightsRequired = true; admin = true }
  }
  updater.quitAndInstall(true, true)
  return { silent: true, runAfter: true, admin }
}

/** Whether an update may also install by itself when the app quits: not where Windows would have to ask first, with no window left to say why. */
export const installOnQuit = (needsAdmin) => !needsAdmin

/** The note for the new version. */
export function note({ version, to, bounds, maximized, fullScreen, instanceId, url, now = Date.now() }) {
  return { at: now, from: version, to, bounds, maximized: !!maximized, fullScreen: !!fullScreen, instanceId: instanceId ?? null, url: url ?? null }
}

const finite = (n) => typeof n === 'number' && Number.isFinite(n)

/** The note, if it's one to follow: fresh, and well formed. Null otherwise. */
export function readNote(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null
  if (!finite(raw.at) || now - raw.at > NOTE_MAX_AGE_MS || raw.at - now > 60000) return null
  const b = raw.bounds
  const bounds = b && ['x', 'y', 'width', 'height'].every((k) => finite(b[k])) && b.width > 0 && b.height > 0
    ? { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) } : null
  return {
    at: raw.at, from: typeof raw.from === 'string' ? raw.from : null, to: typeof raw.to === 'string' ? raw.to : null,
    bounds, maximized: raw.maximized === true, fullScreen: raw.fullScreen === true,
    instanceId: typeof raw.instanceId === 'string' ? raw.instanceId : null, url: typeof raw.url === 'string' ? raw.url : null,
  }
}

/**
 * The window's place, if it's still on a screen (one may have been unplugged
 * meanwhile): enough of it on one of `areas` (the displays' work areas) to
 * grab, and no bigger than that display. Null: let the window open where it
 * usually does.
 */
export function fitBounds(bounds, areas, { minWidth = 640, minHeight = 480 } = {}) {
  if (!bounds || !areas?.length) return null
  const overlap = (a) => Math.max(0, Math.min(bounds.x + bounds.width, a.x + a.width) - Math.max(bounds.x, a.x)) * Math.max(0, Math.min(bounds.y + bounds.height, a.y + a.height) - Math.max(bounds.y, a.y))
  const best = areas.reduce((m, a) => (overlap(a) > overlap(m) ? a : m), areas[0])
  if (overlap(best) < 100 * 60) return null
  const width = Math.max(minWidth, Math.min(bounds.width, best.width))
  const height = Math.max(minHeight, Math.min(bounds.height, best.height))
  const x = Math.min(Math.max(bounds.x, best.x), best.x + best.width - Math.min(width, best.width))
  const y = Math.min(Math.max(bounds.y, best.y), best.y + best.height - Math.min(height, best.height))
  return { x, y, width, height }
}

/** A page's address for the log: its origin and path, never a query or a hash (a reset link's token lives there). */
export function forLog(url) {
  try { const u = new URL(url); return u.origin + u.pathname } catch { return 'an unknown page' }
}

/** The page to open again: only a path on the instance's own origin (anything else opens its front page). */
export function pathOn(url, origin) {
  try {
    const u = new URL(url)
    return u.origin === origin ? u.pathname + u.search + u.hash : '/'
  } catch { return '/' }
}

/** A promise's value, or `fallback` once `ms` pass without one (a capture or a stand-in that never answers). */
export function withTimeout(promise, ms, fallback, timers = globalThis) {
  return new Promise((resolve) => {
    const t = timers.setTimeout(() => resolve(fallback), ms)
    Promise.resolve(promise).then((v) => { timers.clearTimeout(t); resolve(v) }, () => { timers.clearTimeout(t); resolve(fallback) })
  })
}

/** The new version started by an update: tries the single-instance lock again while the old version lets go. */
export async function waitForLock(tryLock, { tries = 40, delayMs = 250, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let i = 0; i < tries; i++) {
    await sleep(delayMs)
    if (tryLock()) return true
  }
  return false
}

/**
 * One update's run, from the small window to the quit (updating.js drives it
 * with Electron's pieces): `go()` puts the stand-in up (never waiting on it
 * longer than `standInWaitMs` + 2 s), then installs, once, and only while
 * this run is still the live one. An install error before install() began
 * isn't this run's; one before the quit started fails the run (the quit is
 * then refused in quitStarting()); one after the quit started can't stop it,
 * so the app is started again. Phases: showing → installing → quitting, or
 * failed.
 */
export function createRun({ install, standIn = null, standInWaitMs = 8000, stillHereMs = 15000, onFail, relaunch, timers = globalThis }) {
  let phase = 'showing'
  let started = false
  const run = {
    get phase() { return phase },
    /** Stand-in (if any), then the install. Resolves with whether install() was called. */
    async go(spinner) {
      if (started || phase !== 'showing') return false
      started = true
      if (standIn && spinner) await withTimeout(standIn(spinner), standInWaitMs + 2000, false, timers)
      if (phase !== 'showing') return false
      phase = 'installing'
      try { install() } catch (err) { run.fail(String(err?.message ?? err)); return false }
      // The install quits the app at once; still here a while later, it didn't happen
      timers.setTimeout(() => { if (phase === 'installing') run.fail('the app was still running after the install began') }, stillHereMs)
      return true
    },
    /** The app is about to quit (before-quit): refused for a run that failed, so its window can come back. */
    quitStarting(event) {
      if (phase === 'failed') { event?.preventDefault?.(); return 'kept' }
      if (phase === 'installing') phase = 'quitting'
      return 'quitting'
    },
    /** The updater reported an error. */
    installError(reason) {
      if (phase === 'showing') return 'not this run'
      if (phase === 'installing') { run.fail(reason); return 'failed' }
      if (phase === 'quitting') { relaunch(reason); return 'started again' }
      return 'ignored'
    },
    fail(reason) {
      if (phase === 'failed' || phase === 'quitting') return false
      phase = 'failed'
      onFail(reason)
      return true
    },
  }
  return run
}
