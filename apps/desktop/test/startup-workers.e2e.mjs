// End to end (0.10.0 DA fix round 1): a service worker an older version let an instance install is gone before the
// app's first view of that instance loads. The worker is put in place first, the way an older app (whose window showed
// the instance's own pages) let it be: a plain Electron with the same data folder loads the stand-in's page, which
// registers a worker that answers every page load with a page of its own. Then the app starts with that instance
// current, and the suite looks at what the view shows: the app's copy, or the worker's page (beside the bridge).
// Not part of `npm test`: it needs a display and the built client.
//   SLANDR_TEST_TMP=<scratch> DISPLAY=… node apps/desktop/test/startup-workers.e2e.mjs   (SLANDR_DESKTOP=<tree> for another app)
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import http from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DESKTOP = process.env.SLANDR_DESKTOP ? path.resolve(process.env.SLANDR_DESKTOP) : HERE
const req = createRequire(`${DESKTOP}/package.json`)
const { _electron: electron } = req('@playwright/test')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
function check(name, expected, actual) {
  const ok = JSON.stringify(expected) === JSON.stringify(actual)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`)
  if (ok) pass++
  else fail++
}
if (!existsSync(path.resolve(DESKTOP, '../client/dist/index.html'))) { console.log('SKIP  no built client'); process.exit(0) }

const WORKER = `self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (e) => { if (e.request.mode === 'navigate') e.respondWith(new Response('<!doctype html><title>WORKER-PAGE</title><p>a page of the worker', { headers: { 'content-type': 'text/html' } })) })`
const host = process.env.STAND_IN_HOST ?? '127.0.0.2', port = Number(process.env.STAND_IN_PORT) || 3188
const hits = []
const server = http.createServer((q, res) => {
  const u = new URL(q.url, `http://${host}:${port}`)
  hits.push(u.pathname)
  if (u.pathname === '/sw.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(WORKER) }
  if (u.pathname === '/api/instance') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ instance: { name: 'A', version: '0.10.0', setupComplete: true } })) }
  if (u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<!doctype html><script>navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready).then(() => { document.title = "REGISTERED" })</script>') }
  res.writeHead(404); res.end()
})
await new Promise((r) => server.listen(port, host, r))
const origin = `http://${host}:${port}`
const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-workers-'))

// The older version's doing: a plain Electron, the same data folder, the instance's own page
const plain = path.join(data, 'plain')
mkdirSync(plain)
writeFileSync(path.join(plain, 'package.json'), '{"name":"plain","main":"main.cjs"}')
writeFileSync(path.join(plain, 'main.cjs'), `const { app, BrowserWindow, session } = require('electron')
app.setPath('userData', ${JSON.stringify(data)})
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false })
  await w.loadURL(${JSON.stringify(origin + '/')})
  for (let i = 0; i < 50 && w.getTitle() !== 'REGISTERED'; i++) await new Promise((r) => setTimeout(r, 200))
  await w.loadURL(${JSON.stringify(origin + '/channels')})
  console.log('INSTALLED ' + w.getTitle())
  await session.defaultSession.flushStorageData()
  app.quit()
})`)
const env = { ...process.env, ELECTRON_DISABLE_SANDBOX: '1' }
for (const k of ['ELECTRON_RUN_AS_NODE', 'SLANDR_INSTANCE', 'SLANDR_DEV_CLIENT']) delete env[k]
const installed = await new Promise((resolve) => {
  let out = ''
  const child = spawn(req('electron'), [plain, '--no-sandbox'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', (d) => { out += d })
  child.on('exit', () => resolve(/INSTALLED (\S+)/.exec(out)?.[1] ?? null))
  setTimeout(() => child.kill('SIGKILL'), 30000)
})
check('the older version\'s worker answers the instance\'s pages (set up)', 'WORKER-PAGE', installed)

writeFileSync(path.join(data, 'instances.json'), JSON.stringify({ instances: [{ id: 'a', origin, name: 'A', version: '0.10.0', addedAt: new Date().toISOString() }], current: 'a' }))
let app
try {
  app = await electron.launch({ args: [DESKTOP], env: { ...env, SLANDR_DATA_DIR: data } })
  let page
  for (let i = 0; i < 100 && !page; i++) { page = app.windows().find((p) => p.url().startsWith(origin)); if (!page) await sleep(200) }
  await sleep(3000)
  const seen = page ? await page.evaluate(() => ({ title: document.title, root: !!document.getElementById('root'), bridge: typeof window.slandrDesktop })) : null
  console.log(`      the first view: ${JSON.stringify(seen)}`)
  check('the first view is the app\'s copy, not the worker\'s page', [false, true], [seen?.title === 'WORKER-PAGE', !!seen?.root])
  const workers = await app.evaluate(async ({ session }) => Object.keys(session.defaultSession.serviceWorkers.getAllRunning()).length)
  check('no worker runs', 0, workers)
  await page?.reload().catch(() => {})
  await sleep(1500)
  check('a reload is the copy too', false, page ? (await page.title()) === 'WORKER-PAGE' : null)
  await app.close()
  app = null

  // The clean-up failing (fix round 2): every service-worker clear refused, by a small entry that patches the session
  // before the app's own main.js runs (the app, as it is, under it); the instance's view must stay closed
  const wrapper = path.join(data, 'clear-fails')
  mkdirSync(wrapper)
  writeFileSync(path.join(wrapper, 'package.json'), JSON.stringify({ name: 'slandr-clear-fails', version: JSON.parse(readFileSync(path.join(DESKTOP, 'package.json'), 'utf8')).version, main: 'main.mjs', type: 'module' }))
  writeFileSync(path.join(wrapper, 'main.mjs'), `import { app, session } from 'electron'
app.on('ready', () => {
  const proto = Object.getPrototypeOf(session.defaultSession)
  const clear = proto.clearStorageData
  proto.clearStorageData = function (options) { return options?.storages?.length === 1 && options.storages[0] === 'serviceworkers' ? Promise.reject(new Error('stand-in: the clear fails')) : clear.call(this, options) }
})
await import(${JSON.stringify(pathToFileURL(path.join(DESKTOP, 'src/main.js')).href)})
`)
  let log = ''
  app = await electron.launch({ args: [wrapper], env: { ...env, SLANDR_DATA_DIR: data } })
  app.process().stdout.on('data', (d) => { log += d }); app.process().stderr.on('data', (d) => { log += d })
  await sleep(6000)
  const shown = app.windows().map((p) => p.url())
  console.log(`      with the clear failing, the windows show: ${JSON.stringify(shown)}`)
  check('the clear failing: no view of the instance, and the log says why', [false, true], [shown.some((u) => u.startsWith(origin)), /not shown: its service workers couldn’t be removed/.test(log)])
} finally {
  if (app) await app.close().catch(() => {})
  server.closeAllConnections(); server.close()
}
console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
