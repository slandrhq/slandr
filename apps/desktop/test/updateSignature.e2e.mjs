// End to end (0.10.0 K10): the signature check and the updater, inside the Electron the app ships (its crypto is
// BoringSSL, not the OpenSSL of plain Node). A small app runs src/updater.js itself in Electron's main process, as the
// app does, against a folder served here, with the test keys in place of updateKeys.js: the fixed vector verifies and a
// changed byte doesn't; an unsigned file, a stranger's key, a file older than the app, an expired one and a replayed
// one are each refused with their reason and no package is asked for; a good one 100 days old downloads with the
// age warning and raises the floor in update-trust.json, and preferences written the way pages write them leave that
// file alone. Fix round 1: each refused check is logged once; a .sig of 300 MB is refused as malformed through
// Electron's own requests with the main process's memory flat and the next check running; a release signed a year
// ahead raises the floor only to now, so the honest one after it downloads. 1.0.0 (100-desktop-feed S1): with a cookie
// for every origin in the pages' session and in electron-updater's own, no request carries a Cookie, at the feed, the
// release's address or its asset host; a feed naming its packages by absolute URL on another host, which answers 302 to
// a third, downloads through the redirect (the AppImage's differential download as byte ranges at the third), and one
// changed byte there is refused with the floor left alone; an Access-style wall (a 302 to a sign-in page) is refused
// with no package asked for; and the floor is per file name, not per feed: a file taken from the bridge at T1 makes the
// built-in feed's file signed at T0 < T1 `replayed`, and one signed at T2 > T1 taken. Not part of `npm test`: it needs
// a display.
//   TMPDIR=<a short folder> xvfb-run -a node apps/desktop/test/updateSignature.e2e.mjs
import { spawn } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import http from 'node:http'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deflateRawSync } from 'node:zlib'
import { sign } from '../src/updateSignature.js'
import { keysModule, openKey, testKeyFile, testKeys } from '../scripts/signing.mjs'

