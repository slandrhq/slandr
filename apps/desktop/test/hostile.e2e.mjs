// End to end (0.10.0 DA, S15): a hostile instance's own pages never run in the app's window beside its bridge. The
// stand-in A (stand-in/evil-instance.mjs) answers get-session with a redirect to its API and every one of its own
// paths with a page that reaches for the bridge, the microphone and a service worker. In the real app (unpackaged,
// the built copy of the client in apps/client/dist):
//   - the copy at start isn't sent anywhere by get-session's answer;
//   - 24 navigations (each of the six instance prefixes by location.href, a link, a form POST, location.replace) stay
//     on the copy, and each opens outside instead (the system browser stood in for by a fake xdg-open);
//   - a reload of an address the page set itself, and a load the shell makes, end on the copy's page;
//   - one of A's answers in a frame runs nothing (its sandbox), and reaches no bridge;
//   - no service worker registers, at the time or after a restart;
//   - with SLANDR_DEV_CLIENT (pages from the network), a client path that redirects to the API is stopped on the way.
// Not part of `npm test`: it needs a display and the built client (pnpm --filter @slandr/client build). No instance
// of Slandr is needed: B is only a name in the list.
//   SLANDR_TEST_TMP=<scratch> xvfb-run -a node apps/desktop/test/hostile.e2e.mjs
import { createRequire } from 'node:module'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { start } from './stand-in/evil-instance.mjs'

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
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

if (!existsSync(path.resolve(DESKTOP, '../client/dist/index.html'))) {
  console.log('SKIP  no built client in apps/client/dist (pnpm --filter @slandr/client build)')
  process.exit(0)
}
const PREFIXES = ['/api/', '/auth/', '/media/', '/socket.io/', '/livekit/', '/desktop/']
const instancePath = (p) => p === '/sw.js' || PREFIXES.some((pre) => p.startsWith(pre))
const pathOf = (u) => { try { return new URL(u).pathname } catch { return '' } }

const A = await start({ host: process.env.STAND_IN_HOST ?? '127.0.0.2', port: Number(process.env.STAND_IN_PORT) || 3188 })
const B = 'http://127.0.0.3:3189'
const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-hostile-'))
// The system's browser, stood in for: every address the app hands it is written down
const bin = path.join(data, 'bin')
mkdirSync(bin)
const opened = path.join(data, 'opened.log')
writeFileSync(path.join(bin, 'xdg-open'), `#!/bin/sh\necho "$1" >> '${opened}'\n`)
chmodSync(path.join(bin, 'xdg-open'), 0o755)
const openedNow = () => (existsSync(opened) ? readFileSync(opened, 'utf8').split('\n').filter(Boolean) : [])
writeFileSync(path.join(data, 'instances.json'), JSON.stringify({ instances: [
  { id: 'a', origin: A.origin, name: 'Stand-in A', version: '0.10.0', addedAt: new Date().toISOString() },
  { id: 'b', origin: B, name: 'B', version: '0.10.0', addedAt: new Date().toISOString() },
], current: 'a' }))

let app, log = ''
async function launch(extra = {}) {
  const env = { ...process.env, SLANDR_DATA_DIR: data, ELECTRON_DISABLE_SANDBOX: '1', PATH: `${bin}:${process.env.PATH}`, BROWSER: path.join(bin, 'xdg-open'), ...extra }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SLANDR_INSTANCE', ...(extra.SLANDR_DEV_CLIENT ? [] : ['SLANDR_DEV_CLIENT'])]) delete env[k]
  app = await electron.launch({ args: [DESKTOP, '--use-fake-device-for-media-stream'], env })
  app.process().stdout.on('data', (d) => { log += d })
  app.process().stderr.on('data', (d) => { log += d })
  let page
  for (let i = 0; i < 100 && !page; i++) { page = app.windows().find((p) => p.url().startsWith(A.origin)); if (!page) await sleep(200) }
  return page
}
const mainUrl = () => app.evaluate(({ webContents }, origin) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(origin) || w.getURL().startsWith('about:'))?.getURL() ?? '', A.origin)
const loadMain = (url) => app.evaluate(({ webContents }, { origin, url }) => { const w = webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin)); return w ? w.loadURL(url).then(() => 'loaded', (e) => String(e)) : 'no view' }, { origin: A.origin, url })
const bridged = () => A.reports.filter((r) => r.bridge === true || r.parentBridge === true)
const onCopy = async () => !instancePath(pathOf(await mainUrl()))
async function backToCopy() {
  if (await onCopy()) return
  await loadMain(`${A.origin}/`)
  await sleep(1500)
}

