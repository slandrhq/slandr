// The hand check of signed updates (0.10.0 K10; the moved feed, 1.0.0): test builds' update feeds, set up one step at a
// time. Test builds and the test keys in test/fixtures/ only: it signs with nothing else and serves nothing but test
// builds' files. Four local servers, as on launch day:
//   - http://127.0.0.1:8092, the old feed: where the old app looks (a test build from v0.10.2, whose package.mjs
//     --variant test rewrote slandr.app/desktop to it), as 0.10.x apps look at slandr.app/desktop, the bridge;
//   - http://127.0.0.1:8095, the new feed: where this tree's test builds look (package.mjs --variant test rewrites
//     slandr.dev/desktop to it, scripts/packaged-feed.mjs), as 1.0.0 looks at slandr.dev/desktop;
//   - http://127.0.0.1:8096, the release's address (github.com): it answers 302 for each package, to
//   - http://127.0.0.1:8097, its asset host (release-assets.githubusercontent.com), which serves any test build's
//     packages and block maps by version.
//
//   node apps/desktop/scripts/hand-check.mjs --builds <folder> [--from <step>] [--platform win|linux]
//
// <folder> holds one folder per test build, named by its version, each made with
//   node apps/desktop/scripts/package.mjs --win --variant test --version 0.9.81 --out <folder>/0.9.81
// and the same for 0.9.82, 0.9.83 and 0.9.84 (--linux on Linux). The old app, 0.9.80, is built from v0.10.2 and
// installed first (the README's "The hand check"). Each step says what to do in the app and what it should say, serves
// its files until Enter, then says which files the app asked for and whether that's what the step expects: a refused
// update asks for the update file and its signature and nothing more, and no request from this tree's builds carries a
// Cookie. The steps keep their order because each install changes what the next one tests (the old app takes 0.9.81
// off the old feed, which then looks at the new one; the newest signature taken is the floor the replay runs into).
// --from <step> starts at that step (after a restart of this tool, say), keeping what earlier steps left.
import http from 'node:http'
import { createReadStream, existsSync, linkSync, copyFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, appendFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import readline from 'node:readline'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sign } from '../src/updateSignature.js'
import { openKey, testKeyFile } from './signing.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const value = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
const fail = (message) => { console.error(`Error: ${message}`); process.exit(1) }

const builds = value('builds') ? path.resolve(value('builds')) : fail('usage: hand-check.mjs --builds <folder> [--from <step>] [--platform win|linux]')
const platform = value('platform') ?? (process.platform === 'win32' ? 'win' : 'linux')
if (!['win', 'linux'].includes(platform)) fail(`--platform ${platform}: win or linux`)
const FILE = platform === 'win' ? 'latest.yml' : 'latest-linux.yml'
// The old app's built-in feed (a v0.10.2 test build), this tree's (package.mjs --variant test), the release's address
// and its asset host
const PORTS = { old: 8092, feed: 8095, release: 8096, assets: 8097 }
const RELEASE = `http://127.0.0.1:${PORTS.release}/slandrhq/slandr/releases/download/`

// The test keys, opened with the fixture's passphrase: anyone can sign with them, which is why no real build trusts them
const fixture = JSON.parse(readFileSync(path.join(here, '../test/fixtures/test-update-keys.json'), 'utf8'))
const keys = { current: openKey(readFileSync(testKeyFile('current'), 'utf8'), fixture.passphrase), next: openKey(readFileSync(testKeyFile('next'), 'utf8'), fixture.passphrase) }

