// What an instance's pages may use, judged by the frame that asks (0.10.0 DA, permissions.js): plain Node, no Electron.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { asker, isCopyPage, judge, mediaState } from '../src/permissions.js'

const O = 'https://kestrel.lan'
const TOP = `${O}/channels/abc`
const base = { origin: O, topUrl: TOP, requestingUrl: TOP, isMainFrame: true }
const ALL = ['media', 'display-capture', 'notifications', 'clipboard-sanitized-write', 'fullscreen']
const OTHERS = ['geolocation', 'midi', 'midiSysex', 'clipboard-read', 'openExternal', 'pointerLock', 'keyboardLock', 'hid', 'serial', 'usb', 'idle-detection', 'window-management', 'storage-access', 'speaker-selection', 'unknown', 'local-fonts']

test('the copy’s own page: the microphone, camera and screen are the instance’s answer; the rest of its five without a question', () => {
  assert.equal(judge({ ...base, permission: 'media' }), 'media')
  assert.equal(judge({ ...base, permission: 'display-capture' }), 'media')
  for (const p of ['notifications', 'clipboard-sanitized-write', 'fullscreen']) assert.equal(judge({ ...base, permission: p }), 'grant', p)
  // A check arrives with the origin as a URL and no frame address
  assert.equal(judge({ ...base, requestingUrl: `${O}/`, permission: 'media' }), 'media')
})

test('anything else is refused, even for the copy’s page', () => {
  for (const p of OTHERS) assert.equal(judge({ ...base, permission: p }), 'refuse', p)
})

test('a frame inside the copy’s page: only full screen (a video player), nothing else, whoever it is', () => {
  for (const frame of [`${O}/channels/abc`, `${O}/api/frame`, 'https://www.youtube-nocookie.com/embed/x', 'https://evil.example/player', 'about:srcdoc']) {
    for (const p of ALL.filter((p) => p !== 'fullscreen')) assert.equal(judge({ ...base, requestingUrl: frame, isMainFrame: false, permission: p }), 'refuse', `${p} from ${frame}`)
    assert.equal(judge({ ...base, requestingUrl: frame, isMainFrame: false, permission: 'fullscreen' }), 'grant', frame)
  }
  // …and only when the page around it is the instance's (a check names it when the frame is another origin's)
  assert.equal(judge({ ...base, requestingUrl: 'https://evil.example/', isMainFrame: false, embeddingOrigin: 'https://evil.example/', permission: 'fullscreen' }), 'refuse')
  assert.equal(judge({ ...base, requestingUrl: 'https://www.youtube-nocookie.com/', isMainFrame: false, embeddingOrigin: `${O}/`, permission: 'fullscreen' }), 'grant')
  // isMainFrame missing counts as a frame
  assert.equal(judge({ ...base, isMainFrame: undefined, permission: 'media' }), 'refuse')
})

test('the main frame on anything but the copy’s page of that instance gets nothing', () => {
  const pages = [`${O}/api/x`, `${O}/API/x`, `${O}/%61pi/x`, `${O}/media/a.png`, `${O}/auth/callback`, `${O}/socket.io/`, `${O}/livekit/rtc`, `${O}/desktop/shell`, `${O}/sw.js`,
    'https://other.lan/', 'http://kestrel.lan/', 'https://kestrel.lan:8443/', `blob:${O}/1b2c`, 'data:text/html,x', 'slandr-app://welcome/', 'file:///etc/passwd', '', 'nonsense']
  for (const url of pages) {
    for (const p of ALL) {
      assert.equal(judge({ ...base, requestingUrl: url, permission: p }), 'refuse', `${p} as ${url}`)
      assert.equal(judge({ ...base, topUrl: url, requestingUrl: url, permission: p }), 'refuse', `${p} on top ${url}`)
    }
  }
  // A frame's full screen also needs the copy's page on top
  assert.equal(judge({ ...base, topUrl: `${O}/api/x`, requestingUrl: 'https://www.youtube-nocookie.com/', isMainFrame: false, permission: 'fullscreen' }), 'refuse')
})