const DESKTOP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const electron = createRequire(`${DESKTOP}/package.json`)('electron')
const fixture = JSON.parse(readFileSync(path.join(DESKTOP, 'test/fixtures/test-update-keys.json'), 'utf8'))
const current = openKey(readFileSync(testKeyFile('current'), 'utf8'), fixture.passphrase)
const stranger = generateKeyPairSync('ed25519').privateKey
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.now()
const iso = (ms) => new Date(ms).toISOString()
const BUILT = iso(NOW - 200 * DAY)
const sha512 = (b) => createHash('sha512').update(b).digest('base64')
let failures = 0
const check = (what, expected, actual) => {
  const ok = JSON.stringify(expected) === JSON.stringify(actual)
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${ok ? '' : `: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`}`)
}

// An AppImage with its block map at the end, as electron-builder makes it (for the differential download)
function appImage(payload) {
  const sizes = [], checksums = []
  for (let o = 0; o < payload.length; o += 4096) { const b = payload.subarray(o, o + 4096); sizes.push(b.length); checksums.push(createHash('sha256').update(b).digest('base64')) }
  const map = deflateRawSync(JSON.stringify({ version: '2', files: [{ name: 'file', offset: 0, checksums, sizes }] }))
  const size = Buffer.alloc(4); size.writeUInt32BE(map.length)
  return { bytes: Buffer.concat([payload, map, size]), blockMapSize: map.length }
}
const data = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-sig-e2e-'))
const oldPayload = randomBytes(512 * 1024)
const oldApp = appImage(oldPayload)
writeFileSync(path.join(data, 'old.AppImage'), oldApp.bytes)
const pkg = (version) => appImage(Buffer.concat([oldPayload.subarray(0, 128 * 1024), Buffer.from(version.padEnd(4096, '.')), oldPayload.subarray(132 * 1024)]))
const yml = (version, p) => `version: ${version}\nfiles:\n  - url: slandr-test-${version}-x86_64.AppImage\n    sha512: ${sha512(p.bytes)}\n    size: ${p.bytes.length}\n    blockMapSize: ${p.blockMapSize}\npath: slandr-test-${version}-x86_64.AppImage\nsha512: ${sha512(p.bytes)}\nreleaseDate: '${iso(NOW)}'\n`
const FILE = process.arch === 'x64' ? 'latest-linux.yml' : `latest-linux-${process.arch}.yml`

// The scenarios: what the folder holds for each check
const p82 = pkg('0.9.82'), p83 = pkg('0.9.83')
const signedFile = (version, p, at, key = current) => { const y = yml(version, p); return { [FILE]: y, [`${FILE}.sig`]: sign({ file: FILE, yml: y, privateKey: key, signedAt: at }), [`slandr-test-${version}-x86_64.AppImage`]: p.bytes } }
const scenarios = {
  unsigned: { [FILE]: yml('0.9.82', p82), 'slandr-test-0.9.82-x86_64.AppImage': p82.bytes },
  stranger: signedFile('0.9.82', p82, iso(NOW - DAY), stranger),
  'older-than-app': signedFile('0.9.82', p82, iso(NOW - 201 * DAY)),
  stale: signedFile('0.9.82', p82, iso(NOW - 100 * DAY)),
  replayed: signedFile('0.9.83', p83, iso(NOW - 110 * DAY)),
  fresh: signedFile('0.9.83', p83, iso(NOW - DAY)),
}
const scenarioAt = { stale: iso(NOW - 100 * DAY), fresh: iso(NOW - DAY) }
// 'expired' last-but-not-floor: an app built long ago, a file past 120 days but newer than the floor would need a
// floor older than 120 days; checked with its own build time in a second run below
let files = {}
const asked = {}
let scenario = null
// Every request at every server (1.0.0): which server, its path and query, and the Cookie and Range it carried
const seen = []
// What the other servers hold for the scenario (1.0.0): B's bridge folder, C's assets
const extras = {}
let extra = {}
const server = http.createServer((req, res) => {
  const name = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  if (name.startsWith('/__scenario/')) { scenario = name.slice(12); files = scenarios[scenario] ?? {}; extra = extras[scenario] ?? {}; asked[scenario] = []; res.end('ok'); return }
  const file = name.replace(/^\/feed\//, '')
  ;(asked[scenario] ??= []).push({ file, range: req.headers.range ?? null })
  seen.push({ server: 'A', scenario, path: req.url, cookie: req.headers.cookie ?? null, range: req.headers.range ?? null })
  serve(req, res, files[file])
})
function serve(req, res, body) {
  if (typeof body === 'function') return body(req, res)
  if (body == null) { res.writeHead(404); return res.end() }
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body)
  const ranges = req.headers.range?.match(/^bytes=(.+)$/)?.[1].split(',').map((r) => r.trim().split('-').map(Number))
  if (!ranges) { res.writeHead(200, { 'content-length': bytes.length }); return res.end(bytes) }
  if (ranges.length === 1) { const [a, b] = ranges[0]; res.writeHead(206, { 'content-range': `bytes ${a}-${b}/${bytes.length}` }); return res.end(bytes.subarray(a, b + 1)) }
  const B = 'slandre2e'
  const all = Buffer.concat([...ranges.map(([a, b]) => Buffer.concat([Buffer.from(`--${B}\r\nContent-Type: application/octet-stream\r\nContent-Range: bytes ${a}-${b}/${bytes.length}\r\n\r\n`), bytes.subarray(a, b + 1), Buffer.from('\r\n')])), Buffer.from(`--${B}--\r\n`)])
  res.writeHead(206, { 'content-type': `multipart/byteranges; boundary=${B}`, 'content-length': all.length }); res.end(all)
}
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

// Three more hosts (1.0.0), as on launch day: B (127.0.0.2) is the release's address, github.com, answering 302 for
// each package to C (127.0.0.3), its asset host; B also serves a bridge folder (slandr.app's) under /bridge/. D
// (127.0.0.4) is Cloudflare Access's sign-in page.
const listen = (host, handler) => new Promise((r) => { const s = http.createServer(handler); s.listen(0, host, () => r(s)) })
const serverB = await listen('127.0.0.2', (req, res) => {
  const name = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  seen.push({ server: 'B', scenario, path: req.url, cookie: req.headers.cookie ?? null, range: req.headers.range ?? null })
  const pkg = name.match(/^\/slandrhq\/slandr\/releases\/download\/v[\d.]+\/([^/]+)$/)?.[1]
  if (pkg) { res.writeHead(302, { location: `${cBase}/assets/${randomBytes(4).toString('hex')}/${pkg}?sig=x` }); return res.end() }
  if (name.startsWith('/bridge/')) return serve(req, res, extra.bridge?.[name.slice(8)])
  res.writeHead(404); res.end()
})
const serverC = await listen('127.0.0.3', (req, res) => {
  const name = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  seen.push({ server: 'C', scenario, path: req.url, cookie: req.headers.cookie ?? null, range: req.headers.range ?? null })
  serve(req, res, extra.assets?.[name.replace(/^\/assets\/[0-9a-f]+\//, '')])
})
const serverD = await listen('127.0.0.4', (req, res) => {
  seen.push({ server: 'D', scenario, path: req.url, cookie: req.headers.cookie ?? null, range: req.headers.range ?? null })
  res.writeHead(200, { 'content-type': 'text/html' }); res.end('<!doctype html><title>Sign in ・ Cloudflare Access</title><form>…</form>')
})
const bBase = `http://127.0.0.2:${serverB.address().port}`
const cBase = `http://127.0.0.3:${serverC.address().port}`
const dBase = `http://127.0.0.4:${serverD.address().port}`

// The small app: src/updater.js in Electron's main process, with the test keys in place of updateKeys.js
// opts (1.0.0): `builtIn` writes an app-update.yml naming that feed and makes it the app's resources (as a packaged
// app's), `cookies` puts a session cookie for each origin in the pages' session and electron-updater's, `version` is
// the app's, and `dir` runs again in an earlier app's folder (its update-trust.json kept)
function makeApp(name, builtAt, order, opts = {}) {
  const dir = opts.dir ?? mkdtempSync(path.join(data, `${name}-`))
  writeFileSync(path.join(dir, 'test-keys.js'), keysModule(testKeys(), 'The e2e\'s keys: the test keys, never the real ones.'))
  writeFileSync(path.join(dir, 'dev-app-update.yml'), `provider: generic\nurl: ${base}/feed\nupdaterCacheDirName: slandr-sig-e2e\n`)
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'slandr-sig-e2e', version: opts.version ?? '0.9.81', main: 'main.mjs', type: 'module', slandrBuiltAt: builtAt }))
  if (opts.builtIn) { mkdirSync(path.join(dir, 'resources'), { recursive: true }); writeFileSync(path.join(dir, 'resources', 'app-update.yml'), `provider: generic\nurl: ${opts.builtIn}\nupdaterCacheDirName: slandr-sig-e2e\n`) }
  writeFileSync(path.join(dir, 'main.mjs'), `
import { registerHooks } from 'node:module'
import { app } from 'electron'
import { readFileSync } from 'node:fs'
import path from 'node:path'
const keys = ${JSON.stringify(pathToFileURL(path.join(dir, 'test-keys.js')).href)}
registerHooks({ resolve(specifier, context, next) {
  if (specifier === './updateKeys.js' && context.parentURL?.endsWith('/src/updater.js')) return { url: keys, shortCircuit: true }
  return next(specifier, context)
} })
const data = ${JSON.stringify(dir)}
app.setPath('userData', path.join(data, 'user'))
app.setAppLogsPath(path.join(data, 'logs'))
const out = (o) => process.stdout.write('RESULT ' + JSON.stringify(o) + '\\n')
// A packaged app's resources: its app-update.yml names the built-in feed (src/updateSession.js, builtInFeed)
if (${JSON.stringify(Boolean(opts.builtIn))}) Object.defineProperty(process, 'resourcesPath', { value: path.join(data, 'resources'), configurable: true })
// Not awaited at the top: Electron's ready waits for an ES main module's top level to finish
app.whenReady().then(main).catch((err) => { console.error(err); app.exit(2) })
async function main() {
const src = ${JSON.stringify(pathToFileURL(path.join(DESKTOP, 'src')).href)}
const cookieUrls = ${JSON.stringify(opts.cookies ?? [])}
if (cookieUrls.length) {
  const { session } = await import('electron')
  const jars = [session.defaultSession, session.fromPartition('electron-updater', { cache: false })]
  for (const jar of jars) for (const url of cookieUrls) await jar.cookies.set({ url, name: 'slandr_e2e_session', value: 'must-not-leave-the-app', path: '/' })
  const held = []
  for (const jar of jars) for (const url of cookieUrls) held.push((await jar.cookies.get({ url })).length)
  out({ step: 'cookies', held })
}
const { verify } = await import(src + '/updateSignature.js')
const { UPDATE_KEYS } = await import(keys)
const vector = ${JSON.stringify(fixture.vector)}
const flipped = Buffer.from(vector.yml); flipped[10] ^= 1
out({ step: 'verify', electron: process.versions.electron, openssl: process.versions.openssl, good: verify({ file: vector.file, yml: vector.yml, sig: vector.sig, keys: UPDATE_KEYS }), flipped: verify({ file: vector.file, yml: flipped, sig: vector.sig, keys: UPDATE_KEYS }).reason })
const updater = await import(src + '/updater.js')
const prefs = await import(src + '/prefs.js')
const trust = path.join(data, 'user', 'update-trust.json')
const readTrust = () => { try { return readFileSync(trust, 'utf8') } catch { return null } }
for (const name of ${JSON.stringify(order)}) {
  await fetch(${JSON.stringify(base)} + '/__scenario/' + name)
  await updater.check()
  let s = updater.getState()
  for (let i = 0; i < 200 && ['checking', 'available', 'downloading'].includes(s.status); i++) { await new Promise((r) => setTimeout(r, 100)); s = updater.getState() }
  out({ step: name, state: { status: s.status, version: s.version, unverified: s.unverified, stale: s.stale, feedHost: s.feedHost, error: s.error }, trust: readTrust(), rss: process.memoryUsage().rss })
  if (name === 'stale') {
    const before = readTrust()
    prefs.set('updates', { auto: true, files: { [${JSON.stringify(FILE)}]: { signedAt: '2000-01-01T00:00:00.000Z' } } })
    prefs.set('update-trust', { files: {} })
    out({ step: 'prefs', same: readTrust() === before })
  }
}
app.exit(0)
}
`)
  return dir
}

