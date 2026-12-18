// The installed app's service worker (apps/client/sw/service-worker.js), run in a sandbox: every push it can be sent
// shows a notification, whatever kind it is and whether or not Slandr is on screen. A push that shows nothing makes
// Safari take push away from the app (its messages too) and spends Chrome's and Firefox's allowance (0.9.18, part two).
// Needs checking on a real iPhone as well: this proves the code path, not WebKit's push service.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import vm from 'node:vm'

const SW = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../client/sw/service-worker.js')

/** The worker in a sandbox: its handlers, what it shows and closes, and whether a window of Slandr is on screen. */
function load({ onScreen = false, broken = false } = {}) {
  const handlers = {}
  const shown = []
  const closed = []
  const notifications = []
  const self = {
    location: { origin: 'https://chat.example.com' },
    addEventListener: (name, fn) => { handlers[name] = fn },
    skipWaiting: () => {},
    clients: {
      matchAll: async () => { if (broken) throw new Error('no windows'); return onScreen ? [{ url: 'https://chat.example.com/home', visibilityState: 'visible', focus: async () => {}, postMessage: () => {} }] : [] },
      claim: async () => {},
      openWindow: async () => {},
    },
    registration: {
      showNotification: async (title, options) => { shown.push({ title, ...options }); notifications.push({ title, tag: options.tag, close: () => closed.push(title) }) },
      getNotifications: async ({ tag }) => notifications.filter((n) => n.tag === tag),
    },
  }
  const context = vm.createContext({
    self, URL, JSON, Promise, console, caches: {}, fetch: async () => ({}),
    navigator: { setAppBadge: async () => {} },
    // A ring-end's note goes after a few seconds: at once here
    setTimeout: (fn) => { fn(); return 0 }, clearTimeout: () => {},
  })
  vm.runInContext(readFileSync(SW, 'utf8'), context)
  const push = async (data) => {
    const waits = []
    handlers.push({ data: { json: () => data }, waitUntil: (p) => waits.push(p) })
    await Promise.all(waits)
  }
  return { push, shown, closed }
}

const ring = { title: 'Mara is calling', body: 'Tap to answer in Slandr', tag: 'call-c1', url: '/dms/c1', icon: null, kind: 'ring', channelId: 'c1', answerToken: 'abcdefghijklmnopqrstuvwx', userId: 'u1' }
const kinds = {
  'a message': { title: 'New message from Mara', body: 'Direct message', tag: 'c1', url: '/dms/c1', icon: null },
  'a ring': ring,
  'a muted conversation’s ring': { ...ring, silent: true },
  'a video call': { ...ring, video: true },
  'answered on another device': { title: 'Answered on your phone', body: 'Ringing stopped here.', tag: 'call-c1', url: '/dms/c1', icon: null, kind: 'ring-end', silent: true, brief: true },
  'declined': { title: 'Call declined', body: '', tag: 'call-c1', url: '/dms/c1', icon: null, kind: 'ring-end', silent: true, brief: true },
  'call ended': { title: 'Call ended', body: '', tag: 'call-c1', url: '/dms/c1', icon: null, kind: 'ring-end', silent: true, brief: true },
  'a missed call': { title: 'Missed call from Mara', body: 'Direct message', tag: 'call-c1', url: '/dms/c1', icon: null, kind: 'ring-end' },
  'a muted conversation’s missed call': { title: 'Missed call', body: '', tag: 'call-c1', url: '/dms/c1', icon: null, kind: 'ring-end', silent: true, brief: true },
  'an old kind it doesn’t know': { title: 'Slandr', body: '', tag: 'x', url: '/', icon: null, kind: 'something-new' },
}

for (const onScreen of [false, true]) {
  for (const [name, data] of Object.entries(kinds)) {
    test(`${name}${onScreen ? ', Slandr on screen' : ''}: a notification shows`, async () => {
      const sw = load({ onScreen })
      await sw.push(data)
      assert.equal(sw.shown.length, 1)
      assert.equal(sw.shown[0].tag, data.tag)
    })
  }
}

test('a push it can’t read (or empty) still shows something', async () => {
  for (const data of [undefined, null, 'text', {}]) {
    const sw = load()
    await sw.push(data)
    assert.equal(sw.shown.length, 1)
  }
})

test('when something on the way throws (the windows can’t be asked), a plain notification still shows', async () => {
  for (const data of [ring, kinds['answered on another device']]) {
    const sw = load({ broken: true })
    await sw.push(data)
    assert.equal(sw.shown.length, 1)
    assert.equal(sw.shown[0].tag, data.tag)
  }
})

test('a ring with Slandr on screen shows quietly (its card rings), off screen with its sound and both answers', async () => {
  const on = load({ onScreen: true }); await on.push(ring)
  const off = load({ onScreen: false }); await off.push(ring)
  assert.equal(on.shown[0].silent, true)
  assert.equal(off.shown[0].silent, false)
  assert.equal(JSON.stringify(off.shown[0].actions.map((a) => a.title)), JSON.stringify(['Decline', 'Answer']))
  assert.equal(off.shown[0].requireInteraction, true)
})

test('a muted conversation’s ring has no sound', async () => {
  const sw = load(); await sw.push({ ...ring, silent: true })
  assert.equal(sw.shown[0].silent, true)
  assert.equal(sw.shown[0].vibrate, undefined)
})

test('a ring-end replaces the ring (its tag), and a brief one goes by itself; a missed call stays', async () => {
  const brief = load(); await brief.push(kinds['answered on another device'])
  assert.deepEqual(brief.closed, ['Answered on your phone'])
  const missed = load(); await missed.push(kinds['a missed call'])
  assert.deepEqual(missed.closed, [])
})
