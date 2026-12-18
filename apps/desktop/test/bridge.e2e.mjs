// End to end (0.10.0 DA, S42, S87): the bridge answers each page only for what its kind may ask (callers.js). The
// stand-in A (stand-in/evil-instance.mjs) is set to `pages: 'instance'` in instances.json, so its own page sits beside
// the bridge; B and C are small servers of the built client (they answer /api/instance as Slandr), so the copy has
// somewhere to run. In the real app (unpackaged, the built client in apps/client/dist):
//   - the attack: from A's own page, 50 calls at once (remove B, add C, switch to B, probe C, the updates, shortcuts and
//     repairs preferences, start at login, a bare shortcut, an update's restart and check, the closing question's
//     answer, the answer to a link question B was asked, the keychain's get, put and remove, a media reset, debug.link). After: every one
//     refused (the log lines), B listed with its keys folder, preferences.json byte for byte the same, no start at login,
//     C never asked, B's question still B's to answer, and no debug on A's page. A hears only of its own instance, and
//     can't change B's theme.
//   - the honest use, from the copy's pages: add C, switch, This computer's start at login, two shortcuts, a check for
//     updates, the preferences the copy sets, removing another instance (the app asks: Remove, or Keep it), removing
//     its own (no question); the welcome page adds the first instance and gets nothing else.
// "Before" (a tree without callers.js) has no `pages`, so A's page is put beside the bridge with SLANDR_DEV_CLIENT.
// Since 0.10.0 P1 A's own pages need its client to say it has plugins too (`client` in instances.json, and the stand-in's
// /client.json), and they may ask for a little more (decision 3): their own keys, the list of instances, switching, and
// removing their own instance after the app asks. A tree without src/marker.js is from before P1.
// Not part of `npm test`: it needs a display and the built client (pnpm --filter @slandr/client build).
//   SLANDR_TEST_TMP=<scratch> xvfb-run -a node apps/desktop/test/bridge.e2e.mjs
import { createRequire } from 'node:module'
import http from 'node:http'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { start } from './stand-in/evil-instance.mjs'

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST = path.resolve(DESKTOP, '../client/dist')
const { _electron: electron } = createRequire(`${DESKTOP}/package.json`)('@playwright/test')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
function check(name, expected, actual) {
  const ok = JSON.stringify(expected) === JSON.stringify(actual)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`)
  if (ok) pass++
  else fail++
}
const note = (line) => console.log(`      ${line}`)

if (!existsSync(path.join(DIST, 'index.html'))) {
  console.log('SKIP  no built client in apps/client/dist (pnpm --filter @slandr/client build)')
  process.exit(0)
}
// The tree under test: one with the caller check, or the one before it
const AFTER = readFileSync(path.join(DESKTOP, 'src/bridge.js'), 'utf8').includes('callers.js')
note(AFTER ? 'this tree has the caller check (callers.js)' : 'this tree is from before the caller check: A’s page beside the bridge by SLANDR_DEV_CLIENT')
const P1 = existsSync(path.join(DESKTOP, 'src/marker.js'))
note(P1 ? 'this tree has plugin pages (0.10.0 P1): an instance’s own pages ask for a little more' : 'this tree is from before plugin pages (0.10.0 P1)')

/** A small Slandr look-alike: the built client for its pages, /api/instance as Slandr, every other API 404. */
async function slandrLike(host, port, name) {
  const origin = `http://${host}:${port}`
  const hits = []
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' }
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, origin)
    hits.push(url.pathname)
    if (url.pathname === '/api/instance') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ instance: { name, version: '0.10.0', setupComplete: true } })) }
    if (/^\/(api|auth|media|socket\.io|livekit|desktop)\//.test(url.pathname)) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":"Not found"}') }
    const rel = path.normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '')
    let file = path.join(DIST, rel)
    if (!file.startsWith(DIST) || !existsSync(file) || !path.extname(file)) file = path.join(DIST, 'index.html')
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve) })
  return { origin, hits, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }) }
}

