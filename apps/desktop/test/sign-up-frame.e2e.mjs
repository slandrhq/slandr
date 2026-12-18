// End to end (0.10.0 k4d): the sign-up check's frame page in the real app (unpackaged, the built copy of the client in
// apps/client/dist), against a stand-in instance whose public answer names hCaptcha with its published test site key,
// whose front page's policy is the web image's with SIGN_UP_CHECK_PROVIDER=hcaptcha, and whose every other path is a
// Slandr API's (SIGN_UP_API). Checks:
//   - the copy's Register shows hCaptcha's widget in /sign-up-check.html, sandboxed, and a tick's token goes with the
//     sign-up, which the API (asking hCaptcha's real siteverify, the test secret) takes: the account is made;
//   - a script in the frame can't read the copy's storage (its origin is opaque);
//   - the floor's exception is that path alone: in the frame, a script from another origin, Turnstile's, a look-alike or
//     the instance's own /api/ is refused; in the copy's own page, hCaptcha's script is refused too;
//   - the copy's main frame never shows the frame page (read round 1, B1): refused and opened outside;
//   - with the instance's answer naming no provider, the frame page is a 404;
//   - hCaptcha not offered (0.10.0 k4d-hide: the app started without SLANDR_TEST_HCAPTCHA), the instance naming it: a 404 too.
// Not part of `npm test`: it needs a display, the network (hCaptcha), the built client and a Slandr API set up as above;
// it makes one account there (frame-<time>@test.local).
// The stand-in listens on STAND_IN_HOST:STAND_IN_PORT (127.0.0.2:3287 unless set; read round 2, N3: a port no lane uses),
// and the API's CLIENT_URL must be that origin.
//   SLANDR_TEST_TMP=<scratch> SIGN_UP_API=http://127.0.0.1:3181 [STAND_IN_PORT=…] xvfb-run -a node apps/desktop/test/sign-up-frame.e2e.mjs
import http from 'node:http'
import path from 'node:path'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(DESKTOP, '../..')
const { _electron: electron } = createRequire(`${DESKTOP}/package.json`)('@playwright/test')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let pass = 0, fail = 0
function check(name, expected, actual) {
  const ok = JSON.stringify(expected) === JSON.stringify(actual)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`)
  if (ok) pass++
  else fail++
}
if (!existsSync(path.join(REPO, 'apps/client/dist/index.html'))) {
  console.log('SKIP  no built client in apps/client/dist (pnpm --filter @slandr/client build)')
  process.exit(0)
}
// The web image's policy for the app's pages with the line set (docker/nginx/security-headers.conf.template)
const template = readFileSync(path.join(REPO, 'docker/nginx/security-headers.conf.template'), 'utf8')
const appPolicy = template.match(/^add_header Content-Security-Policy "([^"]*)" always;$/m)[1].replace('${LIVEKIT_CSP}', '').replace('${SIGN_UP_CHECK_FRAME}', " 'self'")

// ------------------------------------------------------------ the instance: its front page stood in for, the rest a Slandr API's
// (SIGN_UP_API, started with CLIENT_URL set to the stand-in's origin and SIGN_UP_CHECK_PROVIDER=hcaptcha, open
// registration, and hCaptcha chosen with its published test keys). Its public answer can be made to name no provider
// (provider = null).
const STAND_IN_HOST = process.env.STAND_IN_HOST ?? '127.0.0.2'
const STAND_IN_PORT = Number(process.env.STAND_IN_PORT) || 3287
const ORIGIN = `http://${STAND_IN_HOST}:${STAND_IN_PORT}`
const API = process.env.SIGN_UP_API
if (!API) { console.log(`SKIP  SIGN_UP_API isn’t set (a Slandr API with hCaptcha chosen, its test keys, CLIENT_URL=${ORIGIN})`); process.exit(0) }
let provider = 'hcaptcha'
const signUps = []
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  if (url.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': appPolicy }); return res.end('<!doctype html><title>stand-in</title>') }
  const up = http.request(new URL(req.url, API), { method: req.method, headers: { ...req.headers, host: new URL(API).host } }, (r) => {
    if (url.pathname === '/api/instance' && !provider) {
      const parts = []
      r.on('data', (c) => parts.push(c))
      r.on('end', () => {
        const body = JSON.parse(Buffer.concat(parts).toString('utf8'))
        body.instance.signUpCheck = { kind: 'off', siteKey: null }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        res.end(JSON.stringify(body))
      })
      return
    }
    if (url.pathname === '/api/auth/sign-up/email') signUps.push({ status: r.statusCode, token: !!req.headers['x-slandr-check'] })
    res.writeHead(r.statusCode, r.headers)
    r.pipe(res)
  })
  up.on('error', () => { res.writeHead(502); res.end() })
  req.pipe(up)
})
await new Promise((r) => server.listen(STAND_IN_PORT, STAND_IN_HOST, r))

