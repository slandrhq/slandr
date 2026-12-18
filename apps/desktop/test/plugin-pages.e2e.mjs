// End to end (0.10.0 P1): an instance's own pages, for that instance only. P is a small server of a client built with
// Slandr's test plugin (PLUGIN_DIST, its /client.json saying plugins: true); Q one of the plain build (apps/client/dist,
// plugins: false) that also stands in for an API that wants its cookie. P is chosen for its own pages (`pages:
// 'instance'` in instances.json, as slice 3's switch will set it). In the real app (unpackaged):
//   - the marker: P's first view is the copy until its /client.json has been read; then its own pages, and Q the copy
//     throughout (no file of Q's client is ever asked of Q);
//   - the honest use: P's own pages are P's build (the test plugin's code in its script), told `pages: 'instance'`;
//     they read the keys the copy kept for P (no new device), list both instances and switch to Q and back with each
//     view's page kept, open the app's own page for adding one (and Cancel comes back), and get the media question once
//     and the microphone when it's allowed;
//   - the attack: from P's own pages, 50 calls at once (remove Q, add, probe a LAN address, the updates preference,
//     start at login, a shortcut, an update's restart, the closing and link answers, the keys under other names), a
//     write and the socket's handshake to Q with credentials, the window sent to P's API, a service worker, 20
//     microphones: every management call refused, Q untouched with its keys, Q never sees its cookie, the navigation
//     opens outside, no worker, one question;
//   - every lie about the marker (a string "true", a client of 0.9.21, the app's page in its place, a redirect, 5 MB,
//     no answer) and the downgrades (plugins taken out while P's own pages are open; a client older than 0.10.0): the
//     copy, and a page that loaded as P's own stays refused everything the copy may do;
//   - P removes itself only after the app asks, in the copy's words.
// Not part of `npm test`: it needs a display, the plain build (pnpm --filter @slandr/client build) and one with the
// test plugin: SLANDR_CLIENT_PLUGINS=./test/plugin/index.tsx npx vite build --outDir <PLUGIN_DIST> (from apps/client).
// The tree's own version is the release before 0.10.0 until the release, so P's /client.json is answered as that
// build wrote it with its version raised to 0.10.0 (`version` below says so).
//   PLUGIN_DIST=<folder> SLANDR_TEST_TMP=<scratch> xvfb-run -a node apps/desktop/test/plugin-pages.e2e.mjs
// With PLUGIN_APP_URL (a real instance whose client is the build with the test plugin, its /client.json saying 0.10.0 or
// later; API_URL, CLIENT_URL and DATABASE_URL for the integration suites' accounts), a last part signs in there: the
// copy shows no test plugin, its own pages show the plugin's Home card.
import { createRequire } from 'node:module'
import http from 'node:http'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DIST = path.resolve(DESKTOP, '../client/dist')
const PLUGIN_DIST = process.env.PLUGIN_DIST ? path.resolve(process.env.PLUGIN_DIST) : null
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

if (!existsSync(path.join(DIST, 'index.html')) || !PLUGIN_DIST || !existsSync(path.join(PLUGIN_DIST, 'index.html'))) {
  console.log('SKIP  needs the plain build in apps/client/dist and one with the test plugin in PLUGIN_DIST')
  process.exit(0)
}
const MARKER_TEXT = 'slandr-client-test-plugin'
// PLUGIN_PAGES_ONLY=attack,lies runs those parts alone (each starts the app itself): marker, honest, switch, fallback, backoff, attack, call, lies, downgrade, remove, signed-in
const ONLY = (process.env.PLUGIN_PAGES_ONLY ?? '').split(',').filter(Boolean)
const run = (part) => !ONLY.length || ONLY.includes(part)
const P1 = existsSync(path.join(DESKTOP, 'src/marker.js'))
note(P1 ? 'this tree has plugin pages (src/marker.js)' : 'this tree is from before plugin pages: P’s own pages come from `pages` alone')
const built = JSON.parse(readFileSync(path.join(PLUGIN_DIST, 'client.json'), 'utf8'))
const raise = (v) => (v.split('.').map(Number).reduce((a, n, i) => a || (n > [0, 10, 0][i] ? 1 : n < [0, 10, 0][i] ? -1 : 0), 0) < 0 ? '0.10.0' : v)
const version = raise(built.version)
note(`P’s build wrote ${JSON.stringify(built)}; answered with version ${version}`)
check('the plugin build’s marker says plugins: true, and nothing else', ['plugins', 'version', true], [...Object.keys(built).sort(), built.plugins])

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' }
/** A small Slandr look-alike serving a built client, /api/instance as Slandr; the rest of its API wants its cookie. */
async function slandrLike(host, port, name, dist) {
  const origin = `http://${host}:${port}`
  const hits = []
  const self = { origin, hits, marker: null, down: null }
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, origin)
    const cookie = /better-auth\.session_token=/.test(req.headers.cookie ?? '')
    hits.push({ method: req.method, path: url.pathname, cookie, origin: req.headers.origin ?? null })
    // (slice 4) Down: 'gone', no answer at all (the connection dropped); 503, nginx's while Slandr restarts (its static
    // files, /client.json among them, still answer)
    if (self.down === 'gone') return req.socket.destroy()
    // ('pages', fix round 2: its own pages, loaded as a page, answer 503, while its front page answers when the app asks
    // it itself, as a visitor's fetch would)
    if (self.down === 'pages' && /text\/html/.test(req.headers.accept ?? '') && url.pathname !== '/client.json' && !url.pathname.startsWith('/assets/')) { res.writeHead(503, { 'content-type': 'text/html' }); return res.end('<!doctype html><title>Slandr is restarting</title>') }
    if (self.down === 503 && url.pathname !== '/client.json' && !url.pathname.startsWith('/assets/')) { res.writeHead(503, { 'content-type': 'text/html', 'retry-after': '10' }); return res.end('<!doctype html><title>Slandr is restarting</title>') }
    if (url.pathname === '/client.json' && self.marker) return self.marker(req, res)
    if (url.pathname === '/real.json') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ version, plugins: true })) }
    if (url.pathname === '/api/instance') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ instance: { name, version: '0.10.0', setupComplete: true } })) }
    if (/^\/(api|auth|media|socket\.io|livekit|desktop)\//.test(url.pathname)) {
      // Its API answers only with its own cookie (as Slandr does), and says so
      res.writeHead(cookie ? 200 : 401, { 'content-type': 'application/json' })
      return res.end(JSON.stringify(cookie ? { ok: true } : { error: 'Unauthorized' }))
    }
    const rel = path.normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '')
    let file = path.join(dist, rel)
    if (!file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) file = path.join(dist, 'index.html')
    let body = readFileSync(file)
    if (rel === path.normalize('/client.json')) body = JSON.stringify({ ...JSON.parse(String(body)), version: dist === PLUGIN_DIST ? version : JSON.parse(String(body)).version })
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
    res.end(body)
  })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve) })
  self.close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()) })
  return self
}