test('no view bound to an instance (the welcome page, a picker, anything else): nothing', () => {
  for (const p of ALL) {
    assert.equal(judge({ ...base, origin: null, permission: p }), 'refuse')
    assert.equal(judge({ ...base, origin: '', permission: p }), 'refuse')
    // Another instance's view asking as this one
    assert.equal(judge({ ...base, origin: 'https://other.lan', permission: p }), 'refuse')
  }
})

test('isCopyPage: http or https, the same origin, a client path', () => {
  assert.equal(isCopyPage(`${O}/`, O), true)
  assert.equal(isCopyPage('http://127.0.0.2:3188/settings/computer', 'http://127.0.0.2:3188'), true)
  assert.equal(isCopyPage(`${O}/%2e%2e/api/x`, O), false)
  assert.equal(isCopyPage(`${O}/`, null), false)
})

test('mediaState: allowed, refused, or asks (anything else, or nothing, asks)', () => {
  assert.equal(mediaState({ media: 'allowed' }), 'allowed')
  assert.equal(mediaState({ media: 'refused' }), 'refused')
  for (const m of [undefined, null, 'yes', true, 1, '']) assert.equal(mediaState({ media: m }), 'ask')
  assert.equal(mediaState(null), 'ask')
})

function world(initial) {
  const insts = new Map(initial.map((i) => [i.id, { ...i }]))
  const questions = []
  let reply = null
  const ask = (inst) => new Promise((resolve) => { questions.push(inst.id); reply = (yes) => { const now = insts.get(inst.id); if (now) now.media = yes ? 'allowed' : 'refused'; resolve(yes) } })
  return { insts, questions, answer: (yes) => reply(yes), read: (id) => insts.get(id) ?? null, ask }
}
const tick = () => new Promise((r) => setImmediate(r))

test('twenty requests at once from one instance: one question, and every one gets its answer', async () => {
  const w = world([{ id: 'a' }])
  const media = asker(w)
  const all = Promise.all(Array.from({ length: 20 }, () => media('a')))
  await tick()
  assert.deepEqual(w.questions, ['a'])
  w.answer(false)
  assert.deepEqual(await all, Array(20).fill(false))
  // The answer stays: no question again
  assert.equal(await media('a'), false)
  assert.deepEqual(w.questions, ['a'])
})

test('an instance allowed starts with no question; one refused is refused with none', async () => {
  const w = world([{ id: 'a', media: 'allowed' }, { id: 'b', media: 'refused' }])
  const media = asker(w)
  assert.equal(await media('a'), true)
  assert.equal(await media('b'), false)
  assert.deepEqual(w.questions, [])
})

test('two instances asking together: one question at a time, each its own', async () => {
  const w = world([{ id: 'a' }, { id: 'b' }])
  const media = asker(w)
  const a = media('a'), b = media('b')
  await tick()
  assert.deepEqual(w.questions, ['a'])
  w.answer(true)
  assert.equal(await a, true)
  await tick()
  assert.deepEqual(w.questions, ['a', 'b'])
  w.answer(false)
  assert.equal(await b, false)
  assert.equal(await media('a'), true)
})

test('answered while it waited its turn, or removed: no question for it', async () => {
  const w = world([{ id: 'a' }, { id: 'b' }, { id: 'c' }])
  const media = asker(w)
  const a = media('a'), b = media('b'), c = media('c')
  await tick()
  w.insts.get('b').media = 'allowed'
  w.insts.delete('c')
  w.answer(false)
  assert.deepEqual([await a, await b, await c], [false, true, false])
  assert.deepEqual(w.questions, ['a'])
  assert.equal(await media('gone'), false)
})

test('a question that fails counts as no, and the next request asks again', async () => {
  let n = 0
  const insts = { a: { id: 'a' } }
  const media = asker({ read: (id) => insts[id] ?? null, ask: async () => { n++; if (n === 1) throw new Error('no window'); return true } })
  assert.equal(await media('a'), false)
  assert.equal(await media('a'), true)
  assert.equal(n, 2)
})

test('a reset asks again at the next request', async () => {
  const w = world([{ id: 'a', media: 'refused' }])
  const media = asker(w)
  assert.equal(await media('a'), false)
  delete w.insts.get('a').media
  const again = media('a')
  await tick()
  assert.deepEqual(w.questions, ['a'])
  w.answer(true)
  assert.equal(await again, true)
})
