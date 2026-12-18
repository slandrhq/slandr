// The desktop packages on the release (1.0.0): scripts/attach-release.sh, which release.yml's desktop-release job runs,
// against a stand-in gh on PATH that keeps a release in a scratch folder and writes down every call. An empty release
// gets the four packages and nothing else; a second run with the same bytes uploads nothing; a run with rebuilt bytes
// uploads nothing and ends with the notice; a half-attached release is finished by a rerun and never mixed with
// another run's packages; the run's artifacts are checked before the release is touched. And the job itself: after
// both desktop legs, never on a dry run, the run's own repository, a write token and no dependencies. Linux and macOS:
//   node --test apps/desktop/test/attachRelease.test.mjs
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../../..')
const script = path.join(root, 'apps/desktop/scripts/attach-release.sh')
const skip = process.platform === 'win32' ? 'a bash script' : false
const REPO = 'someone/slandr'
const VERSION = '1.0.0'
const TAG = `v${VERSION}`
const NAMES = [`slandr-${VERSION}-setup.exe`, `slandr-${VERSION}-setup.exe.blockmap`, `slandr-${VERSION}-x86_64.AppImage`, `slandr-${VERSION}-linux-amd64.deb`]
const JQ = '.assets[] | [.name, .state, (.size | tostring)] | join("\\t")'