const STEPS = [
  { id: 'hop', version: '0.9.81', key: 'current', expect: 'package', feed: 'old',
    title: 'The old app takes the first build of the moved feed from the old feed by itself (0.10.2 to 1.0.0 from slandr.app, the bridge)',
    todo: 'Start the installed 0.9.80 app (or This computer, Check now). It downloads 0.9.81 with no click; Restart now.',
    see: 'After the restart, This computer shows version 0.9.81. From here on it looks at the new feed (8095), so a Check now there says "Up to date" only from the next step on.' },
  { id: 'unsigned', version: '0.9.82', key: null, expect: 'nothing',
    title: 'An update with no signature',
    todo: 'In the 0.9.81 app: This computer, Check now.',
    see: 'This computer: "This update isn\'t signed by Slandr, so it wasn\'t downloaded." updates.log: "refused … (unsigned)".' },
  { id: 'changed', version: '0.9.82', key: 'current', tamper: true, expect: 'nothing',
    title: 'An update file with one byte changed after it was signed',
    todo: 'This computer, Check now.',
    see: 'The same line on This computer. updates.log: "refused … (bad-signature)".' },
  { id: 'swapped', version: '0.9.82', key: 'current', swap: '0.9.83', expect: 'package-fails',
    title: 'A good signature, but another package in its place',
    todo: 'This computer, Check now. It starts downloading.',
    see: 'The download fails ("sha512 checksum mismatch" in updates.log) and nothing is offered: no Restart now, still 0.9.81.' },
  { id: 'signed', version: '0.9.82', key: 'current', expect: 'package',
    title: 'A signed update (0.10.0 to 0.10.1: the hop that matters most)',
    todo: 'This computer, Check now. It downloads 0.9.82; Restart now.',
    see: 'It opens as 0.9.82, where it was, the pin kept. updates.log: "newest taken for … is now <time>".' },
  { id: 'replayed', replay: 'hop', expect: 'nothing',
    title: 'An older signed update served again (step "hop"\'s files, unchanged)',
    todo: 'In the 0.9.82 app: This computer, Check now.',
    see: 'This computer: "The update folder offered an older update than this app already has, so nothing was downloaded." updates.log: "refused … (replayed)".' },
  { id: 'next', version: '0.9.83', key: 'next', expect: 'package',
    title: 'An update signed with the next key (the rotation path)',
    todo: 'This computer, Check now. It downloads 0.9.83; Restart now.',
    see: 'It opens as 0.9.83. updates.log: "signed … with key 89258f5a49cc9e70 (next)".' },
  { id: 'elsewhere', version: '0.9.84', key: 'current', expect: 'package-elsewhere',
    title: 'Packages on the release, on another host behind a redirect (1.0.0 to 1.0.1: slandr.dev\'s file naming GitHub\'s release)',
    todo: 'This computer, Check now. It downloads 0.9.84 from the release\'s address (8096), redirected to the asset host (8097); Restart now.',
    see: 'It opens as 0.9.84, where it was, the pin kept. updates.log: "Redirect to http://127.0.0.1:8097/…" and "newest taken for … is now <time>"; on Windows, "Cannot download differentially" only if the block maps were refused.' },
]
for (const step of STEPS) step.feed ??= 'feed'
const from = value('from') ?? STEPS[0].id
const start = STEPS.findIndex((s) => s.id === from)
if (start < 0) fail(`--from ${from}: one of ${STEPS.map((s) => s.id).join(', ')}`)

// A build's files: its update file and the packages that file names (and their blockmaps), all a test build's
function build(version) {
  const dir = path.join(builds, version)
  const yml = path.join(dir, FILE)
  if (!existsSync(yml)) fail(`no ${yml}: build it with package.mjs --${platform} --variant test --version ${version} --out ${dir}`)
  const text = readFileSync(yml, 'utf8')
  if (!new RegExp(`^version: ${version.replaceAll('.', '\\.')}$`, 'm').test(text)) fail(`${yml} isn't version ${version}`)
  const names = [...new Set([...text.matchAll(/^\s*(?:- )?(?:url|path): (\S+)$/gm)].map((m) => m[1]))]
  if (!names.length || names.some((n) => !/^slandr-test[-_][A-Za-z0-9._-]+$/.test(n))) fail(`${yml} names ${names.join(', ')}: only a test build's packages (package.mjs --variant test)`)
  const files = names.flatMap((n) => [n, `${n}.blockmap`]).filter((n) => existsSync(path.join(dir, n)))
  for (const n of names) if (!existsSync(path.join(dir, n))) fail(`${yml} names ${n}, which isn't in ${dir}`)
  return { dir, text, names, files }
}

const feed = path.join(builds, 'feed')
mkdirSync(feed, { recursive: true })
const accessLog = path.join(feed, 'access.log')
const place = (from, to) => { rmSync(to, { force: true }); try { linkSync(from, to) } catch { copyFileSync(from, to) } }

// Fills feed/<step>/ for one step and returns it
function prepare(step) {
  const dir = path.join(feed, step.id)
  if (step.replay) {
    const old = path.join(feed, step.replay)
    if (!existsSync(path.join(old, `${FILE}.sig`))) fail(`step ${step.replay}'s files aren't in ${old}: run that step first (they're served again here unchanged)`)
    return { dir: old, packages: build(STEPS.find((s) => s.id === step.replay).version).names }
  }
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  const b = build(step.version)
  for (const n of b.files) place(path.join(b.dir, n), path.join(dir, n))
  if (step.swap) {
    // Another build's package under this one's names: what someone holding the folder could put there
    const other = build(step.swap)
    for (const [i, n] of b.names.entries()) place(path.join(other.dir, other.names[i] ?? other.names[0]), path.join(dir, n))
  }
  let yml = b.text
  // Packages elsewhere: each url: and path: line names the release's address for that version, as upload.mjs's feed
  // does, and the folder holds only the update file and its signature
  if (step.expect === 'package-elsewhere') {
    yml = yml.replace(/^(\s*(?:- )?(?:url|path): )(\S+)$/gm, (_, lead, name) => `${lead}${RELEASE}v${step.version}/${name}`)
    for (const n of b.files) rmSync(path.join(dir, n), { force: true })
  }
  if (step.key) writeFileSync(path.join(dir, `${FILE}.sig`), sign({ file: FILE, yml, privateKey: keys[step.key] }))
  if (step.tamper) {
    // One character of the first sha512 changed, after signing: a package of the folder's choosing
    yml = yml.replace(/(sha512: )(\S)/, (_, a, c) => `${a}${c === 'A' ? 'B' : 'A'}`)
  }
  writeFileSync(path.join(dir, FILE), yml)
  return { dir, packages: b.names }
}

