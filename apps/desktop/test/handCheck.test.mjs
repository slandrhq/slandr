// The hand check's update feeds (scripts/hand-check.mjs, 0.10.0 K10; the moved feed, 1.0.0): each step serves what it
// says, signed with the test keys only (a changed byte, a swapped package, the first step's files again, packages on
// the release's address), and its verdict comes from what the app asked for: a refused step that's asked for a package
// FAILs, and so does a Cookie from this tree's builds. The first step is on the old feed (8092, where a v0.10.2 test
// build looks), the rest on the new one (8095); the last names its packages on the release's address (8096), which
// answers 302 to its asset host (8097). Fake test builds stand in for package.mjs's; the requests are an app's (the
// update file, its .sig, a package, byte ranges, a redirect). Plain Node, ports 8092 and 8095 to 8097.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verify } from '../src/updateSignature.js'
import { testKeys } from '../scripts/signing.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const OLD = 'http://127.0.0.1:8092'
const FEED = 'http://127.0.0.1:8095'
const sha = (b) => createHash('sha512').update(b).digest('base64')

function fakeBuilds(root, prefix = 'slandr-test') {
  const packages = {}
  for (const v of ['0.9.81', '0.9.82', '0.9.83', '0.9.84']) {
    mkdirSync(path.join(root, v))
    const app = randomBytes(40000), deb = randomBytes(30000)
    const a = `${prefix}-${v}-x86_64.AppImage`, d = `${prefix}_${v}_amd64.deb`
    writeFileSync(path.join(root, v, a), app); writeFileSync(path.join(root, v, d), deb)
    writeFileSync(path.join(root, v, 'latest-linux.yml'), `version: ${v}\nfiles:\n  - url: ${a}\n    sha512: ${sha(app)}\n    size: ${app.length}\n  - url: ${d}\n    sha512: ${sha(deb)}\n    size: ${deb.length}\npath: ${a}\nsha512: ${sha(app)}\nreleaseDate: '2026-11-06T18:00:00.000Z'\n`)
    packages[v] = { app, a }
  }
  return packages
}