// The stand-in gh: the release is <state>/release.json ({ draft, assets: { name: { state } } }) and its assets'
// bytes are <state>/assets/<name>. Each call is one JSON line in <state>/gh.log. GH_FAIL_UPLOAD names an asset whose
// upload fails halfway (left in state "starter" when GH_FAIL_LEAVES is set, gone otherwise).
const STANDIN = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path')
const dir = process.env.GH_STATE, args = process.argv.slice(2)
fs.appendFileSync(path.join(dir, 'gh.log'), JSON.stringify(args) + '\\n')
const file = path.join(dir, 'release.json'), assets = path.join(dir, 'assets')
const release = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
const save = (r) => fs.writeFileSync(file, JSON.stringify(r))
const opt = (name) => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1] }
const die = (m) => { process.stderr.write(m + '\\n'); process.exit(1) }
if (args.includes('--clobber')) die('--clobber: the stand-in refuses it')
if (args[0] !== 'release' || args[2] !== ${JSON.stringify(TAG)} || opt('--repo') !== ${JSON.stringify(REPO)}) die('the stand-in knows no such call')
if (args[1] === 'view') {
  if (!release) die('release not found')
  if (args.length === 5) process.exit(0)
  if (opt('--json') !== 'assets' || opt('--jq') !== ${JSON.stringify(JQ)}) die('the stand-in knows no such view')
  for (const [n, a] of Object.entries(release.assets)) {
    const size = a.state === 'uploaded' ? fs.statSync(path.join(assets, n)).size : 0
    process.stdout.write([n, a.state, String(size)].join('\\t') + '\\n')
  }
  process.exit(0)
}
if (args[1] === 'create') {
  if (release) die('a release with that tag already exists')
  if (!args.includes('--draft') || !args.includes('--verify-tag')) die('the stand-in only makes drafts of tags')
  fs.mkdirSync(assets, { recursive: true }); save({ draft: true, assets: {} }); process.exit(0)
}
if (!release) die('release not found')
if (args[1] === 'download') {
  const n = opt('--pattern'), to = opt('--dir')
  if (!release.assets[n] || args.length !== 9) die('no assets match the file pattern')
  fs.copyFileSync(path.join(assets, n), path.join(to, n)); process.exit(0)
}
if (args[1] === 'upload') {
  if (args.length !== 6) die('the stand-in uploads one file at a time')
  const from = args[3], n = path.basename(from)
  if (release.assets[n]) die('asset under the same name already exists: ' + n)
  if (process.env.GH_FAIL_UPLOAD === n) {
    if (process.env.GH_FAIL_LEAVES) { release.assets[n] = { state: 'starter' }; save(release) }
    die('upload failed: connection reset')
  }
  fs.copyFileSync(from, path.join(assets, n)); release.assets[n] = { state: 'uploaded' }; save(release); process.exit(0)
}
die('the stand-in knows no such call')
`

let scratch, bin
before(() => {
  scratch = mkdtempSync(path.join(process.env.ATTACH_TEST_DIR || tmpdir(), 'attach-'))
  bin = path.join(scratch, 'bin')
  mkdirSync(bin)
  writeFileSync(path.join(bin, 'gh'), STANDIN)
  chmodSync(path.join(bin, 'gh'), 0o755)
})
after(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }) })

let count = 0
/** A run's desktop artifacts as download-artifact lays them out (desktop/desktop-<os>/...), each package's bytes
 *  made from `seed`, with the files that must never be attached beside them */
function artifacts({ seed = 'a', version = VERSION, omit = [], extra = () => {} } = {}) {
  const from = path.join(scratch, `run-${++count}`)
  const linux = path.join(from, 'desktop-ubuntu-latest'), win = path.join(from, 'desktop-windows-latest')
  for (const d of [linux, win]) mkdirSync(path.join(d, 'desktop-lock'), { recursive: true })
  const bytes = (n) => Buffer.from(`${seed}:${n}:`.repeat(50 + n.length))
  const put = (d, n) => { if (!omit.includes(n)) writeFileSync(path.join(d, n), bytes(n)) }
  put(win, `slandr-${version}-setup.exe`); put(win, `slandr-${version}-setup.exe.blockmap`)
  put(linux, `slandr-${version}-x86_64.AppImage`); put(linux, `slandr-${version}-linux-amd64.deb`)
  writeFileSync(path.join(win, 'latest.yml'), `version: ${version}\nfiles:\n  - url: slandr-${version}-setup.exe\npath: slandr-${version}-setup.exe\n`)
  writeFileSync(path.join(linux, 'latest-linux.yml'), `version: ${version}\nfiles:\n  - url: slandr-${version}-x86_64.AppImage\npath: slandr-${version}-x86_64.AppImage\n`)
  // Never attached: the update files (only upload.mjs signs them), a .sig, the staged lockfile, the AppImage's blockmap
  writeFileSync(path.join(win, 'latest.yml.sig'), 'sig')
  writeFileSync(path.join(linux, `slandr-${version}-x86_64.AppImage.blockmap`), 'map')
  for (const d of [linux, win]) writeFileSync(path.join(d, 'desktop-lock/package-lock.json'), '{}')
  extra({ linux, win })
  return from
}

function newRelease(name, { from = null, only = null, change = [] } = {}) {
  const state = path.join(scratch, name)
  mkdirSync(path.join(state, 'assets'), { recursive: true })
  const release = { draft: true, assets: {} }
  if (from) {
    for (const n of only ?? NAMES) {
      const src = path.join(from, n.endsWith('.AppImage') || n.endsWith('.deb') ? 'desktop-ubuntu-latest' : 'desktop-windows-latest', n)
      const b = readFileSync(src)
      if (change.includes(n)) b[7] ^= 1
      writeFileSync(path.join(state, 'assets', n), b)
      release.assets[n] = { state: 'uploaded' }
    }
    writeFileSync(path.join(state, 'release.json'), JSON.stringify(release))
  }
  return state
}

function attach(state, from, { tag = TAG, repo = REPO, env = {} } = {}) {
  rmSync(path.join(state, 'gh.log'), { force: true }) // this run's calls only
  const r = spawnSync('bash', [script, tag, repo, from], {
    encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GH_STATE: state, TMPDIR: scratch, RUNNER_TEMP: '', ...env },
  })
  const log = existsSync(path.join(state, 'gh.log')) ? readFileSync(path.join(state, 'gh.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  return { ...r, out: r.stdout + r.stderr, log, uploads: log.filter((a) => a[1] === 'upload').map((a) => path.basename(a[3])) }
}
const onRelease = (state) => (existsSync(path.join(state, 'assets')) ? readdirSync(path.join(state, 'assets')).sort() : [])
const assetBytes = (state, n) => readFileSync(path.join(state, 'assets', n))
const ofRun = (from, n) => readFileSync(path.join(from, n.endsWith('.AppImage') || n.endsWith('.deb') ? 'desktop-ubuntu-latest' : 'desktop-windows-latest', n))
const leftovers = () => readdirSync(scratch).filter((n) => n.startsWith('attach-release.'))

test('no release: the draft is made and gets the four packages, and nothing else', { skip }, () => {
  const from = artifacts()
  const state = newRelease('empty')
  const r = attach(state, from)
  assert.equal(r.status, 0, r.out)
  assert.deepEqual(onRelease(state), [...NAMES].sort())
  for (const n of NAMES) assert.ok(assetBytes(state, n).equals(ofRun(from, n)), `${n}: the run's bytes`)
  assert.deepEqual(r.uploads.sort(), [...NAMES].sort())
  assert.deepEqual(r.log.filter((a) => a[1] === 'create'), [['release', 'create', TAG, '--repo', REPO, '--draft', '--verify-tag', '--title', TAG, '--notes', `Slandr ${TAG}`]])
  assert.ok(r.log.every((a) => a.includes('--repo') && a[a.indexOf('--repo') + 1] === REPO), 'every call names the run\'s repository')
  assert.ok(!r.log.some((a) => a.includes('--clobber')))
  assert.ok(!r.log.some((a) => a[1] === 'download'), 'nothing to compare')
  assert.match(r.out, /has the four desktop packages: 4 attached by this run, 0 already there/)
  assert.deepEqual(leftovers(), [])
})

