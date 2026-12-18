// The updater verifies before it downloads (0.10.0 K10, src/updateProvider.js). Plain Node: electron-updater's own
// AppImage updater (its Electron parts are loaded only on use) with a Node request in place of Electron's, against a
// folder served here, so every request the updater makes is seen. The attacks are the ones that matter to whoever holds
// the folder: no signature, a changed file, the other platform's signature, a stranger's key, an older file again, a
// package swapped under a good file, a frozen feed; each must be refused before any package is asked for. Then the
// facts from electron-updater's sources the checks lean on, read from the installed copy.
//   node --test apps/desktop/test/updateProvider.test.mjs
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'
import { ERROR_CODE, SIGNED, SignedProvider, TRUST_FILE, UNVERIFIED, checkManifest, firstSeen, floorFor, noteAhead, raiseFloor, readTrust } from '../src/updateProvider.js'
import { MAX_SIG_BYTES, MAX_YML_BYTES, REASONS, SIGNATURE_AGE, sign } from '../src/updateSignature.js'
import { openKey, testKeyFile, testKeys } from '../scripts/signing.mjs'
import { STAGING_HEADER, withoutInstallId } from '../src/updateSession.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixture = JSON.parse(readFileSync(path.join(here, 'fixtures/test-update-keys.json'), 'utf8'))
const keys = testKeys()
const current = openKey(readFileSync(testKeyFile('current'), 'utf8'), fixture.passphrase)
const next = openKey(readFileSync(testKeyFile('next'), 'utf8'), fixture.passphrase)
const stranger = generateKeyPairSync('ed25519').privateKey
const require = createRequire(path.join(here, '../package.json'))
const updaterDir = path.dirname(require.resolve('electron-updater/package.json'))
const fromUpdater = createRequire(path.join(updaterDir, 'package.json'))
const { HttpExecutor, configureRequestOptions, configureRequestUrl } = fromUpdater('builder-util-runtime')
const { AppImageUpdater } = fromUpdater('./out/AppImageUpdater.js')
const source = (file) => readFileSync(path.join(updaterDir, 'out', file), 'utf8')

const scratch = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-provider-'))
after(() => rmSync(scratch, { recursive: true, force: true }))
const DAY = 24 * 60 * 60 * 1000
const iso = (ms) => new Date(ms).toISOString()
const NOW = Date.now()
const BUILT = iso(NOW - 30 * DAY)
const sha512 = (b) => createHash('sha512').update(b).digest('base64')

// An AppImage as electron-builder makes one: the payload, its block map (deflated JSON) and the map's length
function appImage(payload, block = 4096) {
  const sizes = [], checksums = []
  for (let o = 0; o < payload.length; o += block) {
    const b = payload.subarray(o, o + block)
    sizes.push(b.length); checksums.push(createHash('sha256').update(b).digest('base64'))
  }
  const map = deflateRawSync(JSON.stringify({ version: '2', files: [{ name: 'file', offset: 0, checksums, sizes }] }))
  const size = Buffer.alloc(4); size.writeUInt32BE(map.length)
  return { bytes: Buffer.concat([payload, map, size]), blockMapSize: map.length }
}
const oldPayload = randomBytes(256 * 1024)
const oldApp = appImage(oldPayload)
const newPayload = Buffer.concat([oldPayload.subarray(0, 64 * 1024), randomBytes(4096), oldPayload.subarray(68 * 1024), randomBytes(8192)])
const newApp = appImage(newPayload)
const APPIMAGE = path.join(scratch, 'slandr-test-0.9.81-x86_64.AppImage')
writeFileSync(APPIMAGE, oldApp.bytes)
process.env.APPIMAGE = APPIMAGE

const PKG = 'slandr-test-0.9.82-x86_64.AppImage'
const linuxYml = (version = '0.9.82', pkg = newApp, name = PKG) => `version: ${version}\nfiles:\n  - url: ${name}\n    sha512: ${sha512(pkg.bytes)}\n    size: ${pkg.bytes.length}\n    blockMapSize: ${pkg.blockMapSize}\npath: ${name}\nsha512: ${sha512(pkg.bytes)}\nreleaseDate: '2026-11-06T18:00:00.000Z'\n`
const winYml = `version: 0.9.82\nfiles:\n  - url: slandr-test-0.9.82-setup.exe\n    sha512: ${sha512(newApp.bytes)}\n    size: ${newApp.bytes.length}\npath: slandr-test-0.9.82-setup.exe\nsha512: ${sha512(newApp.bytes)}\n`
const signed = (yml, { file = 'latest-linux.yml', key = current, at = iso(NOW - DAY) } = {}) => sign({ file, yml, privateKey: key, signedAt: at })

// The folder: files by name, every request written down (path, Range, Cookie) with the bytes it sent
function folder() {
  const files = new Map()
  const log = []
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname.slice(1))
    const entry = { name, query: new URL(req.url, 'http://x').search, range: req.headers.range ?? null, cookie: req.headers.cookie ?? null, staging: req.headers[STAGING_HEADER] ?? null, sent: 0 }
    log.push(entry)
    const body = files.get(name)
    if (typeof body === 'function') return body(req, res, entry)
    if (body?.status) { res.writeHead(body.status); return res.end() }
    if (body == null) { res.writeHead(404); return res.end('not found') }
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')
    const ranges = entry.range?.match(/^bytes=(.+)$/)?.[1].split(',').map((r) => r.trim().split('-').map(Number))
    if (!ranges) { entry.sent = bytes.length; res.writeHead(200, { 'content-length': bytes.length }); return res.end(bytes) }
    if (ranges.length === 1) {
      const [a, b] = ranges[0]; const part = bytes.subarray(a, b + 1); entry.sent = part.length
      res.writeHead(206, { 'content-range': `bytes ${a}-${b}/${bytes.length}`, 'content-length': part.length }); return res.end(part)
    }
    const boundary = 'slandrtestboundary'
    const parts = ranges.map(([a, b]) => { entry.sent += b + 1 - a; return Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Type: application/octet-stream\r\nContent-Range: bytes ${a}-${b}/${bytes.length}\r\n\r\n`), bytes.subarray(a, b + 1), Buffer.from('\r\n')]) })
    const all = Buffer.concat([...parts, Buffer.from(`--${boundary}--\r\n`)])
    res.writeHead(206, { 'content-type': `multipart/byteranges; boundary=${boundary}`, 'content-length': all.length }); res.end(all)
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}/desktop-feed`,
    files, log,
    set(name, body) { files.set(`desktop-feed/${name}`, body) },
    clear() { files.clear(); log.length = 0 },
    asked: () => log.map((e) => e.name.replace(/^desktop-feed\//, '')),
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r) }),
  })))
}