const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-signup-frame-'))
writeFileSync(path.join(data, 'instances.json'), JSON.stringify({ instances: [{ id: 'a', origin: ORIGIN, name: 'Stand-in', version: '0.10.0', addedAt: new Date().toISOString() }], current: 'a' }))
let app, page
const consoleLines = []
try {
  // (hCaptcha isn't offered in 0.10.0, k4d-hide: SLANDR_TEST_HCAPTCHA, an unpackaged app's switch, turns it on here; the
  // last check starts the app again without it)
  const env = { ...process.env, SLANDR_DATA_DIR: data, ELECTRON_DISABLE_SANDBOX: '1', SLANDR_TEST_HCAPTCHA: 'on' }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SLANDR_INSTANCE', 'SLANDR_DEV_CLIENT']) delete env[k]
  app = await electron.launch({ args: [DESKTOP], env })
  for (let i = 0; i < 100 && !page; i++) { page = app.windows().find((p) => p.url().startsWith(ORIGIN)); if (!page) await sleep(200) }
  check('the app shows the stand-in', true, !!page)
  page.on('console', (m) => consoleLines.push(m.text().slice(0, 220)))
  await page.evaluate(() => history.pushState({}, '', '/register'))
  await page.reload()
  await page.locator('#name').waitFor({ timeout: 20000 })
  await page.evaluate(() => localStorage.setItem('k4d-probe', 'copy-secret'))
  await page.locator('#name').focus()
  const frameEl = page.locator('iframe[src^="/sign-up-check.html"]')
  await frameEl.waitFor({ timeout: 15000 })
  const frame = await (await frameEl.elementHandle()).contentFrame()
  const hc = frame.frameLocator('iframe[src*="hcaptcha"]').first()
  await hc.locator('#checkbox').waitFor({ timeout: 30000 })
  check('the widget renders in the frame page, under the floor’s exception', true, true)
  // Probes: what a script in the frame can reach, and what the floor still refuses there and in the copy's own page
  const tryScript = (src) => new Promise((resolve) => {
    let blocked = false
    const on = (e) => { if (e.blockedURI && src.startsWith(e.blockedURI.replace(/\/$/, ''))) blocked = true }
    document.addEventListener('securitypolicyviolation', on)
    const s = document.createElement('script')
    s.src = src
    s.onload = () => { document.removeEventListener('securitypolicyviolation', on); resolve(blocked ? 'refused' : 'ran') }
    s.onerror = () => setTimeout(() => { document.removeEventListener('securitypolicyviolation', on); resolve(blocked ? 'refused' : 'failed') }, 300)
    document.head.append(s)
  })
  const inFrame = await frame.evaluate(async (origin) => {
    const out = {}
    try { out.ls = localStorage.getItem('k4d-probe') } catch (e) { out.ls = e.name }
    out.origin = self.origin
    const tryScript = (src) => new Promise((resolve) => {
      let blocked = false
      const on = (e) => { if (e.blockedURI && src.startsWith(e.blockedURI.replace(/\/$/, ''))) blocked = true }
      document.addEventListener('securitypolicyviolation', on)
      const s = document.createElement('script'); s.src = src
      s.onload = () => resolve(blocked ? 'refused' : 'ran')
      s.onerror = () => setTimeout(() => resolve(blocked ? 'refused' : 'failed'), 300)
      document.head.append(s)
    })
    for (const src of ['https://evil.example/x.js', 'https://challenges.cloudflare.com/turnstile/v0/api.js', 'https://hcaptcha.com.evil.example/x.js', `${origin}/api/x.js`, `${origin}/assets/x.js`]) out[src.replace(origin, '(instance)')] = await tryScript(src)
    return out
  }, ORIGIN)
  check('in the frame: the copy’s storage out of reach (opaque origin)', ['SecurityError', 'null'], [inFrame.ls, inFrame.origin])
  check('in the frame: other origins, Turnstile, a look-alike, the instance’s /api/ and the copy’s other files refused', ['refused', 'refused', 'refused', 'refused', 'refused'],
    ['https://evil.example/x.js', 'https://challenges.cloudflare.com/turnstile/v0/api.js', 'https://hcaptcha.com.evil.example/x.js', '(instance)/api/x.js', '(instance)/assets/x.js'].map((k) => inFrame[k]))
  check('in the copy’s own page: hCaptcha’s script refused (the exception is the frame page only)', 'refused', await page.evaluate(tryScript, 'https://js.hcaptcha.com/1/api.js'))
  // The tick, and the sign-up carrying its token
  await hc.locator('#checkbox').click()
  await page.locator('[data-sign-up-check="done"]').waitFor({ timeout: 20000 })
  await page.fill('#name', 'Frame Check')
  await page.fill('#email', `frame-${Date.now()}@test.local`)
  await page.fill('#password', 'password1234')
  await page.locator('button[type=submit]').click()
  for (let i = 0; i < 50 && !signUps.length; i++) await sleep(200)
  check('the sign-up carries the widget’s token, and the API (hCaptcha’s siteverify behind it) makes the account', [1, true, 200], [signUps.length, signUps[0]?.token, signUps[0]?.status])
  // The copy's main frame sent to the frame page (k4d read round 1, B1: it loaded there, hCaptcha's script beside the
  // bridge in the instance's origin): refused and opened outside, by the page's own navigation and by a load the shell
  // makes; the copy's page stays, and nothing of hCaptcha's runs beside the bridge
  await app.evaluate(({ shell }) => { globalThis.__outside = []; try { shell.openExternal = async (u) => { globalThis.__outside.push(u) } } catch { /* the real one, then */ } })
  const target = `${ORIGIN}/sign-up-check.html#provider=hcaptcha&sitekey=10000000-ffff-ffff-ffff-000000000001`
  // Whether the main frame shows the frame page, by any spelling of its path (read round 2, N4: decoded, any case, any
  // prefix or suffix). A main frame that can't be read counts as showing it.
  const onFramePage = (now) => {
    if (typeof now?.url !== 'string') return true
    let p = now.url
    for (let i = 0; i < 4; i++) { try { const d = decodeURIComponent(p); if (d === p) break; p = d } catch { break } }
    return /sign-up-check\.html/i.test(p)
  }
  const mainNow = () => page.evaluate(() => ({ url: location.pathname, origin: self.origin, hcaptcha: typeof window.hcaptcha, bridge: typeof window.slandrDesktop })).catch((e) => ({ error: String(e).slice(0, 120) }))
  await page.evaluate((t) => { location.href = t }, target)
  await sleep(3000)
  const asked = await mainNow()
  check('the copy’s page sent to the frame page: refused, opened outside instead, the copy’s page kept with its bridge', [false, 'undefined', 'object', true],
    [onFramePage(asked), asked.hcaptcha, asked.bridge, (await app.evaluate(() => globalThis.__outside)).some((u) => u.includes('/sign-up-check.html'))])
  await app.evaluate(({ webContents }, { origin, url }) => { const w = webContents.getAllWebContents().find((c) => c.getURL().startsWith(origin)); return w ? w.loadURL(url).then(() => 'loaded', (e) => String(e)) : 'no view' }, { origin: ORIGIN, url: target })
  await sleep(3000)
  const shellLoad = await mainNow()
  console.log('      main frame after a load the shell makes of the frame page:', JSON.stringify(shellLoad))
  check('a load the shell makes of the frame page: the main frame isn’t on it, by any spelling, and has no hCaptcha', [false, 'undefined'], [onFramePage(shellLoad), shellLoad.hcaptcha])

  // No provider named: the frame page is a 404 from the copy
  provider = null
  const status = await page.evaluate(() => fetch('/sign-up-check.html').then((r) => r.status))
  check('the instance naming no provider: the frame page is a 404', 404, status)

  // hCaptcha not offered (k4d-hide: the app as it ships, without SLANDR_TEST_HCAPTCHA): the instance naming it, the frame
  // page is a 404 all the same, and Register draws no frame and loads nothing of hCaptcha's
  provider = 'hcaptcha'
  await app.close()
  delete env.SLANDR_TEST_HCAPTCHA
  app = await electron.launch({ args: [DESKTOP], env })
  page = null
  for (let i = 0; i < 100 && !page; i++) { page = app.windows().find((p) => p.url().startsWith(ORIGIN)); if (!page) await sleep(200) }
  const named = await page.evaluate(() => fetch('/api/instance').then((r) => r.json()).then((b) => b.instance.signUpCheck.kind))
  const hidden = await page.evaluate(() => fetch('/sign-up-check.html').then((r) => r.status))
  check('hCaptcha not offered (the app as it ships): the instance naming it, the frame page is a 404 all the same', ['hcaptcha', 404], [named, hidden])
} catch (err) {
  if (page) console.log(`      console: ${consoleLines.slice(-8).join(' | ')}; row: ${await page.locator('[data-sign-up-check]').getAttribute('data-sign-up-check').catch(() => '?')}`)
  if (page) console.log(`      at ${page.url()}: ${(await page.locator('body').innerText().catch(() => '')).slice(0, 300).replace(/\s+/g, ' ')}`)
  check(`ran without errors (${String(err).split('\n')[0]})`, true, false)
} finally {
  await app?.close().catch(() => {})
  server.close()
  rmSync(data, { recursive: true, force: true })
}
console.log(`${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
