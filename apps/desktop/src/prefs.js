// Preferences on the device (0.9.7): appearance, voice devices and
// notification switches live in the app's own data folder and apply to
// every instance, so they're set once. The app's copy is the one that
// counts; nothing here is written back to an instance.
import { app } from 'electron'
import { EventEmitter } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const SECTIONS = ['appearance', 'voice', 'notifications', 'shortcuts', 'startup', 'closing', 'updates', 'zoom', 'repairs']
const events = new EventEmitter()
let state = null

const file = () => path.join(app.getPath('userData'), 'preferences.json')

function load() {
  if (state) return state
  try { state = JSON.parse(readFileSync(file(), 'utf8')) } catch { state = {} }
  if (!state || typeof state !== 'object') state = {}
  return state
}

/** Every section, as stored (a missing one is undefined). */
export function get() { return { ...load() } }

export function set(section, value) {
  if (!SECTIONS.includes(section)) return false
  const s = load()
  s[section] = value
  mkdirSync(path.dirname(file()), { recursive: true })
  writeFileSync(file(), JSON.stringify(s, null, 2))
  events.emit('change', section, value)
  return true
}

export const onChange = (fn) => { events.on('change', fn); return () => events.off('change', fn) }
