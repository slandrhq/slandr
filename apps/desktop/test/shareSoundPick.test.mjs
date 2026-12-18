// The share's sound through the Windows 10 helper (0.10.2 win10-sound W2): share.js's handler and picker with Electron
// stood in and the helper's Node stand-in (stand-in/share-sound-stub.mjs) in its place, so Windows 10 and 11 can be
// told apart on any system. Needs Node's module mocks:
//   node --experimental-test-module-mocks --test apps/desktop/test/shareSoundPick.test.mjs
// What it holds to:
//   - when it applies: Windows 10 with the helper working and a page that takes its sound: the sound row ticked, no
//     Windows 10 line, the picture alone from Chromium, share:picked { echo: false, sound: 'app', soundId } and the port;
//     Windows 11, Linux, the switch `off`, a page that never said it takes the sound, a helper whose check fails: no
//     helper started and everything exactly as before (Windows 10's box, the loopback, echo as it was)
//   - the helper failing at the start: the picture alone, sound: 'none', never the loopback
//   - who stops it: the page's own share only (another page, another share's id: nothing), the page gone, crashed or
//     navigated, a second share (the first page told), quitting; a helper that ends by itself: the page told
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { MessageChannel } from 'node:worker_threads'
import { EventEmitter } from 'node:events'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = path.dirname(fileURLToPath(import.meta.url))
const SHARE = path.join(here, '../src/share.js')
const STUB = path.join(here, 'stand-in/share-sound-stub.mjs')
delete process.env.WAYLAND_DISPLAY
delete process.env.SLANDR_STUB_MODE

// ---- Electron, stood in
const ipc = { on: new Map(), handle: new Map() }
const windows = []
// Electron's MessageChannelMain as main.js passes it, stood in by Node's: the same postMessage, close and 'message'
const makeChannel = () => new MessageChannel()
class FakeWindow {
  constructor(opts) {
    this.opts = opts; this.destroyed = false; this.events = new Map(); this.sent = []
    this.webContents = { send: (ch, data) => this.sent.push([ch, data]), once: () => {}, setWindowOpenHandler: () => {} }
    windows.push(this)
  }
  on(ev, fn) { this.events.set(ev, fn) }
  isDestroyed() { return this.destroyed }
  close() { if (this.destroyed) return; this.destroyed = true; this.events.get('closed')?.() }
  show() {} focus() {} loadURL() { return Promise.resolve() }
}
const SOURCES = { window: [{ id: 'window:1:0', name: 'A game', thumbnail: { isEmpty: () => true }, appIcon: null }], screen: [{ id: 'screen:0:0', name: 'Screen 1', thumbnail: { isEmpty: () => true }, appIcon: null }] }
mock.module(pathToFileURL(createRequire(SHARE).resolve('electron')).href, { exports: {
  BrowserWindow: FakeWindow,
  desktopCapturer: { getSources: async ({ types }) => SOURCES[types[0]] },
  ipcMain: { on: (ch, fn) => ipc.on.set(ch, fn), handle: (ch, fn) => ipc.handle.set(ch, fn) },
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  webContents: { fromFrame: (frame) => frame.contents },
} })
mock.module(pathToFileURL(path.join(path.dirname(SHARE), 'views.js')).href, { exports: {
  window: () => null, isDark: () => false, themeColors: () => ({}),
} })
const share = await import(pathToFileURL(SHARE).href)