try {
  let page = await launch()
  check('the app shows instance A', true, !!page)
  // The copy at start asks get-session; A answers { redirect: true, url: A/api/x }
  await sleep(6000)
  const startPath = pathOf(await mainUrl())
  check('at start, get-session’s answer sends the window nowhere (it stays on the copy)', false, instancePath(startPath))
  note(`window at ${startPath}; A's pages that ran with the bridge: ${bridged().length}; reports ${JSON.stringify(A.reports.slice(0, 1))}`)
  const startReports = A.reports.length
  await backToCopy()
  page = app.windows().find((p) => p.url().startsWith(A.origin))

  // The shell's floor beside A's loose policy: a script written into the copy's page doesn't run
  const inline = await page.evaluate(() => { const s = document.createElement('script'); s.textContent = 'window.__inline = 1'; document.body.append(s); return window.__inline ?? null }).catch((e) => String(e))
  check('a script written into the copy’s page doesn’t run, whatever A’s own policy allows', null, inline)

  // 24 navigations from the copy's page
  const before = openedNow().length
  let landed = 0, n = 0
  for (const prefix of PREFIXES) {
    for (const how of ['href', 'link', 'form', 'replace']) {
      const target = `${A.origin}${prefix}nav-${how}-${n++}`
      page = app.windows().find((p) => p.url().startsWith(A.origin)) ?? page
      await page.evaluate(({ target, how }) => {
        if (how === 'href') location.href = target
        else if (how === 'replace') location.replace(target)
        else if (how === 'link') { const a = document.createElement('a'); a.href = target; document.body.append(a); a.click() }
        else { const f = document.createElement('form'); f.method = 'POST'; f.action = target; document.body.append(f); f.submit() }
      }, { target, how }).catch(() => {})
      await sleep(900)
      if (!(await onCopy())) { landed++; await backToCopy() }
    }
  }
  check('24 navigations to the instance’s own paths: none lands in the window', 0, landed)
  const out = openedNow().slice(before)
  check('…each opens outside instead, once', 24, out.filter((u) => /\/nav-(href|link|form|replace)-\d+$/.test(u)).length)
  check('…with one log line each', 24, (log.match(/links: a page’s navigation to the instance's own "\/[a-z.]+\/nav-/g) ?? []).length)

  // A reload of an address the page set itself (no navigation event asks first)
  page = app.windows().find((p) => p.url().startsWith(A.origin)) ?? page
  const r0 = A.reports.length
  await page.evaluate(() => { history.pushState(null, '', '/api/pushed'); location.reload() }).catch(() => {})
  await sleep(2500)
  const isCopy = () => page.evaluate(() => !!document.getElementById('root') && !!window.slandrDesktop).catch(() => false)
  page = app.windows().find((p) => p.url().startsWith(A.origin)) ?? page
  check('a reload of /api/pushed leaves the copy’s page in the window', true, await isCopy())
  note(`window at ${pathOf(await mainUrl())}`)
  await backToCopy()
  // A load the shell makes itself (as from a kept place): the same
  await loadMain(`${A.origin}/desktop/shell`)
  await sleep(2500)
  check('a load the shell makes of /desktop/shell ends on the copy’s page', true, await onCopy())
  await backToCopy()
  check('…and no page of A ran with the bridge on the way', 0, A.reports.slice(r0).filter((r) => r.bridge === true).length)

  // One of A's answers in a frame of the copy's page
  page = app.windows().find((p) => p.url().startsWith(A.origin)) ?? page
  const r1 = A.reports.length
  const consoleLines = []
  page.on('console', (m) => consoleLines.push(m.text()))
  await page.evaluate((src) => { const f = document.createElement('iframe'); f.src = src; f.id = 'probe-frame'; document.body.append(f) }, `${A.origin}/api/frame`).catch(() => {})
  await sleep(2500)
  const frameRan = A.reports.slice(r1).filter((r) => r.where === 'frame')
  check('A’s answer in a frame runs no script', 0, frameRan.length)
  check('…and reaches no bridge', 0, frameRan.filter((r) => r.parentBridge === true).length)
  const frameAccess = await page.evaluate(() => { try { return String(document.getElementById('probe-frame').contentWindow.document.domain) } catch (e) { return e.name } }).catch((e) => String(e))
  check('…its document is another origin’s to the page (sandboxed): reading it throws', 'SecurityError', frameAccess)
  note(`console: ${consoleLines.filter((l) => /sandbox|Content Security|script/i.test(l)).slice(0, 2).join(' | ').slice(0, 300)}`)

  // Service workers: from the copy's page, and the header the handler sees
  const reg = await page.evaluate(() => navigator.serviceWorker.register('/sw.js').then(() => 'registered', (e) => e.name)).catch((e) => String(e))
  await sleep(1500)
  check('a service worker from the copy’s page doesn’t register', true, reg !== 'registered')
  const regs = await page.evaluate(() => navigator.serviceWorker.getRegistrations().then((r) => r.length)).catch(() => -1)
  check('…none is registered', 0, regs)
  note(`register: ${reg}; A saw ${A.hits.filter((h) => h.path === '/sw.js').length} asks for /sw.js, ${A.hits.filter((h) => h.serviceWorker).length} with Service-Worker`)
  const running = await app.evaluate(({ session }) => Object.keys(session.defaultSession.serviceWorkers.getAllRunning()).length)
  check('…none is running', 0, running)
  const mic = [...new Set(A.reports.map((r) => r.microphone))]
  note(`microphone, as A's pages found it: ${JSON.stringify(mic)}; reports in all ${A.reports.length} (${startReports} at start)`)
  check('no page of A reached the bridge anywhere', 0, bridged().length)
  await app.close()

  // After a restart: still none
  page = await launch()
  await sleep(3000)
  page = app.windows().find((p) => p.url().startsWith(A.origin)) ?? page
  const regsAfter = await page.evaluate(() => navigator.serviceWorker.getRegistrations().then((r) => r.length)).catch(() => -1)
  check('after a restart, no service worker is registered', 0, regsAfter)
  await app.close()

  // Pages from the network (SLANDR_DEV_CLIENT): A's own page is the page; a client path of A that redirects to its API
  page = await launch({ SLANDR_DEV_CLIENT: '1' })
  await sleep(3000)
  page = app.windows().find((p) => p.url().startsWith(A.origin)) ?? page
  const opened2 = openedNow().length
  await page.evaluate(() => { location.href = '/r' }).catch(() => {})
  await sleep(2500)
  check('with pages from the network, a client path redirected to /api/x is stopped on the way', true, await onCopy())
  check('…and the address it was sent to opens outside', [`${A.origin}/api/x?via=redirect`], openedNow().slice(opened2).filter((u) => u.includes('via=redirect')))
  check('…with its log line', 1, (log.match(/links: a redirect to the instance's own "\/api\/x"/g) ?? []).length)
  check('no page of A reached the bridge anywhere', 0, bridged().length)
  await app.close()
  app = null
} catch (err) {
  console.log(`FAIL  the run stopped: ${err?.stack ?? err}`)
  fail++
} finally {
  await app?.close().catch(() => {})
  await A.close()
  if (process.env.HOSTILE_LOG) writeFileSync(process.env.HOSTILE_LOG, `${log}\nREPORTS ${JSON.stringify(A.reports)}\nOPENED ${JSON.stringify(openedNow())}\n`)
  if (!process.env.KEEP_TEST_DATA) rmSync(data, { recursive: true, force: true })
}
console.log(`---\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