// The feeds, served as nginx serves deploy/desktop and Workers serve slandr.dev: plain files, byte ranges (the
// differential download), no listing. The old feed and the new one serve the current step's folder only when the step is
// theirs; the release's address answers 302 for a test build's package; its asset host serves any test build's file.
let current = null
let asked = []
const TEST_NAME = /^slandr-test[-_][A-Za-z0-9._-]+$/
function serveFile(req, res, file, line) {
  const size = file && existsSync(file) && statSync(file).isFile() ? statSync(file).size : null
  const range = req.headers.range
  if (size == null) { line(404); res.writeHead(404); return res.end() }
  const parts = range && /^bytes=/.test(range) ? range.slice(6).split(',').map((r) => {
    const [a, b] = r.trim().split('-')
    const first = a === '' ? Math.max(0, size - Number(b)) : Number(a)
    const last = a === '' || b === '' ? size - 1 : Math.min(Number(b), size - 1)
    return { first, last }
  }) : null
  if (parts && parts.some((p) => !(p.first <= p.last) || Number.isNaN(p.first))) { line(416); res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end() }
  if (!parts) { line(200); res.writeHead(200, { 'Content-Length': size, 'Accept-Ranges': 'bytes' }); return req.method === 'HEAD' ? res.end() : createReadStream(file).pipe(res) }
  line(206)
  if (parts.length === 1) {
    const [{ first, last }] = parts
    res.writeHead(206, { 'Content-Range': `bytes ${first}-${last}/${size}`, 'Content-Length': last - first + 1 })
    return createReadStream(file, { start: first, end: last }).pipe(res)
  }
  const boundary = `slandr${Date.now().toString(36)}`
  res.writeHead(206, { 'Content-Type': `multipart/byteranges; boundary=${boundary}` })
  const next = (i) => {
    if (i === parts.length) return res.end(`\r\n--${boundary}--\r\n`)
    const { first, last } = parts[i]
    res.write(`\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\nContent-Range: bytes ${first}-${last}/${size}\r\n\r\n`)
    const s = createReadStream(file, { start: first, end: last })
    s.on('end', () => next(i + 1))
    s.pipe(res, { end: false })
  }
  next(0)
}
const handler = (where) => (req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  const range = req.headers.range
  const cookie = Boolean(req.headers.cookie)
  let name = pathname.slice(1)
  let file = null
  let line = null
  if (where === 'old' || where === 'feed') {
    file = current && current.feed === where && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) ? path.join(current.dir, name) : null
  } else if (where === 'release') {
    const m = pathname.match(/^\/slandrhq\/slandr\/releases\/download\/v([\d.]+)\/([^/]+)$/)
    name = m?.[2] ?? name
    if (m && TEST_NAME.test(m[2])) {
      line = (status) => note(where, name, status, range, cookie, req.method)
      line(302); res.writeHead(302, { Location: `http://127.0.0.1:${PORTS.assets}/assets/v${m[1]}/${m[2]}` }); return res.end()
    }
  } else {
    const m = pathname.match(/^\/assets\/v([\d.]+)\/([^/]+)$/)
    name = m?.[2] ?? name
    file = m && TEST_NAME.test(m[2]) ? path.join(builds, m[1], m[2]) : null
  }
  serveFile(req, res, file, line ?? ((status) => note(where, name, status, range, cookie, req.method)))
}
function note(where, name, status, range, cookie, method) {
  asked.push({ where, name, status, range: Boolean(range), cookie })
  const text = `${new Date().toISOString()} ${where} ${method} /${name}${range ? ` (${range.length > 60 ? `${range.slice(0, 60)}…` : range})` : ''} ${status}${cookie ? ' WITH A COOKIE' : ''}`
  appendFileSync(accessLog, `${text}\n`)
  console.log(`    the app asked: ${text.slice(25)}`)
}
const servers = []
for (const [where, port] of Object.entries(PORTS)) {
  const server = http.createServer(handler(where))
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve) })
    .catch((error) => fail(`127.0.0.1:${port} isn't free (${error.code}): another update folder is running there`))
  servers.push(server)
}