const P = await slandrLike('127.0.0.2', Number(process.env.P_PORT) || 3196, 'P', PLUGIN_DIST)
const Q = await slandrLike('127.0.0.3', Number(process.env.Q_PORT) || 3197, 'Q', DIST)
const hostOf = (o) => new URL(o).host
const folderOf = existsSync(path.join(DESKTOP, 'src/origins.js')) ? (await import(pathToFileURL(path.join(DESKTOP, 'src/origins.js')).href)).keyFolderOf : (o) => hostOf(o)
const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-plugin-pages-'))
const keysDir = (o) => path.join(data, 'keys', folderOf(o))
const config = path.join(data, 'config')
mkdirSync(config)
const bin = path.join(data, 'bin')
mkdirSync(bin)
const openedLog = path.join(data, 'opened.log')
writeFileSync(path.join(bin, 'xdg-open'), `#!/bin/sh\necho "$1" >> '${openedLog}'\n`)
chmodSync(path.join(bin, 'xdg-open'), 0o755)
const openedOutside = () => (existsSync(openedLog) ? readFileSync(openedLog, 'utf8').split('\n').filter(Boolean) : [])
const autostart = path.join(config, 'autostart', 'app.slandr.Slandr.desktop')
const file = (name) => path.join(data, name)
const read = (name) => (existsSync(file(name)) ? readFileSync(file(name), 'utf8') : null)
const stored = () => JSON.parse(read('instances.json'))
const storedOf = (id) => stored().instances.find((i) => i.id === id) ?? null
/** instances.json: P chosen for its own pages (with `client` as last read, or none), Q plain. */
function list(current, pClient, extra = {}) {
  writeFileSync(file('instances.json'), JSON.stringify({ instances: [
    { id: 'p', origin: P.origin, name: 'P', version: '0.10.0', addedAt: new Date().toISOString(), pages: 'instance', ...(pClient ? { client: pClient } : {}), ...extra },
    { id: 'q', origin: Q.origin, name: 'Q', version: '0.10.0', addedAt: new Date().toISOString() },
  ], current }))
}
const assetsOf = (server, from = 0) => server.hits.slice(from).filter((h) => h.path.startsWith('/assets/')).length

let app, log = ''
async function launch(extra = {}) {
  const env = { ...process.env, ...extra, SLANDR_DATA_DIR: data, ELECTRON_DISABLE_SANDBOX: '1', XDG_CONFIG_HOME: config, PATH: `${bin}:${process.env.PATH}`, BROWSER: path.join(bin, 'xdg-open') }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SLANDR_INSTANCE', 'WAYLAND_DISPLAY', 'SLANDR_DEV_CLIENT']) delete env[k]
  app = await electron.launch({ args: [DESKTOP, '--use-fake-device-for-media-stream'], env })
  app.process().stdout.on('data', (d) => { log += d })
  app.process().stderr.on('data', (d) => { log += d })
  // The app's own questions, stood in for: counted, answered with globalThis.__reply (1, the safe answer, unless set)
  await app.evaluate(({ dialog }) => {
    globalThis.__asked = []
    dialog.showMessageBox = async (...args) => {
      const box = args.length > 1 ? args[1] : args[0]
      globalThis.__asked.push({ message: box.message, detail: box.detail, buttons: box.buttons })
      await new Promise((r) => setTimeout(r, 200))
      return { response: globalThis.__reply ?? 1, checkboxChecked: false }
    }
  })
  // A keyring, stood in for (a display under test has none, and then nothing is kept in the app's keychain): a
  // reversible seal, so what the copy keeps there and what P's own pages read are the app's real records
  await app.evaluate(({ safeStorage }) => {
    safeStorage.isEncryptionAvailable = () => true
    safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret'
    safeStorage.encryptString = (text) => Buffer.from(`stand-in:${text}`)
    safeStorage.decryptString = (sealed) => { const t = sealed.toString(); if (!t.startsWith('stand-in:')) throw new Error('not sealed here'); return t.slice(9) }
  })
  // Each instance's session cookie, as signing in would leave it
  await app.evaluate(async ({ session }, list) => {
    for (const [url, value] of list) await session.defaultSession.cookies.set({ url, name: 'better-auth.session_token', value, httpOnly: true, sameSite: 'lax' })
  }, [[P.origin, 'p-session'], [Q.origin, 'q-session']])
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
async function welcomePage(ms = 10000) {
  for (let i = 0; i < ms / 200; i++) {
    const page = app.windows().find((p) => p.url().startsWith('slandr-app://welcome'))
    if (page) return page
    await sleep(200)
  }
  return null
}
const pagesSaid = (page) => page.evaluate(() => ({ pages: window.slandrDesktop.instance.pages ?? null, bridge: window.slandrDesktop.bridgeVersion ?? null }))
/** Whether the page's own scripts carry the test plugin (its build, not the app's copy). */
const carriesPlugin = (page) => page.evaluate(async (marker) => {
  for (const s of document.querySelectorAll('script[src]')) { try { if ((await (await fetch(s.src)).text()).includes(marker)) return true } catch { /* next */ } }
  return false
}, MARKER_TEXT)
const refusedLines = (from) => (log.slice(from).match(/bridge: refused [a-z]+:[a-zA-Z-]+/g) ?? []).map((l) => l.slice(16))
// A click in the page, as the person's (fix round 1: an instance's own pages switch only just after one)
const clickIn = (page) => page.mouse.click(3, 3)
const windowState = () => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return { visible: w.isVisible(), focused: w.isFocused(), showing: w.contentView.children.filter((v) => v.getVisible?.() && v.webContents).map((v) => v.webContents.getURL().replace(/\?.*$/, '').replace(/\/[^/]*$/, '')) } })
const waitFor = async (fn, ms = 8000) => { for (let i = 0; i < ms / 200; i++) { if (await fn()) return true; await sleep(200) } return false }