// (`own`: an old AppImage of the run's own, 1.0.0's runs: electron-updater installs a downloaded AppImage over APPIMAGE
// when the app quits, so the shared one is the last run's newest)
async function run(dir, feed = `${base}/feed`, { own = false } = {}) {
  const old = own ? path.join(dir, 'old.AppImage') : path.join(data, 'old.AppImage')
  if (own) try { readFileSync(old) } catch { writeFileSync(old, oldApp.bytes) }
  const env = { ...process.env, SLANDR_UPDATE_URL: feed, APPIMAGE: old, XDG_CACHE_HOME: path.join(dir, 'cache'), ELECTRON_DISABLE_SANDBOX: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(electron, [dir, '--no-sandbox'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let text = ''
  child.stdout.on('data', (d) => { text += d })
  child.stderr.on('data', (d) => { text += d })
  const code = await new Promise((r) => { const t = setTimeout(() => { child.kill('SIGKILL'); r('timeout') }, 120000); child.on('exit', (c) => { clearTimeout(t); r(c) }) })
  const results = Object.fromEntries(text.split('\n').filter((l) => l.startsWith('RESULT ')).map((l) => JSON.parse(l.slice(7))).map((r) => [r.step, r]))
  if (code !== 0 || !results.verify) console.log(text.split('\n').slice(-30).join('\n'))
  return { code, results, log: (() => { try { return readFileSync(path.join(dir, 'logs', 'updates.log'), 'utf8') } catch { return '' } })() }
}

const onlyUpdateFiles = (name) => [...new Set((asked[name] ?? []).map((a) => a.file.replace(/\?.*/, '')))].sort()
try {
  const first = await run(makeApp('main', BUILT, ['unsigned', 'stranger', 'older-than-app', 'stale', 'replayed', 'fresh']))
  const r = first.results
  check('Electron exits cleanly', 0, first.code)
  // Electron's Node reports no OpenSSL version: its crypto is Chromium's BoringSSL
  check('inside Electron 44.10.2, on BoringSSL', ['44.10.2', '0.0.0'], [r.verify?.electron, r.verify?.openssl])
  check('the fixed vector verifies with the test key', { ok: true, signedAt: fixture.vector.signedAt, key: 'b58bf37a43582787', role: 'current' }, r.verify?.good)
  check('one changed byte: bad-signature', 'bad-signature', r.verify?.flipped)
  for (const [name, reason] of [['unsigned', 'unsigned'], ['stranger', 'unknown-key'], ['older-than-app', 'older-than-app']]) {
    check(`${name}: refused, ${reason}, This computer told`, ['error', reason, '127.0.0.1:' + server.address().port], [r[name]?.state.status, r[name]?.state.unverified, r[name]?.state.feedHost])
    check(`${name}: only the update file and its .sig asked for`, [FILE, `${FILE}.sig`].sort(), onlyUpdateFiles(name))
    check(`${name}: the floor not written`, null, r[name]?.trust)
  }
  check('100 days old: downloaded, with the age warning', ['ready', '0.9.82', 100, null], [r.stale?.state.status, r.stale?.state.version, r.stale?.state.stale, r.stale?.state.unverified])
  check('100 days old: the floor raised to its time', scenarioAt.stale, JSON.parse(r.stale?.trust ?? '{}').files?.[FILE]?.signedAt)
  const staleRanges = (asked.stale ?? []).filter((a) => a.file.endsWith('.AppImage'))
  check('100 days old: the package came through the differential download (ranges)', true, staleRanges.length > 0 && staleRanges.every((a) => a.range))
  check('preferences written as pages write them leave the floor alone', true, r.prefs?.same)
  check('an older file than the floor: refused, replayed', ['error', 'replayed'], [r.replayed?.state.status, r.replayed?.state.unverified])
  check('replayed: no package asked for', [FILE, `${FILE}.sig`].sort(), onlyUpdateFiles('replayed'))
  check('a fresh one after it: downloaded, no warning, the floor raised', ['ready', '0.9.83', null, scenarioAt.fresh], [r.fresh?.state.status, r.fresh?.state.version, r.fresh?.state.stale, JSON.parse(r.fresh?.trust ?? '{}').files?.[FILE]?.signedAt])
  check('the log says each refusal\'s reason', true, ['unsigned', 'unknown-key', 'older-than-app', 'replayed'].every((reason) => first.log.includes(`updates: refused ${FILE} (${reason})`)))

  // Expired: an app built 400 days ago, a file signed 130 days ago (newer than the app, past the limit)
  scenarios.expired = signedFile('0.9.82', p82, iso(NOW - 130 * DAY))
  const second = await run(makeApp('expired', iso(NOW - 400 * DAY), ['expired']))
  check('expired: refused with its age', ['error', 'expired', 130], [second.results.expired?.state.status, second.results.expired?.state.unverified, second.results.expired?.state.stale])
  check('expired: no package asked for', [FILE, `${FILE}.sig`].sort(), onlyUpdateFiles('expired'))
  // Fix round 1 (R-NIT 5): one log line per refused check (the error event's), not two
  check('each refused check is logged once', 4, first.log.split('\n').filter((l) => /updates: error .*The update folder/.test(l)).length)

  // Fix round 1 (R-SHOULD 3, 2): a huge .sig through Electron's requests; then a release signed a year ahead, then
  // an honest one
  let sent = 0
  const chunk = Buffer.alloc(1 << 20, 0x41)
  const flood = (req, res) => { res.writeHead(200); let n = 0; const more = () => { while (n < 300) { n++; sent += chunk.length; if (!res.write(chunk)) return void res.once('drain', more) } res.end() }; res.on('close', () => { n = 300 }); more() }
  scenarios.idle = signedFile('0.9.81', pkg('0.9.81'), iso(NOW - DAY))
  scenarios.huge = { ...signedFile('0.9.82', p82, iso(NOW - DAY)), [`${FILE}.sig`]: flood }
  scenarios.ahead = signedFile('0.9.82', p82, iso(NOW + 365 * DAY))
  scenarios.honest = signedFile('0.9.83', p83, iso(Date.now() + 60000))
  const third = await run(makeApp('clock', BUILT, ['idle', 'huge', 'ahead', 'honest']))
  const t = third.results
  check('a .sig of 300 MB: refused as malformed, the app still running', ['error', 'malformed', 0], [t.huge?.state.status, t.huge?.state.unverified, third.code])
  check('a .sig of 300 MB: no package asked for, under 64 MB sent', [[FILE, `${FILE}.sig`].sort(), true], [onlyUpdateFiles('huge'), sent < 64 * 1024 * 1024])
  check('a .sig of 300 MB: the main process grew under 64 MB', true, t.huge?.rss - t.idle?.rss < 64 * 1024 * 1024)
  console.log(`      (300 MB .sig: ${Math.round(sent / 1048576)} MB sent before the request stopped; the main process ${Math.round((t.huge?.rss - t.idle?.rss) / 1048576)} MB larger after it)`)
  const aheadFloor = JSON.parse(t.ahead?.trust ?? '{}').files?.[FILE]
  check('signed a year ahead: downloaded, the floor raised only to now', ['ready', '0.9.82', true, iso(NOW + 365 * DAY)], [t.ahead?.state.status, t.ahead?.state.version, Date.parse(aheadFloor?.signedAt) <= Date.now(), aheadFloor?.signed])
  check('then an honest release: downloaded, not refused as replayed', ['ready', '0.9.83', null], [t.honest?.state.status, t.honest?.state.version, t.honest?.state.unverified])

  // 1.0.0 (100-desktop-feed S1): the feed names its packages on the release's address (B), which answers 302 to the
  // asset host (C). A packaged app's built-in feed (its app-update.yml) is A, and every origin has a session cookie in
  // both of Electron's sessions the updater could use.
  const release = (version) => `${bBase}/slandrhq/slandr/releases/download/v${version}/`
  const ymlFrom = (where, version, p, { blockMap = true, at = NOW } = {}) => { const n = `slandr-test-${version}-x86_64.AppImage`; return `version: ${version}\nfiles:\n  - url: ${where}${n}\n    sha512: ${sha512(p.bytes)}\n    size: ${p.bytes.length}\n${blockMap ? `    blockMapSize: ${p.blockMapSize}\n` : ''}path: ${where}${n}\nsha512: ${sha512(p.bytes)}\nreleaseDate: '${iso(at)}'\n` }
  const signedYml = (y, at) => ({ [FILE]: y, [`${FILE}.sig`]: sign({ file: FILE, yml: y, privateKey: current, signedAt: at }) })
  const asset = (version, p) => ({ [`slandr-test-${version}-x86_64.AppImage`]: p.bytes })
  const p84 = pkg('0.9.84')
  // (in the block that differs from the old AppImage, which the differential download fetches; a changed byte in a block
  // it copies from the old file never arrives, and the file built is the genuine one)
  const changed = Buffer.from(p83.bytes); changed[130 * 1024] ^= 1
  const toWall = (req, res) => { res.writeHead(302, { location: `${dBase}/cdn-cgi/access/login/slandr.dev?redirect_url=${encodeURIComponent(req.url)}` }); res.end() }
  const at = { elsewhere: iso(NOW - 3 * DAY), changed: iso(NOW - 2 * DAY), full: iso(NOW - DAY) }
  scenarios.wall = { [FILE]: toWall, [`${FILE}.sig`]: toWall }
  scenarios.elsewhere = signedYml(ymlFrom(release('0.9.82'), '0.9.82', p82), at.elsewhere)
  extras.elsewhere = { assets: asset('0.9.82', p82) }
  scenarios['elsewhere-changed'] = signedYml(ymlFrom(release('0.9.83'), '0.9.83', p83), at.changed)
  extras['elsewhere-changed'] = { assets: { 'slandr-test-0.9.83-x86_64.AppImage': changed } }
  scenarios['elsewhere-full'] = signedYml(ymlFrom(release('0.9.84'), '0.9.84', p84, { blockMap: false }), at.full)
  extras['elsewhere-full'] = { assets: asset('0.9.84', p84) }
  const everyOrigin = [base, bBase, cBase, dBase]
  const fourth = await run(makeApp('elsewhere', BUILT, ['wall', 'elsewhere', 'elsewhere-changed', 'elsewhere-full'], { builtIn: `${base}/feed`, cookies: everyOrigin }), undefined, { own: true })
  const e = fourth.results
  const floorOf = (r) => JSON.parse(r?.trust ?? '{}').files?.[FILE]?.signedAt ?? null
  const at4 = (name, server) => seen.filter((x) => x.scenario === name && (!server || x.server === server))
  check('the session cookie is there for each origin, in both sessions', [1, 1, 1, 1, 1, 1, 1, 1], e.cookies?.held)
  check('behind Access (a 302 to a sign-in page): refused, nothing asked of the release, the floor not written', [['error', true], [], null],
    [[e.wall?.state.status, ['malformed', 'unsigned'].includes(e.wall?.state.unverified)], at4('wall').filter((x) => x.server === 'B' || x.server === 'C').map((x) => x.path), e.wall?.trust])
  check('behind Access: the update file and its .sig went to the wall, nothing else', [['A', 'A'], 2], [at4('wall', 'A').map((x) => x.server), at4('wall', 'D').length])
  check('packages on another host behind a 302: downloaded, the floor raised', ['ready', '0.9.82', at.elsewhere], [e.elsewhere?.state.status, e.elsewhere?.state.version, floorOf(e.elsewhere)])
  const cRanges = at4('elsewhere', 'C').filter((x) => x.range)
  check('the AppImage\'s differential download went through the redirect as byte ranges at the asset host', [true, true], [cRanges.length > 1, at4('elsewhere', 'B').every((x) => x.range)])
  console.log(`      (differential through the redirect: ${at4('elsewhere', 'B').length} requests at the release's address, ${cRanges.length} ranges at the asset host)`)
  check('one changed byte at the asset host: no update-downloaded, the floor left alone', ['error', at.elsewhere], [e['elsewhere-changed']?.state.status, floorOf(e['elsewhere-changed'])])
  check('one changed byte: the log names the checksum', true, /sha512 checksum mismatch/.test(fourth.log))
  check('a full download (no block map) through the redirect: downloaded, the floor raised', ['ready', '0.9.84', at.full], [e['elsewhere-full']?.state.status, e['elsewhere-full']?.state.version, floorOf(e['elsewhere-full'])])
  check('a full download: one whole request at the asset host', 1, at4('elsewhere-full', 'C').filter((x) => !x.range).length)
  const run4 = seen.filter((x) => ['wall', 'elsewhere', 'elsewhere-changed', 'elsewhere-full'].includes(x.scenario))
  // (requests at each of A, B and C first: no request at all would carry no Cookie either; fix round 1, N-1)
  check('no request carries a Cookie, at the feed, the release\'s address, its asset host or the wall', [[true, true, true], []],
    [['A', 'B', 'C'].map((s) => run4.some((x) => x.server === s)), run4.filter((x) => x.cookie).map((x) => `${x.server} ${x.path}`)])
  console.log(`      (${run4.length} requests across a wall, a differential download, a refused one and a full one: A ${run4.filter((x) => x.server === 'A').length}, B ${run4.filter((x) => x.server === 'B').length}, C ${run4.filter((x) => x.server === 'C').length}, D ${run4.filter((x) => x.server === 'D').length}; ${run4.filter((x) => x.cookie).length} with a Cookie)`)
  check('the update files are asked for with ?noCache= (slandr.dev must serve them with a query)', true, run4.filter((x) => x.server === 'A').every((x) => /\?noCache=\w+$/.test(x.path)))

  // The bridge's order (1.0.0): the floor is per file name, not per feed. An app takes 0.9.82 from the bridge (B's
  // /bridge/, plain names) signed at T1; then, as that version, its built-in feed (A) serves the same release signed at
  // T0 < T1 (refused, replayed), then signed at T2 > T1 (taken: up to date), then the next release (downloaded).
  const T = { t0: iso(NOW - 6 * DAY), t1: iso(NOW - 5 * DAY), t2: iso(NOW - 4 * DAY), next: iso(NOW - 3 * DAY) }
  extras.bridge = { bridge: { ...signedYml(ymlFrom('', '0.9.82', p82), T.t1), ...asset('0.9.82', p82) } }
  scenarios.bridge = {}
  scenarios['feed-t0'] = signedYml(ymlFrom(release('0.9.82'), '0.9.82', p82), T.t0)
  scenarios['feed-t2'] = signedYml(ymlFrom(release('0.9.82'), '0.9.82', p82), T.t2)
  scenarios['feed-next'] = signedYml(ymlFrom(release('0.9.83'), '0.9.83', p83), T.next)
  extras['feed-next'] = { assets: asset('0.9.83', p83) }
  const bridged = makeApp('bridge', BUILT, ['bridge'])
  const fifth = await run(bridged, `${bBase}/bridge`, { own: true })
  check('the bridge\'s file, signed at T1: taken, the floor T1', ['ready', '0.9.82', T.t1], [fifth.results.bridge?.state.status, fifth.results.bridge?.state.version, floorOf(fifth.results.bridge)])
  const sixth = await run(makeApp('bridge', BUILT, ['feed-t0', 'feed-t2', 'feed-next'], { dir: bridged, version: '0.9.82', builtIn: `${base}/feed` }), `${base}/feed`, { own: true })
  const f = sixth.results
  check('then the built-in feed\'s file signed at T0 < T1: refused, replayed, no package asked for', ['error', 'replayed', [FILE, `${FILE}.sig`].sort(), T.t1], [f['feed-t0']?.state.status, f['feed-t0']?.state.unverified, onlyUpdateFiles('feed-t0'), floorOf(f['feed-t0'])])
  check('signed at T2 > T1: taken (up to date)', ['none', null], [f['feed-t2']?.state.status, f['feed-t2']?.state.unverified])
  check('and the next release from the built-in feed downloads', ['ready', '0.9.83', T.next], [f['feed-next']?.state.status, f['feed-next']?.state.version, floorOf(f['feed-next'])])
} finally {
  server.close(); serverB?.close(); serverC?.close(); serverD?.close()
  rmSync(data, { recursive: true, force: true })
}
console.log(failures ? `${failures} FAILED` : 'ALL PASSED')
process.exit(failures ? 1 : 0)
