// Zoom (0.9.16): the whole page bigger or smaller, in the steps Appearance
// offers (80% to 150%), the page's real zoom (webContents.setZoomFactor).
// One zoom for the app, kept with its preferences (prefs.js, `zoom`) and put
// on every instance's view as its page loads; the welcome page and the small
// windows (the share picker) keep theirs. Ctrl and + / − / 0 (Cmd on a Mac)
// step through the same list, and so do the View menu's items, which replace
// Electron's own: its menu zoomed in steps of its own, by origin, and forgot
// them at a restart. Appearance shows whatever was chosen, either way.
import { Menu, app } from 'electron'
import * as prefs from './prefs.js'

export const STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.5]
const isMac = process.platform === 'darwin'
const watched = new Set()

/** The zoom kept, or 100% when none is (or what's stored isn't one of the steps). */
export function current() {
  const stored = prefs.get().zoom
  return STEPS.includes(stored) ? stored : 1
}

/** One step bigger (1), smaller (-1), or back to 100% (0). */
export function step(direction) {
  const now = current()
  const at = STEPS.indexOf(now)
  const next = direction === 0 ? 1 : STEPS[Math.min(STEPS.length - 1, Math.max(0, at + direction))]
  if (next !== now) prefs.set('zoom', next)
}

/** Which way a key press zooms (1, -1, 0), or null when it doesn't. */
export function keyStep(input, mac = isMac) {
  if (input.type !== 'keyDown' || input.alt || !(mac ? input.meta : input.control)) return null
  if (input.key === '+' || input.key === '=' || input.code === 'NumpadAdd') return 1
  if (input.key === '-' || input.key === '_' || input.code === 'NumpadSubtract') return -1
  if (input.key === '0' || input.code === 'Numpad0') return 0
  return null
}

/** An instance's view: the kept zoom on every page it loads, and the keys. */
export function watch(contents) {
  watched.add(contents)
  const apply = () => { if (!contents.isDestroyed()) contents.setZoomFactor(current()) }
  contents.on('did-navigate', apply)
  contents.on('dom-ready', apply)
  contents.on('before-input-event', (event, input) => {
    const direction = keyStep(input)
    if (direction === null) return
    // Not the page's, and not the menu's as well: one step per press
    event.preventDefault()
    step(direction)
  })
  // Ctrl and the wheel isn't a way to zoom here: whatever Chromium did with it, the kept zoom stands
  contents.on('zoom-changed', apply)
  contents.once('destroyed', () => watched.delete(contents))
}

/** Help → Report a problem… offered or not: only while the instance on screen is signed in (0.9.19, part twelve). */
export function setReportOffered(on) {
  const item = Menu.getApplicationMenu()?.getMenuItemById('report-problem')
  if (item) item.enabled = !!on
}

/**
 * Every instance's view follows a change, from the keys, the menu or Appearance. The menu also has Help → Report a
 * problem… (0.9.19, part eleven): `reportProblem` opens the dialog in the instance on screen.
 */
export function install({ reportProblem } = {}) {
  prefs.onChange((section) => {
    if (section !== 'zoom') return
    for (const contents of watched) if (!contents.isDestroyed()) contents.setZoomFactor(current())
  })
  // Electron's own menu, with its zoom items made ours (hidden in the window; the keys work through it, and Alt shows it on Windows and Linux)
  const view = {
    label: 'View',
    submenu: [
      { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' },
      { type: 'separator' },
      { label: 'Actual Size', accelerator: 'CommandOrControl+0', click: () => step(0) },
      { label: 'Zoom In', accelerator: 'CommandOrControl+Plus', click: () => step(1) },
      { label: 'Zoom Out', accelerator: 'CommandOrControl+-', click: () => step(-1) },
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ],
  }
  // Off until the instance on screen says it's signed in (0.9.19, part twelve: setReportOffered)
  const help = { role: 'help', submenu: [{ id: 'report-problem', label: 'Report a problem…', enabled: false, visible: !!reportProblem, click: () => reportProblem?.() }] }
  Menu.setApplicationMenu(Menu.buildFromTemplate([...(isMac ? [{ role: 'appMenu', label: app.name }] : []), { role: 'fileMenu' }, { role: 'editMenu' }, view, { role: 'windowMenu' }, help]))
}