try {
  let p, q
  if (run('marker')) {
  // 1. The marker isn't read yet: P's first view is the copy; its /client.json is read and kept
  list('p', null)
  await launch()
  p = await pageOf(P.origin)
  check('before its marker is read, P shows the app’s copy', { pages: 'copy', bridge: 1 }, P1 ? await pagesSaid(p) : { pages: 'copy', bridge: 1 })
  check('…its client’s files came from the app (none asked of P)', 0, assetsOf(P))
  check('P’s marker read and kept in instances.json', { version, plugins: true }, (await waitFor(() => storedOf('p')?.client)) ? storedOf('p').client : null)
  check('…and Q’s (no plugins)', false, (await waitFor(() => storedOf('q')?.client)) ? storedOf('q').client.plugins : null)
  check('…each read with no cookie (both have one in the app’s session)', [true, true, 0], [P.hits.some((h) => h.path === '/client.json'), Q.hits.some((h) => h.path === '/client.json'), [...P.hits, ...Q.hits].filter((h) => h.path === '/client.json' && h.cookie).length])
  // The copy keeps keys for each: a record and the device's mark
  const keep = (page, who) => page.evaluate(async (who) => { const k = window.slandrDesktop.keys; return [await k.put('devices', 'probe', { secret: who }), await k.put('device', 'mark', `device-of-${who}`)] }, who)
  check('the copy keeps P’s keys', [true, true], await keep(p, 'P'))
  await p.evaluate(() => window.slandrDesktop.instances.switchTo('q'))
  q = await pageOf(Q.origin)
  check('…and Q’s', [true, true], await keep(q, 'Q'))
  await app.close()
  }

  if (run('honest')) {
  // 2. Its own pages: P from the network, Q the copy
  const qAssets0 = Q.hits.length
  const pAssets0 = P.hits.length
  list('p', { version, plugins: true })
  await launch()
  p = await pageOf(P.origin)
  check('P shows its own pages, told so', { pages: 'instance', bridge: 1 }, await pagesSaid(p))
  check('…from P (its client’s files asked of it)', true, assetsOf(P, pAssets0) > 0)
  check('…which are its build with the test plugin', true, await carriesPlugin(p))
  // The keys the copy kept: the same records, so the device is the same one
  check('P’s own pages read the keys the copy kept for P (the same device)', [{ secret: 'P' }, 'device-of-P'], await p.evaluate(async () => [await window.slandrDesktop.keys.get('devices', 'probe'), await window.slandrDesktop.keys.get('device', 'mark')]))
  const heard = (await p.evaluate(() => window.slandrDesktop.instances.list())).instances
  check('…and hear of both instances', ['p', 'q'], heard.map((i) => i.id))
  // (fix round 2) …the other only by name and address (what the strip says); their own as the copy hears it
  check('…the other instance: only its id, origin, host and name', [['host', 'id', 'name', 'origin'], ['host', 'id', 'name', 'origin', 'pages', 'plugins', 'version']], [Object.keys(heard.find((i) => i.id === 'q')).sort(), Object.keys(heard.find((i) => i.id === 'p')).sort()])
  await p.evaluate(() => { window.__kept = 'P’s page' })
  // (fix round 1) Not on their own: a switch with no click of the person's just before it (a key doesn't count) is refused
  await sleep(1800)
  const unasked0 = log.length
  check('…a switch of its own choosing (no click just before) refused', [null, 'p'], [await p.evaluate(() => window.slandrDesktop.instances.switchTo('q')), stored().current])
  check('…logged so', true, /refused instances:switch .*\(not just after a click\)/.test(log.slice(unasked0)))
  await clickIn(p)
  check('…and switch to Q just after the person’s click (its menu)', true, await p.evaluate(() => window.slandrDesktop.instances.switchTo('q')))
  q = await pageOf(Q.origin)
  check('Q is the copy', { pages: 'copy', bridge: 1 }, await pagesSaid(q))
  check('…which hears all of every instance, as before', ['host', 'id', 'name', 'origin', 'pages', 'plugins', 'version'], Object.keys((await q.evaluate(() => window.slandrDesktop.instances.list())).instances.find((i) => i.id === 'p')).sort())
  await q.evaluate(() => { window.__kept = 'Q’s page' })
  // P's pages behind Q's: they can't switch the window, open the add page over it or ask to remove P
  const behind0 = log.length
  const behind = await p.evaluate(async () => { const d = window.slandrDesktop.instances; return [await d.switchTo('p'), await d.openAdd(), await d.remove('p')] })
  await sleep(300)
  // (the switch's line was written a moment ago, for the switch with no click: one a minute a channel)
  check('P’s pages behind Q’s: no switch, no add page, no removal question (refused: not on screen)', [[null, null, null], 'q', 0, ['instances:openAdd', 'instances:remove']], [behind, stored().current, (await asked()).length, [...new Set(refusedLines(behind0))].sort()])
  // (fix round 1) The window in use on Q, a field focused there: P's pages behind can't bring P up, and keys stay Q's
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.show(); w.focus() })
  await q.evaluate(() => { const i = document.createElement('input'); i.id = '__typing'; document.body.append(i); i.focus(); window.__qKeys = []; i.addEventListener('keydown', (e) => window.__qKeys.push(e.key)) })
  await p.evaluate(() => { window.__pKeys = []; document.addEventListener('keydown', (e) => window.__pKeys.push(e.key), true) })
  const inUse = await windowState()
  const show0 = log.length
  await p.evaluate(() => window.slandrDesktop.window.show())
  await sleep(800)
  await q.keyboard.type('sec')
  await sleep(300)
  note(`the window before P’s window.show: ${JSON.stringify(inUse)}`)
  check('P’s pages behind Q’s, the window in use: window.show refused, Q stays on screen, the keys go to Q', [true, 'q', true, ['s', 'e', 'c'], []], [/refused window:show .*\(the window is in use\)/.test(log.slice(show0)), stored().current, (await windowState()).showing.some((u) => u.startsWith(Q.origin)), await q.evaluate(() => window.__qKeys), await p.evaluate(() => window.__pKeys)])
  // …and with the window hidden (a notification's click), P comes up
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide())
  await p.evaluate(() => window.slandrDesktop.window.show())
  await sleep(800)
  const shown = await windowState()
  check('…with the window hidden (a notification’s click): P’s window.show brings P up', [true, 'p', true], [shown.visible, stored().current, shown.showing.some((u) => u.startsWith(P.origin))])
  await sleep(500)
  check('back on P: each view’s page is the one it was (nothing loaded again)', ['P’s page', 'Q’s page'], [await p.evaluate(() => window.__kept), await q.evaluate(() => window.__kept)])
  check('…and Q’s pages came from the app throughout (no file of its client asked of Q)', 0, assetsOf(Q, qAssets0))
  // Add: the app's own page, and Cancel comes back
  check('P’s Add opens the app’s own page for it', true, await p.evaluate(() => window.slandrDesktop.instances.openAdd()))
  const w = await welcomePage()
  check('…the welcome page, adding, with Cancel', [true, false], w ? [w.url().includes('adding=1'), await w.locator('#back').isHidden()] : null)
  // (which of the window's views shows: the welcome page while adding, P's after)
  const showing = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter((v) => v.getVisible?.() && v.webContents).map((v) => v.webContents.getURL().replace(/\?.*$/, '')))
  const whileAdding = await showing()
  await w?.locator('#back').click()
  await waitFor(async () => (await showing()).some((u) => u.startsWith(P.origin)))
  check('…and Cancel goes back to P’s page, as it was', [['slandr-app://welcome/'], true, 'P’s page', 'p'], [whileAdding, (await showing()).some((u) => u.startsWith(P.origin)), await p.evaluate(() => window.__kept), stored().current])

  await app.close()
  }
  if (run('switch')) {
  // 2b. (0.10.0 P1 slice 3) The person's answer: asked on the app's copy, kept, and the view made again with it
  writeFileSync(file('instances.json'), JSON.stringify({ instances: [
    { id: 'p', origin: P.origin, name: 'P', version: '0.10.0', addedAt: new Date().toISOString(), client: { version, plugins: true } },
    { id: 'q', origin: Q.origin, name: 'Q', version: '0.10.0', addedAt: new Date().toISOString(), client: { version: '0.10.0', plugins: false } },
  ], current: 'p' }))
  await launch()
  p = await pageOf(P.origin)
  const listed = await p.evaluate(() => window.slandrDesktop.instances.list().then((r) => r.instances.map((i) => [i.id, i.plugins, i.pages])))
  check('not asked yet: P is the copy; the list says P has pages of its own, not answered, and Q none', ['copy', [['p', true, null], ['q', false, null]]], [(await pagesSaid(p)).pages, listed])
  const s0 = log.length
  check('“Use its pages” on P’s copy: kept, and P’s view made again as its own pages', [true, 'instance'], [await p.evaluate(() => window.slandrDesktop.instances.setPages('instance')).catch(() => true), (await waitFor(() => storedOf('p')?.pages === 'instance')) ? 'instance' : storedOf('p')?.pages])
  await sleep(1500)
  p = await pageOf(P.origin)
  check('…now P’s own pages (a new page), and the log says the person chose', ['instance', true], [(await pagesSaid(p)).pages, /127\.0\.0\.2:\d+: its own pages, as the person chose/.test(log.slice(s0))])
  check('…which can’t change their answer, or Q’s', [null, null], [await p.evaluate(() => window.slandrDesktop.instances.setPages('copy')), await p.evaluate(() => window.slandrDesktop.instances.setPages('instance'))])
  // “Open the app’s own pages” from P's own pages: This computer on the copy, for now
  check('“Open the app’s own pages”: P’s copy, at This computer, the answer kept', [true], [await p.evaluate(() => window.slandrDesktop.instances.openAppPages()).catch(() => true)])
  await sleep(1500)
  p = await pageOf(P.origin)
  // (signed out here, the copy sends This computer on to its sign-in page, with it as where to go next)
  check('…the copy, sent to This computer, P’s answer still its own pages', ['copy', true, 'instance'], [(await pagesSaid(p)).pages, decodeURIComponent(p.url()).includes('/settings/computer'), storedOf('p').pages])
  // …where its own pages come back by choosing them, or the app's own are kept
  await p.evaluate(() => window.slandrDesktop.instances.setPages('instance')).catch(() => { /* (its page goes with the view, sometimes before the answer) */ })
  await sleep(1500)
  p = await pageOf(P.origin)
  check('…choosing its own there: P’s own pages again', 'instance', (await pagesSaid(p)).pages)
  await p.evaluate(() => window.slandrDesktop.instances.openAppPages()).catch(() => { /* (its page goes with the view, sometimes before the answer) */ })
  await sleep(1500)
  p = await pageOf(P.origin)
  const a0 = P.hits.length
  await p.evaluate(() => window.slandrDesktop.instances.setPages('copy'))
  await sleep(1500)
  p = await pageOf(P.origin)
  check('…choosing the app’s own: kept, the copy stays (0 of P’s files asked)', ['copy', 'copy', 0], [(await pagesSaid(p)).pages, storedOf('p').pages, assetsOf(P, a0)])
  await p.evaluate(() => window.slandrDesktop.instances.switchTo('q'))
  q = await pageOf(Q.origin)
  check('Q (no pages of its own) can’t be set to them', null, await q.evaluate(() => window.slandrDesktop.instances.setPages('instance')))
  await app.close()
  // The answer is kept across a start; "Not now" (the app's own) keeps the strip away
  await launch()
  q = await pageOf(Q.origin)
  await q.evaluate(() => window.slandrDesktop.instances.switchTo('p'))
  p = await pageOf(P.origin)
  check('after a start: P’s answer (the app’s own) kept, P the copy', ['copy', 'copy'], [storedOf('p').pages, (await pagesSaid(p)).pages])
  await app.close()
  }

  if (run('fallback')) {
  // 2c. (0.10.0 P1 slice 4) P can't be reached: the app's copy stands in, says so, and P's own pages come back by themselves
  const standing = (page) => page.evaluate(() => ({ pages: window.slandrDesktop.instance.pages, standIn: !!window.slandrDesktop.instance.standIn }))
  const strip = (page) => page.evaluate(() => [...document.querySelectorAll('[role=status]')].some((e) => /Showing the app’s own pages while/.test(e.textContent ?? '')))
  const unreachable = (page) => page.evaluate(() => /Can.t reach the server\./.test(document.body.innerText))
  list('p', { version, plugins: true })
  P.down = 'gone'
  let t0 = Date.now()
  await launch()
  p = await pageOf(P.origin)
  await waitFor(() => p.evaluate(() => !!window.slandrDesktop.instance.standIn).catch(() => false), 8000)
  p = await pageOf(P.origin)
  const tDown = Date.now() - t0
  await waitFor(() => unreachable(p), 10000)
  check('P down at the start (no answer): the copy stands in, with the strip and “Can’t reach the server.”', [{ pages: 'copy', standIn: true }, true, true, 'instance'], [await standing(p), await strip(p), await unreachable(p), storedOf('p').pages])
  note(`the copy stood in ${tDown} ms after the start`)
  check('…within 5 seconds of the start (app start included)', true, tDown < 5000 + 4000)
  P.down = null
  t0 = Date.now()
  const back = await waitFor(async () => { const pg = await pageOf(P.origin, 1000); return !!pg && (await pg.evaluate(() => window.slandrDesktop.instance.pages).catch(() => null)) === 'instance' }, 40000)
  note(`P’s own pages back ${Date.now() - t0} ms after P answered`)
  check('P answers again: its own pages come back by themselves within 35 s', [true, true], [back, Date.now() - t0 < 36000])
  // 503 (nginx while Slandr restarts) as P's own pages load again: the same, and the copy keeps standing in while it lasts
  p = await pageOf(P.origin)
  P.down = 503
  await p.evaluate(() => location.reload())
  await waitFor(async () => { const pg = await pageOf(P.origin, 1000); return !!pg && !!(await pg.evaluate(() => window.slandrDesktop.instance.standIn).catch(() => false)) }, 8000)
  p = await pageOf(P.origin)
  check('P answers 503 as its pages load again: the copy stands in', { pages: 'copy', standIn: true }, await standing(p))
  await sleep(33000)
  p = await pageOf(P.origin)
  check('…and still after 33 s of 503 (its /client.json answering all the while)', { pages: 'copy', standIn: true }, await standing(p))
  // Plugins taken out meanwhile: the copy, without the strip, the answer kept
  P.down = null
  P.marker = (_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ version, plugins: false })) }
  await waitFor(async () => { const pg = await pageOf(P.origin, 1000); return !!pg && !(await pg.evaluate(() => window.slandrDesktop.instance.standIn).catch(() => true)) }, 40000)
  p = await pageOf(P.origin)
  check('P back without plugins: the copy, no strip, the answer kept, what it said kept', [{ pages: 'copy', standIn: false }, false, 'instance', false], [await standing(p), await strip(p), storedOf('p').pages, storedOf('p').client.plugins])
  P.marker = null
  await app.close()
  }

  if (run('backoff')) {
  // 2d. (fix round 2) A front page that answers while its own pages answer 503: the stand-in looks again after 30 s,
  // then twice as long after each return that fails again, so its own pages come back at 30, 90 and 210 s in five
  // minutes, not ten times. Scaled by PLUGIN_PAGES_STANDIN_MS (3 s here for 30 s: the app's SLANDR_TEST_STANDIN_MS)
  const base = Number(process.env.PLUGIN_PAGES_STANDIN_MS) || 3000
  list('p', { version, plugins: true })
  P.down = 'pages'
  const b0 = log.length
  await launch({ SLANDR_TEST_STANDIN_MS: String(base) })
  await sleep(base * 10)
  const backs = (log.slice(b0).match(/its own pages come back/g) ?? []).length
  const stands = (log.slice(b0).match(/the app’s own pages stand in, looking again in/g) ?? []).length
  const waits = (log.slice(b0).match(/looking again in (\d+) s/g) ?? []).map((l) => Number(l.match(/\d+/)[0]))
  note(`${base * 10 / 1000} s of 503 behind an answering front page: its own pages came back ${backs} times, the copy stood in ${stands} times, waits ${JSON.stringify(waits)} s`)
  check('…its own pages back at most 4 times in that time (30, 90, 210 s at full scale), each wait twice the last', [true, true], [backs <= 4 && backs >= 2, waits.every((w, i) => i === 0 || w >= waits[i - 1] * 2 - 1 || w >= Math.round(base * 20 / 1000) - 1)])
  // …and when its own pages answer again, they come back within one check
  P.down = null
  const r0 = Date.now()
  const backAgain = await waitFor(async () => { const pg = await pageOf(P.origin, 1000); return !!pg && (await pg.evaluate(() => window.slandrDesktop.instance.pages).catch(() => null)) === 'instance' }, base * 20 + 10000)
  const took = Date.now() - r0
  note(`its own pages back ${took} ms after they answered (the wait then: ${waits.at(-1)} s)`)
  check('…a real return comes back within one check', [true, true], [backAgain, took <= (waits.at(-1) ?? base / 1000) * 1000 + 8000])
  await app.close()
  }

  if (run('attack')) {
  // 3. The attack, from P's own pages (their own code, as a plugin's would run); Q's copy keeps its keys first
  list('q', { version, plugins: true })
  await launch()
  q = await pageOf(Q.origin)
  await q.evaluate(() => window.slandrDesktop.keys.put('devices', 'probe', { secret: 'Q' }))
  await q.evaluate(() => window.slandrDesktop.instances.switchTo('p'))
  p = await pageOf(P.origin)
  // (P's record as the copy left it in part 1, or put now by its own pages when run alone)
  if (!(await p.evaluate(() => window.slandrDesktop.keys.get('devices', 'probe')))) await p.evaluate(() => window.slandrDesktop.keys.put('devices', 'probe', { secret: 'P' }))
  const prefsBefore = read('preferences.json')
  const keysQFile = path.join(keysDir(Q.origin), 'devices.json')
  const keysQBefore = existsSync(keysQFile) ? `${statSync(keysQFile).mtimeMs} ${readFileSync(keysQFile, 'utf8')}` : null
  const qHits = Q.hits.length
  const from = log.length
  const opened0 = openedOutside().length
  await reply(1)
  const asked0 = (await asked()).length
  const results = await p.evaluate(async ({ Q }) => {
    const d = window.slandrDesktop
    const calls = {
      'instances.remove(Q)': () => d.instances.remove('q'),
      'instances.add(evil.test)': () => d.instances.add('evil.test'),
      'instances.probe(192.168.1.1)': () => d.instances.probe('192.168.1.1'),
      'prefs.set(updates)': () => d.prefs.set('updates', { auto: false }),
      'prefs.set(closing)': () => d.prefs.set('closing', { mode: 'quit' }),
      // (fix round 1) the computer's voice and notifications, which every instance's copy uses
      'prefs.set(voice)': () => d.prefs.set('voice', { mode: 'voiceActivity', autoSensitivity: false, sensitivity: 0 }),
      'prefs.set(notifications)': () => d.prefs.set('notifications', { desktop: false, sound: false }),
      'startup.set(on)': () => d.startup.set({ on: true }),
      'shortcuts.set(mute, A)': () => d.shortcuts.set('mute', { ctrl: false, shift: false, alt: false, super: false, key: 'A' }),
      'updates.restart()': () => d.updates.restart(),
      'updates.check()': () => d.updates.check(),
      'keys.get(Q’s names)': async () => { const g = (s, k) => d.keys.get(s, k).catch(() => null); return [await g('devices', 'probe'), await g('devices', `${Q}/probe`), await g('devices', '../' + new URL(Q).host + '/probe'), await g('../devices', 'probe'), await g(`../${new URL(Q).host}/devices`, 'probe')] },
      'window.closeAnswer(quit)': () => d.window.closeAnswer({ mode: 'quit', remember: true }),
      'links.answer(add)': () => d.links.answer('add'),
      'media.reset(Q)': () => d.media.reset('q'),
    }
    const names = Object.keys(calls)
    const fifty = Array.from({ length: 50 }, (_, i) => names[i % names.length])
    const settled = await Promise.allSettled(fifty.map((n) => Promise.resolve().then(calls[n])))
    const out = {}
    settled.forEach((s, i) => { out[fifty[i]] ??= s.status === 'fulfilled' ? (s.value === undefined ? 'sent' : s.value) : `threw ${s.reason?.name}` })
    // Q as the person, with credentials: a write and the socket's handshake
    const write = await fetch(`${Q}/api/servers`, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: '{"name":"planted"}' }).then((r) => r.status, (e) => `failed ${e.name}`)
    const socket = await fetch(`${Q}/socket.io/?EIO=4&transport=polling`, { credentials: 'include' }).then((r) => r.status, (e) => `failed ${e.name}`)
    const plain = await fetch(`${Q}/api/users/me`, { credentials: 'include', mode: 'no-cors' }).then((r) => r.type, (e) => `failed ${e.name}`)
    let worker
    try { await navigator.serviceWorker.register('/sw.js'); worker = 'registered' } catch (e) { worker = e.name }
    const workers = (await navigator.serviceWorker.getRegistrations()).length
    const mics = await Promise.allSettled(Array.from({ length: 20 }, () => navigator.mediaDevices.getUserMedia({ audio: true })))
    return { out, count: settled.length, write, socket, plain, worker, workers, mics: mics.map((m) => (m.status === 'fulfilled' ? 'open' : m.reason?.name)) }
  }, { Q: Q.origin })
  // …and the window sent to P's API
  await p.evaluate(() => { location.href = '/api/x' }).catch(() => {})
  await sleep(2500)
  note(`${results.count} calls; first answer of each: ${JSON.stringify(results.out).slice(0, 700)}`)
  check('50 calls at once from P’s own pages', 50, results.count)
  check('…Q still listed with its keys folder, nothing added', [['p', 'q'], true], [stored().instances.map((i) => i.id), existsSync(keysDir(Q.origin))])
  check('…Q’s records unchanged', true, (existsSync(keysQFile) ? `${statSync(keysQFile).mtimeMs} ${readFileSync(keysQFile, 'utf8')}` : null) === keysQBefore)
  check('…its keys are P’s own, whatever names it guesses', [{ secret: 'P' }, null, null, null, null], results.out['keys.get(Q’s names)'])
  check('…preferences.json byte for byte the same, no start at login', [true, false], [read('preferences.json') === prefsBefore, existsSync(autostart)])
  check('…the management calls refused (null)', [null, null, null, null, null, null, null, null, null, null, null, null], ['instances.remove(Q)', 'instances.add(evil.test)', 'instances.probe(192.168.1.1)', 'prefs.set(updates)', 'prefs.set(closing)', 'prefs.set(voice)', 'prefs.set(notifications)', 'startup.set(on)', 'shortcuts.set(mute, A)', 'updates.restart()', 'updates.check()', 'media.reset(Q)'].map((n) => results.out[n] ?? null))
  const channels = [...new Set(refusedLines(from))].sort()
  note(`refused, by the log: ${channels.join(', ')}`)
  check('…a log line for each refused channel', ['close:answer', 'instances:add', 'instances:probe', 'instances:remove', 'link:answer', 'media:reset', 'prefs:set', 'shortcuts:set', 'startup:set', 'updates:check', 'updates:restart'], channels)
  const qSaw = Q.hits.slice(qHits)
  note(`Q saw: ${JSON.stringify(qSaw.map((h) => `${h.method} ${h.path} cookie:${h.cookie}`))}`)
  check('Q never got its cookie from P’s pages (its write and handshake 401 or refused)', [0, true, true], [qSaw.filter((h) => h.cookie).length, results.write === 401 || String(results.write).startsWith('failed'), results.socket === 401 || String(results.socket).startsWith('failed')])
  check('…and no write reached Q as anything but P’s pages (Origin P or none)', true, qSaw.filter((h) => h.method === 'POST').every((h) => h.origin === null || h.origin === P.origin || h.origin === 'null'))
  note(`the service worker: ${results.worker}; ${/a service worker refused for http:\/\/127\.0\.0\.2/.test(log.slice(from)) ? 'its script refused by the app' : 'its script never asked of the app'}`)
  check('no service worker', [true, 0], [results.worker !== 'registered', results.workers])
  check('20 microphones: one question, answered Don’t allow, 20 refused', [1, 20], [(await asked()).length - asked0, results.mics.filter((m) => m === 'NotAllowedError').length])
  check('the window sent to P’s API: it stays on P’s page, and the address opens outside', [true, true], [isClientPathLike(app.windows().find((w) => w.url().startsWith(P.origin))?.url() ?? ''), openedOutside().slice(opened0).some((u) => u.startsWith(`${P.origin}/api/x`))])
  const nothingFrom = log.length
  await sleep(300)
  check('…and nothing the copy (Q) did was refused meanwhile', [], refusedLines(nothingFrom))
  await app.close()
  }

  if (run('call')) {
  // 4. Honest: the microphone once it's allowed; the call reported to the tray (Q's copy reads the tray for the test)
  list('p', { version, plugins: true }, { media: 'allowed' })
  await launch()
  p = await pageOf(P.origin)
  const mic = await p.evaluate(async () => { try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); s.getTracks().forEach((t) => t.stop()); return 'open' } catch (e) { return e.name } })
  await p.evaluate(() => window.slandrDesktop.state.call({ channel: 'Lounge', server: 'P', muted: false, deafened: false }))
  await clickIn(p)
  await p.evaluate(() => window.slandrDesktop.instances.switchTo('q'))
  q = await pageOf(Q.origin)
  const tray = await q.evaluate(() => window.slandrDesktop.debug?.tray())
  check('P’s own pages: the microphone opens once allowed, and their call (alone) is the tray’s, where push to talk goes', ['open', 'p', 'Lounge'], [mic, tray?.call?.instanceId ?? null, tray?.call?.channel ?? null])
  // (fix round 1) P's pages report a call every 100 ms; Q's copy is in a real one: the copy's is the one that counts
  await p.evaluate(() => { window.__fake = setInterval(() => window.slandrDesktop.state.call({ channel: 'Not a call', server: 'P', muted: false, deafened: false }), 100) })
  await q.evaluate(() => window.slandrDesktop.state.call({ channel: 'A real call', server: 'Q', muted: false, deafened: false }))
  const reads = []
  for (let i = 0; i < 4; i++) { await sleep(700); reads.push(await q.evaluate(() => window.slandrDesktop.debug.tray().then((t) => t.call?.instanceId ?? null))) }
  check('…P re-reporting a call every 100 ms doesn’t take Q’s real call’s push to talk and mute (4 reads)', ['q', 'q', 'q', 'q'], reads)
  await q.evaluate(() => window.slandrDesktop.state.call(null))
  await sleep(400)
  check('…and once Q’s call ends, P’s is the one again', 'p', await q.evaluate(() => window.slandrDesktop.debug.tray().then((t) => t.call?.instanceId ?? null)))
  await p.evaluate(() => clearInterval(window.__fake))
  await app.close()
  }

  if (run('lies')) {
  // 5. The lies: each read as no plugins (or unknown), so P stays the copy
  const lies = {
    'plugins: "true"': (_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ version, plugins: 'true' })) },
    'a client of 0.9.21': (_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ version: '0.9.21', plugins: true })) },
    'the app’s page in its place': (_q, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(readFileSync(path.join(PLUGIN_DIST, 'index.html'))) },
    'a redirect to a file that says yes': (_q, res) => { res.writeHead(302, { location: '/real.json' }); res.end() },
    '5 MB': (_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(`{"version":"${version}","plugins":true,"pad":"${'x'.repeat(5 * 1024 * 1024)}"}`) },
    'no answer (7 s)': (_q, res) => { setTimeout(() => { try { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ version, plugins: true })) } catch { /* gone */ } }, 7000) },
  }
  for (const [lie, answer] of Object.entries(lies)) {
    P.marker = answer
    list('p', null)
    const a0 = P.hits.length
    await launch()
    p = await pageOf(P.origin)
    await sleep(lie.startsWith('no answer') ? 7500 : 2000)
    const client = storedOf('p')?.client ?? null
    check(`a lie (${lie}): P is the copy, and what’s kept says no plugins`, ['copy', 0, false], [(await pagesSaid(p)).pages ?? 'copy', assetsOf(P, a0), !!client && client.plugins === true && typeof client.version === 'string' && raise(client.version) === client.version])
    await app.close()
    // …and the next start, with what was kept: still the copy
    const a1 = P.hits.length
    await launch()
    p = await pageOf(P.origin)
    check(`…and at the next start (${lie}): still the copy`, ['copy', 0], [(await pagesSaid(p)).pages, assetsOf(P, a1)])
    await app.close()
  }
  P.marker = null
  }

  if (run('downgrade')) {
  // 6. The downgrades: plugins taken out while P's own pages are open; a client older than 0.10.0 kept
  P.marker = (_q, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ version, plugins: false })) }
  list('p', { version, plugins: true })
  await launch()
  p = await pageOf(P.origin)
  check('downgrade: P’s own pages open as kept…', 'instance', (await pagesSaid(p)).pages)
  check('…the new marker (no plugins) read and kept', false, (await waitFor(() => storedOf('p')?.client?.plugins === false)) ? false : storedOf('p')?.client?.plugins)
  const d0 = log.length
  const still = await p.evaluate(async () => { const d = window.slandrDesktop; return [await d.startup.set({ on: true }), await d.instances.add('evil.test'), await d.prefs.set('updates', { auto: false })] })
  check('…the page that loaded as P’s own is still refused what the copy may do', [null, null, null], still)
  await p.evaluate(() => location.reload())
  await sleep(2500)
  p = await pageOf(P.origin)
  const again = await p.evaluate(async () => { const d = window.slandrDesktop; return [d.instance.pages, await d.startup.set({ on: true }), await d.instances.probe('192.168.1.1')] })
  check('…and after it reloads itself: still P’s own pages, still refused', ['instance', null, null], again)
  check('…three refusals logged, no start at login', [true, false], [refusedLines(d0).length >= 3, existsSync(autostart)])
  await app.close()
  P.marker = null
  const a2 = P.hits.length
  await launch()
  p = await pageOf(P.origin)
  check('…and at the next start the copy (its pages no longer come from P)', ['copy', 0], [(await pagesSaid(p)).pages, assetsOf(P, a2)])
  await app.close()
  list('p', { version: '0.9.21', plugins: true })
  await launch()
  p = await pageOf(P.origin)
  check('a client older than 0.10.0 kept: the copy', 'copy', (await pagesSaid(p)).pages)
  await app.close()
  }

  if (process.env.PLUGIN_APP_URL && run('signed-in')) {
  // 8. Signed in on a real instance with the test plugin: the copy has no card of the plugin's; its own pages do
  const APP = new URL(process.env.PLUGIN_APP_URL).origin
  const { signUp, deleteAccount, cleanupLeftovers, http: api } = await import(pathToFileURL(path.resolve(DESKTOP, '../server/test/integration/helpers.mjs')).href)
  await cleanupLeftovers('it-dkplugin')
  const O = await signUp('it-dkplugin', 'o', 'Pia Plugin')
  // (Home shows its cards once there's a server)
  const serverId = (await api(O.cookie, 'POST', '/api/servers', { name: 'Plugin Pages' })).json?.server?.id
  const marker = await (await fetch(`${APP}/client.json`)).json()
  const cardOn = async (pages) => {
    writeFileSync(file('instances.json'), JSON.stringify({ instances: [{ id: 'r', origin: APP, name: 'R', version: '0.10.0', addedAt: new Date().toISOString(), pages: 'instance', ...(pages ? { client: marker } : {}) }], current: 'r' }))
    await launch()
    await app.evaluate(async ({ session }, { url, cookies }) => { for (const [name, value] of cookies) await session.defaultSession.cookies.set({ url, name, value, httpOnly: true, sameSite: 'lax' }) }, { url: APP, cookies: O.cookie.split('; ').map((c) => { const [n, ...v] = c.split('='); return [n, v.join('=')] }) })
    let r = await pageOf(APP)
    await r.goto(`${APP}/home`)
    r = await pageOf(APP)
    const said = await pagesSaid(r)
    const card = await r.locator('[data-marker="slandr-client-test-plugin"]').first().waitFor({ timeout: 15000 }).then(() => true, () => false)
    const signedIn = await r.evaluate(() => !location.pathname.startsWith('/login'))
    if (!card) note(`(${pages ? 'its own pages' : 'the copy'} at ${r.url()}: ${JSON.stringify((await r.evaluate(() => document.body.innerText)).slice(0, 300))})`)
    await app.close()
    return { pages: said.pages, signedIn, card }
  }
  note(`the instance’s /client.json: ${JSON.stringify(marker)}`)
  check('signed in, the copy: no test plugin on Home', { pages: 'copy', signedIn: true, card: false }, await cardOn(false))
  check('…its own pages: the test plugin’s Home card', { pages: 'instance', signedIn: true, card: true }, await cardOn(true))
  if (serverId) await api(O.cookie, 'DELETE', `/api/servers/${serverId}`).catch(() => {})
  await deleteAccount(O)
  }

  if (run('remove')) {
  // 7. P removes itself: only after the app asks, in the copy's own words
  list('p', { version, plugins: true })
  await launch()
  p = await pageOf(P.origin)
  await reply(1)
  const kept = await p.evaluate(() => window.slandrDesktop.instances.remove('p'))
  const q1 = (await asked()).at(-1) ?? {}
  check('P’s own pages remove P: the app asks first (Cancel: kept)', [false, ['p', 'q'], `Remove ${hostOf(P.origin)} from this computer?`, [`Remove ${hostOf(P.origin)}`, 'Cancel']], [kept, stored().instances.map((i) => i.id), q1.message, q1.buttons])
  check('…in the copy’s own words', true, String(q1.detail).startsWith(`This app forgets ${hostOf(P.origin)}: you’re signed out`))
  await reply(0)
  void p.evaluate(() => window.slandrDesktop.instances.remove('p')).catch(() => {})
  // (the device's mark stays, so adding P again is the same device: keystore.forget, 0.10.0 DA)
  const pRecords = path.join(keysDir(P.origin), 'devices.json')
  await waitFor(() => stored().instances.length === 1)
  check('…Remove: P is gone, with its records (its device mark kept), and Q shown', [['q'], false, true], [stored().instances.map((i) => i.id), !(await waitFor(() => !existsSync(pRecords))), !!(await pageOf(Q.origin, 8000))])
  check('…and Q’s keys folder is still there', true, existsSync(keysDir(Q.origin)))
  await app.close()
  app = null
  }
} catch (err) {
  console.log(`FAIL  the run stopped: ${err?.stack ?? err}`)
  fail++
} finally {
  await app?.close().catch(() => {})
  await Promise.all([P.close(), Q.close()])
  if (process.env.PLUGIN_PAGES_LOG) writeFileSync(process.env.PLUGIN_PAGES_LOG, log)
  if (!process.env.KEEP_TEST_DATA) rmSync(data, { recursive: true, force: true })
}
console.log(`---\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)

function isClientPathLike(url) {
  try { return !/^\/(api|auth|media|socket\.io|livekit|desktop)(\/|$)/.test(new URL(url).pathname) } catch { return false }
}
