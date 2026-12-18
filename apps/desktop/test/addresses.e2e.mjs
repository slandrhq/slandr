// End to end (0.10.0 DA, S89, S106 d, DA-D5): in the real app, unpackaged.
//   1. Adding: chat.example.com is mapped to 127.0.0.5 (Chromium's --host-resolver-rules), where port 8180 answers
//      only over http and port 8443 over https (a certificate made here, --ignore-certificate-errors). Typed without a
//      scheme, chat.example.com:8180 isn't added: the welcome page names it (http-only) and add() refuses; typed with
//      http:// it is; chat.example.com:8443 is found on https; localhost:8181 and 127.0.0.1:8181 on http.
//   2. An instance added on http before 0.10.0 still loads; removing it sends POST /api/auth/sign-out with its cookie
//      and its Origin, and the removal doesn't wait for an answer that never comes.
//   3. With APP_URL (a real instance, the lane) and DATABASE_URL: after use, removing it ends the session on the
//      instance (the session row goes), leaves nothing of it in the data folder but the device's mark (listed before
//      adding and after removing), and adding it again sends the same mark (the new session row's mark matches).
// "Before" is a tree without src/addresses.js. Not part of `npm test`: it needs a display and the built client.
//   SLANDR_TEST_TMP=<scratch> APP_URL=http://127.0.0.1:5197 API_URL=… DATABASE_URL=… xvfb-run -a node apps/desktop/test/addresses.e2e.mjs
import { createRequire } from 'node:module'
import http from 'node:http'
import https from 'node:https'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { keyFolderOf } from '../src/origins.js'

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(DESKTOP, '../..')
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
const AFTER = existsSync(path.join(DESKTOP, 'src/addresses.js'))
note(AFTER ? 'this tree has addresses.js (0.10.0 DA, slice 5)' : 'this tree is from before addresses.js')
const TMP = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-addresses-'))

const PUB = 'chat.example.com'
const SLANDR = JSON.stringify({ instance: { name: 'Kestrel', version: '0.10.0', setupComplete: true } })
/** A Slandr look-alike: /api/instance as Slandr, a sign-out that's written down and never answered, every other API 404. */
function lookAlike(handler) {
  const hits = [], signOuts = []
  const fn = (req, res) => {
    const url = new URL(req.url, 'http://x')
    hits.push(`${req.method} ${url.pathname}`)
    if (url.pathname === '/api/instance') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(SLANDR) }
    if (req.method === 'POST' && url.pathname === '/api/auth/sign-out') { signOuts.push({ cookie: req.headers.cookie ?? null, origin: req.headers.origin ?? null }); return } // no answer
    if (/^\/(api|auth|media|socket\.io|livekit|desktop)\//.test(url.pathname)) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":"Not found"}') }
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<!doctype html><title>x</title>')
  }
  return { hits, signOuts, server: handler(fn) }
}
async function listen(server, host, port) { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve) }) }
const S = lookAlike((fn) => http.createServer(fn)) // http only, chat.example.com:8180
await listen(S.server, '127.0.0.5', 8180)
const L = lookAlike((fn) => http.createServer(fn)) // a local one, 127.0.0.1:8181
await listen(L.server, '127.0.0.1', 8181)
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(TMP, 'key.pem'), '-out', path.join(TMP, 'cert.pem'), '-days', '1', '-subj', `/CN=${PUB}`], { stdio: 'ignore' })
const T = lookAlike((fn) => https.createServer({ key: readFileSync(path.join(TMP, 'key.pem')), cert: readFileSync(path.join(TMP, 'cert.pem')) }, fn)) // https, chat.example.com:8443
await listen(T.server, '127.0.0.5', 8443)