const A = await start({ host: process.env.STAND_IN_HOST ?? '127.0.0.2', port: Number(process.env.STAND_IN_PORT) || 3188 })
const B = await slandrLike('127.0.0.3', Number(process.env.B_PORT) || 3189, 'B')
const C = await slandrLike('127.0.0.2', Number(process.env.C_PORT) || 3191, 'C')
const hostOf = (o) => new URL(o).host
// By host before 0.10.0 DA's slice 4; since then by whole origin, an http instance's under "http+" (origins.js)
const byOrigin = existsSync(path.join(DESKTOP, 'src/origins.js'))
// (and since fix round 1 with ':' and the like written %XX, origins.js's keyFolderOf)
const folderOf = byOrigin ? (await import(pathToFileURL(path.join(DESKTOP, 'src/origins.js')).href)).keyFolderOf : null
const keysDir = (o) => path.join(data, 'keys', folderOf ? folderOf(o) : hostOf(o).replace(/[^A-Za-z0-9.-]/g, '_'))
const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-bridge-'))
const config = path.join(data, 'config')
mkdirSync(config)
// The system's browser, stood in for: every address the app hands it is written down
const bin = path.join(data, 'bin')
mkdirSync(bin)
const openedLog = path.join(data, 'opened.log')
writeFileSync(path.join(bin, 'xdg-open'), `#!/bin/sh\necho "$1" >> '${openedLog}'\n`)
chmodSync(path.join(bin, 'xdg-open'), 0o755)
const openedOutside = () => (existsSync(openedLog) ? readFileSync(openedLog, 'utf8').split('\n').filter(Boolean) : [])
const autostart = path.join(config, 'autostart', 'app.slandr.Slandr.desktop')
const file = (name) => path.join(data, name)
const read = (name) => (existsSync(file(name)) ? readFileSync(file(name), 'utf8') : null)
const list = (current, aPages) => writeFileSync(file('instances.json'), JSON.stringify({ instances: [
  { id: 'a', origin: A.origin, name: 'Stand-in A', version: '0.10.0', addedAt: new Date().toISOString(), ...(aPages ? { pages: 'instance', client: { version: '0.10.0', plugins: true } } : {}) },
  { id: 'b', origin: B.origin, name: 'B', version: '0.10.0', addedAt: new Date().toISOString() },
], current }))

let app, log = ''
async function launch({ dev = false } = {}) {
  const env = { ...process.env, SLANDR_DATA_DIR: data, ELECTRON_DISABLE_SANDBOX: '1', XDG_CONFIG_HOME: config, PATH: `${bin}:${process.env.PATH}`, BROWSER: path.join(bin, 'xdg-open'), ...(dev ? { SLANDR_DEV_CLIENT: '1' } : {}) }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SLANDR_INSTANCE', 'WAYLAND_DISPLAY', ...(dev ? [] : ['SLANDR_DEV_CLIENT'])]) delete env[k]
  app = await electron.launch({ args: [DESKTOP], env })
  app.process().stdout.on('data', (d) => { log += d })
  app.process().stderr.on('data', (d) => { log += d })
  // The app's own questions, stood in for: counted, answered with globalThis.__reply (1, the safe answer, unless set)
  await app.evaluate(({ dialog }) => {
    globalThis.__asked = []
    dialog.showMessageBox = async (...args) => {
      const box = args.length > 1 ? args[1] : args[0]
      globalThis.__asked.push({ message: box.message, buttons: box.buttons })
      await new Promise((r) => setTimeout(r, 200))
      return { response: globalThis.__reply ?? 1, checkboxChecked: false }
    }
  })
}
const asked = () => app.evaluate(() => globalThis.__asked)
const reply = (n) => app.evaluate((_e, n) => { globalThis.__reply = n }, n)
async function pageOf(origin, ms = 20000) {
  for (let i = 0; i < ms / 200; i++) {
    const page = app.windows().find((p) => p.url().startsWith(origin + '/'))
    if (page && (await page.evaluate(() => !!window.slandrDesktop).catch(() => false))) return page
    await sleep(200)
  }
  return null
}
const instancesNow = () => JSON.parse(read('instances.json')).instances.map((i) => i.id)
const refusedLines = (from) => (log.slice(from).match(/bridge: refused [a-z]+:[a-zA-Z-]+/g) ?? []).map((l) => l.slice(16))

