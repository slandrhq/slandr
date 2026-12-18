// Global shortcuts (0.9.7): push to talk, mute and deafen while another
// window has focus. The bindings live in the app's preferences
// (prefs.js, section "shortcuts"); the way they're bound depends on the
// desktop: the GlobalShortcuts portal on Wayland (press and release), a
// keyboard hook on Windows and X11 (press and release), and Electron's
// globalShortcut as a last resort (press only, so no push to talk).
import { EventEmitter } from 'node:events'
import { globalShortcut } from 'electron'
import * as prefs from '../prefs.js'
import { isBinding, toAccelerator } from './keys.js'
import { PortalShortcuts } from './portal.js'
import { HookShortcuts } from './hook.js'

export const NAMES = ['talk', 'mute', 'deafen']
export const events = new EventEmitter()

let backend = null
let how = 'none'
let lastError = null
let bound = {}

/** The bindings as stored: name → binding or null. */
export function bindings() {
  const stored = prefs.get().shortcuts
  const out = {}
  for (const name of NAMES) out[name] = stored && isBinding(stored[name]) ? stored[name] : null
  return out
}

/** How shortcuts work here, for the page: portal | hook | press-only | none, and what went wrong. */
export const status = () => ({ how, error: lastError, bound })

async function chooseBackend() {
  if (backend) return backend
  const Backend = PortalShortcuts.available() ? PortalShortcuts : HookShortcuts.available() ? HookShortcuts : null
  if (Backend) {
    try {
      const b = new Backend()
      await b.connect()
      b.on('shortcut', (name, state) => events.emit('shortcut', name, state))
      backend = b
      how = Backend === PortalShortcuts ? 'portal' : 'hook'
      return backend
    } catch (err) {
      lastError = String(err?.message ?? err)
      console.error('shortcuts:', lastError)
    }
  }
  how = 'press-only'
  return null
}

/** Binds what's stored. Called at start and after a change. */
export async function apply() {
  const wanted = bindings()
  const b = await chooseBackend()
  if (b) {
    try {
      bound = await b.bind(wanted)
      lastError = null
    } catch (err) {
      lastError = String(err?.message ?? err)
      bound = {}
      console.error('shortcuts:', lastError)
    }
    return status()
  }
  // Press only: good enough for mute and deafen; push to talk needs the release.
  globalShortcut.unregisterAll()
  bound = {}
  for (const [name, binding] of Object.entries(wanted)) {
    if (!binding || name === 'talk') continue
    const ok = globalShortcut.register(toAccelerator(binding), () => events.emit('shortcut', name, 'down'))
    if (ok) bound[name] = ''
  }
  return status()
}

export async function set(name, binding) {
  if (!NAMES.includes(name)) return status()
  if (binding !== null && !isBinding(binding)) return status()
  prefs.set('shortcuts', { ...bindings(), [name]: binding })
  return apply()
}

export function close() {
  backend?.close()
  backend = null
  globalShortcut.unregisterAll()
}