// Electron's requests (electronHttpExecutor.js), made with Node's: the same download, through the base class's doDownload
class NodeRequests extends HttpExecutor {
  createRequest(options, callback) { return http.request(options, callback) }
  download(url, destination, options) {
    return options.cancellationToken.createPromise((resolve, reject, onCancel) => {
      const requestOptions = { headers: options.headers || undefined, redirect: 'manual' }
      configureRequestUrl(url, requestOptions)
      configureRequestOptions(requestOptions)
      this.doDownload(requestOptions, { destination, options, onCancel, callback: (error) => (error == null ? resolve(destination) : reject(error)), responseHandler: null }, 0)
    })
  }
}

/** electron-updater's AppImage updater set up as updater.js sets it up, for a 0.9.81 app built at BUILT. */
function updater(feed, { version = '0.9.81', trustPath = path.join(scratch, `trust-${randomBytes(4).toString('hex')}.json`), builtAt = BUILT, now = () => NOW, provider = 'custom', deadline, installId = false } = {}) {
  const dir = mkdtempSync(path.join(scratch, 'app-'))
  writeFileSync(path.join(dir, 'app-update.yml'), `provider: generic\nurl: ${feed.url}\nupdaterCacheDirName: slandr-test-updater\n`)
  const app = { version, name: 'slandr-test', isPackaged: true, appUpdateConfigPath: path.join(dir, 'app-update.yml'), userDataPath: dir, baseCachePath: path.join(dir, 'cache'), whenReady: () => Promise.resolve(), relaunch() {}, quit() {}, onQuit() {} }
  const u = new AppImageUpdater(null, app)
  // (as updater.js: no per-install id on the requests, fix round 1, B2; `installId` leaves electron-updater's own)
  if (!installId) withoutInstallId(u)
  u.httpExecutor = new NodeRequests()
  const lines = []
  u.logger = { info: (m) => lines.push(m), warn: (m) => lines.push(m), error: (m) => lines.push(m) }
  u.autoDownload = false
  u.allowDowngrade = false
  u.allowPrerelease = false
  const said = []
  if (provider === 'custom') u.setFeedURL({ provider: 'custom', updateProvider: SignedProvider, url: feed.url, signed: { keys, trustPath, builtAt, now, deadline, log: (m) => said.push(m) } })
  else u.setFeedURL({ provider: 'generic', url: feed.url })
  // No request headers of the app's own (1.0.0: no session goes with the checks, updater.js)
  const events = []
  for (const e of ['update-available', 'update-not-available', 'update-downloaded', 'error']) u.on(e, (info) => events.push([e, info]))
  return { u, dir, trustPath, lines, said, events, cache: () => { const p = path.join(dir, 'cache', 'slandr-test-updater', 'pending'); return existsSync(p) ? readdirSync(p) : [] } }
}

const refusal = async (t, reason) => {
  const err = await t.u.checkForUpdates().then(() => null, (e) => e)
  assert.ok(err, 'the check must fail')
  assert.equal(err.code, ERROR_CODE, err.message)
  assert.equal(err.unverified, reason, err.detail)
  assert.ok(!t.events.some(([e]) => e === 'update-available'), 'no update offered')
  return err
}
const onlyUpdateFiles = (feed, file = 'latest-linux.yml') => assert.deepEqual([...new Set(feed.asked())].sort(), [file, `${file}.sig`].sort())

test('before K10: electron-updater\'s own provider takes a file nobody signed and downloads the package it names', async () => {
  const feed = await folder()
  try {
    const evil = appImage(randomBytes(64 * 1024))
    feed.set('latest-linux.yml', linuxYml('0.9.99', evil, 'evil.AppImage')); feed.set('evil.AppImage', evil.bytes)
    const t = updater(feed, { provider: 'generic' })
    t.u.disableDifferentialDownload = true
    assert.equal((await t.u.checkForUpdates()).isUpdateAvailable, true)
    await t.u.downloadUpdate()
    assert.ok(feed.asked().includes('evil.AppImage'))
    assert.ok(t.events.some(([e]) => e === 'update-downloaded'))
  } finally { await feed.close() }
})

