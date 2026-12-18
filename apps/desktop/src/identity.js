// Who the app is to Windows (0.9.18): its AppUserModelID. Windows groups a
// window under a taskbar pin, a Start menu entry and its notifications by
// this id, and electron-builder's installer stamps it on the shortcuts it
// makes (WinShell::SetLnkAUMI with the appId). Until 0.9.18 the app never
// set it, so Electron used its own default, "electron.app.Slandr": the window
// and the installer's shortcuts were two apps to Windows, and a pin made from
// the window carried the default. Set before anything opens, the window, the
// tray's notifications and the shortcuts are one app.
//
// Plain Node here (no Electron), so the repair's logic is tested anywhere
// (test/identity.test.mjs); main.js hands it Electron's pieces.
import { readFileSync } from 'node:fs'
import path from 'node:path'

/** electron-builder.yml's appId: what the installer stamps on the shortcuts. */
export const DEFAULT_ID = 'app.slandr.Slandr'
/** The id Electron used before 0.9.18, from the product name (Electron's "electron.app.$1"). */
export const legacyIdOf = (productName) => `electron.app.${productName}`

/**
 * The app's id: package.json's `slandrAppId` when the package carries one
 * (scripts/package.mjs writes it from electron-builder.yml, so a test build
 * with its own appId has its own id), the default otherwise.
 */
export function appIdFrom(appPath) {
  try {
    const pkg = JSON.parse(readFileSync(path.join(appPath, 'package.json'), 'utf8'))
    if (typeof pkg.slandrAppId === 'string' && /^[\w.-]{1,128}$/.test(pkg.slandrAppId)) return pkg.slandrAppId
  } catch { /* the default */ }
  return DEFAULT_ID
}

/** Sets the id on Windows (Electron's app, or a stand-in in the test). Returns whether it was set. */
export function claim(app, id, platform = process.platform) {
  if (platform !== 'win32') return false
  app.setAppUserModelId(id)
  return true
}

/**
 * Where shortcuts to the app may be: the person's own Start menu, taskbar
 * pins and desktop (`write: true`), and the Start menu for everyone, where
 * the installer's shortcut is when installed for everyone. That one is
 * already right (the installer stamps the id), and the repair never writes
 * there, elevated or not: it's read and reported only.
 */
export function shortcutFolders({ appData, desktop, programData }) {
  const folders = [
    { dir: path.win32.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), write: true },
    { dir: path.win32.join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar'), write: true },
  ]
  if (desktop) folders.push({ dir: desktop, write: true })
  if (programData) folders.push({ dir: path.win32.join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), write: false })
  return folders
}

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase()

/**
 * The repair for installs made before 0.9.18: every shortcut among `links`
 * that opens this app (`exe`) gets the app's id, where it carries another
 * one (the old default, from a pin made from the window) or none. Nothing
 * else about a shortcut changes, and shortcuts to anything else are left
 * alone. `links` are paths, or { path, write } where `write: false` means
 * only report (the Start menu for everyone). `read(link)` and
 * `write(link, details)` are Electron's shell.readShortcutLink and
 * shell.writeShortcutLink('update'); either may throw. Returns what it did,
 * per link: 'repaired', 'right', 'not written (for everyone)', or 'failed: …'.
 */
export function repairShortcuts({ links, exe, id, read, write }) {
  const done = []
  for (const entry of links) {
    const link = typeof entry === 'string' ? entry : entry.path
    const writable = typeof entry === 'string' || entry.write !== false
    let details
    try { details = read(link) } catch { continue }
    if (!details || !same(details.target, exe)) continue
    if (details.appUserModelId === id) { done.push({ link, result: 'right' }); continue }
    if (!writable) { done.push({ link, result: 'not written (for everyone)', was: details.appUserModelId || '' }); continue }
    try {
      // 'update' changes only what's given: the id
      const ok = write(link, { appUserModelId: id })
      done.push({ link, result: ok === false ? 'failed: not written' : 'repaired', was: details.appUserModelId || '' })
    } catch (err) {
      done.push({ link, result: `failed: ${err?.message ?? err}`, was: details.appUserModelId || '' })
    }
  }
  return done
}

/**
 * Whether the repair should run: on Windows, in a packaged app, once per id
 * (the record is kept in the preferences, so it runs again only if the id
 * ever changes).
 */
export const repairDue = ({ platform, packaged, done, id }) => platform === 'win32' && packaged && done !== id

/** The repair is done (and not tried again) only when no shortcut it should have written failed. */
export const repairComplete = (results) => !results.some((r) => r.result.startsWith('failed'))