let app, log = ''
async function launch(data, { dev = false } = {}) {
  log = ''
  const env = { ...process.env, SLANDR_DATA_DIR: data, ELECTRON_DISABLE_SANDBOX: '1', ...(dev ? { SLANDR_DEV_CLIENT: '1' } : {}) }
  for (const k of ['ELECTRON_RUN_AS_NODE', 'SLANDR_INSTANCE', 'WAYLAND_DISPLAY', ...(dev ? [] : ['SLANDR_DEV_CLIENT'])]) delete env[k]
  app = await electron.launch({ args: [DESKTOP, `--host-resolver-rules=MAP ${PUB} 127.0.0.5`, '--ignore-certificate-errors'], env })
  app.process().stdout.on('data', (d) => { log += d })
  app.process().stderr.on('data', (d) => { log += d })
}
async function pageOf(prefix, ms = 20000) {
  for (let i = 0; i < ms / 200; i++) {
    const p = app.windows().find((w) => w.url().startsWith(prefix))
    if (p) return p
    await sleep(200)
  }
  return null
}
const instancesIn = (data) => { try { return JSON.parse(readFileSync(path.join(data, 'instances.json'), 'utf8')).instances.map((i) => i.origin) } catch { return [] } }
const PANELS = ['checking', 'found', 'not-slandr', 'unreachable', 'http-only', 'bad-address', 'too-old']

// ---------------------------------------------------------------- 1. adding
{
  const data = mkdtempSync(path.join(TMP, 'add-'))
  await launch(data)
  const w = await pageOf('slandr-app://welcome')
  check('the welcome page shows', true, !!w)
  await w.locator('#address').fill(`${PUB}:8180`)
  await w.locator('#continue').click()
  let shown = []
  for (let i = 0; i < 50; i++) {
    shown = await w.evaluate((ids) => ids.filter((id) => { const el = document.getElementById(id); return el && !el.hidden }), PANELS)
    if (shown.length && !shown.includes('checking')) break
    await sleep(200)
  }
  check(`welcome: ${PUB}:8180 typed without a scheme, answering only over http, is named, not offered`, ['http-only'], shown)
  const text = AFTER ? await w.locator('#http-only').textContent() : ''
  check('…in the app’s words, with the address to type to add it anyway', true, text.startsWith(`${PUB}:8180 answers only over http, without encryption.`) && text.endsWith(`type http://${PUB}:8180.`))
  const probe = (a) => w.evaluate((a) => window.slandrDesktop.instances.probe(a), a)
  const r = await probe(`${PUB}:8180`)
  check(`probe(${PUB}:8180): http-only, named with its http origin`, { ok: false, reason: 'http-only', origin: `http://${PUB}:8180` }, r.ok ? { ok: true, origin: r.origin } : r)
  for (const [typed, origin] of [[`http://${PUB}:8180`, `http://${PUB}:8180`], [`${PUB}:8443`, `https://${PUB}:8443`], ['localhost:8181', 'http://localhost:8181'], ['127.0.0.1:8181', 'http://127.0.0.1:8181']]) {
    const got = await probe(typed)
    check(`probe(${typed}): found at ${origin}`, { ok: true, origin }, { ok: got.ok, origin: got.origin })
  }
  check('the https one was asked on https', true, T.hits.includes('GET /api/instance'))
  const added = await w.evaluate((a) => window.slandrDesktop.instances.add(a), `${PUB}:8180`)
  check(`add(${PUB}:8180): refused, nothing added`, [false, []], [added.ok, instancesIn(data)])
  await app.close()
  rmSync(data, { recursive: true, force: true })
}

// ---------------------------------------------------------------- 2. an http instance from before; removal's sign-out
{
  const data = mkdtempSync(path.join(TMP, 'old-'))
  const origin = `http://${PUB}:8180`
  writeFileSync(path.join(data, 'instances.json'), JSON.stringify({ instances: [{ id: 'k', origin, name: 'Kestrel', version: '0.10.0', addedAt: '2026-10-01T00:00:00.000Z' }], current: 'k' }))
  S.hits.length = 0
  await launch(data)
  let p = await pageOf(origin)
  for (let i = 0; i < 50 && !S.hits.some((h) => h.includes('/api/')); i++) await sleep(200)
  check('an instance added on http before the update still loads (the copy, its API on the instance)', [true, true], [!!p, S.hits.some((h) => h.includes('/api/'))])
  if (!S.hits.some((h) => h.includes('/api/'))) note(`hits: ${S.hits.slice(0, 10).join(', ')}; log: ${log.slice(-1500)}`)
  await sleep(1000)
  p = await pageOf(origin)
  await app.evaluate(async ({ session }, url) => { await session.defaultSession.cookies.set({ url, name: 'sid', value: 's1', httpOnly: true }) }, origin)
  const t0 = Date.now()
  // The page goes with its instance, before the answer comes back: the removal is done when the welcome page shows
  void p.evaluate(() => window.slandrDesktop.instances.remove('k')).catch(() => {})
  const welcome = await pageOf('slandr-app://welcome', 10000)
  const ms = Date.now() - t0
  check('removing it (its own page): done, the welcome page shown', [true, []], [!!welcome, instancesIn(data)])
  note(`the removal took ${ms} ms with the sign-out unanswered`)
  check('…without waiting for the sign-out’s answer (under 2 s)', true, ms < 2000)
  for (let i = 0; i < 20 && !S.signOuts.length; i++) await sleep(150)
  check('the instance was asked to end the session: POST /api/auth/sign-out with its cookie and its own Origin', [{ cookie: 'sid=s1', origin }], S.signOuts)
  const left = await app.evaluate(async ({ session }, url) => (await session.defaultSession.cookies.get({ url })).length, origin)
  check('its cookies are gone from the app', 0, left)
  await sleep(5500)
  check('…and the unanswered sign-out gave up after 5 s, written down', true, /sign-out wasn’t answered/.test(log))
  await app.close()
  rmSync(data, { recursive: true, force: true })
}

