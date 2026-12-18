// The share picker's handler (share.js, 0.10.2) with Electron stood in, so the order of events the real app can't force
// (or forces only by timing) is set by hand. Needs Node's module mocks, which the package's test script turns on:
//   pnpm --filter desktop test   (or: node --experimental-test-module-mocks --test apps/desktop/test/share.test.mjs)
// (from the second reader's probe, 0102-capture round 1)
//   a frame inside the page whose request reaches the handler (mayCapture says no) leaves its page's list in place
//   a picker cancelled before it has listed the screens, then Share again with a fresh offer: the second picker shows
//   the Devices row (the first, cancelled request's listing must not take the second's list)
import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = path.dirname(fileURLToPath(import.meta.url))
const SHARE = path.join(here, '../src/share.js')
delete process.env.WAYLAND_DISPLAY

// ---- Electron, stood in
const ipc = { on: new Map(), handle: new Map() }
const windows = []
const sourceCalls = [] // each desktopCapturer.getSources call: { types, resolve }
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
mock.module(pathToFileURL(createRequire(SHARE).resolve('electron')).href, { exports: {
  BrowserWindow: FakeWindow,
  desktopCapturer: { getSources: ({ types }) => new Promise((resolve) => sourceCalls.push({ types, resolve })) },
  ipcMain: { on: (ch, fn) => ipc.on.set(ch, fn), handle: (ch, fn) => ipc.handle.set(ch, fn) },
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  webContents: { fromFrame: (frame) => frame.contents },
} })
mock.module(pathToFileURL(path.join(path.dirname(SHARE), 'views.js')).href, { exports: {
  window: () => null, isDark: () => false, themeColors: () => ({}),
} })
const share = await import(pathToFileURL(SHARE).href)

// ---- a page: its webContents, main frame and a frame inside it
function page(id) {
  const main = { processId: 7, routingId: id * 10, parent: null, sent: [], send(ch, d) { this.sent.push([ch, d]) } }
  const contents = { id, isDestroyed: () => false, once: () => {}, mainFrame: main }
  main.contents = contents
  const inner = { processId: 7, routingId: id * 10 + 1, parent: main, contents, sent: [], send(ch, d) { this.sent.push([ch, d]) } }
  return { contents, main, inner }
}
const LIST = (name) => [{ deviceId: `id-${name}`, label: name }]
const tick = () => new Promise((r) => setImmediate(r))
let handler
share.install({ setDisplayMediaRequestHandler: (fn) => { handler = fn } }, { mayCapture: async (frame) => !frame.parent })
const request = (frame) => new Promise((resolve) => handler({ frame, audioRequested: false }, resolve))
const open = async (win) => { await ipc.handle.get('share:open')({ sender: win.webContents }); await tick() }
const deviceOffers = (win) => win.sent.filter(([ch, d]) => ch === 'share:offer' && d.kind === 'device').map(([, d]) => d.sources.map((s) => s.name))
async function listAll() {
  // windows, then screens, for the load running now (the oldest still waiting)
  for (const types of [['window'], ['screen']]) {
    for (let i = 0; i < 50 && !sourceCalls.some((c) => !c.done && c.win === undefined && String(c.types) === String(types)); i++) await tick()
    const call = sourceCalls.find((c) => !c.done && String(c.types) === String(types))
    call.done = true; call.resolve([]); await tick(); await tick()
  }
}

test('a frame inside the page asking (and refused) leaves the page’s offered list for the page’s own request', async () => {
  const p = page(1)
  share.offerDevices(p.contents, LIST('Game Capture HD60 S+'))
  assert.deepEqual(await request(p.inner), {}, 'the inner frame is refused')
  const asked = request(p.main)
  await tick()
  const win = windows.at(-1)
  await open(win)
  await listAll()
  const shown = deviceOffers(win)
  ipc.on.get('share:cancel')({ sender: win.webContents })
  assert.deepEqual(await asked, {})
  assert.deepEqual(shown, [['Game Capture HD60 S+']], 'the page’s own picker lists its devices')
})

test('cancel the picker before it lists the screens, Share again with a fresh offer: the second picker has Devices', async () => {
  const p = page(2)
  share.offerDevices(p.contents, LIST('Cam Link 4K'))
  const first = request(p.main)
  await tick()
  const win1 = windows.at(-1)
  await open(win1) // the first listing starts: getSources(window) pending
  ipc.on.get('share:cancel')({ sender: win1.webContents }) // Escape before the windows are listed
  assert.deepEqual(await first, {})
  share.offerDevices(p.contents, LIST('Cam Link 4K')) // Share again: the page offers again, then asks
  const second = request(p.main)
  await tick()
  const win2 = windows.at(-1)
  assert.notEqual(win2, win1)
  await open(win2)
  // the first (cancelled) listing finishes first, as it started first
  const pending1 = sourceCalls.filter((c) => !c.done)
  pending1[0].done = true; pending1[0].resolve([]); await tick(); await tick() // load1: windows
  const s1 = sourceCalls.find((c) => !c.done && String(c.types) === 'screen')
  if (s1) { s1.done = true; s1.resolve([]); await tick(); await tick() } // load1: screens, then it takes the list
  await listAll()
  const shown = deviceOffers(win2)
  ipc.on.get('share:cancel')({ sender: win2.webContents })
  await second
  assert.deepEqual(shown, [['Cam Link 4K']], 'the second picker lists the page’s fresh offer')
})
