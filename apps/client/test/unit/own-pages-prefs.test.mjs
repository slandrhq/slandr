// An instance's own pages in the desktop app (0.10.0 P1 fix round 1): the computer's voice and notification settings
// aren't theirs to change, so lib/devicePrefs.ts keeps their changes in the origin's own storage (for that instance
// alone), starting from the computer's; the look and the zoom still go to the app.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const store = new Map()
const sent = []
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)) }, removeItem: (k) => { store.delete(k) } }
store.set('slandr.devicePrefs.notifications', JSON.stringify({ desktop: false, sound: true }))
let heard = null
globalThis.window = { slandrDesktop: {
  instance: { id: 'p', origin: 'https://kestrel.lan', pages: 'instance' },
  prefs: { initial: { voice: { mode: 'pushToTalk', sensitivity: 50 }, notifications: { desktop: true, sound: true }, zoom: 1 }, set: async (section, value) => { sent.push([section, value]); return true }, onChange: (fn) => { heard = fn; return () => {} } },
  keys: { backend: 'none' },
} }
const { devicePref, setDevicePref } = await import('../../src/lib/devicePrefs.ts')

test('own pages start from the computer’s voice, their own notifications where they kept some', () => {
  assert.deepEqual(devicePref('voice'), { mode: 'pushToTalk', sensitivity: 50 })
  assert.deepEqual(devicePref('notifications'), { desktop: false, sound: true })
})

test('their voice and notification changes stay in their own storage; the look and the zoom go to the app', async () => {
  await setDevicePref('voice', { mode: 'voiceActivity', sensitivity: 0 })
  await setDevicePref('notifications', { desktop: false, sound: false })
  assert.deepEqual(sent, [])
  assert.deepEqual(JSON.parse(store.get('slandr.devicePrefs.voice')), { mode: 'voiceActivity', sensitivity: 0 })
  assert.deepEqual(devicePref('voice'), { mode: 'voiceActivity', sensitivity: 0 })
  await setDevicePref('zoom', 1.1)
  await setDevicePref('appearance', { theme: 'dark' })
  assert.deepEqual(sent.map(([s]) => s), ['zoom', 'appearance'])
  // …and the computer's voice changing (the copy set it) doesn't replace their own
  heard('voice', { mode: 'pushToTalk', sensitivity: 70 })
  assert.deepEqual(devicePref('voice'), { mode: 'voiceActivity', sensitivity: 0 })
  heard('zoom', 1.25)
  assert.equal(devicePref('zoom'), 1.25)
})