// ---------------------------------------------------------------- 3. after use, on a real instance
const APP = process.env.APP_URL
if (!APP || !process.env.DATABASE_URL) note('SKIP part 3: no APP_URL and DATABASE_URL (a real instance)')
else {
  const { signUp, signIn, deleteAccount, cleanupLeftovers, query, db } = await import(`${REPO}/apps/server/test/integration/helpers.mjs`)
  const data = mkdtempSync(path.join(TMP, 'use-'))
  const P = 'it-dkaddr'
  await cleanupLeftovers(P)
  const O = await signUp(P, 'o', 'Ada Address')
  // (the keys folder's name, origins.js: since fix round 1 ':' and the like as %XX)
  const host = new URL(APP).host, folder = keyFolderOf(new URL(APP).origin)
  const NEEDLES = [host, folder]
  const walk = (dir, base = dir, out = []) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name)
      let st
      try { st = statSync(full) } catch { continue }
      if (st.isDirectory()) walk(full, base, out)
      else out.push(path.relative(base, full))
    }
    return out
  }
  const naming = (files) => files.filter((f) => {
    if (NEEDLES.some((n) => f.includes(n))) return true
    try { const b = readFileSync(path.join(data, f)); return NEEDLES.some((n) => b.includes(n)) } catch { return false }
  })
  const setCookies = (cookie) => app.evaluate(async ({ session }, { url, cookies }) => {
    for (const c of cookies) await session.defaultSession.cookies.set({ url, name: c.name, value: c.value, httpOnly: true })
  }, { url: APP, cookies: cookie.split('; ').map((c) => { const [name, ...v] = c.split('='); return { name, value: v.join('=') } }) })
  const markOf = async (userId, other = '', ms = 25000) => {
    for (let i = 0; i < ms / 250; i++) {
      const rows = await query(`select id, device_mark from session where user_id = $1 and id <> $2 and device_mark is not null order by created_at desc`, [userId, other])
      if (rows.length) return rows[0]
      await sleep(250)
    }
    return null
  }
  try {
    await launch(data, { dev: true })
    // No keyring under Xvfb (the keychain says 'none', and the mark then lives only in the page): Electron's safe
    // storage is stood in for, before the instance's page is made, so the keys folder is used as on a real desktop
    const stood = await app.evaluate(({ safeStorage }) => {
      try {
        safeStorage.isEncryptionAvailable = () => true
        safeStorage.getSelectedStorageBackend = () => 'test'
        safeStorage.encryptString = (text) => Buffer.from(`sealed:${text}`)
        safeStorage.decryptString = (buf) => Buffer.from(buf).toString().replace(/^sealed:/, '')
        return safeStorage.isEncryptionAvailable()
      } catch { return false }
    })
    note(`the keychain stood in for: ${stood}`)
    let w = await pageOf('slandr-app://welcome')
    await sleep(1500)
    const before = walk(data)
    note(`the data folder before adding: ${before.length} files, ${naming(before).length} naming ${host}`)
    check('the welcome page adds the lane instance', true, (await w.evaluate((a) => window.slandrDesktop.instances.add(a), APP)).ok)
    let p = await pageOf(APP)
    await setCookies(O.cookie)
    await p.reload()
    const first = await markOf(O.id)
    check('signed in, the page sent the device’s mark', true, !!first?.device_mark)
    await p.goto(`${APP}/settings/computer`)
    await sleep(1500)
    // The look kept for this instance (its own theme), as the page keeps it
    const themed = await p.evaluate(async () => {
      const look = (await window.slandrDesktop.prefs.read()).appearance ?? {}
      return window.slandrDesktop.prefs.set('appearance', { ...look, instanceThemes: { ...(look.instanceThemes ?? {}), [location.origin]: '{"name":"mine"}' } })
    })
    check('…and kept a theme for it', true, themed)
    await sleep(500)
    const used = walk(data)
    note(`after use: ${used.length} files, ${naming(used).length} naming ${host}; the keychain: ${await p.evaluate(() => window.slandrDesktop.keys.backend)}; keys: ${used.filter((f) => f.startsWith('keys')).join(', ') || 'none'}`)
    const id = (await p.evaluate(() => window.slandrDesktop.instances.list())).instances[0].id
    const t0 = Date.now()
    void p.evaluate((id) => window.slandrDesktop.instances.remove(id), id).catch(() => {})
    const cookiesLeft = () => app.evaluate(async ({ session }, url) => (await session.defaultSession.cookies.get({ url })).length, APP)
    for (let i = 0; i < 100 && (instancesIn(data).length || await cookiesLeft()); i++) await sleep(100)
    check('removed from its own page: off the list, its cookies gone', [[], 0], [instancesIn(data), await cookiesLeft()])
    note(`the removal took about ${Date.now() - t0} ms`)
    let row = [{}]
    for (let i = 0; i < 28 && row.length; i++) { row = await query(`select 1 from session where id = $1`, [first.id]); if (row.length) await sleep(250) }
    check(`the session is ended on the instance too (its row gone within 7 s)`, 0, row.length)
    await sleep(2000)
    const after = walk(data)
    const named = naming(after)
    note(`after removing: ${after.length} files, ${named.length} naming ${host}: ${named.slice(0, 5).join(', ') || 'none'}${named.length > 5 ? ', …' : ''}`)
    const keysLeft = after.filter((f) => f.startsWith(`keys${path.sep}`) && f.includes(folder))
    check('of its keys, only the device’s mark is left', [`keys/${folder}/device.json`], keysLeft)
    const look = JSON.parse(readFileSync(path.join(data, 'preferences.json'), 'utf8')).appearance ?? {}
    check('its theme is gone from the preferences', false, Object.hasOwn(look.instanceThemes ?? {}, APP))
    const stillNamed = named.filter((f) => !keysLeft.includes(f))
    note(`files naming it besides the mark: ${stillNamed.length}${stillNamed.length ? ` (${stillNamed.slice(0, 5).join(', ')}${stillNamed.length > 5 ? ', …' : ''})` : ''}`)
    // Local Storage's log keeps the cleared origin's last values as superseded records until LevelDB compacts it
    check('nothing else of it left: no cached answers, no storage folders', 0, stillNamed.filter((f) => !f.startsWith(`Local Storage${path.sep}leveldb${path.sep}`)).length)
    // Added again: the same mark
    check('added again', true, (await w.evaluate((a) => window.slandrDesktop.instances.add(a), APP)).ok)
    p = await pageOf(APP)
    const again = await signIn(O.email)
    await setCookies(again.cookie)
    await p.reload()
    const second = await markOf(O.id, first.id)
    check('…a new session, which sent the same device’s mark as before', [true, true], [!!second && second.id !== first.id, second?.device_mark === first.device_mark])
    await app.close()
    O.cookie = again.cookie
  } finally {
    try { await app?.close() } catch { /* closed */ }
    await deleteAccount(O).catch(() => {})
    await db.end().catch(() => {})
    if (!process.env.KEEP_DATA) rmSync(data, { recursive: true, force: true })
    else note(`kept: ${data}`)
  }
}

for (const s of [S, L, T]) { s.server.closeAllConnections?.(); s.server.close() }
if (!process.env.KEEP_DATA) rmSync(TMP, { recursive: true, force: true })
console.log(`---\n${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