// ---- a page: its webContents (an emitter, for destroyed / render-process-gone / did-navigate) and its main frame
let nextId = 1
function page() {
  const contents = new EventEmitter()
  contents.id = nextId++
  contents.destroyed = false
  contents.isDestroyed = () => contents.destroyed
  const frame = {
    contents, parent: null, sent: [], ports: [], gone: false,
    send(ch, d) { if (this.gone) throw new Error('Render frame was disposed'); this.sent.push([ch, d]) },
    postMessage(ch, d, ports) { if (this.gone) throw new Error('Render frame was disposed'); this.ports.push([ch, d, ports]) },
  }
  return { contents, frame, picked: () => frame.sent.filter(([c]) => c === 'share:picked').map(([, d]) => d), told: () => frame.sent.filter(([c]) => c === 'share:sound').map(([, d]) => d) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let handler
share.install({ setDisplayMediaRequestHandler: (fn) => { handler = fn } }, { mayCapture: async (frame) => !frame.parent })

/** The helper's stand-in as "Windows" sees it: setUpSound with the switch, the platform and release given. */
function setUp({ platform = 'win32', release = '10.0.19045', switchValue, mode, packaged = false } = {}) {
  if (mode) process.env.SLANDR_STUB_MODE = mode
  else delete process.env.SLANDR_STUB_MODE
  const lines = []
  const helper = share.setUpSound({ packaged, resourcesPath: '/nowhere', switchValue, makeChannel, platform, release, log: (l) => lines.push(l) })
  return { helper, lines }
}
const stub = `stub:${STUB}`

/**
 * One share: the page asks (audio as a page asks it), the picker opens and is answered with `choose` (the window, its
 * sound as given); resolves the picker's offer and the handler's answer to Chromium.
 */
async function share1(p, { audio = true, choose = { id: 'window:1:0', audio: true, name: 'A game' } } = {}) {
  const before = windows.length
  const answered = new Promise((resolve) => handler({ frame: p.frame, audioRequested: audio }, resolve))
  for (let i = 0; i < 400 && windows.length === before; i++) await sleep(5)
  const win = windows[before]
  const offer = await ipc.handle.get('share:open')({ sender: win.webContents })
  for (let i = 0; i < 100 && !win.sent.some(([ch]) => ch === 'share:done'); i++) await sleep(5)
  if (choose) ipc.on.get('share:choose')({ sender: win.webContents }, choose)
  else ipc.on.get('share:cancel')({ sender: win.webContents })
  return { offer, answer: await answered }
}
/** Bytes of PCM on a port for `ms` (and the chunks' sizes all whole frames). */
async function listen(port, ms) {
  let bytes = 0, chunks = 0, odd = 0, silence = 0
  port.on('message', (m) => { if (m.pcm) { bytes += m.pcm.byteLength; chunks++; if (m.pcm.byteLength % 4) odd++ } else if (m.silence) silence += m.silence })
  await sleep(ms)
  port.removeAllListeners('message')
  return { bytes, chunks, odd, silence }
}
const until = async (fn, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(10) } return false }

test('Linux, no switch: no helper, and the share as before (no sound row for a real request)', async () => {
  const { helper } = setUp({ platform: 'linux', release: '6.18.0' })
  assert.equal(helper, null)
  const p = page()
  share.takesSound(p.contents)
  const { offer, answer } = await share1(p, { choose: { id: 'window:1:0', audio: false, name: 'A game' } })
  assert.deepEqual([offer.audio, offer.soundCarriesCall], [false, false])
  assert.deepEqual(p.picked(), [{ ownWindow: false, name: 'A game', echo: false }])
  assert.deepEqual(Object.keys(answer), ['video'])
})

test('Windows 11, no switch: no helper; the loopback and share:picked exactly as before', async () => {
  const { helper } = setUp({ release: '10.0.26100' })
  assert.equal(helper, null)
  const p = page()
  share.takesSound(p.contents)
  const { offer, answer } = await share1(p)
  assert.deepEqual([offer.audio, offer.soundCarriesCall], [true, false])
  assert.deepEqual(p.picked(), [{ ownWindow: false, name: 'A game', echo: false }])
  assert.equal(answer.audio, 'loopback')
  assert.equal(answer.video.id, 'window:1:0')
  assert.equal(p.frame.ports.length, 0)
})

test('Windows 10, the switch off, or a packaged app given a switch: no stand-in; Windows 10\'s box and the loopback with the call, as before', async () => {
  for (const s of [{ switchValue: 'off' }, { switchValue: stub, packaged: true }]) {
    const { helper, lines } = setUp(s)
    if (s.switchValue === 'off') assert.equal(helper, null)
    else {
      // packaged: the switch isn't read; the real helper is wanted (Windows 10) but isn't here, so its check says no
      assert.ok(helper)
      assert.equal(await helper.prime(), false)
      assert.ok(!lines.some((l) => l.includes('SLANDR_TEST_SHARE_SOUND')), 'a packaged app takes no stand-in')
    }
    const p = page()
    share.takesSound(p.contents)
    const { offer, answer } = await share1(p)
    assert.deepEqual([offer.audio, offer.soundCarriesCall], [true, true], JSON.stringify(s))
    assert.deepEqual(p.picked(), [{ ownWindow: false, name: 'A game', echo: true }])
    assert.equal(answer.audio, 'loopback')
    assert.equal(p.frame.ports.length, 0)
  }
})

test('Windows 10 with the helper: ticked, no line; the picture alone, sound \'app\' and the port with the helper\'s sound; the page stops it', async () => {
  const { helper } = setUp({ switchValue: stub })
  assert.equal(await helper.prime(), true)
  const p = page()
  share.takesSound(p.contents)
  const { offer, answer } = await share1(p)
  assert.deepEqual([offer.audio, offer.soundCarriesCall], [true, false])
  assert.deepEqual(Object.keys(answer), ['video'], 'no loopback')
  assert.deepEqual(p.picked(), [{ ownWindow: false, name: 'A game', echo: false, sound: 'app', soundId: p.picked()[0].soundId }])
  const id = p.picked()[0].soundId
  assert.ok(Number.isSafeInteger(id) && id > 0)
  assert.equal(p.frame.ports.length, 1)
  const [ch, info, ports] = p.frame.ports[0]
  assert.deepEqual([ch, info, ports.length], ['share:sound-port', { id }, 1])
  const heard = await listen(ports[0], 1000)
  assert.equal(heard.odd, 0)
  assert.ok(heard.bytes > 150_000 && heard.bytes < 260_000, `about 192,000 bytes a second (${heard.bytes})`)
  assert.equal(helper.alive, 1)
  // another page, or this page naming another share: nothing
  const other = page()
  share.stopSound({ contents: other.contents })
  share.stopSound({ contents: p.contents, id: id + 1 })
  await sleep(100)
  assert.equal(helper.alive, 1)
  share.stopSound({ contents: p.contents, id })
  assert.ok(await until(() => helper.alive === 0), 'the helper is gone')
  assert.deepEqual(p.told(), [], 'a stop asked for tells nothing')
  ports[0].close()
})

test('a page that never said it takes the helper\'s sound (an older client): Windows 10\'s box, the loopback, no helper started', async () => {
  const { helper } = setUp({ switchValue: stub })
  assert.equal(await helper.prime(), true)
  const p = page()
  const { offer, answer } = await share1(p)
  assert.deepEqual([offer.audio, offer.soundCarriesCall], [true, true])
  assert.equal(answer.audio, 'loopback')
  assert.deepEqual(p.picked(), [{ ownWindow: false, name: 'A game', echo: true }])
  assert.equal(helper.alive, 0)
})

test('the helper\'s check says no: Windows 10\'s box; the helper doesn\'t start at the share: the picture alone and sound \'none\', never the loopback', async () => {
  {
    const { helper } = setUp({ switchValue: stub, mode: 'check-fails' })
    assert.equal(await helper.prime(), false)
    const p = page()
    share.takesSound(p.contents)
    const { offer, answer } = await share1(p)
    assert.deepEqual([offer.audio, offer.soundCarriesCall], [true, true])
    assert.equal(answer.audio, 'loopback', 'the box said so: the person ticked it')
  }
  {
    const { helper, lines } = setUp({ switchValue: stub, mode: 'no-hello' })
    assert.equal(await helper.prime(), true)
    const p = page()
    share.takesSound(p.contents)
    const t0 = Date.now()
    const { offer, answer } = await share1(p)
    assert.deepEqual([offer.audio, offer.soundCarriesCall], [true, false])
    assert.deepEqual(Object.keys(answer), ['video'], 'no loopback')
    assert.deepEqual(p.picked(), [{ ownWindow: false, name: 'A game', echo: false, sound: 'none' }])
    assert.equal(p.frame.ports.length, 0)
    assert.ok(Date.now() - t0 < 4000)
    assert.ok(lines.some((l) => l === 'the share goes out without sound: the helper didn\'t start'))
    assert.ok(await until(() => helper.alive === 0))
  }
})

test('a share without sound, or a device, starts nothing', async () => {
  const { helper } = setUp({ switchValue: stub })
  assert.equal(await helper.prime(), true)
  const p = page()
  share.takesSound(p.contents)
  const { answer } = await share1(p, { choose: { id: 'window:1:0', audio: false, name: 'A game' } })
  assert.deepEqual(Object.keys(answer), ['video'])
  assert.deepEqual(p.picked(), [{ ownWindow: false, name: 'A game', echo: false }])
  const { answer: none } = await share1(p, { audio: false })
  assert.deepEqual(Object.keys(none), ['video'])
  await sleep(200)
  assert.equal(helper.alive, 0)
  assert.equal(p.frame.ports.length, 0)
})

test('the helper ending by itself tells the page; a second share ends the first\'s, telling its page; one helper at a time', async () => {
  {
    const { helper } = setUp({ switchValue: stub, mode: 'die-after:0.4' })
    assert.equal(await helper.prime(), true)
    const p = page()
    share.takesSound(p.contents)
    await share1(p)
    const id = p.picked()[0].soundId
    assert.ok(await until(() => p.told().length === 1))
    assert.deepEqual(p.told(), [{ id, ended: true, reason: 'exit:1' }])
    assert.equal(helper.alive, 0)
  }
  {
    const { helper } = setUp({ switchValue: stub })
    assert.equal(await helper.prime(), true)
    const a = page(), b = page()
    share.takesSound(a.contents); share.takesSound(b.contents)
    await share1(a)
    const first = a.picked()[0].soundId
    await share1(b)
    const second = b.picked()[0].soundId
    assert.notEqual(first, second)
    assert.deepEqual(a.told(), [{ id: first, ended: true, reason: 'another-share' }])
    assert.ok(await until(() => helper.alive === 1))
    // the first page can't stop the second's
    share.stopSound({ contents: a.contents, id: first })
    share.stopSound({ contents: a.contents })
    await sleep(100)
    assert.equal(helper.alive, 1)
    share.stopSound()
    assert.ok(await until(() => helper.alive === 0), 'quitting (main.js will-quit) stops it')
  }
})

test('the page crashed, navigated, or gone: the helper stops; the frame gone before the answer: the share ends', async () => {
  const { helper } = setUp({ switchValue: stub })
  assert.equal(await helper.prime(), true)
  for (const event of ['render-process-gone', 'did-navigate', 'destroyed']) {
    const p = page()
    share.takesSound(p.contents)
    await share1(p)
    assert.equal(p.picked()[0].sound, 'app', event)
    assert.equal(helper.alive, 1)
    if (event === 'destroyed') p.contents.destroyed = true
    p.contents.emit(event)
    assert.ok(await until(() => helper.alive === 0), `${event}: the helper is gone`)
  }
  // a page that's gone takes the sound no more (a new page in its place says so again)
  const p = page()
  share.takesSound(p.contents)
  p.frame.gone = true
  const { answer } = await share1(p)
  assert.deepEqual(answer, {})
  assert.ok(await until(() => helper.alive === 0))
})

test('a page that loads another document takes the helper\'s sound only if the new one says so: else Windows 10\'s box', async () => {
  const { helper } = setUp({ switchValue: stub })
  assert.equal(await helper.prime(), true)
  const p = page()
  share.takesSound(p.contents)
  // Another document in the view (an instance's own pages, an older version) that never says it takes the sound
  p.contents.emit('did-navigate')
  const { offer, answer } = await share1(p)
  assert.deepEqual([offer.audio, offer.soundCarriesCall], [true, true])
  assert.equal(answer.audio, 'loopback')
  assert.deepEqual(p.picked(), [{ ownWindow: false, name: 'A game', echo: true }])
  assert.equal(helper.alive, 0)
  // The same view loading a page that says so again (this version's, as it loads): the helper's sound
  p.contents.emit('did-navigate')
  share.takesSound(p.contents)
  const again = await share1(p)
  assert.equal(p.picked().at(-1).sound, 'app')
  assert.equal(again.answer.audio, undefined)
  assert.equal(helper.alive, 1)
  p.contents.destroyed = true
  p.contents.emit('destroyed')
  assert.ok(await until(() => helper.alive === 0))
})

test('the stand-in off Windows (the e2e): the row offered, no line while it works; Windows 10\'s box when it doesn\'t, and no loopback to fall back on', async () => {
  {
    const { helper } = setUp({ platform: 'linux', release: '6.18.0', switchValue: stub })
    assert.equal(await helper.prime(), true)
    const p = page()
    share.takesSound(p.contents)
    const { offer, answer } = await share1(p)
    assert.deepEqual([offer.audio, offer.soundCarriesCall], [true, false])
    assert.deepEqual(Object.keys(answer), ['video'])
    assert.equal(p.picked()[0].sound, 'app')
    share.stopSound({ contents: p.contents })
    assert.ok(await until(() => helper.alive === 0))
  }
  {
    const { helper } = setUp({ platform: 'linux', release: '6.18.0', switchValue: stub, mode: 'check-fails' })
    assert.equal(await helper.prime(), false)
    const p = page()
    share.takesSound(p.contents)
    const { offer, answer } = await share1(p)
    assert.deepEqual([offer.audio, offer.soundCarriesCall], [true, true])
    assert.deepEqual(Object.keys(answer), ['video'])
    assert.deepEqual(p.picked(), [{ ownWindow: false, name: 'A game', echo: false, sound: 'none' }])
  }
  setUp({ platform: 'linux', release: '6.18.0' })
})

test('the test picker (debug:share) offers the row as before; with a working helper on Windows 10, no line', async () => {
  for (const [s, line] of [[{ platform: 'linux', release: '6.18.0' }, false], [{ switchValue: stub }, false], [{ switchValue: stub, mode: 'check-fails' }, true]]) {
    const { helper } = setUp(s)
    if (helper) await helper.prime()
    const chosen = share.pick({ audio: true, load: async () => {} })
    const win = windows.at(-1)
    const offer = await ipc.handle.get('share:open')({ sender: win.webContents })
    assert.deepEqual([offer.audio, offer.soundCarriesCall], [true, line], JSON.stringify(s))
    ipc.on.get('share:cancel')({ sender: win.webContents })
    assert.equal(await chosen, null)
  }
  setUp({ platform: 'linux', release: '6.18.0' })
})