test('no request carries a per-install id (fix round 1, B2): the .yml, its .sig and the package go with the session alone', async () => {
  const feed = await folder()
  try {
    const yml = linuxYml()
    feed.set('latest-linux.yml', yml); feed.set('latest-linux.yml.sig', signed(yml)); feed.set(PKG, newApp.bytes)
    // electron-updater left as it is sends its id on the update file and its signature (what updater.js now takes out)
    const own = updater(feed, { installId: true })
    await own.u.checkForUpdates()
    const id = readFileSync(path.join(own.dir, '.updaterId'), 'utf8')
    assert.deepEqual(feed.log.map((e) => [e.name.replace(/^desktop-feed\//, ''), e.staging]), [['latest-linux.yml', id], ['latest-linux.yml.sig', id]])
    feed.log.length = 0
    // as the app sets it up: a check, a second check and the download, none with it
    const t = updater(feed)
    await t.u.checkForUpdates()
    await t.u.checkForUpdates()
    await t.u.downloadUpdate()
    assert.ok(t.events.some(([e]) => e === 'update-downloaded'), t.lines.join('\n'))
    assert.deepEqual([...new Set(feed.log.map((e) => e.name.replace(/^desktop-feed\//, '')))], ['latest-linux.yml', 'latest-linux.yml.sig', PKG])
    assert.deepEqual(feed.log.filter((e) => e.staging !== null), [], 'no request carries x-user-staging-id')
    assert.ok(feed.log.every((e) => e.cookie === null), 'no Cookie on any')
  } finally { await feed.close() }
})

test('a signed file is taken: parsed, with its signature on the info, no Cookie on either request, then the package', async () => {
  const feed = await folder()
  try {
    const yml = linuxYml()
    feed.set('latest-linux.yml', yml); feed.set('latest-linux.yml.sig', signed(yml)); feed.set(PKG, newApp.bytes)
    const t = updater(feed)
    const found = await t.u.checkForUpdates()
    assert.equal(found.isUpdateAvailable, true)
    assert.equal(found.updateInfo.version, '0.9.82')
    assert.deepEqual(found.updateInfo[SIGNED], { file: 'latest-linux.yml', signedAt: iso(NOW - DAY), key: keys[0].id, role: 'current', days: 1, stale: null })
    onlyUpdateFiles(feed)
    assert.ok(feed.log.every((e) => e.cookie === null), 'no Cookie on the .yml or the .sig')
    // with no request headers, electron-updater asks for both with ?noCache= (slandr.dev must serve them with a query)
    assert.ok(feed.log.every((e) => /^\?noCache=\w+$/.test(e.query)), feed.log.map((e) => e.name + e.query).join(', '))
    feed.log.length = 0
    await t.u.downloadUpdate()
    const done = t.events.find(([e]) => e === 'update-downloaded')
    assert.ok(done, t.lines.join('\n'))
    assert.deepEqual(done[1][SIGNED].signedAt, iso(NOW - DAY), 'the signature rides through to update-downloaded')
    assert.ok(feed.log.every((e) => e.cookie === null), 'no Cookie on the package')
    assert.deepEqual(readFileSync(path.join(t.dir, 'cache/slandr-test-updater/pending', PKG)), newApp.bytes)
  } finally { await feed.close() }
})

test('the differential download still saves the bytes, and checks the file it builds', async (tc) => {
  const feed = await folder()
  try {
    const yml = linuxYml()
    feed.set('latest-linux.yml', yml); feed.set('latest-linux.yml.sig', signed(yml)); feed.set(PKG, newApp.bytes)
    const t = updater(feed)
    await t.u.checkForUpdates(); await t.u.downloadUpdate()
    const sent = feed.log.filter((e) => e.name.endsWith(PKG)).reduce((n, e) => n + e.sent, 0)
    assert.ok(feed.log.some((e) => e.name.endsWith(PKG) && e.range), 'ranges were asked for')
    assert.ok(sent < newApp.bytes.length / 4, `differential: ${sent} of ${newApp.bytes.length} bytes`)
    tc.diagnostic(`differential: ${sent} of ${newApp.bytes.length} bytes fetched`)
    assert.deepEqual(readFileSync(path.join(t.dir, 'cache/slandr-test-updater/pending', PKG)), newApp.bytes)
    // The folder swaps the changed blocks: the built file doesn't match the signed sha512, the full download doesn't
    // either, and nothing is kept
    const swapped = Buffer.from(newApp.bytes); swapped.fill(0x41, 64 * 1024, 68 * 1024)
    feed.set(PKG, swapped)
    const t2 = updater(feed)
    await t2.u.checkForUpdates()
    const err = await t2.u.downloadUpdate().then(() => null, (e) => e)
    assert.equal(err?.code, 'ERR_CHECKSUM_MISMATCH')
    assert.ok(t2.lines.some((l) => /sha512 checksum mismatch|Cannot download differentially/.test(l)), 'the differential try failed on the hash')
    assert.ok(!t2.events.some(([e]) => e === 'update-downloaded'))
    assert.deepEqual(t2.cache().filter((f) => f.endsWith('.AppImage')), [])
  } finally { await feed.close() }
})

test('each attack on the folder is refused with its reason, and no package is asked for', async () => {
  const feed = await folder()
  try {
    const yml = linuxYml()
    const cases = [
      ['no .sig (404)', 'unsigned', () => {}],
      ['an empty .sig', 'unsigned', () => feed.set('latest-linux.yml.sig', '')],
      ['whitespace for a .sig', 'unsigned', () => feed.set('latest-linux.yml.sig', ' \n')],
      ['the sha512 changed after signing', 'bad-signature', () => { feed.set('latest-linux.yml', yml.replaceAll(sha512(newApp.bytes), sha512(Buffer.from('evil')))); feed.set('latest-linux.yml.sig', signed(yml)) }],
      ['the version changed after signing', 'bad-signature', () => { feed.set('latest-linux.yml', yml.replace('0.9.82', '0.9.99')); feed.set('latest-linux.yml.sig', signed(yml)) }],
      ['the Windows file and its good signature served as the Linux one', 'wrong-file', () => { feed.set('latest-linux.yml', winYml); feed.set('latest-linux.yml.sig', signed(winYml, { file: 'latest.yml' })) }],
      ['a key the app doesn\'t trust', 'unknown-key', () => feed.set('latest-linux.yml.sig', signed(yml, { key: stranger }))],
      ['a .sig that isn\'t an envelope', 'malformed', () => feed.set('latest-linux.yml.sig', '{"format":"slandr-update-signature/1"}')],
      ['signed before this app was built (a fresh install)', 'older-than-app', () => feed.set('latest-linux.yml.sig', signed(yml, { at: iso(Date.parse(BUILT) - 1000) }))],
      [`signed ${SIGNATURE_AGE.limitDays + 1} days ago`, 'expired', () => feed.set('latest-linux.yml.sig', signed(yml, { at: iso(NOW - (SIGNATURE_AGE.limitDays + 1) * DAY) }))],
    ]
    for (const [what, reason, arrange] of cases) {
      feed.clear(); feed.set('latest-linux.yml', yml); feed.set(PKG, newApp.bytes)
      arrange()
      const t = updater(feed, { builtAt: reason === 'expired' ? null : BUILT })
      const err = await refusal(t, reason)
      onlyUpdateFiles(feed)
      assert.ok(t.said.some((l) => l.startsWith(`refused latest-linux.yml (${reason})`)), what)
      assert.match(err.message, /nothing was downloaded/)
      assert.deepEqual(t.cache(), [], what)
    }
  } finally { await feed.close() }
})

test('the floor: an older file again is refused; the same one again and one from the future are taken', async () => {
  const feed = await folder()
  try {
    const yml = linuxYml()
    const trustPath = path.join(scratch, 'trust-floor.json')
    raiseFloor(trustPath, { file: 'latest-linux.yml', signedAt: iso(NOW - 2 * DAY), key: keys[0].id, version: '0.9.82' })
    const at = (when, key = current) => { feed.clear(); feed.set('latest-linux.yml', yml); feed.set('latest-linux.yml.sig', signed(yml, { at: when, key })); return updater(feed, { trustPath }) }
    await refusal(at(iso(NOW - 3 * DAY)), 'replayed')
    onlyUpdateFiles(feed)
    // a replay signed with `next` is no different
    await refusal(at(iso(NOW - 3 * DAY), next), 'replayed')
    assert.equal((await at(iso(NOW - 2 * DAY)).u.checkForUpdates()).isUpdateAvailable, true, 'the same time again')
    assert.equal((await at(iso(NOW + 400 * DAY)).u.checkForUpdates()).isUpdateAvailable, true, 'a signer\'s clock ahead')
    // The floor is the other file's own: Windows' newest doesn't move Linux's
    raiseFloor(trustPath, { file: 'latest.yml', signedAt: iso(NOW + 10 * DAY) })
    assert.equal((await at(iso(NOW - DAY)).u.checkForUpdates()).isUpdateAvailable, true)
    // A signed file naming an older version than the app is no update (no downgrades)
    const older = linuxYml('0.9.80')
    feed.clear(); feed.set('latest-linux.yml', older); feed.set('latest-linux.yml.sig', signed(older))
    const t = updater(feed, { trustPath })
    assert.equal((await t.u.checkForUpdates()).isUpdateAvailable, false)
    assert.ok(!feed.asked().some((n) => n.endsWith('.AppImage')))
  } finally { await feed.close() }
})

test('a frozen feed answering every check for a day with a fresh bad file never starts a download', async () => {
  const feed = await folder()
  try {
    const yml = linuxYml()
    feed.set(PKG, newApp.bytes)
    const trustPath = path.join(scratch, 'trust-day.json')
    raiseFloor(trustPath, { file: 'latest-linux.yml', signedAt: iso(NOW - 2 * DAY) })
    const t = updater(feed, { trustPath })
    const rounds = [
      () => feed.set('latest-linux.yml.sig', signed(yml, { key: stranger, at: iso(NOW) })),
      () => feed.set('latest-linux.yml.sig', signed(yml, { at: iso(NOW - 3 * DAY) })),
      () => { feed.set('latest-linux.yml', `${yml}# ${randomBytes(8).toString('hex')}\n`); feed.set('latest-linux.yml.sig', signed(yml)) },
      () => feed.files.delete('desktop-feed/latest-linux.yml.sig'),
    ]
    const reasons = []
    for (const round of rounds) {
      feed.set('latest-linux.yml', yml); round()
      reasons.push((await t.u.checkForUpdates().catch((e) => e)).unverified)
    }
    assert.deepEqual(reasons, ['unknown-key', 'replayed', 'bad-signature', 'unsigned'])
    assert.ok(!feed.asked().some((n) => n.endsWith('.AppImage')), feed.asked().join(', '))
    assert.ok(!t.events.some(([e]) => e === 'update-available' || e === 'update-downloaded'))
    assert.deepEqual(t.cache(), [])
    assert.equal(floorFor(readTrust(trustPath), 'latest-linux.yml'), iso(NOW - 2 * DAY), 'the floor didn\'t move')
  } finally { await feed.close() }
})

test('a 401 on the .sig, as on the .yml, is an ordinary error (no sign-in since 1.0.0), and nothing more is asked', async () => {
  const feed = await folder()
  try {
    const yml = linuxYml()
    feed.set('latest-linux.yml', yml); feed.set('latest-linux.yml.sig', { status: 401 }); feed.set(PKG, newApp.bytes)
    const err = await updater(feed).u.checkForUpdates().then(() => null, (e) => e)
    assert.equal(err?.statusCode, 401)
    assert.equal(err?.unverified, undefined)
    onlyUpdateFiles(feed)
    feed.clear(); feed.set('latest-linux.yml', { status: 401 })
    const first = await updater(feed).u.checkForUpdates().then(() => null, (e) => e)
    assert.equal(first?.statusCode, 401)
    assert.deepEqual(feed.asked(), ['latest-linux.yml'])
  } finally { await feed.close() }
})

test('the age: a warning past 90 days, refused past 120, by this computer\'s clock; a clock behind still updates', async () => {
  const yml = linuxYml()
  const base = { file: 'latest-linux.yml', yml, keys, builtAt: null }
  const aged = (days, now = NOW) => checkManifest({ ...base, sig: signed(yml, { at: iso(NOW - days * DAY) }), now })
  assert.deepEqual([aged(1).ok, aged(1).stale], [true, null])
  assert.deepEqual([aged(91).ok, aged(91).stale], [true, 91])
  assert.deepEqual([aged(120).ok, aged(120).stale], [true, 120])
  assert.deepEqual([aged(121).ok, aged(121).reason, aged(121).days], [false, 'expired', 121])
  // A computer whose clock is a year behind sees the file as signed in the future: taken
  assert.equal(aged(1, NOW - 365 * DAY).ok, true)
  // The floor is checked before the age: an old replay says replayed, not expired
  assert.equal(checkManifest({ ...base, sig: signed(yml, { at: iso(NOW - 200 * DAY) }), floor: iso(NOW - DAY) }).reason, 'replayed')
  assert.deepEqual(UNVERIFIED, [...REASONS, 'replayed', 'older-than-app', 'expired'])
})

test('a signed file that isn\'t an update file (no sha512 for a package) is refused before a download', async () => {
  const feed = await folder()
  try {
    const bare = `version: 0.9.82\nfiles:\n  - url: ${PKG}\n    size: ${newApp.bytes.length}\npath: ${PKG}\n`
    feed.set('latest-linux.yml', bare); feed.set('latest-linux.yml.sig', signed(bare)); feed.set(PKG, newApp.bytes)
    await refusal(updater(feed), 'malformed')
    onlyUpdateFiles(feed)
  } finally { await feed.close() }
})

test('on Windows the file is latest.yml and its signature latest.yml.sig, through the provider\'s own request', async () => {
  const feed = await folder()
  try {
    feed.set('latest.yml', winYml); feed.set('latest.yml.sig', signed(winYml, { file: 'latest.yml' }))
    const fakeUpdater = { channel: null, isAddNoCacheQuery: true }
    const executor = new NodeRequests()
    const p = new SignedProvider({ provider: 'custom', url: feed.url, signed: { keys, builtAt: BUILT, now: () => NOW } }, fakeUpdater, { platform: 'win32', executor })
    p.setRequestHeaders({ Cookie: 'a=b' })
    const info = await p.getLatestVersion()
    assert.equal(info.version, '0.9.82')
    assert.deepEqual(feed.asked(), ['latest.yml', 'latest.yml.sig'])
    assert.ok(feed.log.every((e) => e.cookie === 'a=b'))
    const linux = new SignedProvider({ provider: 'custom', url: feed.url, signed: { keys } }, fakeUpdater, { platform: 'linux', executor })
    assert.equal(linux.channel, process.arch === 'x64' ? 'latest-linux' : `latest-linux-${process.arch}`)
  } finally { await feed.close() }
})

// Fix round 1 (R-SHOULD 2, C-SHOULD 3): a signature dated after this computer's clock
test('a release signed on a clock a year ahead raises the floor only to now: the next honest release is taken', async () => {
  const feed = await folder()
  try {
    const trustPath = path.join(scratch, 'trust-ahead.json')
    const ahead = iso(NOW + 365 * DAY)
    const yml = linuxYml()
    feed.set('latest-linux.yml', yml); feed.set('latest-linux.yml.sig', signed(yml, { at: ahead })); feed.set(PKG, newApp.bytes)
    const first = updater(feed, { trustPath })
    const found = await first.u.checkForUpdates()
    assert.equal(found.isUpdateAvailable, true, 'a signature dated ahead is taken (a computer whose clock is behind sees every one so)')
    assert.equal(found.updateInfo[SIGNED].days, 0, 'aged from now')
    assert.match(first.said.join('\n'), /latest-linux\.yml is signed at .*, after this computer's time .*: its age counts from now/)
    // updater.js on update-downloaded: the floor, never past this computer's time
    assert.equal(raiseFloor(trustPath, { file: 'latest-linux.yml', signedAt: ahead, key: keys[0].id, version: '0.9.82', now: NOW }), true)
    const kept = readTrust(trustPath).files['latest-linux.yml']
    assert.deepEqual([kept.signedAt, kept.signed], [iso(NOW), ahead])
    // 0.10.2 a week later, signed on a right clock: taken (it was refused as replayed for a year before the fix)
    const honest = linuxYml('0.9.83')
    feed.clear(); feed.set('latest-linux.yml', honest); feed.set('latest-linux.yml.sig', signed(honest, { at: iso(NOW + 7 * DAY) }))
    const second = await updater(feed, { trustPath, now: () => NOW + 7 * DAY }).u.checkForUpdates()
    assert.equal(second.isUpdateAvailable, true)
    assert.equal(second.updateInfo.version, '0.9.83')
    // and a replay of something older than the floor is still refused
    const replay = linuxYml('0.9.83')
    feed.clear(); feed.set('latest-linux.yml', replay); feed.set('latest-linux.yml.sig', signed(replay, { at: iso(NOW - DAY) }))
    await refusal(updater(feed, { trustPath, now: () => NOW + 7 * DAY }), 'replayed')
  } finally { await feed.close() }
})

test('a feed frozen on a signature dated a year ahead still expires, 120 days after this install first saw it', async () => {
  const feed = await folder()
  try {
    const trustPath = path.join(scratch, 'trust-frozen-ahead.json')
    const yml = linuxYml()
    feed.set('latest-linux.yml', yml); feed.set('latest-linux.yml.sig', signed(yml, { at: iso(NOW + 365 * DAY) })); feed.set(PKG, newApp.bytes)
    const at = (days) => updater(feed, { trustPath, now: () => NOW + days * DAY }).u.checkForUpdates()
    assert.equal((await at(0)).isUpdateAvailable, true)
    assert.equal(firstSeen(readTrust(trustPath), 'latest-linux.yml', iso(NOW + 365 * DAY)), iso(NOW), 'first seen now')
    const later = await at(100)
    assert.deepEqual([later.isUpdateAvailable, later.updateInfo[SIGNED].days, later.updateInfo[SIGNED].stale], [true, 100, 100], 'aged from first seen, with the warning')
    assert.equal(firstSeen(readTrust(trustPath), 'latest-linux.yml', iso(NOW + 365 * DAY)), iso(NOW), 'not moved by a later sighting')
    const t = updater(feed, { trustPath, now: () => NOW + 300 * DAY })
    const err = await refusal(t, 'expired')
    assert.equal(err.days, 300)
    // the same with checkManifest alone, given the install's record (the reader's A2)
    const record = (signedAt) => firstSeen(readTrust(trustPath), 'latest-linux.yml', signedAt)
    assert.equal(checkManifest({ file: 'latest-linux.yml', yml, sig: signed(yml, { at: iso(NOW + 365 * DAY) }), keys, now: NOW + 300 * DAY, seenAt: record }).ok, false)
    assert.equal(checkManifest({ file: 'latest-linux.yml', yml, sig: signed(yml, { at: iso(NOW + 365 * DAY) }), keys, now: NOW + 119 * DAY, seenAt: record }).ok, true)
  } finally { await feed.close() }
})

test('a computer 200 days behind takes an honest release, and once its clock is set right the same file is still taken (the reader\'s C1)', async () => {
  const feed = await folder()
  try {
    const trustPath = path.join(scratch, 'trust-clock-behind.json')
    const yml = linuxYml()
    feed.set('latest-linux.yml', yml); feed.set('latest-linux.yml.sig', signed(yml, { at: iso(NOW) })); feed.set(PKG, newApp.bytes)
    const at = (days) => updater(feed, { trustPath, now: () => NOW + days * DAY }).u.checkForUpdates()
    assert.equal((await at(-200)).isUpdateAvailable, true, 'dated ahead of a clock 200 days behind: taken')
    assert.equal(firstSeen(readTrust(trustPath), 'latest-linux.yml', iso(NOW)), iso(NOW - 200 * DAY), 'noted as seen 200 days before it was signed')
    assert.equal(raiseFloor(trustPath, { file: 'latest-linux.yml', signedAt: iso(NOW), version: '0.9.82', now: NOW - 200 * DAY }), true)
    // the clock set right: one day old, not 201 (before fix round 2: refused as expired, 201 days)
    const fixed = await at(1)
    assert.deepEqual([fixed.isUpdateAvailable, fixed.updateInfo[SIGNED].days, fixed.updateInfo[SIGNED].stale], [true, 1, null])
    // and from the time signed onwards, as for any file: refused 121 days after it was signed, not after it was seen
    assert.equal((await at(119)).isUpdateAvailable, true)
    const err = await refusal(updater(feed, { trustPath, now: () => NOW + 121 * DAY }), 'expired')
    assert.equal(err.days, 121)
  } finally { await feed.close() }
})

test('the trust file\'s sightings: kept per file and signature, at most eight, and harmless when damaged', () => {
  const trustPath = path.join(scratch, 'trust-sightings.json')
  assert.equal(noteAhead(trustPath, { file: 'latest.yml', signedAt: iso(NOW + DAY), now: NOW }), true)
  assert.equal(noteAhead(trustPath, { file: 'latest.yml', signedAt: iso(NOW + DAY), now: NOW + 5 * DAY }), false, 'kept from the first time')
  assert.equal(firstSeen(readTrust(trustPath), 'latest.yml', iso(NOW + DAY)), iso(NOW))
  assert.equal(firstSeen(readTrust(trustPath), 'latest-linux.yml', iso(NOW + DAY)), null)
  for (let i = 2; i < 12; i++) noteAhead(trustPath, { file: 'latest.yml', signedAt: iso(NOW + i * DAY), now: NOW + i })
  assert.equal(readTrust(trustPath).ahead['latest.yml'].length, 8)
  // the floor survives a sighting, and a sighting a floor
  raiseFloor(trustPath, { file: 'latest.yml', signedAt: iso(NOW - DAY), now: NOW })
  noteAhead(trustPath, { file: 'latest-linux.yml', signedAt: iso(NOW + DAY), now: NOW })
  assert.equal(floorFor(readTrust(trustPath), 'latest.yml'), iso(NOW - DAY))
  assert.equal(readTrust(trustPath).ahead['latest.yml'].length, 8)
  writeFileSync(trustPath, JSON.stringify({ files: {}, ahead: { 'latest.yml': [{ signedAt: 3, seenAt: 'x' }, null], constructor: 1 } }))
  assert.equal(firstSeen(readTrust(trustPath), 'latest.yml', 3), null)
  assert.equal(firstSeen(readTrust(trustPath), 'constructor', iso(NOW)), null)
  writeFileSync(trustPath, JSON.stringify({ files: {}, ahead: [] }))
  assert.deepEqual(readTrust(trustPath), { files: {}, ahead: {} })
})

// Fix round 1 (R-SHOULD 3): the update file and its signature are read with a cap, as bytes
const flood = (mb, { length = false } = {}) => {
  const sent = { bytes: 0 }
  const chunk = Buffer.alloc(1 << 20, 0x41)
  const handler = (req, res) => {
    res.writeHead(200, length ? { 'content-length': mb * chunk.length } : {})
    let n = 0
    const more = () => { while (n < mb) { n++; sent.bytes += chunk.length; if (!res.write(chunk)) return void res.once('drain', more) } res.end() }
    res.on('close', () => { n = mb })
    more()
  }
  return { handler, sent }
}

test('a .sig of 600 MB, or one that says so: refused at 1 KiB as malformed, memory flat, nothing downloaded, the next check runs', async () => {
  const feed = await folder()
  try {
    const yml = linuxYml()
    for (const [label, mb, length] of [['streamed', 600, false], ['declared', 600, true]]) {
      const big = flood(mb, { length })
      feed.clear(); feed.set('latest-linux.yml', yml); feed.set('latest-linux.yml.sig', big.handler); feed.set(PKG, newApp.bytes)
      const t = updater(feed)
      global.gc?.()
      const rss = process.memoryUsage().rss
      let peak = rss
      const watch = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss) }, 5)
      const err = await refusal(t, 'malformed')
      clearInterval(watch)
      assert.match(err.detail, length ? /latest-linux\.yml\.sig is 629145600 bytes, over 1024/ : /latest-linux\.yml\.sig is over 1024 bytes/, label)
      assert.ok(peak - rss < 64 * 1024 * 1024, `${label}: memory grew ${Math.round((peak - rss) / 1048576)} MB`)
      assert.ok(big.sent.bytes < 64 * 1024 * 1024, `${label}: ${Math.round(big.sent.bytes / 1048576)} MB sent before the request stopped`)
      onlyUpdateFiles(feed)
      assert.match(t.said.join('\n'), /refused latest-linux\.yml \(malformed\): latest-linux\.yml\.sig is .*1024.*; nothing downloaded/)
      // the same updater checks again, and a good folder is taken
      feed.set('latest-linux.yml.sig', signed(yml))
      assert.equal((await t.u.checkForUpdates()).isUpdateAvailable, true, `${label}: the next check runs`)
    }
  } finally { await feed.close() }
})

test('an update file over 64 KiB, an error page of 600 MB, a file that never ends: each settles, none held whole', async () => {
  const feed = await folder()
  try {
    const yml = linuxYml()
    // 64 KiB of YAML comment after a good file: refused before the .sig is asked for
    feed.set('latest-linux.yml', `${yml}#${'x'.repeat(MAX_YML_BYTES)}\n`); feed.set('latest-linux.yml.sig', signed(yml))
    const err = await refusal(updater(feed), 'malformed')
    assert.match(err.detail, new RegExp(`latest-linux\\.yml is \\d+ bytes, over ${MAX_YML_BYTES}`), 'the folder says its length: refused before reading')
    assert.deepEqual(feed.asked(), ['latest-linux.yml'])
    // a 401 with a huge body is still a 401, read only so far
    const page = flood(600)
    feed.clear(); feed.set('latest-linux.yml', (req, res) => { res.writeHead(401); page.handler({}, { ...res, writeHead() {}, write: (c) => res.write(c), end: () => res.end(), once: (e, f) => res.once(e, f), on: (e, f) => res.on(e, f) }) })
    const denied = await updater(feed).u.checkForUpdates().then(() => null, (e) => e)
    assert.equal(denied?.statusCode, 401)
    assert.ok(page.sent.bytes < 64 * 1024 * 1024, `${Math.round(page.sent.bytes / 1048576)} MB of the error page sent`)
    // a server that sends a byte now and then and never finishes: past the deadline, refused; the next check runs
    feed.clear(); feed.set('latest-linux.yml', yml)
    let drip = null
    feed.set('latest-linux.yml.sig', (req, res) => { res.writeHead(200); drip = setInterval(() => res.write('{'), 50); res.on('close', () => clearInterval(drip)) })
    const t = updater(feed, { deadline: 600 })
    const started = Date.now()
    const slow = await refusal(t, 'malformed')
    clearInterval(drip)
    assert.match(slow.detail, /latest-linux\.yml\.sig took longer than 1 s to arrive/)
    assert.ok(Date.now() - started < 5000)
    feed.set('latest-linux.yml.sig', signed(yml)); feed.set(PKG, newApp.bytes)
    assert.equal((await t.u.checkForUpdates()).isUpdateAvailable, true)
    assert.equal(MAX_SIG_BYTES, 1024)
  } finally { await feed.close() }
})

test('the trust file: raised only upward, written whole, read safely, and not a preference', () => {
  const trustPath = path.join(scratch, 'nested', 'deeper', TRUST_FILE)
  assert.equal(raiseFloor(trustPath, { file: 'latest.yml', signedAt: '2026-11-01T00:00:00.000Z', key: 'k', version: '0.10.0' }), true)
  assert.equal(raiseFloor(trustPath, { file: 'latest.yml', signedAt: '2026-10-01T00:00:00.000Z' }), false, 'never lowered')
  assert.equal(raiseFloor(trustPath, { file: 'latest.yml', signedAt: '2026-11-01T00:00:00.000Z' }), false, 'the same time')
  assert.equal(raiseFloor(trustPath, { file: 'latest.yml', signedAt: 'yesterday' }), false)
  assert.equal(floorFor(readTrust(trustPath), 'latest.yml'), '2026-11-01T00:00:00.000Z')
  assert.equal(floorFor(readTrust(trustPath), 'latest-linux.yml'), null)
  assert.deepEqual(readdirSync(path.dirname(trustPath)), [TRUST_FILE], 'no temporary file left')
  writeFileSync(trustPath, '{not json')
  assert.deepEqual(readTrust(trustPath), { files: {}, ahead: {} })
  writeFileSync(trustPath, JSON.stringify({ files: { 'latest.yml': { signedAt: 12 } } }))
  assert.equal(floorFor(readTrust(trustPath), 'latest.yml'), null)
  assert.equal(floorFor(readTrust(trustPath), 'constructor'), null)
  // Pages reach preferences.json through prefs:set (bridge.js); nothing there names the trust file
  assert.notEqual(TRUST_FILE, 'preferences.json')
  const prefs = readFileSync(path.join(here, '../src/prefs.js'), 'utf8')
  assert.match(prefs, /'preferences\.json'/)
  for (const file of readdirSync(path.join(here, '../src')).filter((f) => /\.(c?js)$/.test(f) && f !== 'updateProvider.js' && f !== 'updater.js')) {
    assert.doesNotMatch(readFileSync(path.join(here, '../src', file), 'utf8'), /update-trust|TRUST_FILE|raiseFloor/, file)
  }
})

test('updater.js: every feed through the signed provider, no downgrades, no channel, the floor raised on download', () => {
  const s = readFileSync(path.join(here, '../src/updater.js'), 'utf8')
  assert.match(s, /setFeedURL\(\{ provider: 'custom', updateProvider: SignedProvider, url: feedUrl\(\), signed: \{ keys: UPDATE_KEYS,/)
  assert.equal((s.match(/setFeedURL\(/g) ?? []).length, 1, 'one feed, the signed one')
  assert.match(s, /u\.allowDowngrade = false/)
  assert.match(s, /u\.allowPrerelease = false/)
  // Setting a channel turns downgrades back on (AppUpdater's channel setter)
  assert.doesNotMatch(s, /\.channel\s*=/)
  assert.doesNotMatch(s, /disableDifferentialDownload/)
  assert.match(s, /u\.on\('update-downloaded', \(info\) => \{[\s\S]*?raiseFloor\(trustPath/)
  assert.match(s, /autoUpdater = u\n {2}return u/, 'kept only once set up')
})

// What electron-updater 6.8.12's sources say, as installed (package.mjs packs exactly this version)
test('electron-updater: setFeedURL with provider custom builds updateProvider with (options, updater, runtimeOptions)', () => {
  assert.equal(JSON.parse(readFileSync(path.join(updaterDir, 'package.json'), 'utf8')).version, JSON.parse(readFileSync(path.join(here, '../package.json'), 'utf8')).dependencies['electron-updater'])
  assert.match(source('providerFactory.js'), /case "custom": \{\s*const options = data;\s*const constructor = options\.updateProvider;[\s\S]*?return new constructor\(options, updater, runtimeOptions\);/)
  assert.match(source('AppUpdater.js'), /setFeedURL\(options\) \{[\s\S]*?provider = \(0, providerFactory_1\.createClient\)\(options, this, runtimeOptions\);\s*\}\s*this\.clientPromise = Promise\.resolve\(provider\);/)
})

test('electron-updater: GenericProvider isn\'t in the main entry, and its getLatestVersion is what reads the update file', () => {
  assert.doesNotMatch(source('main.js'), /GenericProvider/)
  const generic = source('providers/GenericProvider.js')
  assert.match(generic, /async getLatestVersion\(\) \{\s*const channelFile = \(0, util_1\.getChannelFilename\)\(this\.channel\);[\s\S]*?parseUpdateInfo\)\(await this\.httpRequest\(channelUrl\)/)
  // The updaters ask the provider for the update info only through getLatestVersion, at the check
  for (const file of ['AppUpdater.js', 'BaseUpdater.js', 'AppImageUpdater.js', 'NsisUpdater.js', 'DebUpdater.js', 'LinuxUpdater.js']) {
    const s = source(file)
    assert.doesNotMatch(s, /getChannelFilename|parseUpdateInfo/, file)
    assert.equal((s.match(/getLatestVersion\(/g) ?? []).length, file === 'AppUpdater.js' ? 1 : 0, file)
  }
  assert.match(source('AppUpdater.js'), /async getUpdateInfoAndProvider\(\) \{[\s\S]*?info: await client\.getLatestVersion\(\),/)
})

test('electron-updater: downloadUpdate uses what the last check found, and fetches no update file again', () => {
  const s = source('AppUpdater.js')
  const download = s.slice(s.indexOf('    downloadUpdate(cancellationToken'), s.indexOf('    dispatchError(e)'))
  assert.match(download, /const updateInfoAndProvider = this\.updateInfoAndProvider;/)
  assert.doesNotMatch(download, /getLatestVersion|getUpdateInfoAndProvider|httpRequest/)
  assert.match(s, /this\.updateInfoAndProvider = result;\s*this\.onUpdateAvailable\(updateInfo\);/)
  // A refused check throws before that line, so the last verified info stays the only one a download can use
  assert.match(s, /async doCheckForUpdates\(\) \{\s*this\.emit\("checking-for-update"\);\s*const result = await this\.getUpdateInfoAndProvider\(\);/)
})

test('electron-updater: the full and the differential download both check the finished file\'s sha512', () => {
  const app = source('AppUpdater.js')
  assert.match(app, /const downloadOptions = \{\s*headers: taskOptions\.downloadUpdateOptions\.requestHeaders,\s*cancellationToken: taskOptions\.downloadUpdateOptions\.cancellationToken,\s*sha2: fileInfo\.info\.sha2,\s*sha512: fileInfo\.info\.sha512,/)
  const runtime = readFileSync(path.join(path.dirname(fromUpdater.resolve('builder-util-runtime/package.json')), 'out/httpExecutor.js'), 'utf8')
  assert.match(runtime, /const sha512 = options\.options\.sha512;\s*if \(sha512 != null\) \{\s*streams\.push\(new DigestTransform\(sha512/)
  assert.match(runtime, /if \(this\._actual !== this\.expected\) \{\s*throw \(0, error_1\.newError\)\(`\$\{this\.algorithm\} checksum mismatch/)
  const diff = source('differentialDownloader/DifferentialDownloader.js')
  assert.match(diff, /const digestTransform = new builder_util_runtime_1\.DigestTransform\(this\.blockAwareFileInfo\.sha512\);/)
  assert.match(diff, /fileOut\.close\(\(\) => \{[\s\S]*?digestTransform\.validate\(\);/)
  // Built from the verified info: the AppImage's embedded block map, the NSIS installer's .blockmap
  assert.match(source('AppImageUpdater.js'), /new FileWithEmbeddedBlockMapDifferentialDownloader_1\.FileWithEmbeddedBlockMapDifferentialDownloader\(fileInfo\.info, this\.httpExecutor, downloadOptions\)\.download\(\)/)
  assert.match(app, /new GenericDifferentialDownloader_1\.GenericDifferentialDownloader\(fileInfo\.info, this\.httpExecutor, downloadOptions\)\.download\(oldBlockMapData, newBlockMapData\)/)
  assert.match(source('NsisUpdater.js'), /differentialDownloadInstaller\(fileInfo, downloadUpdateOptions, destinationFile, provider, builder_util_runtime_1\.CURRENT_APP_INSTALLER_FILE_NAME\)\)\) \{\s*await this\.httpExecutor\.download\(fileInfo\.url, destinationFile, downloadOptions\);/)
  // The file is renamed into place only after the task, hashes and all, finished
  assert.match(app, /await taskOptions\.task\(tempUpdateFile, downloadOptions, packageFile, removeFileIfAny\);\s*await \(0, builder_util_runtime_1\.retry\)\(\(\) => \(0, fs_extra_1\.rename\)\(tempUpdateFile, updateFile\)/)
})

test('electron-updater: a package kept from before is used only when its sha512 is the verified one', () => {
  const s = source('DownloadedUpdateHelper.js')
  assert.match(s, /if \(isEqual\(this\.versionInfo, updateInfo\) && isEqual\(this\.fileInfo\.info, fileInfo\.info\) && \(await \(0, fs_extra_1\.pathExists\)\(updateFile\)\)\)/)
  assert.match(s, /if \(fileInfo\.info\.sha512 !== cachedInfo\.sha512\) \{/)
  assert.match(s, /const sha512 = await hashFile\(updateFile\);\s*if \(fileInfo\.info\.sha512 !== sha512\) \{/)
})

test('electron-updater: no downgrade unless asked, and a channel would ask', () => {
  const s = source('AppUpdater.js')
  assert.match(s, /return this\.allowDowngrade && isLatestVersionOlder;/)
  assert.match(s, /set channel\(value\) \{[\s\S]*?this\._channel = value;\s*this\.allowDowngrade = true;/)
})