function start(builds) {
  const child = spawn(process.execPath, [path.join(here, '../scripts/hand-check.mjs'), '--builds', builds, '--platform', 'linux'], { stdio: ['pipe', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { out += d })
  const exited = new Promise((resolve) => child.on('exit', resolve))
  const until = async (pattern) => { for (let i = 0; i < 200 && !pattern.test(out); i++) await new Promise((r) => setTimeout(r, 50)); assert.match(out, pattern) }
  return { child, exited, until, out: () => out }
}
const get = async (name, headers = {}, feed = FEED) => { const r = await fetch(`${feed}/${name}?noCache=1`, { headers }); return { status: r.status, body: Buffer.from(await r.arrayBuffer()), type: r.headers.get('content-type') } }

test('each step serves what it says, and the verdict follows what was asked for', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'slandr-hand-check-'))
  let hc
  try {
    const packages = fakeBuilds(root)
    const keys = testKeys()
    hc = start(root)
    const step = async (n, feed = FEED) => { await hc.until(new RegExp(`\\n${n}\\. `)); return { yml: await get('latest-linux.yml', {}, feed), sig: await get('latest-linux.yml.sig', {}, feed) } }
    const enter = () => hc.child.stdin.write('\n')

    // hop: 0.9.81 signed with the test current key, on the old feed (8092) only; the package and its byte ranges are
    // served (the differential download)
    let s = await step(1, OLD)
    assert.equal(verify({ file: 'latest-linux.yml', yml: s.yml.body, sig: s.sig.body, keys }).role, 'current')
    assert.equal((await get('latest-linux.yml')).status, 404, 'the new feed serves nothing in the old feed\'s step')
    const hopSig = s.sig.body
    const one = await get(packages['0.9.81'].a, { Range: 'bytes=10-19' }, OLD)
    assert.equal(one.status, 206); assert.deepEqual(one.body, packages['0.9.81'].app.subarray(10, 20))
    const many = await get(packages['0.9.81'].a, { Range: 'bytes=0-3,100-103' }, OLD)
    assert.equal(many.status, 206); assert.match(many.type, /^multipart\/byteranges; boundary=/)
    assert.ok(many.body.includes(packages['0.9.81'].app.subarray(100, 104)))
    enter()
    await hc.until(/hop: PASS: the package was asked for/)

    // unsigned: no .sig, on the new feed (8095) from here on; the app asks for nothing more, so PASS
    s = await step(2)
    assert.equal((await get('latest-linux.yml', {}, OLD)).status, 404, 'the old feed serves nothing now')
    assert.equal(s.sig.status, 404)
    assert.equal(verify({ file: 'latest-linux.yml', yml: s.yml.body, sig: null, keys }).reason, 'unsigned')
    enter()
    await hc.until(/unsigned: PASS: only latest-linux\.yml and latest-linux\.yml\.sig, no package/)

    // changed: signed, then one byte of a sha512 changed; an app that then asks for a package is a FAIL
    s = await step(3)
    assert.equal(verify({ file: 'latest-linux.yml', yml: s.yml.body, sig: s.sig.body, keys }).reason, 'bad-signature')
    await get(packages['0.9.82'].a)
    enter()
    await hc.until(/changed: FAIL: the app asked for slandr-test-0\.9\.82-x86_64\.AppImage/)

    // swapped: a good signature over 0.9.82's file, 0.9.83's bytes under 0.9.82's package name
    s = await step(4)
    assert.equal(verify({ file: 'latest-linux.yml', yml: s.yml.body, sig: s.sig.body, keys }).ok, true)
    const swapped = await get(packages['0.9.82'].a)
    assert.deepEqual(swapped.body, packages['0.9.83'].app)
    assert.match(hc.out(), /signed, but the download would fail: slandr-test-0\.9\.82-x86_64\.AppImage's sha512/)
    enter()

    // signed: 0.9.82, signed now
    s = await step(5)
    assert.equal(verify({ file: 'latest-linux.yml', yml: s.yml.body, sig: s.sig.body, keys }).ok, true)
    assert.match(s.yml.body.toString(), /^version: 0\.9\.82$/m)
    enter()
    await hc.until(/signed: FAIL: the app never asked for the package/)

    // replayed: the hop step's files, byte for byte
    s = await step(6)
    assert.deepEqual(s.sig.body, hopSig)
    assert.match(s.yml.body.toString(), /^version: 0\.9\.81$/m)
    enter()

    // next: 0.9.83 signed with the test next key; a Cookie with the update file is a FAIL (this tree sends none)
    s = await step(7)
    assert.equal(verify({ file: 'latest-linux.yml', yml: s.yml.body, sig: s.sig.body, keys }).role, 'next')
    await get('latest-linux.yml', { Cookie: 'slandr_session=x' })
    enter()
    await hc.until(/next: FAIL: a Cookie went with feed \/latest-linux\.yml/)

    // elsewhere: 0.9.84's file names absolute URLs on the release's address, which answers 302 to the asset host; the
    // folder holds only the update file and its .sig
    s = await step(8)
    assert.equal(verify({ file: 'latest-linux.yml', yml: s.yml.body, sig: s.sig.body, keys }).ok, true)
    const release = 'http://127.0.0.1:8096/slandrhq/slandr/releases/download/v0.9.84/'
    assert.deepEqual([...s.yml.body.toString().matchAll(/^\s*(?:- )?(?:url|path): (\S+)$/gm)].map((m) => m[1]),
      [`${release}${packages['0.9.84'].a}`, `${release}slandr-test_0.9.84_amd64.deb`, `${release}${packages['0.9.84'].a}`])
    assert.deepEqual(readdirSync(path.join(root, 'feed', 'elsewhere')).sort(), ['latest-linux.yml', 'latest-linux.yml.sig'], 'the feed holds no package')
    const hop = await fetch(`${release}${packages['0.9.84'].a}`, { redirect: 'manual' })
    assert.equal(hop.status, 302)
    assert.equal(hop.headers.get('location'), `http://127.0.0.1:8097/assets/v0.9.84/${packages['0.9.84'].a}`)
    const ranged = await fetch(`${release}${packages['0.9.84'].a}`, { headers: { Range: 'bytes=5-9' } })
    assert.equal(ranged.status, 206); assert.deepEqual(Buffer.from(await ranged.arrayBuffer()), packages['0.9.84'].app.subarray(5, 10))
    // the release serves any test build by version (the old block map on Windows), and nothing that isn't a test build's
    assert.equal((await fetch(`http://127.0.0.1:8096/slandrhq/slandr/releases/download/v0.9.83/${packages['0.9.83'].a}`)).status, 200)
    assert.equal((await fetch('http://127.0.0.1:8096/slandrhq/slandr/releases/download/v0.9.84/latest-linux.yml', { redirect: 'manual' })).status, 404)
    assert.equal((await fetch('http://127.0.0.1:8097/assets/v0.9.84/latest-linux.yml')).status, 404)
    enter()
    assert.equal(await hc.exited, 0)
    assert.match(hc.out(), /elsewhere: PASS: the package came from the asset host through the release's redirect \(2 requests redirected, 1 request at the asset host, some as byte ranges/)
    assert.match(hc.out(), /hop: PASS/)
    assert.match(hc.out(), /replayed: PASS/)
    assert.match(readFileSync(path.join(root, 'feed', 'access.log'), 'utf8'), /# hop: PASS/)
  } finally { hc?.child.kill(); rmSync(root, { recursive: true, force: true }) }
})

test('it serves only a test build\'s packages', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'slandr-hand-check-'))
  let hc
  try {
    fakeBuilds(root, 'slandr')
    hc = start(root)
    const code = await hc.exited
    assert.notEqual(code, 0)
    assert.match(hc.out(), /only a test build's packages/)
  } finally { hc?.child.kill(); rmSync(root, { recursive: true, force: true }) }
})