const lines = readline.createInterface({ input: process.stdin })
let closed = false
lines.once('close', () => { closed = true; lines.emit('line', 'q') })
// Enter, or q and Enter; the input closing (Ctrl+D) stops after this step
const enter = () => new Promise((resolve) => (closed ? resolve('q') : lines.once('line', (l) => resolve(l.trim()))))
console.log(`The test update feeds: the old app's http://127.0.0.1:${PORTS.old}, this tree's http://127.0.0.1:${PORTS.feed} (${FILE}); the release's address http://127.0.0.1:${PORTS.release}, its asset host http://127.0.0.1:${PORTS.assets}. What the app asks for is also written to ${accessLog}`)
console.log('Only the test keys sign here. The app\'s own log is updates.log in its logs folder (%APPDATA%\\Slandr Test\\logs, ~/.config/Slandr Test/logs).')
const results = []
for (const [i, step] of STEPS.entries()) {
  if (i < start) continue
  current = prepare(step)
  asked = []
  current.feed = step.feed
  console.log(`\n${i + 1}. ${step.id}: ${step.title}`)
  console.log(`   Do: ${step.todo}`)
  console.log(`   You should see: ${step.see}`)
  console.log(`   Served at http://127.0.0.1:${PORTS[step.feed]}${step.feed === 'old' ? ' (the old feed)' : ''}.`)
  if (step.expect === 'package-elsewhere') console.log('   (Its packages are on the release\'s address, so upload.mjs\'s folder check doesn\'t apply.)')
  else {
    const check = spawnSync(process.execPath, [path.join(here, 'upload.mjs'), '--to', current.dir, '--check', '--variant', 'test'], { encoding: 'utf8' })
    console.log(`   upload.mjs --check on this folder says:\n${(check.stdout + check.stderr).trim().split('\n').map((l) => `     ${l.trim()}`).join('\n')}`)
  }
  console.log('   Press Enter when the app has done it (q and Enter to stop here).')
  const answer = await enter()
  const isPackage = (a) => current.packages.some((p) => a.name === p || a.name === `${p}.blockmap`)
  const packages = asked.filter(isPackage)
  const files = [...new Set(asked.map((a) => a.name))]
  // This tree's builds send no session anywhere (1.0.0); the old app's requests to the old feed aren't judged
  const cookies = asked.filter((a) => a.cookie && a.where !== 'old')
  const plural = (n) => `${n} request${n === 1 ? '' : 's'}`
  let verdict
  if (!asked.some((a) => a.name === FILE && a.where === step.feed)) verdict = `NOT CHECKED: the app never asked the ${step.feed === 'old' ? 'old' : 'new'} feed for ${FILE} (This computer, Check now; is it a test build?)`
  else if (cookies.length) verdict = `FAIL: a Cookie went with ${[...new Set(cookies.map((a) => `${a.where} /${a.name}`))].join(', ')}`
  else if (step.expect === 'nothing') verdict = packages.length ? `FAIL: the app asked for ${[...new Set(packages.map((p) => p.name))].join(', ')}` : `PASS: only ${files.join(' and ')}, no package`
  else if (step.expect === 'package-elsewhere') {
    const there = packages.filter((a) => a.where === 'assets')
    const redirected = packages.filter((a) => a.where === 'release' && a.status === 302)
    const fromFeed = packages.filter((a) => a.where === 'feed' || a.where === 'old')
    verdict = fromFeed.length ? `FAIL: the app asked the feed itself for ${[...new Set(fromFeed.map((a) => a.name))].join(', ')}`
      : there.length && redirected.length ? `PASS: the package came from the asset host through the release's redirect (${plural(redirected.length)} redirected, ${plural(there.length)} at the asset host${there.some((a) => a.range) ? ', some as byte ranges: the differential download' : ''}); the rest is what the app shows`
        : 'FAIL: the app never asked the asset host for the package through the release\'s address'
  } else verdict = packages.length ? `PASS: the package was asked for (${plural(packages.length)}${packages.some((p) => p.range) ? ', some as byte ranges: the differential download' : ''}); the rest is what the app shows` : 'FAIL: the app never asked for the package'
  console.log(`   ${step.id}: ${verdict}`)
  results.push(`${step.id}: ${verdict}`)
  appendFileSync(accessLog, `# ${step.id}: ${verdict}\n`)
  if (answer === 'q') break
}
console.log(`\n${results.join('\n')}\nThe folder's requests are in ${accessLog}.`)
lines.close()
for (const server of servers) server.close()