test('a second run with the same bytes uploads nothing (each one downloaded and compared)', { skip }, () => {
  const from = artifacts()
  const state = newRelease('same')
  assert.equal(attach(state, from).status, 0)
  const again = artifacts() // the same seed: the same bytes, another folder
  const r = attach(state, again)
  assert.equal(r.status, 0, r.out)
  assert.deepEqual(r.uploads, [])
  assert.equal(r.log.filter((a) => a[1] === 'download').length, 4)
  assert.equal(r.log.filter((a) => a[1] === 'create').length, 0)
  for (const n of NAMES) assert.match(r.out, new RegExp(`${n.replaceAll('.', '\\.')}: already on the release with this run's bytes`))
  assert.match(r.out, /0 attached by this run, 4 already there with its bytes/)
  assert.doesNotMatch(r.out, /::notice/)
})

test('a run with rebuilt bytes over attached packages uploads nothing and ends with the notice', { skip }, () => {
  const first = artifacts({ seed: 'a' })
  const state = newRelease('rebuilt')
  assert.equal(attach(state, first).status, 0)
  const before = Object.fromEntries(NAMES.map((n) => [n, assetBytes(state, n)]))
  // Rebuilt: other bytes of the same size (compared by download), and one of another size (said without one)
  const rebuilt = artifacts({ seed: 'b', extra: ({ linux }) => writeFileSync(path.join(linux, `slandr-${VERSION}-linux-amd64.deb`), 'shorter') })
  const r = attach(state, rebuilt)
  assert.equal(r.status, 0, r.out)
  assert.deepEqual(r.uploads, [])
  for (const n of NAMES) assert.ok(assetBytes(state, n).equals(before[n]), `${n} on the release unchanged`)
  assert.equal(r.log.filter((a) => a[1] === 'download').length, 3, 'the size alone tells the .deb apart')
  assert.match(r.out, /linux-amd64\.deb: on the release with \d+ bytes, this run's has 7/)
  assert.match(r.out, /setup\.exe: on the release with other bytes than this run's \(same size\)/)
  assert.match(r.out, new RegExp(`::notice title=The release keeps its desktop packages::The release ${TAG} on ${REPO} already has .*${NAMES.map((n) => n.replaceAll('.', '\\.')).join(' ')} with other bytes than this run's \\(a run that built again\\)\\. The release keeps the packages it has, which the signed feed names; this run's packages are its artifacts only, and none were attached\\.`))
  // One changed package is enough: the rest are left too
  const one = newRelease('rebuilt-one', { from: first, change: [NAMES[2]] })
  const r1 = attach(one, first)
  assert.equal(r1.status, 0, r1.out)
  assert.deepEqual(r1.uploads, [])
  assert.match(r1.out, new RegExp(`already has ${NAMES[2].replaceAll('.', '\\.')} with other bytes`))
})

test('a half-attached release: a rerun with the same bytes finishes it; one with other bytes attaches nothing and fails', { skip }, () => {
  const from = artifacts()
  // An upload that fails halfway, and leaves nothing: the run fails; its rerun attaches what's missing
  const state = newRelease('half')
  const r = attach(state, from, { env: { GH_FAIL_UPLOAD: NAMES[2] } })
  assert.equal(r.status, 1, r.out)
  assert.match(r.out, new RegExp(`::error::${NAMES[2].replaceAll('.', '\\.')} couldn't be attached to the release ${TAG}; run this job again`))
  assert.deepEqual(onRelease(state), NAMES.slice(0, 2).sort())
  const again = attach(state, from)
  assert.equal(again.status, 0, again.out)
  assert.deepEqual(again.uploads, NAMES.slice(2))
  assert.match(again.out, /2 attached by this run, 2 already there with its bytes/)
  for (const n of NAMES) assert.ok(assetBytes(state, n).equals(ofRun(from, n)))
  // Two of the run's there, two missing, and a run that built again: nothing attached, so no release mixes two runs
  const mixed = newRelease('mixed', { from, only: NAMES.slice(0, 2) })
  const rebuilt = artifacts({ seed: 'c' })
  const m = attach(mixed, rebuilt)
  assert.equal(m.status, 1, m.out)
  assert.deepEqual(m.uploads, [])
  assert.deepEqual(onRelease(mixed), NAMES.slice(0, 2).sort())
  assert.match(m.out, new RegExp(`::error::The release ${TAG} on ${REPO} has ${NAMES[0].replaceAll('.', '\\.')} ${NAMES[1].replaceAll('.', '\\.')} with other bytes than this run's, and not ${NAMES[2].replaceAll('.', '\\.')} ${NAMES[3].replaceAll('.', '\\.')}\\. Nothing was attached`))
  // An upload GitHub never finished (an asset left in state "starter"): nothing attached, never replaced by this job
  const stuck = newRelease('stuck')
  const s = attach(stuck, from, { env: { GH_FAIL_UPLOAD: NAMES[0], GH_FAIL_LEAVES: '1' } })
  assert.equal(s.status, 1)
  const s2 = attach(stuck, from)
  assert.equal(s2.status, 1, s2.out)
  assert.deepEqual(s2.uploads, [])
  assert.match(s2.out, new RegExp(`has ${NAMES[0].replaceAll('.', '\\.')} \\(starter\\): an upload that never finished\\. Nothing was attached`))
})

test('the run\'s artifacts are checked before the release is touched', { skip }, () => {
  const cases = [
    [artifacts({ omit: [NAMES[1]] }), `hold 0 files named ${NAMES[1]}, not one`],
    [artifacts({ omit: [NAMES[3]] }), `hold 0 files named ${NAMES[3]}, not one`],
    [artifacts({ extra: ({ linux }) => writeFileSync(path.join(linux, NAMES[0]), 'twice') }), `hold 2 files named ${NAMES[0]}, not one`],
    [artifacts({ extra: ({ linux }) => { rmSync(path.join(linux, NAMES[3])); symlinkSync('/etc/hostname', path.join(linux, NAMES[3])) } }), `${NAMES[3]} in the run's desktop artifacts isn't a plain file`],
    [artifacts({ extra: ({ win }) => writeFileSync(path.join(win, NAMES[1]), '') }), `${NAMES[1]} in the run's desktop artifacts isn't a plain file with bytes`],
    [artifacts({ extra: ({ win }) => writeFileSync(path.join(win, 'latest.yml'), 'version: 1.0.0\npath: slandr-1.0.0-setup-other.exe\n') }), `${NAMES[0]} isn't the package latest.yml beside it names`],
    [artifacts({ extra: ({ linux }) => rmSync(path.join(linux, 'latest-linux.yml')) }), `${NAMES[2]} isn't the package latest-linux.yml beside it names`],
    [artifacts({ extra: ({ win, linux }) => cpSync(path.join(win, NAMES[1]), path.join(linux, NAMES[1])) }), `hold 2 files named ${NAMES[1]}`],
    // Another version's build for this tag
    [artifacts({ version: '1.0.1' }), `hold 0 files named ${NAMES[0]}, not one`],
  ]
  for (const [i, [from, said]] of cases.entries()) {
    const state = newRelease(`refused-${i}`)
    const r = attach(state, from)
    assert.equal(r.status, 1, `case ${i}: ${r.out}`)
    assert.ok(r.out.includes(`::error::`) && r.out.includes(said), `case ${i}: ${r.out}`)
    assert.ok(r.out.includes('nothing was attached'), `case ${i}`)
    assert.deepEqual(r.log, [], `case ${i}: gh never asked`)
  }
  for (const [tag, repo, said] of [['next', REPO, "next isn't a release tag"], ['v1.0.0\nv2.0.0', REPO, "isn't a release tag"], ['v1.0', REPO, "isn't a release tag"],
    [TAG, 'someone/slandr --clobber', "isn't a repository"], [TAG, 'slandr', "isn't a repository"]]) {
    const state = newRelease(`usage-${tag.length}-${repo.length}`)
    const r = attach(state, artifacts(), { tag, repo })
    assert.equal(r.status, 2, r.out)
    assert.ok(r.out.includes(said), r.out)
    assert.deepEqual(r.log, [])
  }
  assert.deepEqual(leftovers(), [])
})

// The job, read from release.yml
function job(text, name) {
  const start = text.indexOf(`\n  ${name}:\n`)
  assert.ok(start >= 0, `release.yml has a ${name} job`)
  const rest = text.slice(start + 1)
  const end = rest.slice(1).search(/\n {2}(?:[a-z][\w-]*:|# )/)
  return end < 0 ? rest : rest.slice(0, end + 1)
}

test('release.yml: after both desktop legs, never on a dry run, the run\'s own repository, a write token and no dependencies', () => {
  const release = readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8')
  const j = job(release, 'desktop-release')
  assert.match(j, /^ {4}needs: desktop$/m)
  assert.match(j, /^ {4}if: inputs\.dry_run != true$/m)
  assert.match(j, /^ {4}permissions:\n {6}contents: write\n {4}steps:$/m, 'contents: write and nothing else')
  assert.match(j, /^ {10}REPO: \$\{\{ github\.repository \}\}$/m)
  assert.match(j, /^ {10}TAG: \$\{\{ github\.event\.inputs\.tag \|\| github\.ref_name \}\}$/m)
  assert.match(j, /^ {8}run: apps\/desktop\/scripts\/attach-release\.sh "\$TAG" "\$REPO" desktop$/m)
  assert.match(j, /persist-credentials: false/)
  assert.doesNotMatch(j, /slandrhq|--repo/i, 'no repository named but the run\'s own (the script gets it from REPO)')
  assert.doesNotMatch(j, /pnpm|npm |npx|setup-node|\bnode\b|--clobber|cache/, 'no dependencies, no install, never --clobber')
  // The same pinned download-artifact the other jobs use, every desktop-* artifact
  const pin = /actions\/download-artifact@[0-9a-f]{40} # v[\d.]+/
  assert.equal(j.match(pin)?.[0], release.match(pin)?.[0])
  assert.match(j, /pattern: desktop-\*\n {10}path: desktop\n/)
  const script = readFileSync(path.join(root, 'apps/desktop/scripts/attach-release.sh'), 'utf8')
  assert.doesNotMatch(script.replace(/^#.*$/gm, ''), /--clobber/)
})