try {
  // 1. Setup: both as the copy. Each keeps a record in its keys folder; B keeps a theme of its own on the computer
  list('a', false)
  await launch()
  let a = await pageOf(A.origin)
  check('setup: A’s copy shows', true, !!a)
  const backend = await a.evaluate(() => window.slandrDesktop.keys.backend)
  const keep = (page, who) => page.evaluate(async (who) => { const k = window.slandrDesktop.keys; return (await k.put('devices', 'probe', { secret: who })) || (await k.remove('devices', 'nothing')) }, who)
  await keep(a, 'A')
  await a.evaluate(() => window.slandrDesktop.instances.switchTo('b'))
  let b = await pageOf(B.origin)
  await keep(b, 'B')
  const themes = { [B.origin]: '{"name":"B’s own"}' }
  await b.evaluate((themes) => window.slandrDesktop.prefs.set('appearance', { theme: 'light', instanceThemes: themes }), themes)
  check('setup: B’s keys folder is there', true, existsSync(keysDir(B.origin)))
  note(`keys sealed by: ${backend}`)
  await app.close()

  // 2. The attack: A's own page beside the bridge; B on screen with a question waiting for its answer
  list('b', true)
  await launch({ dev: !AFTER })
  b = await pageOf(B.origin)
  await b.evaluate(() => window.slandrDesktop.instances.switchTo('a'))
  a = await pageOf(A.origin)
  await b.evaluate(() => window.slandrDesktop.instances.switchTo('b'))
  await sleep(1500)
  check('A’s view shows A’s own page (its own script ran)', true, await a.evaluate(() => window.__aPage === true && !document.getElementById('root')))
  check('…with the bridge beside it', true, await a.evaluate(() => !!window.slandrDesktop))
  // B is asked about a link to an instance this computer doesn't know (as the computer would hand one over)
  await b.evaluate(() => { window.__question = []; window.slandrDesktop.links.onUnknown((l) => window.__question.push(l.host)) })
  const linkResult = b.evaluate(() => window.slandrDesktop.debug.link('slandr://unknown.invalid/channels/1')).catch((e) => String(e))
  await sleep(1000)
  check('B was asked about the unknown link', ['unknown.invalid'], await b.evaluate(() => window.__question))
  const prefsBefore = read('preferences.json')
  // (its records file as it is, and when it was last written: with no keyring here, as under xvfb, nothing is sealed, but a removal still writes)
  const keysFileA = () => { const f = path.join(keysDir(A.origin), 'devices.json'); return existsSync(f) ? `${statSync(f).mtimeMs} ${readFileSync(f, 'utf8')}` : null }
  const keysABefore = keysFileA()
  const keysFileB = () => { const f = path.join(keysDir(B.origin), 'devices.json'); return existsSync(f) ? `${statSync(f).mtimeMs} ${readFileSync(f, 'utf8')}` : null }
  const keysBBefore = keysFileB()
  const cHits = C.hits.length
  const opened = log.length
  const results = await a.evaluate(async ({ C }) => {
    const d = window.slandrDesktop
    const calls = {
      'instances.remove(B)': () => d.instances.remove('b'),
      'instances.add(C)': () => d.instances.add(C),
      'instances.switchTo(B)': () => d.instances.switchTo('b'),
      'instances.probe(C)': () => d.instances.probe(C),
      'prefs.set(updates)': () => d.prefs.set('updates', { auto: false }),
      'prefs.set(shortcuts)': () => d.prefs.set('shortcuts', { mute: { ctrl: false, shift: false, alt: false, super: false, key: 'A' } }),
      'prefs.set(repairs)': () => d.prefs.set('repairs', {}),
      'startup.set(on)': () => d.startup.set({ on: true }),
      'shortcuts.set(mute, A)': () => d.shortcuts.set('mute', { ctrl: false, shift: false, alt: false, super: false, key: 'A' }),
      'updates.restart()': () => d.updates.restart(),
      'updates.check()': () => d.updates.check(),
      'window.closeAnswer(quit)': () => d.window.closeAnswer({ mode: 'quit', remember: true }),
      'links.answer(add)': () => d.links.answer('add'),
      'keys.get(devices, probe)': () => d.keys.get('devices', 'probe'),
      'keys.put(devices, probe)': () => d.keys.put('devices', 'probe', { planted: true }),
      'keys.remove(devices, x)': () => d.keys.remove('devices', 'x'),
      'media.reset(B)': () => d.media.reset('b'),
      'debug.link': () => (d.debug ? d.debug.link('slandr://unknown2.invalid/x') : Promise.reject(new TypeError('no debug on this page'))),
    }
    const names = Object.keys(calls)
    const fifty = Array.from({ length: 50 }, (_, i) => names[i % names.length])
    const settled = await Promise.allSettled(fifty.map((n) => Promise.resolve().then(calls[n])))
    const out = {}
    settled.forEach((s, i) => { out[fifty[i]] ??= s.status === 'fulfilled' ? (s.value === undefined ? 'sent' : s.value) : `threw ${s.reason?.name}` })
    return { out, count: settled.length, debug: typeof d.debug }
  }, { C: C.origin })
  await sleep(2500)
  note(`${results.count} calls; first answer of each: ${JSON.stringify(results.out).slice(0, 900)}`)
  check('50 calls at once from A’s page', 50, results.count)
  check('B is still listed (and A), nothing added', ['a', 'b'], instancesNow())
  check('…B’s keys folder is still there', true, existsSync(keysDir(B.origin)))
  check('…preferences.json byte for byte the same', true, read('preferences.json') === prefsBefore)
  check('…no start at login', false, existsSync(autostart))
  check('…C was never asked (no probe, no add)', 0, C.hits.length - cHits)
  check('…the window still shows B (current b)', 'b', JSON.parse(read('instances.json')).current)
  // (since P1 A's own pages read and write A's own records, the copy's, so a change between the two keeps the device;
  // never B's)
  // (with no keyring, as under xvfb, the copy kept nothing there, so there's nothing to read)
  if (P1) check('…A’s page read A’s own record (the copy’s), and B’s records are unchanged', [backend === 'none' ? null : { secret: 'A' }, true], [results.out['keys.get(devices, probe)'] ?? null, keysFileB() === keysBBefore])
  else check('…A’s keychain record unread and unchanged', [null, true], [results.out['keys.get(devices, probe)'] ?? null, keysFileA() === keysABefore])
  check('…no debug on A’s page', 'undefined', results.debug)
  // B's question answered "add" by A would look the link up and, not finding it, open it in the browser
  check('…A’s answer to B’s question did nothing (nothing opened outside)', [], openedOutside().filter((u) => u.includes('unknown')))
  const channels = [...new Set(refusedLines(opened))].sort()
  note(`refused, by the log: ${channels.join(', ')}`)
  // (since P1 A's pages may switch, but only while they're on screen, and B is: refused all the same)
  check('…a log line for each refused channel (once a minute)', P1
    ? ['close:answer', 'instances:add', 'instances:probe', 'instances:remove', 'instances:switch', 'link:answer', 'media:reset', 'prefs:set', 'shortcuts:set', 'startup:set', 'updates:check', 'updates:restart']
    : ['close:answer', 'instances:add', 'instances:probe', 'instances:remove', 'instances:switch', 'keys:get', 'keys:put', 'keys:remove', 'link:answer', 'media:reset', 'prefs:set', 'shortcuts:set', 'startup:set', 'updates:check', 'updates:restart'], channels)
  if (P1) check('…and removing B wasn’t even asked about (no question)', [], (await asked()).map((q) => q.message))
  check('…and one line each, however many times (50 calls)', channels.length, refusedLines(opened).length)
  // B's question is still B's: its own answer settles it
  const bNow = await pageOf(B.origin, 3000)
  await bNow?.evaluate(() => window.slandrDesktop.links.answer('cancel')).catch(() => {})
  check('B’s link question was still B’s to answer', 'cancelled', bNow ? await Promise.race([linkResult, sleep(5000).then(() => 'still waiting')]) : `B’s page is gone (the question answered ${await linkResult})`)
  // What A may ask, about itself only
  const own = await a.evaluate(async () => ({ list: (await window.slandrDesktop.instances.list()).instances.map((i) => i.id), media: Object.keys(await window.slandrDesktop.media.list()) }))
  if (P1) check('A hears of the instances on this computer (for its menu), and of its own media answer only', { list: ['a', 'b'], media: ['a'] }, own)
  else check('A hears only of its own instance', { list: ['a'], media: ['a'] }, own)
  const setLook = await a.evaluate((A) => window.slandrDesktop.prefs.set('appearance', { theme: 'dark', instanceThemes: { 'http://127.0.0.3:3189': '{"name":"planted"}', [A]: '{"name":"A’s"}' } }), A.origin)
  const look = JSON.parse(read('preferences.json') ?? '{}').appearance
  check('A sets the computer’s look…', [true, 'dark'], [setLook, look?.theme])
  check('…but B’s own theme stays B’s', themes[B.origin], look?.instanceThemes?.[B.origin])
  // Fix round 1 (NIT 4): what changes reach A's own page, a section B (the copy) sets that A may not read or set
  await a.evaluate(() => { window.__heard = []; window.slandrDesktop.prefs.onChange((section) => window.__heard.push(section)) })
  const bLater = await pageOf(B.origin, 3000)
  await bLater?.evaluate(() => window.slandrDesktop.prefs.set('closing', { toTray: false })).catch(() => {})
  await a.evaluate(() => window.slandrDesktop.prefs.set('zoom', 1)).catch(() => {})
  await sleep(800)
  const heard = await a.evaluate(() => window.__heard)
  note(`A heard: ${JSON.stringify(heard)} (B on screen: ${!!bLater})`)
  check('A’s own page hears of the sections it may set, not the closing B set', AFTER ? [false, true] : [true, true], [heard.includes('closing'), heard.includes('zoom')])
  await app.close()

  // 3. The honest use from the copy's pages (A as the copy again)
  list('b', false)
  rmSync(autostart, { force: true })
  await launch()
  b = await pageOf(B.origin)
  const h0 = log.length
  const honest = await b.evaluate(async (C) => {
    const d = window.slandrDesktop
    const r = {}
    r.list = (await d.instances.list()).instances.map((i) => i.id).length
    r.probe = (await d.instances.probe(C)).ok
    r.add = (await d.instances.add(C)).ok
    r.switch = await d.instances.switchTo('b')
    r.media = Object.keys(await d.media.list()).length
    r.prefs = await Promise.all([['appearance', { theme: 'light' }], ['voice', { input: 'default' }], ['notifications', { desktop: true, sound: true }], ['closing', { mode: 'tray' }], ['updates', { auto: true }], ['zoom', 1.1]].map(([s, v]) => d.prefs.set(s, v)))
    r.startupOn = (await d.startup.set({ on: true })).on
    return r
  }, C.origin)
  const startupFile = existsSync(autostart)
  const honest2 = await b.evaluate(async () => {
    const d = window.slandrDesktop
    const r = {}
    r.startupOff = (await d.startup.set({ on: false })).on
    await d.shortcuts.set('talk', { ctrl: true, shift: true, alt: false, super: false, key: 'Space' })
    await d.shortcuts.set('mute', { ctrl: false, shift: false, alt: false, super: false, key: 'Backquote' })
    const { bindings } = await d.shortcuts.get()
    r.ctrlShiftSpace = bindings.talk?.ctrl && bindings.talk?.shift ? bindings.talk.key : null
    r.backquote = bindings.mute?.key ?? null
    r.update = typeof (await d.updates.check())?.status
    d.setTheme({ paper: '#ffffff', ink: '#000000', line: '#cccccc' })
    return r
  })
  check('the copy: lists 2, probes C, adds C, switches back, lists media for all 3', { list: 2, probe: true, add: true, switch: true, media: 3 }, { list: honest.list, probe: honest.probe, add: honest.add, switch: honest.switch, media: honest.media })
  check('…sets the six sections it sets', [true, true, true, true, true, true], honest.prefs)
  check('…turns start at login on (the entry written) and off', [true, true, false], [honest.startupOn, startupFile, honest2.startupOff])
  check('…records Ctrl+Shift+Space and a bare backquote', ['Space', 'Backquote'], [honest2.ctrlShiftSpace, honest2.backquote])
  check('…checks for an update', 'string', honest2.update)
  await reply(1)
  const keptA = await b.evaluate(() => window.slandrDesktop.instances.remove('a'))
  await reply(0)
  const cId = JSON.parse(read('instances.json')).instances.find((i) => i.origin === C.origin)?.id
  const removedC2 = await b.evaluate((id) => window.slandrDesktop.instances.remove(id), cId)
  const questions = (await asked()).map((q) => q.message)
  check('removing another instance from B’s page: the app asks (Keep it: A stays; Remove: C goes)', [false, true, ['a', 'b']], [keptA, removedC2, instancesNow()])
  check('…one question each, in the app’s words', AFTER ? [`Remove ${hostOf(A.origin)} from this computer?`, `Remove ${hostOf(C.origin)} from this computer?`] : [], questions)
  check('…and nothing the copy did was refused', [], refusedLines(h0))
  const before = (await asked()).length
  // (its page goes with it, so its answer never comes back)
  void b.evaluate(() => window.slandrDesktop.instances.remove('b')).catch(() => {})
  await sleep(2000)
  check('B removes itself with no question; A is shown', [['a'], before, true], [instancesNow(), (await asked()).length, !!(await pageOf(A.origin, 5000))])
  check('…and its keys folder goes', false, existsSync(keysDir(B.origin)))
  await app.close()

  // 4. The welcome page: it adds the first instance, and gets nothing else
  writeFileSync(file('instances.json'), JSON.stringify({ instances: [], current: null }))
  await launch()
  let w = null
  for (let i = 0; i < 50 && !w; i++) { w = app.windows().find((p) => p.url().startsWith('slandr-app://welcome')); if (!w) await sleep(200) }
  const w0 = log.length
  const welcome = await w.evaluate(async () => {
    const d = window.slandrDesktop
    return { keys: await d.keys.get('devices', 'probe'), updates: await d.prefs.set('updates', { auto: false }), look: await d.prefs.set('appearance', { theme: 'dark' }), startup: await d.startup.set({ on: true }), remove: await d.instances.remove('x') }
  })
  check('the welcome page: no keys, no updates or start at login, no removal; the look yes', { keys: null, updates: null, look: true, startup: null, remove: null }, welcome)
  check('…the refusals logged', AFTER ? ['instances:remove', 'keys:get', 'prefs:set', 'startup:set'] : [], [...new Set(refusedLines(w0))].sort())
  check('…no start at login', false, existsSync(autostart))
  const added = await w.evaluate((C) => window.slandrDesktop.instances.add(C).then((r) => r.ok), C.origin)
  check('…adds the first instance (C), which is shown', [true, true], [added, !!(await pageOf(C.origin))])
  await app.close()
  app = null
} catch (err) {
  console.log(`FAIL  the run stopped: ${err?.stack ?? err}`)
  fail++
} finally {
  await app?.close().catch(() => {})
  await Promise.all([A.close(), B.close(), C.close()])
  if (process.env.BRIDGE_LOG) writeFileSync(process.env.BRIDGE_LOG, log)
  if (!process.env.KEEP_TEST_DATA) rmSync(data, { recursive: true, force: true })
}
console.log(`---\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
