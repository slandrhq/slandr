// The release tools' signing (0.10.0 K10): scripts/upload.mjs signs the update files with --key, refuses to send them
// unsigned without --unsigned, checks what's live with --check and re-signs with --resign; scripts/update-key.mjs
// makes a key; package.mjs refuses a real build that trusts a test key. With the test keys in fixtures/, against
// folders in a scratch directory, and over SSH through stand-in ssh and scp that run here (a stand-in `date` for the
// server's clock), and a stand-in gh for --run. The test keys are copied out of the checkout first (what a key signed is
// written down beside it, never in a repository). The passphrase goes in through a pseudo-terminal (Python's pty), as a
// person types it. Linux and macOS:
//   node --test apps/desktop/test/upload.test.mjs
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { keyId, sign, verify } from '../src/updateSignature.js'
import { keyFileInfo, keysModule, openKey, testKeyFile, testKeys } from '../scripts/signing.mjs'
import { gzip, writeTar } from '../../../scripts/source/lib/tar.mjs'
import { LOCK, makeArchive, parsePaths } from '../../../scripts/source/archive.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(here, '..')
const fixture = JSON.parse(readFileSync(path.join(here, 'fixtures/test-update-keys.json'), 'utf8'))
const PASS = fixture.passphrase
const keys = testKeys()
const python = spawnSync('python3', ['-c', 'import pty'], { encoding: 'utf8' }).status === 0
const skip = process.platform === 'win32' || !python ? 'needs a POSIX pseudo-terminal (python3)' : false

// Runs a command in a pseudo-terminal, typing each answer after each passphrase prompt; never echoes them back (an
// answer null closes the terminal at that prompt, as closing its window does)
const PTY = `
import json, os, pty, select, sys, time
argv, answers = json.loads(sys.argv[1]), json.loads(sys.argv[2])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(argv[0], argv)
out, given = b'', 0
while True:
    r, _, _ = select.select([fd], [], [], 60)
    if not r: break
    try: data = os.read(fd, 65536)
    except OSError: break
    if not data: break
    out += data
    asked = out.count(b'Passphrase for ') + out.count(b'Passphrase: ') + out.count(b'The same again: ')
    hung = False
    while given < asked and given < len(answers):
        if answers[given] is None: hung = True; given += 1; break
        os.write(fd, answers[given].encode() + b'\\r'); given += 1
    if hung: time.sleep(0.3); os.close(fd); break
_, status = os.waitpid(pid, 0)
print(json.dumps({'code': os.waitstatus_to_exitcode(status), 'out': out.decode('utf8', 'replace'), 'asked': given}))
`
let scratch, bin
const run = (script, args, { answers = [], env = {}, tty = true } = {}) => {
  // NODE_PATH: a copy of the tools outside the workspace (mini_) reads update files with this checkout's electron-updater
  const full = { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: path.join(scratch, 'tmp'), NODE_PATH: path.join(app, 'node_modules'), ...env }
  if (!tty) {
    const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: full, input: `${answers.join('\n')}\n` })
    return { code: r.status, out: r.stdout + r.stderr }
  }
  const r = spawnSync('python3', ['-c', PTY, JSON.stringify([process.execPath, script, ...args]), JSON.stringify(answers)], { encoding: 'utf8', env: full })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout)
}
const upload = (args, options) => run(path.join(app, 'scripts/upload.mjs'), args, options)

const sha512 = (bytes) => createHash('sha512').update(bytes).digest('base64')
// A release's packages and update files as electron-builder writes them
function release(dir, { prefix = 'slandr-test', version = '0.9.81', releaseDate = new Date(Date.now() - 3600000).toISOString() } = {}) {
  mkdirSync(dir, { recursive: true })
  const exe = randomBytes(300_000), appImage = randomBytes(200_000), deb = randomBytes(100_000)
  writeFileSync(path.join(dir, `${prefix}-${version}-setup.exe`), exe)
  writeFileSync(path.join(dir, `${prefix}-${version}-setup.exe.blockmap`), randomBytes(500))
  writeFileSync(path.join(dir, `${prefix}-${version}-x86_64.AppImage`), appImage)
  writeFileSync(path.join(dir, `${prefix}-${version}-linux-amd64.deb`), deb)
  const yml = (name, bytes, extra = '') => `version: ${version}\nfiles:\n  - url: ${name}\n    sha512: ${sha512(bytes)}\n    size: ${bytes.length}${extra}\npath: ${name}\nsha512: ${sha512(bytes)}\nreleaseDate: '${releaseDate}'\n`
  writeFileSync(path.join(dir, 'latest.yml'), yml(`${prefix}-${version}-setup.exe`, exe, '\n    isAdminRightsRequired: false'))
  writeFileSync(path.join(dir, 'latest-linux.yml'), yml(`${prefix}-${version}-x86_64.AppImage`, appImage, '\n    blockMapSize: 1234'))
  return dir
}
// The source archive of v<version> of the mini tree (below), made with scripts/source/archive.mjs's own code, beside
// its .sha256, with `lock` as its desktop lockfile (as release.yml's source job puts the run's in). Returns its path.
function sourceArchive(dir, version, { lock = null } = {}) {
  mkdirSync(dir, { recursive: true })
  const repo = mini_()
  const a = makeArchive({ repo, ref: `v${version}`, paths: parsePaths(readFileSync(path.join(repo, 'scripts/source/paths.json'), 'utf8')), extra: lock ? [{ path: LOCK, buf: Buffer.from(lock) }] : [] })
  writeFileSync(path.join(dir, a.name), a.buf)
  writeFileSync(path.join(dir, `${a.name}.sha256`), `${a.sha256}  ${a.name}\n`)
  return path.join(dir, a.name)
}
// A forged one (fix round 1, A-S2): what archive.mjs's would say of itself (SOURCE-INFO.txt first, the tag and the
// commit it names), around a file of its own, beside its .sha256. Returns its path.
function forgedSource(dir, version, { tag = `v${version}`, commit = 'c'.repeat(40), lock = null } = {}) {
  mkdirSync(dir, { recursive: true })
  const name = `slandr-${version}-source.tar.gz`
  const info = `Slandr ${version}: the source of what was handed out\n\nVersion: ${version}\nTag: ${tag}\nCommit: ${commit}\nDate: 2026-12-09T12:00:00-07:00\nLicence: AGPL-3.0-only\n\nEvery file here is byte for byte the file at that commit.\n`
  const buf = gzip(writeTar([{ path: `slandr-${version}/SOURCE-INFO.txt`, buf: Buffer.from(info), mode: 0o644 }, { path: `slandr-${version}/README.md`, buf: randomBytes(64), mode: 0o644 }, ...(lock ? [{ path: `slandr-${version}/${LOCK}`, buf: Buffer.from(lock), mode: 0o644 }] : [])], 1765300000))
  writeFileSync(path.join(dir, name), buf)
  writeFileSync(path.join(dir, `${name}.sha256`), `${createHash('sha256').update(buf).digest('hex')}  ${name}\n`)
  return path.join(dir, name)
}
const fresh = (name) => { const d = path.join(scratch, name); rmSync(d, { recursive: true, force: true }); return d }
// The test keys, copied out of the checkout (scratch/tkeys, its own record beside them)
const key = (role) => {
  const dir = path.join(scratch, 'tkeys'), file = path.join(dir, `TEST-ONLY-slandr-update-${role}.key`)
  if (!existsSync(file)) { mkdirSync(dir, { recursive: true }); cpSync(testKeyFile(role), file) }
  return file
}
const record = () => JSON.parse(readFileSync(path.join(scratch, 'tkeys', 'slandr-update-signed.json'), 'utf8')).signed
// A release run's artifacts as gh run download makes them, for the stand-in gh (GH_STANDIN)
function artifacts(from, name) {
  const dir = fresh(name)
  for (const [artifact, test] of [['desktop-windows-latest', (n) => /setup\.exe|^latest\.yml$/.test(n)], ['desktop-ubuntu-latest', (n) => /AppImage|\.deb$|^latest-linux\.yml$/.test(n)]]) {
    mkdirSync(path.join(dir, artifact), { recursive: true })
    for (const n of readdirSync(from).filter(test)) cpSync(path.join(from, n), path.join(dir, artifact, n))
  }
  // (1.0.0: the staged lockfile beside the packages, desktop-lock/, as package.mjs leaves it in apps/dist)
  for (const artifact of ['desktop-windows-latest', 'desktop-ubuntu-latest']) {
    mkdirSync(path.join(dir, artifact, 'desktop-lock'))
    writeFileSync(path.join(dir, artifact, 'desktop-lock', 'package-lock.json'), RUN_LOCK)
  }
  return dir
}
const RUN_LOCK = '{\n  "name": "slandr",\n  "lockfileVersion": 3,\n  "packages": {}\n}\n'
const listing = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : [])

before(() => {
  if (skip) return
  scratch = mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-upload-test-'))
  mkdirSync(path.join(scratch, 'tmp'))
  // Stand-ins for ssh and scp: "host" is this machine, so the remote path runs for real here
  bin = path.join(scratch, 'bin')
  mkdirSync(bin)
  // (FAIL_RE: a command matching it fails as a dropped connection does, exit 255; fix round 2, A2-B1)
  // (SLOW_RE: a command matching it waits SLOW_S seconds first, as a slow link does; fix round 3, A3-S2; or after it
  // runs with SLOW_WHEN=after, as a command that reached the server before Ctrl-C does, fix round 4; INT_255: a SIGINT
  // while it waits ends it with 255, as OpenSSH's does)
  // (DOWN_RE: a command matching it runs, then the connection drops and stays down while DOWN_FILE is there, every
  // later command 255, or without DOWN_FILE comes back at once; fix round 5, A5 N2)
  writeFileSync(path.join(bin, 'ssh'), '#!/bin/bash\nwhile [[ "$1" == -* ]]; do shift; [[ "$1" != -* ]] && shift; done\nshift\necho "$*" >> "$(dirname "$0")/ssh.log"\n[[ -n "$INT_255" ]] && trap \'echo "Killed by signal 2." >&2; exit 255\' INT\nif [[ -n "$FAIL_RE" ]] && printf "%s" "$*" | grep -qE "$FAIL_RE"; then echo "Connection reset (stand-in)" >&2; exit 255; fi\nif [[ -n "$DOWN_FILE" && -e "$DOWN_FILE" ]]; then echo "Connection refused (stand-in)" >&2; exit 255; fi\nif [[ -n "$DOWN_RE" ]] && printf "%s" "$*" | grep -qE "$DOWN_RE"; then PATH="$(dirname "$0")/remote:$PATH" bash -c "$*"; [[ -n "$DOWN_FILE" ]] && : > "$DOWN_FILE"; echo "Connection reset (stand-in)" >&2; exit 255; fi\nif [[ -n "$SLOW_RE" ]] && printf "%s" "$*" | grep -qE "$SLOW_RE"; then\n  if [[ "$SLOW_WHEN" == after ]]; then PATH="$(dirname "$0")/remote:$PATH" bash -c "$*"; st=$?; sleep "${SLOW_S:-3}"; exit $st; fi\n  sleep "${SLOW_S:-3}"\nfi\nPATH="$(dirname "$0")/remote:$PATH" exec bash -c "$*"\n')
  // The server's clock: this one's, REMOTE_CLOCK_OFFSET seconds off
  mkdirSync(path.join(bin, 'remote'))
  writeFileSync(path.join(bin, 'remote', 'date'), '#!/bin/bash\nif [[ "$*" == "-u +%s" ]]; then echo $(( $(/bin/date -u +%s) + ${REMOTE_CLOCK_OFFSET:-0} )); else exec /bin/date "$@"; fi\n')
  chmodSync(path.join(bin, 'remote', 'date'), 0o755)
  // The server's mkdir: one of a path matching MKDIR_FAIL_RE fails (fix round 5, A5 N2)
  writeFileSync(path.join(bin, 'remote', 'mkdir'), '#!/bin/bash\nif [[ -n "$MKDIR_FAIL_RE" ]] && printf "%s" "${@: -1}" | grep -qE "$MKDIR_FAIL_RE"; then echo "mkdir: Permission denied (stand-in)" >&2; exit 1; fi\nexec /bin/mkdir "$@"\n')
  chmodSync(path.join(bin, 'remote', 'mkdir'), 0o755)
  // gh: run view says GH_HEAD_SHA, GH_STATUS, GH_CONCLUSION and GH_WORKFLOW (by default release.yml's name); run
  // download copies GH_STANDIN/<artifact>
  // (--feed, 1.0.0: repo view says GH_REPO, or fails with GH_REPO_FAIL; api lists the releases in GH_RELEASES, says
  // the repository is private with GH_PRIVATE, and gives an asset's bytes from GH_ASSETS/<id>)
  const feedGh = [
    'if [[ "$1 $2" == "repo view" ]]; then [[ -n "$GH_REPO_FAIL" ]] && { echo "none of the git remotes point to a known GitHub host (stand-in)" >&2; exit 1; }; repo="$GH_REPO"; [[ -z "$repo" ]] && repo=slandrhq/slandr; echo "{\\"nameWithOwner\\":\\"$repo\\"}"; exit 0; fi',
    'if [[ "$1 $2" == "api -H" ]]; then cat "$GH_ASSETS/$(basename "$4")"; exit $?; fi',
    'if [[ "$1" == api && "$2" == *"/releases?per_page=100" ]]; then cat "$GH_RELEASES"; exit $?; fi',
    'if [[ "$1" == api && "$2" == repos/* ]]; then p="$GH_PRIVATE"; [[ -z "$p" ]] && p=false; echo "{\\"private\\":$p}"; exit 0; fi',
  ].join('\n')
  const releaseWorkflow = /^name: (.+)$/m.exec(readFileSync(path.join(here, '../../../.github/workflows/release.yml'), 'utf8'))[1]
  writeFileSync(path.join(bin, 'gh'), '#!/bin/bash\necho "$*" >> "$(dirname "$0")/gh.log"\n' + feedGh + '\nif [[ "$1 $2" == "run view" ]]; then echo "{\\"headSha\\":\\"$GH_HEAD_SHA\\",\\"status\\":\\"${GH_STATUS:-completed}\\",\\"conclusion\\":\\"${GH_CONCLUSION:-success}\\",\\"workflowName\\":\\"${GH_WORKFLOW-'+releaseWorkflow+'}\\"}"; exit 0; fi\nif [[ "$1 $2" == "run download" && "$4" == -n && "$6" == -D ]]; then mkdir -p "$7" && cp -r "$GH_STANDIN/$5/." "$7/"; exit $?; fi\nexit 1\n')
  chmodSync(path.join(bin, 'gh'), 0o755)
  writeFileSync(path.join(bin, 'scp'), '#!/bin/bash\nargs=(); for a in "$@"; do [[ "$a" == -* ]] || args+=("$a"); done\nlast=${args[-1]}; unset "args[${#args[@]}-1]"\ncp -- "${args[@]}" "${last#*:}"\n')
  chmodSync(path.join(bin, 'ssh'), 0o755)
  chmodSync(path.join(bin, 'scp'), 0o755)
})
after(() => { if (scratch) rmSync(scratch, { recursive: true, force: true }) })

test('without --key or --unsigned nothing goes up', { skip }, () => {
  const from = release(fresh('r-nokey')), to = fresh('f-nokey')
  const r = upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81'])
  assert.equal(r.code, 1)
  assert.match(r.out, /the update files need a signature: --key/)
  assert.deepEqual(listing(to), [])
})

test('a test release signed with the test key: each update file has its signature, and --check accepts the folder', { skip }, () => {
  const from = release(fresh('r-ok')), to = fresh('f-ok')
  const r = upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] })
  assert.equal(r.code, 0, r.out)
  assert.equal(r.asked, 1)
  assert.ok(!r.out.includes(PASS), 'the passphrase is never echoed')
  assert.deepEqual(listing(to), ['desktop.json', 'latest-linux.yml', 'latest-linux.yml.sig', 'latest.yml', 'latest.yml.sig',
    'slandr-test-0.9.81-linux-amd64.deb', 'slandr-test-0.9.81-setup.exe', 'slandr-test-0.9.81-setup.exe.blockmap', 'slandr-test-0.9.81-x86_64.AppImage'])
  for (const file of ['latest.yml', 'latest-linux.yml']) {
    assert.deepEqual(readFileSync(path.join(to, file)), readFileSync(path.join(from, file)), `${file} goes up byte for byte`)
    const result = verify({ file, yml: readFileSync(path.join(to, file)), sig: readFileSync(path.join(to, `${file}.sig`)), keys })
    assert.equal(result.ok, true, file)
    assert.equal(result.key, keys[0].id)
  }
  assert.ok(!listing(to).some((n) => n.startsWith('.upload-')), 'no temporary names left')
  const check = upload(['--to', to, '--check', '--variant', 'test'])
  assert.equal(check.code, 0, check.out)
  assert.match(check.out, /latest\.yml: 0\.9\.81, signed with key b58bf37a43582787 \(current\)/)
  assert.match(check.out, /Every update file there would be accepted/)
})

test('--check fails after one changed byte in the live update file, a swapped package, a missing signature or a replaced one', { skip }, () => {
  const from = release(fresh('r-check')), to = fresh('f-check')
  assert.equal(upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] }).code, 0)
  const live = path.join(to, 'latest.yml'), good = readFileSync(live)
  const flipped = Buffer.from(good); flipped[30] ^= 1
  writeFileSync(live, flipped)
  let r = upload(['--to', to, '--check', '--variant', 'test'])
  assert.equal(r.code, 1)
  assert.match(r.out, /latest\.yml: REFUSED, bad-signature/)
  writeFileSync(live, good)
  // The update file signed and untouched, but the package swapped: the signature holds, the download wouldn't
  const exe = path.join(to, 'slandr-test-0.9.81-setup.exe')
  const original = readFileSync(exe)
  writeFileSync(exe, randomBytes(original.length))
  r = upload(['--to', to, '--check', '--variant', 'test'])
  assert.equal(r.code, 1)
  assert.match(r.out, /latest\.yml: signed, but the download would fail: slandr-test-0\.9\.81-setup\.exe's sha512 in the folder isn't the one in latest\.yml/)
  writeFileSync(exe, original)
  rmSync(path.join(to, 'latest-linux.yml.sig'))
  r = upload(['--to', to, '--check', '--variant', 'test'])
  assert.equal(r.code, 1)
  assert.match(r.out, /latest-linux\.yml: REFUSED, unsigned/)
  // Real apps trust neither test key: the same folder checked as a release fails (the placeholder, today)
  r = upload(['--to', to, '--check'])
  assert.equal(r.code, 1)
  assert.match(r.out, /latest\.yml: REFUSED, unknown-key/)
})

test('a package here that doesn\'t match its update file stops the upload before anything is sent', { skip }, () => {
  const from = release(fresh('r-mismatch')), to = fresh('f-mismatch')
  writeFileSync(path.join(from, 'slandr-test-0.9.81-x86_64.AppImage'), randomBytes(200_000))
  const r = upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] })
  assert.equal(r.code, 1)
  assert.match(r.out, /slandr-test-0\.9\.81-x86_64\.AppImage's sha512 here isn't the one in latest-linux\.yml/)
  assert.equal(r.asked, 0, 'stopped before the passphrase')
  assert.deepEqual(listing(to), [])
  // A size that differs, and a package the file names that isn't here
  const from2 = release(fresh('r-mismatch2'))
  const exeYml = path.join(from2, 'latest.yml'), text = readFileSync(exeYml, 'utf8')
  writeFileSync(exeYml, text.replace(/size: 300000/, 'size: 300001'))
  let r2 = upload(['--to', to, '--from', from2, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] })
  assert.equal(r2.code, 1)
  assert.match(r2.out, /slandr-test-0\.9\.81-setup\.exe is 300000 bytes here, latest\.yml says 300001/)
  writeFileSync(exeYml, text.replace("path: ", `  - url: other.exe\n    sha512: ${sha512(Buffer.from('x'))}\n    size: 1\npath: `))
  r2 = upload(['--to', to, '--from', from2, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] })
  assert.equal(r2.code, 1)
  assert.match(r2.out, /other\.exe isn't here/)
  writeFileSync(exeYml, text.replace("path: ", `  - url: ../../etc/passwd\n    sha512: ${sha512(Buffer.from('x'))}\n    size: 1\npath: `))
  r2 = upload(['--to', to, '--from', from2, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] })
  assert.equal(r2.code, 1)
  assert.match(r2.out, /names "\.\.\/\.\.\/etc\/passwd", which isn't a package in this folder/)
  assert.deepEqual(listing(to), [])
})

test('a wrong passphrase, a passphrase from a pipe, a key that isn\'t a key: refused, nothing sent', { skip }, () => {
  const from = release(fresh('r-pass')), to = fresh('f-pass')
  let r = upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: ['not it at all'] })
  assert.equal(r.code, 1)
  assert.match(r.out, /That passphrase doesn't open this key/)
  r = upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS], tty: false })
  assert.equal(r.code, 1)
  assert.match(r.out, /The passphrase is asked from a terminal, never a pipe/)
  const pem = path.join(scratch, 'key.pem')
  writeFileSync(pem, openKey(readFileSync(testKeyFile('current'), 'utf8'), PASS).export({ format: 'pem', type: 'pkcs8' }))
  r = upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', pem], { answers: [PASS] })
  assert.equal(r.code, 1)
  assert.match(r.out, /not an update key made by scripts\/update-key\.mjs/)
  assert.deepEqual(listing(to), [])
})

const VERSION = JSON.parse(readFileSync(path.join(app, 'package.json'), 'utf8')).version
test('a release signs only with the current key of src/updateKeys.js: the placeholder, a stranger and the next key refused', { skip }, () => {
  const from = release(fresh('r-release'), { prefix: 'slandr', version: VERSION }), to = fresh('f-release')
  // This checkout: a signed release only from its run, and only from a clean clone at its tag
  let r = upload(['--to', to, '--from', from, '--key', key('current')], { answers: [PASS] })
  assert.equal(r.code, 1)
  assert.match(r.out, /a signed release takes its packages from its release run: --run <id>/)
  r = upload(['--to', to, '--run', '1', '--key', key('current')], { answers: [PASS] })
  assert.equal(r.code, 1)
  assert.match(r.out, /a release key signs only from a clean clone at v\d+\.\d+\.\d+, the release's tag/)
  assert.equal(r.asked, 0)
  // A copy of the tool whose updateKeys.js is the test keys, as if they were the ceremony's, at its tag
  const { tool, env } = miniRun(from, 'a-release')
  const next = run(tool, ['--to', to, '--run', '42', '--key', key('next')], { answers: [PASS], env })
  assert.equal(next.code, 1)
  assert.match(next.out, /this key \(89258f5a49cc9e70\) isn't the one the app trusts: src\/updateKeys\.js's current is b58bf37a43582787/)
  const ok = run(tool, ['--to', to, '--run', '42', '--key', key('current')], { answers: [PASS], env })
  assert.equal(ok.code, 0, ok.out)
  assert.match(ok.out, /downloading desktop-windows-latest from run 42/)
  assert.ok(listing(to).includes('latest.yml.sig'))
  assert.equal(run(tool, ['--to', to, '--check']).code, 0)
})

let miniTree
// A copy of the release tools with the test keys in updateKeys.js, committed and tagged at its version, as a fresh
// clone at the release's tag would be
function mini_() {
  if (miniTree) return miniTree
  miniTree = path.join(scratch, 'mini')
  const desk = path.join(miniTree, 'apps/desktop')
  for (const part of ['scripts', 'src', 'test/fixtures', 'package.json', 'electron-builder.yml']) cpSync(path.join(app, part), path.join(desk, part), { recursive: true })
  // (and the source's code, which upload.mjs runs from scripts/source to check an archive, 1.0.0)
  for (const part of ['lib', 'archive.mjs', 'paths.json']) cpSync(path.join(app, '../../scripts/source', part), path.join(miniTree, 'scripts/source', part), { recursive: true })
  mkdirSync(path.join(miniTree, 'apps/client'), { recursive: true })
  writeFileSync(path.join(miniTree, 'apps/client/index.html'), '<!doctype html><title>Slandr</title>\n')
  writeFileSync(path.join(miniTree, 'package.json'), `${JSON.stringify({ name: 'slandr', private: true, version: VERSION, license: 'AGPL-3.0-only' }, null, 2)}\n`)
  writeFileSync(path.join(desk, 'src/updateKeys.js'), keysModule(keys, 'test copy'))
  const git = (...args) => assert.equal(spawnSync('git', ['-C', miniTree, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' }).status, 0, args.join(' '))
  git('init', '-q'); git('add', 'apps', 'scripts', 'package.json'); git('commit', '-qm', 'the release'); git('tag', `v${VERSION}`)
  // (the test builds' versions below, tagged at the same commit, so their archives can be made again here)
  for (const v of ['0.9.70', '0.9.80', '0.9.81', '0.9.82', '0.9.83']) git('tag', `v${v}`)
  return miniTree
}
const miniHead = () => spawnSync('git', ['-C', mini_(), 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim()
/** The mini tool, and the stand-in gh's settings for a run of `from`'s packages that built its commit. */
// The run's source artifact too (1.0.0), made from the mini tree's commit, unless `source` is false
const miniRun = (from, name, env = {}, { source = true } = {}) => {
  const standIn = artifacts(from, `gh-${name}`)
  if (source) sourceArchive(path.join(standIn, 'source'), VERSION, { lock: RUN_LOCK })
  return { tool: path.join(mini_(), 'apps/desktop/scripts/upload.mjs'), env: { GH_STANDIN: standIn, GH_HEAD_SHA: miniHead(), ...env } }
}

test('package.mjs refuses a real build whose updateKeys.js holds a test key', { skip }, () => {
  const r = spawnSync(process.execPath, [path.join(mini_(), 'apps/desktop/scripts/package.mjs'), '--linux'], { encoding: 'utf8' })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /A release build trusts the update keys in src\/updateKeys\.js, and it holds a test key from test\/fixtures\//)
  assert.ok(!existsSync(path.join(miniTree, 'apps/dist/desktop-staging')), 'nothing staged')
})

test('over SSH: the update files go up under temporary names and are renamed into place in one command; --check reads them back', { skip }, () => {
  const version = VERSION
  const from = release(fresh('r-ssh'), { prefix: 'slandr', version }), to = fresh('f-ssh')
  mkdirSync(to)
  const { tool, env } = miniRun(from, 'ssh')
  rmSync(path.join(bin, 'ssh.log'), { force: true })
  const r = run(tool, ['--to', `eric@example.invalid:${to}`, '--run', '42', '--key', key('current')], { answers: [PASS], env })
  assert.equal(r.code, 0, r.out)
  const log = readFileSync(path.join(bin, 'ssh.log'), 'utf8')
  const swap = log.split('\n').find((l) => l.includes('mv -f --') && l.includes("'latest.yml'"))
  assert.match(swap, /mv -f -- '\.upload-[0-9a-f]{12}\.latest\.yml' 'latest\.yml' && mv -f -- '\.upload-[0-9a-f]{12}\.latest\.yml\.sig' 'latest\.yml\.sig' && mv -f -- '\.upload-[0-9a-f]{12}\.latest-linux\.yml' 'latest-linux\.yml' && mv -f -- '\.upload-[0-9a-f]{12}\.latest-linux\.yml\.sig' 'latest-linux\.yml\.sig'/)
  assert.ok(log.indexOf(swap) > log.indexOf(`${version}-setup.exe`), 'after the packages')
  // The archive itself under temporary names, renamed into place (fix round 1, A-S3: never half a copy under its name)
  assert.match(log, new RegExp(`mv -f -- '\\.upload-[0-9a-f]{12}\\.slandr-${version.replace(/\./g, '\\.')}-source\\.tar\\.gz' 'slandr-${version.replace(/\./g, '\\.')}-source\\.tar\\.gz' && mv -f -- '\\.upload-[0-9a-f]{12}\\.slandr-${version.replace(/\./g, '\\.')}-source\\.tar\\.gz\\.sha256'`))
  // The source before them (1.0.0): its index's three files renamed into place together in source/, in one command
  const sourceSwap = log.split('\n').find((l) => l.includes('mv -f --') && l.includes("'index.json'"))
  assert.match(sourceSwap, /\/source' && chmod a\+r -- .* && mv -f -- '\.upload-[0-9a-f]{12}\.index\.json' 'index\.json' && mv -f -- '\.upload-[0-9a-f]{12}\.SHA256SUMS' 'SHA256SUMS' && mv -f -- '\.upload-[0-9a-f]{12}\.index\.html' 'index\.html'$/)
  assert.ok(log.indexOf(sourceSwap) < log.indexOf(`${version}-setup.exe`), 'the source before the packages')
  assert.deepEqual(listing(path.join(to, 'source')), ['SHA256SUMS', 'index.html', 'index.json', `slandr-${version}-source.tar.gz`, `slandr-${version}-source.tar.gz.sha256`])
  assert.ok(!listing(to).some((n) => n.startsWith('.upload-')))
  const check = run(tool, ['--to', `eric@example.invalid:${to}`, '--check', '--web', 'none'])
  assert.equal(check.code, 0, check.out)
  assert.match(log + readFileSync(path.join(bin, 'ssh.log'), 'utf8'), /sha512sum --/)
  assert.match(check.out, new RegExp(`source: slandr-${VERSION.replace(/\./g, '\\.')}-source\\.tar\\.gz, \\d+ bytes, sha256 [0-9a-f]{64}, in index\\.json and SHA256SUMS`))
  assert.match(readFileSync(path.join(bin, 'ssh.log'), 'utf8'), /for f in 'source\/slandr-[^']*'; do if \[ -f "\$f" \]; then stat -c '%s %n' -- "\$f" && sha256sum -- "\$f" \|\| exit 5/)
  // --resign with --to written another way (a trailing slash): the folder the record has is named (fix round 2)
  const slip = run(tool, ['--to', `eric@example.invalid:${to}/`, '--resign', '--key', key('current')], { answers: [PASS], env })
  assert.equal(slip.code, 1, slip.out)
  assert.match(slip.out, new RegExp(`has no record of signing latest\\.yml for eric@example\\.invalid:${to}/: .* It has latest\\.yml signed for [^\\n]*eric@example\\.invalid:${to}(,|:)`))
  assert.equal(slip.asked, 0)
  // A changed byte in the live file, checked over SSH
  const live = path.join(to, 'latest-linux.yml')
  writeFileSync(live, readFileSync(live, 'utf8').replace('size: 200000', 'size: 200001'))
  const bad = run(tool, ['--to', `eric@example.invalid:${to}`, '--check', '--web', 'none'])
  assert.equal(bad.code, 1)
  assert.match(bad.out, /latest-linux\.yml: REFUSED, bad-signature/)
})

test('--resign: a new time, the update files unchanged byte for byte; refused for a file it didn\'t sign or packages that changed', { skip }, () => {
  const from = release(fresh('r-resign')), to = fresh('f-resign')
  assert.equal(upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] }).code, 0)
  const ymlBefore = readFileSync(path.join(to, 'latest.yml'))
  const before = verify({ file: 'latest.yml', yml: ymlBefore, sig: readFileSync(path.join(to, 'latest.yml.sig')), keys })
  const dry = upload(['--to', to, '--resign', '--variant', 'test', '--key', key('current'), '--dry-run'], { answers: [PASS] })
  assert.equal(dry.code, 0, dry.out)
  assert.equal(verify({ file: 'latest.yml', yml: ymlBefore, sig: readFileSync(path.join(to, 'latest.yml.sig')), keys }).signedAt, before.signedAt, 'a dry run changes nothing')
  const r = upload(['--to', to, '--resign', '--variant', 'test', '--key', key('current')], { answers: [PASS] })
  assert.equal(r.code, 0, r.out)
  // fix round 2: which files and versions, before the passphrase; and the clock as far as a local folder can say
  assert.match(r.out, /Signing .*f-resign's update files again: latest\.yml 0\.9\.81 \(last signed [^)]+\), latest-linux\.yml 0\.9\.81 \(last signed [^)]+\)\r?\n/)
  assert.ok(r.out.indexOf('update files again: latest.yml 0.9.81') < r.out.indexOf('Passphrase for'), 'which versions, before the passphrase')
  assert.match(r.out, /f-resign is on this computer, so its clock is checked only against the update files' releaseDate: not before it/)
  const after = verify({ file: 'latest.yml', yml: readFileSync(path.join(to, 'latest.yml')), sig: readFileSync(path.join(to, 'latest.yml.sig')), keys })
  assert.equal(after.ok, true)
  assert.ok(Date.parse(after.signedAt) > Date.parse(before.signedAt))
  assert.deepEqual(readFileSync(path.join(to, 'latest.yml')), ymlBefore)
  assert.equal(upload(['--to', to, '--check', '--variant', 'test']).code, 0)
  // Someone else's update file in the folder: never signed here
  writeFileSync(path.join(to, 'latest.yml'), readFileSync(path.join(to, 'latest.yml'), 'utf8').replace('0.9.81', '0.9.99'))
  const theirs = upload(['--to', to, '--resign', '--variant', 'test', '--key', key('current')], { answers: [PASS] })
  assert.equal(theirs.code, 1)
  assert.match(theirs.out, /the folder's latest\.yml isn't the one last signed for it \(0\.9\.81, signed /)
  writeFileSync(path.join(to, 'latest.yml'), ymlBefore)
  // A package swapped under a good signature
  writeFileSync(path.join(to, 'slandr-test-0.9.81-x86_64.AppImage'), randomBytes(200_000))
  const swapped = upload(['--to', to, '--resign', '--variant', 'test', '--key', key('current')], { answers: [PASS] })
  assert.equal(swapped.code, 1)
  assert.match(swapped.out, /latest-linux\.yml: slandr-test-0\.9\.81-x86_64\.AppImage's sha512 in the folder isn't the one/)
})

// Fix round 1 (C-SHOULD 1): --resign signs again only what it last signed for that folder
test('--resign refuses an older, genuinely signed release put back in the folder, and a folder it never signed', { skip }, () => {
  const to = fresh('f-putback')
  assert.equal(upload(['--to', to, '--from', release(fresh('r-pb1'), { version: '0.9.81' }), '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] }).code, 0)
  const old = Object.fromEntries(['latest.yml', 'latest.yml.sig', 'latest-linux.yml', 'latest-linux.yml.sig'].map((n) => [n, readFileSync(path.join(to, n))]))
  assert.equal(upload(['--to', to, '--from', release(fresh('r-pb2'), { version: '0.9.82' }), '--variant', 'test', '--version', '0.9.82', '--key', key('current')], { answers: [PASS] }).code, 0)
  const mine = record().filter((e) => e.to === to)
  assert.deepEqual(mine.map((e) => [e.file, e.version]), [['latest.yml', '0.9.81'], ['latest-linux.yml', '0.9.81'], ['latest.yml', '0.9.82'], ['latest-linux.yml', '0.9.82']])
  assert.equal(mine[2].sha256, createHash('sha256').update(readFileSync(path.join(to, 'latest.yml'))).digest('hex'))
  // whoever holds the folder puts 0.9.81's files back (its packages are still there, --keep 3): signed, matching
  for (const [n, b] of Object.entries(old)) writeFileSync(path.join(to, n), b)
  assert.equal(upload(['--to', to, '--check', '--variant', 'test']).code, 0, 'a genuine signature over matching packages')
  const r = upload(['--to', to, '--resign', '--variant', 'test', '--key', key('current')], { answers: [PASS] })
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /the folder's latest\.yml isn't the one last signed for it \(0\.9\.82, signed .*\): it may be an older signed release put back/)
  assert.equal(r.asked, 0, 'before the passphrase')
  assert.deepEqual(readFileSync(path.join(to, 'latest.yml.sig')), old['latest.yml.sig'], 'nothing signed')
  // a folder this key's record has never signed
  const other = release(fresh('f-never'))
  const current = openKey(readFileSync(testKeyFile('current'), 'utf8'), PASS)
  for (const file of ['latest.yml', 'latest-linux.yml']) writeFileSync(path.join(other, `${file}.sig`), sign({ file, yml: readFileSync(path.join(other, file)), privateKey: current }))
  const never = upload(['--to', other, '--resign', '--variant', 'test', '--key', key('current')], { answers: [PASS] })
  assert.equal(never.code, 1)
  assert.match(never.out, /has no record of signing latest\.yml for .*f-never: --resign signs again only what this tool last signed there/)
  assert.match(never.out, /It has latest\.yml signed for [^\n]*f-putback[^\n]*: is --to written the same way\?/, 'the folders it does have (fix round 2)')
  // a key in a Git checkout has nowhere to keep its record
  const inRepo = upload(['--to', other, '--resign', '--variant', 'test', '--key', testKeyFile('current')], { answers: [PASS] })
  assert.equal(inRepo.code, 1)
  assert.match(inRepo.out, /is inside a Git checkout .*: what a key signed is written down beside it, and that never goes in a repository/)
})

test('a folder signed minutes ahead of this computer\'s clock: wait; one signed on a clock years ahead: signed over', { skip }, () => {
  const from = release(fresh('r-clock')), to = fresh('f-clock')
  release(to)
  cpSync(path.join(from, 'latest.yml'), path.join(to, 'latest.yml'))
  const current = openKey(readFileSync(testKeyFile('current'), 'utf8'), PASS)
  const soon = new Date(Date.now() + 10 * 60000).toISOString()
  writeFileSync(path.join(to, 'latest.yml.sig'), sign({ file: 'latest.yml', yml: readFileSync(path.join(to, 'latest.yml')), privateKey: current, signedAt: soon }))
  let r = upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] })
  assert.equal(r.code, 1)
  assert.match(r.out, new RegExp(`the folder's latest\\.yml\\.sig was signed at ${soon.replace(/\./g, '\\.')}, not before this computer's time .*Wait until`))
  assert.equal(readFileSync(path.join(to, 'latest.yml.sig'), 'utf8').includes(soon), true, 'left as it was')
  // a signature from a clock that was wrong by years: an app's newest is never past its own time, so this one is taken
  writeFileSync(path.join(to, 'latest.yml.sig'), sign({ file: 'latest.yml', yml: readFileSync(path.join(to, 'latest.yml')), privateKey: current, signedAt: '2099-01-01T00:00:00.000Z' }))
  r = upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] })
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /the folder's latest\.yml\.sig is dated 2099-01-01T00:00:00\.000Z, after this computer's time: it was signed on a clock that was wrong/)
  assert.doesNotMatch(readFileSync(path.join(to, 'latest.yml.sig'), 'utf8'), /2099/)
})

// Fix round 1 (R-SHOULD 2, C-SHOULD 3): no signature from a clock that's off
test('the clock: refused more than 10 minutes off the server\'s, before the update file\'s releaseDate, or 30 days after it', { skip }, () => {
  const to = fresh('f-skew')
  mkdirSync(to)
  const from = release(fresh('r-skew'), { prefix: 'slandr', version: VERSION })
  const { tool, env } = miniRun(from, 'skew')
  for (const [offset, ok] of [[-(11 * 60), false], [11 * 60, false], [4 * 60, true]]) {
    const r = run(tool, ['--to', `eric@example.invalid:${to}`, '--run', '42', '--key', key('current'), '--dry-run'], { answers: [PASS], env: { ...env, REMOTE_CLOCK_OFFSET: String(offset) } })
    if (ok) { assert.equal(r.code, 0, r.out); continue }
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, new RegExp(`this computer's clock is \\d+ s ${offset < 0 ? 'ahead of' : 'behind'} eric@example\\.invalid's, more than 10 minutes`))
    assert.equal(r.asked, 0, 'before the passphrase')
  }
  // A local folder (a test build's): the update file's releaseDate is the clock to agree with
  for (const [when, said] of [[Date.now() + 3600000, /this computer's time .* is before .*latest\.yml's releaseDate/], [Date.now() - 31 * 86400000, /latest\.yml was built on .*, more than 30 days ago/]]) {
    const r = upload(['--to', fresh('f-date'), '--from', release(fresh('r-date'), { releaseDate: new Date(when).toISOString() }), '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] })
    assert.equal(r.code, 1)
    assert.match(r.out, said)
    assert.equal(r.asked, 0)
    // a folder the feed hasn't signed: --resign is the way to keep a live one fresh
    if (when < Date.now()) assert.match(r.out, /A release goes up within days of its build \(--resign keeps a live one fresh\)/)
  }
  // --resign into a local folder (fix round 2): refused before the update files' releaseDate
  const ahead = release(fresh('f-rdate'), { releaseDate: new Date(Date.now() + 2 * 3600000).toISOString() })
  const current = openKey(readFileSync(testKeyFile('current'), 'utf8'), PASS)
  key('current')
  const recordFile = path.join(scratch, 'tkeys', 'slandr-update-signed.json')
  const kept = existsSync(recordFile) ? JSON.parse(readFileSync(recordFile, 'utf8')) : { signed: [] }
  for (const file of ['latest.yml', 'latest-linux.yml']) {
    const yml = readFileSync(path.join(ahead, file)), sig = sign({ file, yml, privateKey: current })
    writeFileSync(path.join(ahead, `${file}.sig`), sig)
    kept.signed.push({ to: ahead, file, sha256: createHash('sha256').update(yml).digest('hex'), version: '0.9.81', signedAt: JSON.parse(sig).signedAt })
  }
  writeFileSync(recordFile, JSON.stringify(kept))
  const early = upload(['--to', ahead, '--resign', '--variant', 'test', '--key', key('current')], { answers: [PASS] })
  assert.equal(early.code, 1, early.out)
  assert.match(early.out, /this computer's time .* is before latest\.yml's releaseDate .*: is this computer's clock right\? Nothing was signed/)
  assert.equal(early.asked, 0)
  // --unsigned has no time to get wrong
  assert.equal(upload(['--to', fresh('f-date2'), '--from', release(fresh('r-date2'), { releaseDate: new Date(Date.now() - 40 * 86400000).toISOString() }), '--variant', 'test', '--version', '0.9.81', '--unsigned']).code, 0)
})

test('--check: a signature 100 days old warns, one 130 days old is refused (K10-D1)', { skip }, () => {
  const to = fresh('f-age')
  assert.equal(upload(['--to', to, '--from', release(fresh('r-age')), '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] }).code, 0)
  const current = openKey(readFileSync(testKeyFile('current'), 'utf8'), PASS)
  const at = (days) => new Date(Date.now() - days * 86400000).toISOString()
  for (const file of ['latest.yml', 'latest-linux.yml']) writeFileSync(path.join(to, `${file}.sig`), sign({ file, yml: readFileSync(path.join(to, file)), privateKey: current, signedAt: at(100) }))
  let r = upload(['--to', to, '--check', '--variant', 'test'])
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /100 days ago/)
  assert.match(r.out, /over 90 days: This computer says so; upload\.mjs --resign before 120/)
  // …but never slandr.app's bridge once the feed is signed (fix round 2, N-10: --check has no key, so no record to tell)
  assert.match(r.out, /upload\.mjs --resign before 120 \(never slandr\.app's bridge once the feed is signed: it lapses, and a 0\.10\.x app past it downloads Slandr again from slandr\.dev\/app\)/)
  writeFileSync(path.join(to, 'latest.yml.sig'), sign({ file: 'latest.yml', yml: readFileSync(path.join(to, 'latest.yml')), privateKey: current, signedAt: at(130) }))
  r = upload(['--to', to, '--check', '--variant', 'test'])
  assert.equal(r.code, 1)
  assert.match(r.out, /latest\.yml: REFUSED, signed 130 days ago, past 120 \(upload\.mjs --resign; never slandr\.app's bridge once the feed is signed: it lapses, and a 0\.10\.x app past it downloads Slandr again from slandr\.dev\/app\)/)
  // --resign refreshes it
  assert.equal(upload(['--to', to, '--resign', '--variant', 'test', '--key', key('current')], { answers: [PASS] }).code, 0)
  assert.equal(upload(['--to', to, '--check', '--variant', 'test']).code, 0)
})

test('--unsigned: an Install page only, said in capitals; refused over a folder apps update from; a stale signature goes', { skip }, () => {
  const from = release(fresh('r-unsigned')), to = fresh('f-unsigned')
  assert.equal(upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] }).code, 0)
  const signedSig = readFileSync(path.join(to, 'latest.yml.sig'))
  let r = upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--unsigned'])
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /the folder's latest\.yml carries a good signature \(key b58bf37a43582787, .*\): --unsigned would take it off/)
  assert.deepEqual(readFileSync(path.join(to, 'latest.yml.sig')), signedSig, 'left as it was')
  // A signature by a key no app trusts (or none at all) is no reason to stop
  for (const file of ['latest.yml', 'latest-linux.yml']) writeFileSync(path.join(to, `${file}.sig`), sign({ file, yml: readFileSync(path.join(to, file)), privateKey: generateKeyPairSync('ed25519').privateKey }))
  r = upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--unsigned'])
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /THE UPDATE FILES GO UP UNSIGNED/)
  assert.ok(!listing(to).includes('latest.yml.sig') && !listing(to).includes('latest-linux.yml.sig'))
  assert.equal(upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--unsigned', '--key', key('current')]).code, 1)
})

test('a dry run signs and checks in scratch and sends nothing; a test build\'s signatures never go over SSH', { skip }, () => {
  const from = release(fresh('r-dry')), to = fresh('f-dry')
  const r = upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current'), '--dry-run'], { answers: [PASS] })
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /signed latest\.yml with key b58bf37a43582787 at .* \(checked; not sent\)/)
  assert.match(r.out, /would send latest\.yml\.sig/)
  assert.deepEqual(listing(to), [])
  assert.deepEqual(readdirSync(path.join(scratch, 'tmp')).filter((n) => n.startsWith('slandr-upload-')), [], 'its scratch folder is gone')
  const remote = upload(['--to', 'eric@example.invalid:slandr/deploy/desktop', '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')])
  assert.equal(remote.code, 1)
  assert.match(remote.out, /a test build's signatures go to a folder on this machine only/)
})

test('update-key.mjs: a key that opens with its passphrase and the line for updateKeys.js; refuses a checkout, OneDrive, WSL\'s home, an existing file, a short or mismatched passphrase', { skip }, () => {
  const tool = path.join(app, 'scripts/update-key.mjs')
  const home = path.join(scratch, 'home'), keysDir = path.join(scratch, 'keys')
  mkdirSync(home, { recursive: true })
  const env = { HOME: home }
  const passphrase = 'a long passphrase for the test'
  let r = run(tool, ['--out', keysDir, '--name', 'current'], { answers: [passphrase, passphrase], env })
  assert.equal(r.code, 0, r.out)
  assert.equal(r.asked, 2)
  assert.ok(!r.out.includes(passphrase), 'never echoed')
  const file = path.join(keysDir, 'slandr-update-current.key')
  const info = keyFileInfo(readFileSync(file, 'utf8'))
  assert.equal(keyId(openKey(readFileSync(file, 'utf8'), passphrase)), info.id)
  assert.match(r.out, new RegExp(`Object\\.freeze\\(\\{ role: 'current', id: '${info.id}', x: '${info.x}' \\}\\),`))
  assert.doesNotMatch(readFileSync(file, 'utf8'), /PRIVATE KEY/)
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  r = run(tool, ['--out', keysDir, '--name', 'current'], { answers: [passphrase, passphrase], env })
  assert.equal(r.code, 1)
  assert.match(r.out, /is already there: a key is never overwritten/)
  assert.equal(keyFileInfo(readFileSync(file, 'utf8')).id, info.id, 'left as it was')
  r = run(tool, ['--out', path.join(app, 'keys'), '--name', 'next'], { answers: [passphrase, passphrase], env })
  assert.equal(r.code, 1)
  assert.match(r.out, /is inside a Git checkout/)
  assert.equal(r.asked, 0)
  r = run(tool, ['--out', path.join(scratch, 'OneDrive - Candr', 'keys'), '--name', 'next'], { answers: [passphrase, passphrase], env })
  assert.equal(r.code, 1)
  assert.match(r.out, /is in OneDrive/)
  r = run(tool, ['--out', keysDir, '--name', 'next'], { answers: ['short', 'short'], env })
  assert.equal(r.code, 1)
  assert.match(r.out, /shorter than 12 characters/)
  r = run(tool, ['--out', keysDir, '--name', 'next'], { answers: [passphrase, `${passphrase}!`], env })
  assert.equal(r.code, 1)
  assert.match(r.out, /the two passphrases differ; nothing was written/)
  r = run(tool, ['--out', keysDir, '--name', 'next'], { answers: [passphrase, passphrase], env, tty: false })
  assert.equal(r.code, 1)
  assert.match(r.out, /asked from a terminal, never a pipe/)
  assert.deepEqual(listing(keysDir), ['slandr-update-current.key'])
  const wsl = (() => { try { return /microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8')) } catch { return false } })()
  if (wsl) {
    r = run(tool, ['--out', path.join(home, '.slandr-keys'), '--name', 'next'], { answers: [passphrase, passphrase], env })
    assert.equal(r.code, 1)
    assert.match(r.out, /is in WSL's home: make the keys on Windows itself/)
  }
})

// Fix round 1 (C-SHOULD 2): the update file is read as the app reads it, by electron-updater's own parser
test('a releaseNotes block hiding package-like lines over a flow-syntax files list: the packages the app would fetch are checked', { skip }, () => {
  const from = release(fresh('r-yaml')), to = fresh('f-yaml')
  const real = readFileSync(path.join(from, 'slandr-test-0.9.81-x86_64.AppImage'))
  const evil = randomBytes(200_000)
  const name = 'slandr-test-0.9.81-x86_64.AppImage'
  // Codex's example: what the app downloads is the flow-syntax `files` (sha512 of other bytes); what a line reader saw
  // was the block scalar's lines (the real package's sha512). Top-level sha512 under a quoted key, which a line reader
  // doesn't see either.
  const yml = `version: 0.9.81\nfiles: [{url: ${name}, sha512: ${sha512(evil)}, size: ${evil.length}}]\npath: ${name}\n"sha512": ${sha512(evil)}\nreleaseNotes: |\n  - url: ${name}\n    sha512: ${sha512(real)}\n    size: ${real.length}\nreleaseDate: '${new Date(Date.now() - 3600000).toISOString()}'\n`
  writeFileSync(path.join(from, 'latest-linux.yml'), yml)
  const r = upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] })
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /latest-linux\.yml: slandr-test-0\.9\.81-x86_64\.AppImage's sha512 here isn't the one in latest-linux\.yml/)
  assert.equal(r.asked, 0)
  assert.deepEqual(listing(to), [])
  // --check over a folder holding it, signed, with the real package: the download would fail
  const folder = release(fresh('f-yaml-check'))
  writeFileSync(path.join(folder, 'slandr-test-0.9.81-x86_64.AppImage'), real)
  writeFileSync(path.join(folder, 'latest-linux.yml'), yml)
  const current = openKey(readFileSync(testKeyFile('current'), 'utf8'), PASS)
  for (const file of ['latest.yml', 'latest-linux.yml']) writeFileSync(path.join(folder, `${file}.sig`), sign({ file, yml: readFileSync(path.join(folder, file)), privateKey: current }))
  const check = upload(['--to', folder, '--check', '--variant', 'test'])
  assert.equal(check.code, 1, check.out)
  assert.match(check.out, /latest-linux\.yml: signed, but the download would fail: slandr-test-0\.9\.81-x86_64\.AppImage's sha512 in the folder isn't the one in latest-linux\.yml/)
  // the same flow syntax naming the real package is what the app reads too: taken
  writeFileSync(path.join(from, 'latest-linux.yml'), `version: 0.9.81\nfiles: [{url: ${name}, sha512: ${sha512(real)}, size: ${real.length}}]\npath: ${name}\nsha512: ${sha512(real)}\nreleaseDate: '${new Date(Date.now() - 3600000).toISOString()}'\n`)
  const ok = upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] })
  assert.equal(ok.code, 0, ok.out)
  // a web installer's package list (electron-updater downloads it too) isn't something a release makes
  writeFileSync(path.join(from, 'latest.yml'), `${readFileSync(path.join(from, 'latest.yml'), 'utf8')}packages:\n  x64:\n    path: other.7z\n    sha512: ${sha512(real)}\n`)
  const web = upload(['--to', fresh('f-yaml2'), '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] })
  assert.equal(web.code, 1)
  assert.match(web.out, /latest\.yml has a packages list \(a web installer's\)/)
})

// Fix round 1 (R-SHOULD 4): the packages from the release run itself, the code from a clean clone at the tag
test('--run takes only a finished run that built this commit; --key only from a clean checkout at the tag', { skip }, () => {
  const from = release(fresh('r-run'), { prefix: 'slandr', version: VERSION }), to = fresh('f-run')
  const { tool, env } = miniRun(from, 'run')
  for (const [extra, said] of [[{ GH_CONCLUSION: 'failure' }, /run 42 is completed, failure: only a finished, successful release run goes up/], [{ GH_STATUS: 'in_progress', GH_CONCLUSION: '' }, /run 42 is in_progress/], [{ GH_HEAD_SHA: 'f'.repeat(40) }, /run 42 built ffffffffffff, not this checkout's v/], [{ GH_WORKFLOW: 'CI' }, /run 42 is a run of "CI", not "Release images" \(\.github\/workflows\/release\.yml\)/]]) {
    const r = run(tool, ['--to', to, '--run', '42', '--key', key('current')], { answers: [PASS], env: { ...env, ...extra } })
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, said)
    assert.equal(r.asked, 0)
  }
  assert.deepEqual(listing(to), [])
  // the downloads land in the upload's own folder, gone after
  const log = readFileSync(path.join(bin, 'gh.log'), 'utf8')
  assert.match(log, /run download 42 -n desktop-windows-latest -D .*slandr-upload-[^/]+\/run-42\/desktop-windows-latest/)
  assert.deepEqual(readdirSync(path.join(scratch, 'tmp')).filter((n) => n.startsWith('slandr-upload-')), [])
  assert.match(upload(['--to', to, '--run', 'abc', '--key', key('current')]).out, /--run abc: a run's id is digits/)
  assert.match(upload(['--to', to, '--run', '1', '--from', from, '--key', key('current')]).out, /--run or --from, not both/)
  // a change under apps/desktop, or a commit past the tag: refused before anything else
  const mini = mini_()
  const touched = path.join(mini, 'apps/desktop/scripts/signing.mjs'), original = readFileSync(touched)
  writeFileSync(touched, `${original}\n// a debug line\n`)
  let r = run(tool, ['--to', to, '--run', '42', '--key', key('current')], { answers: [PASS], env })
  assert.equal(r.code, 1)
  assert.match(r.out, /a release key signs only from a clean clone at v.*: apps\/desktop has changes here \(M apps\/desktop\/scripts\/signing\.mjs\)/)
  writeFileSync(touched, original)
  writeFileSync(path.join(mini, 'apps/desktop/src/extra.js'), '')
  r = run(tool, ['--to', to, '--run', '42', '--key', key('current')], { answers: [PASS], env })
  assert.match(r.out, /apps\/desktop has changes here \(\?\? apps\/desktop\/src\/extra\.js\)/)
  rmSync(path.join(mini, 'apps/desktop/src/extra.js'))
  const git = (...args) => spawnSync('git', ['-C', mini, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' })
  git('commit', '-q', '--allow-empty', '-m', 'after the tag')
  r = run(tool, ['--to', to, '--run', '42', '--key', key('current')], { answers: [PASS], env: { ...env, GH_HEAD_SHA: miniHead() } })
  assert.equal(r.code, 1)
  assert.match(r.out, /a release key signs only from a clean clone at v.*, the release's tag: this checkout is at [0-9a-f]{12}, v.* is [0-9a-f]{12}/)
  git('reset', '-q', '--hard', `v${VERSION}`)
  assert.equal(run(tool, ['--to', to, '--run', '42', '--key', key('current'), '--dry-run'], { answers: [PASS], env }).code, 0)
  // --check needs neither; --unsigned and a test build still take --from
  assert.equal(run(tool, ['--to', to, '--check', '--web', 'none']).code, 1, 'nothing there yet')
})

// Fix round 1 (R-NIT 3): --check also asks the web, as an app does
test('--check through the web: the same bytes pass; other bytes, a 403 or an unreadable file fail; a sign-in page is said', { skip }, async () => {
  const from = release(fresh('r-web')), to = fresh('f-web')
  assert.equal(upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')], { answers: [PASS] }).code, 0)
  // A web server in its own process (the checks run upload.mjs synchronously): the folder, or a status for every file
  const serverJs = path.join(scratch, 'web.mjs')
  writeFileSync(serverJs, `import http from 'node:http'; import { readFileSync } from 'node:fs'; import path from 'node:path'
const [dir, status] = process.argv.slice(2)
const s = http.createServer((q, r) => { const n = path.basename(q.url.split('?')[0]); if (status !== '200') { r.writeHead(Number(status)); return r.end() } try { const b = readFileSync(path.join(dir, n)); r.writeHead(200); r.end(n === 'latest.yml' && process.env.MANGLE ? Buffer.concat([b, Buffer.from('#')]) : b) } catch { r.writeHead(404); r.end() } })
s.listen(0, '127.0.0.1', () => console.log(s.address().port))`)
  const { spawn } = await import('node:child_process')
  const serve = async (status, env = {}) => {
    const child = spawn(process.execPath, [serverJs, to, String(status)], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] })
    const port = await new Promise((resolve) => child.stdout.once('data', (d) => resolve(String(d).trim())))
    return { url: `http://127.0.0.1:${port}/desktop`, stop: () => child.kill() }
  }
  const check = async (status, env) => {
    const w = await serve(status, env)
    const { spawn: sp } = await import('node:child_process')
    const child = sp(process.execPath, [path.join(app, 'scripts/upload.mjs'), '--to', to, '--check', '--variant', 'test', '--web', w.url], { env: { ...process.env, TMPDIR: path.join(scratch, 'tmp') } })
    let out = ''
    child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { out += d })
    const code = await new Promise((resolve) => child.on('exit', resolve))
    w.stop()
    return { code, out }
  }
  let r = await check(200)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /latest\.yml through http:\/\/127\.0\.0\.1:\d+\/desktop: the same bytes, with its signature/)
  r = await check(200, { MANGLE: '1' })
  assert.equal(r.code, 1)
  assert.match(r.out, /latest\.yml through .*: NOT the folder's latest\.yml/)
  r = await check(403)
  assert.equal(r.code, 1)
  assert.match(r.out, /latest\.yml through .*: latest\.yml answers 403: an app would fail/)
  r = await check(401)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /asks for a sign-in \(401, 401\): an app signed in there gets them/)
  chmodSync(path.join(to, 'latest-linux.yml.sig'), 0o600)
  r = await check(200)
  assert.equal(r.code, 1)
  assert.match(r.out, /latest-linux\.yml: signed, but the download would fail: not readable by everyone, so the web container can't serve latest-linux\.yml\.sig \(chmod a\+r\)/)
})

// ------------------------------------------------------------ the source beside the packages (1.0.0)
const sourceFolder = (to) => path.join(to, 'source')
// (from the mini tree, whose tags the source archives are checked against)
const signedTest = (to, from, version, extra = []) => run(path.join(mini_(), 'apps/desktop/scripts/upload.mjs'), ['--to', to, '--from', from, '--variant', 'test', '--version', version, '--key', key('current'), ...extra], { answers: [PASS] })

test('--source: the archive and its .sha256 go into source/ with its index; desktop.json names it; --keep 1 over three versions leaves every archive, and what was listed stays as it was', { skip }, async () => {
  const { writeIndex } = await import('../../../scripts/source/lib/index.mjs')
  const to = fresh('f-src')
  // The folder as S1's archives left it on a server: an older version's archive, indexed with its ledger, no ledger there
  const older = sourceArchive(sourceFolder(to), '0.9.70')
  writeFileSync(path.join(sourceFolder(to), 'ledger.json'), JSON.stringify({ correction: 'An earlier address was wrong; the source is here.', versions: { '0.9.70': { desktop: { where: 'chat.example.com/desktop', packages: ['deb'], from: '2026-10-01', to: '2026-10-02', access: 'no sign-in asked' }, notes: ['A note.'], sources: ['private'] } } }))
  writeIndex(sourceFolder(to))
  rmSync(path.join(sourceFolder(to), 'ledger.json'))
  const before = JSON.parse(readFileSync(path.join(sourceFolder(to), 'index.json'), 'utf8'))
  const archives = { '0.9.70': older }
  for (const v of ['0.9.81', '0.9.82', '0.9.83']) {
    const from = release(fresh(`r-src-${v}`), { version: v })
    archives[v] = sourceArchive(path.join(scratch, `s-src-${v}`), v)
    const r = signedTest(to, from, v, ['--source', archives[v], '--keep', '1'])
    assert.equal(r.code, 0, r.out)
    assert.match(r.out, new RegExp(`sending source/slandr-${v.replace(/\./g, '\\.')}-source\\.tar\\.gz`))
  }
  // --keep 1: the packages of 0.9.83 alone; source/ untouched by it, every archive there
  assert.deepEqual(listing(to).filter((n) => n.startsWith('slandr-test-')).map((n) => n.replace(/-(setup|x86_64|linux).*/, '')), ['slandr-test-0.9.83', 'slandr-test-0.9.83', 'slandr-test-0.9.83', 'slandr-test-0.9.83'])
  assert.deepEqual(listing(sourceFolder(to)), ['SHA256SUMS', 'index.html', 'index.json', ...['0.9.70', '0.9.81', '0.9.82', '0.9.83'].flatMap((v) => [`slandr-${v}-source.tar.gz`, `slandr-${v}-source.tar.gz.sha256`])])
  for (const [v, file] of Object.entries(archives)) assert.deepEqual(readFileSync(path.join(sourceFolder(to), path.basename(file))), readFileSync(file), `${v}'s archive byte for byte`)
  const index = JSON.parse(readFileSync(path.join(sourceFolder(to), 'index.json'), 'utf8'))
  assert.deepEqual(index.versions.map((v) => v.version), ['0.9.83', '0.9.82', '0.9.81', '0.9.70'])
  assert.deepEqual(index.versions[3], before.versions[0], 'the version already listed, as it was')
  assert.equal(index.correction, before.correction)
  const now = new Date(), today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  assert.deepEqual(index.versions[0].distributed, { uploaded: today })
  assert.equal(index.versions[0].commit, miniHead())
  const sums = readFileSync(path.join(sourceFolder(to), 'SHA256SUMS'), 'utf8').trim().split('\n')
  assert.equal(sums.length, 4)
  for (const line of sums) { const [sum, name] = line.split('  '); assert.equal(createHash('sha256').update(readFileSync(path.join(sourceFolder(to), name))).digest('hex'), sum, name) }
  const html = readFileSync(path.join(sourceFolder(to), 'index.html'), 'utf8')
  assert.ok(!/<script/i.test(html))
  for (const v of Object.keys(archives)) assert.ok(html.includes(`href="slandr-${v}-source.tar.gz"`), v)
  assert.ok(html.includes(`Put here with its desktop packages on ${today}`) && html.includes('An earlier address was wrong'))
  const manifest = JSON.parse(readFileSync(path.join(to, 'desktop.json'), 'utf8'))
  const bytes = readFileSync(archives['0.9.83'])
  assert.deepEqual(manifest.source, { name: 'slandr-0.9.83-source.tar.gz', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), version: '0.9.83' })
  const check = upload(['--to', to, '--check', '--variant', 'test'])
  assert.equal(check.code, 0, check.out)
  assert.match(check.out, /source: slandr-0\.9\.83-source\.tar\.gz, \d+ bytes, sha256 [0-9a-f]{64}, in index\.json and SHA256SUMS/)
  // the same archive again: not sent again, the index written again the same
  const again = signedTest(to, path.join(scratch, 'r-src-0.9.83'), '0.9.83', ['--source', archives['0.9.83']])
  assert.equal(again.code, 0, again.out)
  assert.match(again.out, /\(source\/slandr-0\.9\.83-source\.tar\.gz is there already, byte for byte\)/)
  assert.deepEqual(JSON.parse(readFileSync(path.join(sourceFolder(to), 'index.json'), 'utf8')).versions, index.versions)
  // without --source: the folder's own archive of this version is named; with none, said in capitals and named nowhere
  const plain = signedTest(to, path.join(scratch, 'r-src-0.9.83'), '0.9.83')
  assert.match(plain.out, /\(the source: source\/slandr-0\.9\.83-source\.tar\.gz, already there\)/)
  assert.equal(JSON.parse(readFileSync(path.join(to, 'desktop.json'), 'utf8')).source.name, 'slandr-0.9.83-source.tar.gz')
  const bare = fresh('f-src-none')
  const none = signedTest(bare, release(fresh('r-src-none')), '0.9.81')
  assert.equal(none.code, 0, none.out)
  assert.match(none.out, /NO SOURCE ARCHIVE FOR 0\.9\.81 \(--source\)/)
  assert.equal(JSON.parse(readFileSync(path.join(bare, 'desktop.json'), 'utf8')).source, undefined)
  assert.ok(!existsSync(sourceFolder(bare)))
})

test('--check fails on the source: other bytes, a missing .sha256, an index that doesn\'t list it, an unreadable archive', { skip }, () => {
  const from = release(fresh('r-srcchk')), to = fresh('f-srcchk')
  assert.equal(signedTest(to, from, '0.9.81', ['--source', sourceArchive(path.join(scratch, 's-srcchk'), '0.9.81')]).code, 0)
  const archive = path.join(sourceFolder(to), 'slandr-0.9.81-source.tar.gz'), good = readFileSync(archive)
  const checked = () => upload(['--to', to, '--check', '--variant', 'test'])
  assert.equal(checked().code, 0)
  const flipped = Buffer.from(good); flipped[100] ^= 1
  writeFileSync(archive, flipped)
  let r = checked()
  assert.equal(r.code, 1)
  assert.match(r.out, /source: source\/slandr-0\.9\.81-source\.tar\.gz's bytes aren't the ones desktop\.json names/)
  assert.match(r.out, /the update files are fine, and the source isn't right \(above\)/)
  writeFileSync(archive, good)
  const side = `${archive}.sha256`, sideText = readFileSync(side)
  rmSync(side)
  assert.match(checked().out, /source\/slandr-0\.9\.81-source\.tar\.gz\.sha256 isn't there/)
  writeFileSync(side, sideText)
  const indexFile = path.join(sourceFolder(to), 'index.json'), indexText = readFileSync(indexFile)
  writeFileSync(indexFile, JSON.stringify({ versions: [] }))
  assert.match(checked().out, /source\/index\.json doesn't list it with that sum/)
  writeFileSync(indexFile, '<html>')
  assert.match(checked().out, /source\/index\.json isn't JSON/)
  writeFileSync(indexFile, indexText)
  chmodSync(archive, 0o600)
  r = checked()
  assert.equal(r.code, 1)
  assert.match(r.out, /not readable by everyone, so the web container can't serve source\/slandr-0\.9\.81-source\.tar\.gz \(chmod a\+r\)/)
  chmodSync(archive, 0o644)
  // the folder itself closed to others (a umask of 027): nothing in it can be served (fix round 1, A NIT)
  chmodSync(sourceFolder(to), 0o750)
  r = checked()
  assert.equal(r.code, 1)
  assert.match(r.out, /source\/ can't be opened by everyone, so the web container can serve nothing in it \(chmod a\+rx source\)/)
  // (one others can go into and not list serves every file it names: fix round 2, A2 NIT 5)
  chmodSync(sourceFolder(to), 0o711)
  r = checked()
  assert.equal(r.code, 0, r.out)
  chmodSync(sourceFolder(to), 0o755)
  assert.equal(checked().code, 0)
  assert.equal(checked().code, 0)
  // a test build's feed with no source named: said, not failed
  const manifest = JSON.parse(readFileSync(path.join(to, 'desktop.json'), 'utf8'))
  delete manifest.source
  writeFileSync(path.join(to, 'desktop.json'), JSON.stringify(manifest))
  r = checked()
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /source: desktop\.json names none \(a test build's feed\)/)
})

test('refused before anything is sent: another version\'s archive, bytes that aren\'t its .sha256\'s, no .sha256, an archive already there with other bytes, an index.json that isn\'t one of ours', { skip }, () => {
  const from = release(fresh('r-srcno')), to = fresh('f-srcno')
  const refused = (source, said, folder = to) => {
    const r = signedTest(folder, from, '0.9.81', ['--source', source])
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, said)
    assert.equal(r.asked, 0, 'refused before the passphrase')
  }
  refused(forgedSource(path.join(scratch, 's-srcno-a'), '0.9.80'), /slandr-0\.9\.80-source\.tar\.gz is the source of 0\.9\.80, and this upload is 0\.9\.81/)
  assert.deepEqual(listing(to), [])
  const archive = forgedSource(path.join(scratch, 's-srcno-b'), '0.9.81')
  writeFileSync(`${archive}.sha256`, `${'0'.repeat(64)}  slandr-0.9.81-source.tar.gz\n`)
  refused(archive, /slandr-0\.9\.81-source\.tar\.gz's bytes aren't the ones its \.sha256 names: make it again/)
  rmSync(`${archive}.sha256`)
  refused(archive, /slandr-0\.9\.81-source\.tar\.gz\.sha256 isn't beside it/)
  const odd = path.join(scratch, 's-srcno-b', 'source.tar.gz'); writeFileSync(odd, 'x')
  refused(odd, /not a source archive \(slandr-<version>-source\.tar\.gz/)
  const notTar = path.join(scratch, 's-srcno-c', 'slandr-0.9.81-source.tar.gz'); mkdirSync(path.dirname(notTar)); writeFileSync(notTar, randomBytes(2000))
  writeFileSync(`${notTar}.sha256`, `${createHash('sha256').update(readFileSync(notTar)).digest('hex')}  slandr-0.9.81-source.tar.gz\n`)
  refused(notTar, /slandr-0\.9\.81-source\.tar\.gz isn't a plain gzip/)
  assert.deepEqual(listing(to), [])
  // One there already: another archive of the same version is refused, the folder as it was
  assert.equal(signedTest(to, from, '0.9.81', ['--source', sourceArchive(path.join(scratch, 's-srcno-d'), '0.9.81')]).code, 0)
  const snapshot = () => Object.fromEntries([...listing(to).filter((n) => n !== 'source').map((n) => [n, readFileSync(path.join(to, n)).toString('base64')]), ...listing(sourceFolder(to)).map((n) => [`source/${n}`, readFileSync(path.join(sourceFolder(to), n)).toString('base64')])])
  // (another archive of 0.9.81: the mini tree at another commit tagged v0.9.81 would make one; here, the one there is
  // given other contents and its .sha256 and index.json made to name them, as if handed out so)
  const thereFile = path.join(sourceFolder(to), 'slandr-0.9.81-source.tar.gz'), sumOf = (b) => createHash('sha256').update(b).digest('hex')
  const otherTar = gzip(writeTar([{ path: 'slandr-0.9.81/SOURCE-INFO.txt', buf: Buffer.from('another\n'), mode: 0o644 }], 1765300000))
  const goodThere = readFileSync(thereFile), goodSide = readFileSync(`${thereFile}.sha256`)
  writeFileSync(thereFile, otherTar); writeFileSync(`${thereFile}.sha256`, `${sumOf(otherTar)}  slandr-0.9.81-source.tar.gz\n`)
  const was = snapshot()
  refused(sourceArchive(path.join(scratch, 's-srcno-e'), '0.9.81'), /source\/slandr-0\.9\.81-source\.tar\.gz is in .* already, with other contents \(sha256 [0-9a-f]{64}\): an archive that was handed out stays as it is\. Nothing was sent/)
  assert.deepEqual(snapshot(), was)
  writeFileSync(thereFile, goodThere); writeFileSync(`${thereFile}.sha256`, goodSide)
  // Someone else's index.json in source/: never written over
  const other = fresh('f-srcno-other')
  mkdirSync(sourceFolder(other), { recursive: true })
  writeFileSync(path.join(sourceFolder(other), 'index.json'), '{"hello":1}')
  refused(sourceArchive(path.join(scratch, 's-srcno-f'), '0.9.81'), /source\/index\.json has no versions list: it isn't one archive\.mjs or this tool wrote, so it isn't written over/, other)
  assert.deepEqual(listing(other), ['source'])
  assert.deepEqual(listing(sourceFolder(other)), ['index.json'])
})

test('--run: the run\'s source artifact goes up, checked against the run\'s commit; none, another commit or another tag refused; a change under scripts/source refused', { skip }, () => {
  const from = release(fresh('r-srcrun'), { prefix: 'slandr', version: VERSION })
  const go = (to, env, extra = []) => run(env.tool, ['--to', to, '--run', '42', '--key', key('current'), ...extra], { answers: [PASS], env: env.env })
  let to = fresh('f-srcrun-none')
  let r = go(to, miniRun(from, 'srcrun-none', {}, { source: false }))
  assert.equal(r.code, 1, r.out)
  // (fix round 3, A3 NIT 3: every run from 1.0.0 on has one; an older release goes up with its own tag's upload.mjs)
  assert.match(r.out, /run 42 has no source artifact \(gh run download 42 -n source failed\), and the packages go up with their source\. Every release run from 1\.0\.0 on keeps one \(release\.yml's source job\): a release before 1\.0\.0 goes up again with its own tag's upload\.mjs\. Nothing was sent/)
  assert.equal(r.asked, 0)
  assert.deepEqual(listing(to), [])
  const other = miniRun(from, 'srcrun-other')
  forgedSource(path.join(other.env.GH_STANDIN, 'source'), VERSION, { commit: 'd'.repeat(40) })
  r = go(to, other)
  assert.match(r.out, /was made from dddddddddddd, not run 42's commit/)
  assert.equal(r.asked, 0)
  const tagged = miniRun(from, 'srcrun-tag')
  forgedSource(path.join(tagged.env.GH_STANDIN, 'source'), VERSION, { tag: 'v0.0.1', commit: miniHead() })
  assert.match(go(to, tagged).out, /was made from v0\.0\.1, not v/)
  assert.deepEqual(listing(to), [])
  // the index code runs beside the passphrase: a change to it in the checkout stops a release
  const lib = path.join(mini_(), 'scripts/source/lib/index.mjs'), original = readFileSync(lib)
  writeFileSync(lib, `${original}\n// a debug line\n`)
  r = go(to, miniRun(from, 'srcrun-dirty'))
  assert.match(r.out, /a release key signs only from a clean clone at v.*: scripts\/source has changes here \(M scripts\/source\/lib\/index\.mjs\)/)
  writeFileSync(lib, original)
  // the run's own: up, and --check (over SSH, the release's way) accepts it
  to = fresh('f-srcrun')
  const ok = miniRun(from, 'srcrun-ok')
  r = run(ok.tool, ['--to', `eric@example.invalid:${to}`, '--run', '42', '--key', key('current')], { answers: [PASS], env: ok.env })
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /downloading source from run 42/)
  assert.deepEqual(readFileSync(path.join(sourceFolder(to), `slandr-${VERSION}-source.tar.gz`)), readFileSync(path.join(ok.env.GH_STANDIN, 'source', `slandr-${VERSION}-source.tar.gz`)))
  const check = run(ok.tool, ['--to', `eric@example.invalid:${to}`, '--check', '--web', 'none'])
  assert.equal(check.code, 0, check.out)
  // a release folder whose desktop.json names no source fails --check
  const manifest = JSON.parse(readFileSync(path.join(to, 'desktop.json'), 'utf8'))
  delete manifest.source
  writeFileSync(path.join(to, 'desktop.json'), JSON.stringify(manifest))
  r = run(ok.tool, ['--to', `eric@example.invalid:${to}`, '--check', '--web', 'none'])
  assert.equal(r.code, 1)
  assert.match(r.out, new RegExp(`source: desktop\\.json names no source archive for ${VERSION.replace(/\./g, '\\.')}: upload the release again with its source`))
  // --source with --run: refused before anything is downloaded, with the run's source artifact or without one (fix
  // round 3, A3 NIT 3: before, taken for a run that had none)
  to = fresh('f-srcrun-given')
  const givenArchive = sourceArchive(path.join(scratch, 's-srcrun-given'), VERSION, { lock: RUN_LOCK })
  for (const source of [true, false]) {
    rmSync(path.join(bin, 'gh.log'), { force: true })
    r = go(to, miniRun(from, `srcrun-given-${source}`, {}, { source }), ['--source', givenArchive])
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /--source is for --from \(an --unsigned upload or a test build\): --run takes its run's own source artifact/)
    assert.ok(!existsSync(path.join(bin, 'gh.log')), 'nothing downloaded')
    assert.deepEqual(listing(to), [])
  }
})

test('the source is what it holds, not what it says (fix round 1, A-S2): a forged archive, another lockfile than the run\'s, or none, refused before anything is sent', { skip }, () => {
  const from = release(fresh('r-srcforge'), { prefix: 'slandr', version: VERSION })
  const go = (to, env, extra = []) => run(env.tool, ['--to', to, '--run', '42', '--key', key('current'), ...extra], { answers: [PASS], env: env.env })
  const refusedRun = (name, make, said) => {
    const to = fresh(`f-${name}`), env = miniRun(from, name, {}, { source: false })
    make(path.join(env.env.GH_STANDIN, 'source'))
    const r = go(to, env)
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, said)
    assert.equal(r.asked, 0, 'refused before the passphrase')
    assert.deepEqual(listing(to), [])
  }
  // SOURCE-INFO's tag and the run's commit, as a forger writes them, around a file of its own
  refusedRun('srcforge-run', (dir) => forgedSource(dir, VERSION, { commit: miniHead(), lock: RUN_LOCK }), new RegExp(`slandr-${VERSION.replace(/\./g, '\\.')}-source\\.tar\\.gz isn't the source of v${VERSION.replace(/\./g, '\\.')}: archive\\.mjs makes another archive from it here`))
  // the real archive of the tag, with another lockfile than the run's, or with none
  refusedRun('srcforge-lock', (dir) => sourceArchive(dir, VERSION, { lock: '{"name":"slandr","lockfileVersion":3,"packages":{"node_modules/x":{"version":"6.6.6"}}}\n' }), /source\.tar\.gz's apps\/desktop\/desktop-lock\.json isn't run 42's desktop-lock\/package-lock\.json, so it isn't the source of these packages/)
  refusedRun('srcforge-nolock', (dir) => sourceArchive(dir, VERSION), /source\.tar\.gz holds no apps\/desktop\/desktop-lock\.json: the source of these packages carries the lockfile they were built with \(archive\.mjs --lock <run 42's desktop-lock\/package-lock\.json>\)/)
  // a test build's (--key, a folder here) and an Install page's (--unsigned): the forged one refused too
  const testFrom = release(fresh('r-srcforge-test'))
  for (const signed of [true, false]) {
    const to = fresh(`f-srcforge-${signed}`)
    const forged = forgedSource(path.join(scratch, `s-srcforge-${signed}`), '0.9.81', { commit: miniHead() })
    const args = ['--to', to, '--from', testFrom, '--variant', 'test', '--version', '0.9.81', '--source', forged, ...(signed ? ['--key', key('current')] : ['--unsigned'])]
    const r = run(path.join(mini_(), 'apps/desktop/scripts/upload.mjs'), args, { answers: [PASS] })
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /slandr-0\.9\.81-source\.tar\.gz isn't the source of v0\.9\.81: archive\.mjs makes another archive from it here/)
    assert.deepEqual(listing(to), [])
  }
})

test('an archive copy cut off part way (fix round 1, A-S3): never under the archive\'s name, and one an older upload left there is replaced', { skip }, () => {
  const from = release(fresh('r-srcput'))
  const archive = sourceArchive(path.join(scratch, 's-srcput'), '0.9.81'), bytes = readFileSync(archive)
  // (over SSH the archive and its .sha256 go up under temporary names, renamed into place: the SSH test above)
  // A folder where an older upload's copy stopped part way: the first part of the archive under its name, no
  // .sha256, no index entry. Before: every later upload of 0.9.81 refused ("already there, with other bytes")
  const cut = fresh('f-srcput-cut')
  mkdirSync(sourceFolder(cut), { recursive: true })
  writeFileSync(path.join(sourceFolder(cut), 'slandr-0.9.81-source.tar.gz'), bytes.subarray(0, Math.floor(bytes.length / 2)))
  let r = signedTest(cut, from, '0.9.81', ['--source', archive])
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /source\/slandr-0\.9\.81-source\.tar\.gz is there with bytes neither its \.sha256 nor index\.json names \(sha256 [0-9a-f]{64}, \d+ bytes\): a copy that didn't finish, so it is replaced/)
  assert.deepEqual(readFileSync(path.join(sourceFolder(cut), 'slandr-0.9.81-source.tar.gz')), bytes)
  assert.deepEqual(listing(sourceFolder(cut)), ['SHA256SUMS', 'index.html', 'index.json', 'slandr-0.9.81-source.tar.gz', 'slandr-0.9.81-source.tar.gz.sha256'])
  assert.equal(signedTest(cut, from, '0.9.81', ['--source', archive]).code, 0, 'and again: there byte for byte')
  // The same tar there compressed otherwise (another machine's zlib), as handed out: kept, and the one named
  const other = fresh('f-srcput-zlib')
  assert.equal(signedTest(other, from, '0.9.81', ['--source', archive]).code, 0)
  const recompressed = gzipSync(gunzipSync(bytes), { level: 1 }), there = path.join(sourceFolder(other), 'slandr-0.9.81-source.tar.gz')
  assert.notDeepEqual(recompressed, bytes)
  const sum = createHash('sha256').update(recompressed).digest('hex')
  writeFileSync(there, recompressed); writeFileSync(`${there}.sha256`, `${sum}  slandr-0.9.81-source.tar.gz\n`)
  r = signedTest(other, from, '0.9.81', ['--source', archive])
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /is there already, compressed otherwise \(sha256 [0-9a-f]{64}\) around the same tar: that one stays, and is the one named/)
  assert.deepEqual(readFileSync(there), recompressed)
  assert.equal(JSON.parse(readFileSync(path.join(other, 'desktop.json'), 'utf8')).source.sha256, sum)
})

test('--check through the web: the source answers anyone (while the packages ask for a sign-in); a source behind the sign-in fails', { skip }, async () => {
  const from = release(fresh('r-srcweb')), to = fresh('f-srcweb')
  assert.equal(signedTest(to, from, '0.9.81', ['--source', sourceArchive(path.join(scratch, 's-srcweb'), '0.9.81')]).code, 0)
  // As nginx answers with DESKTOP_DOWNLOADS=signed-in: /desktop/source/ to anyone (gate), or, before 1.0.0, 401 for all
  const serverJs = path.join(scratch, 'web-source.mjs')
  writeFileSync(serverJs, `import http from 'node:http'; import { readFileSync } from 'node:fs'; import path from 'node:path'
const [dir, mode] = process.argv.slice(2)
const s = http.createServer((q, r) => { const p = decodeURIComponent(q.url.split('?')[0]); const rel = p.replace(/^\\/desktop\\//, ''); if (mode === 'closed' || !rel.startsWith('source/') || rel.includes('..')) { r.writeHead(401); return r.end() } try { const b = readFileSync(path.join(dir, rel)); r.writeHead(200); r.end(b) } catch { r.writeHead(404); r.end() } })
s.listen(0, '127.0.0.1', () => console.log(s.address().port))`)
  const { spawn } = await import('node:child_process')
  const check = async (mode) => {
    const server = spawn(process.execPath, [serverJs, to, mode], { stdio: ['ignore', 'pipe', 'inherit'] })
    const port = await new Promise((resolve) => server.stdout.once('data', (d) => resolve(String(d).trim())))
    const child = spawn(process.execPath, [path.join(app, 'scripts/upload.mjs'), '--to', to, '--check', '--variant', 'test', '--web', `http://127.0.0.1:${port}/desktop`], { env: { ...process.env, TMPDIR: path.join(scratch, 'tmp') } })
    let out = ''
    child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { out += d })
    const code = await new Promise((resolve) => child.on('exit', resolve))
    server.kill()
    return { code, out }
  }
  let r = await check('gate')
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /asks for a sign-in \(401, 401\): an app signed in there gets them/)
  assert.match(r.out, /source through http:\/\/127\.0\.0\.1:\d+\/desktop\/source\/: open to anyone, with no sign-in/)
  r = await check('closed')
  assert.equal(r.code, 1)
  assert.match(r.out, /source: http:\/\/127\.0\.0\.1:\d+\/desktop\/source\/ asks for a sign-in, and the source must be open to anyone/)
})

// Fix round 2 (A2): what the folder holds, read over SSH that can drop; one upload at a time; only a plain gzip
const sha256hex = (b) => createHash('sha256').update(b).digest('hex')
/** Every file (its bytes) and folder under dir, for "the folder as it was". */
const folderState = (dir) => {
  const out = {}
  const walk = (d, rel) => {
    for (const n of readdirSync(d).sort()) {
      const f = path.join(d, n), r = rel ? `${rel}/${n}` : n
      if (statSync(f).isDirectory()) { out[`${r}/`] = 'folder'; walk(f, r) } else out[r] = readFileSync(f).toString('base64')
    }
  }
  walk(dir, '')
  return out
}
const indexVersions = (to) => JSON.parse(readFileSync(path.join(sourceFolder(to), 'index.json'), 'utf8')).versions.map((v) => v.version).sort()

test('a read over SSH that fails is never "not there" (fix round 2, A2-B1): the upload stops before anything in source/ changes; --check names an archive the index doesn\'t', { skip }, () => {
  // A folder with two versions' source: a test build's 0.9.81 (its source/ copied in), then this version over SSH
  const seedTest = fresh('f-blip-test')
  assert.equal(signedTest(seedTest, release(fresh('r-blip-test')), '0.9.81', ['--source', sourceArchive(path.join(scratch, 's-blip-test'), '0.9.81')]).code, 0)
  const from = release(fresh('r-blip'), { prefix: 'slandr', version: VERSION })
  const archive = sourceArchive(path.join(scratch, 's-blip'), VERSION), name = path.basename(archive)
  // the same tar compressed otherwise (a plain gzip too): only what the reads say decides what happens to the one there
  const other = path.join(scratch, 's-blip-other', name), otherBytes = gzipSync(gunzipSync(readFileSync(archive)), { level: 1 })
  mkdirSync(path.dirname(other)); writeFileSync(other, otherBytes); writeFileSync(`${other}.sha256`, `${sha256hex(otherBytes)}  ${name}\n`)
  const tool = path.join(mini_(), 'apps/desktop/scripts/upload.mjs')
  const up = (to, given, env = {}) => run(tool, ['--to', `eric@example.invalid:${to}`, '--from', from, '--unsigned', '--source', given], { env })
  const seed = () => {
    const to = fresh('f-blip')
    mkdirSync(sourceFolder(to), { recursive: true })
    for (const n of listing(sourceFolder(seedTest))) cpSync(path.join(sourceFolder(seedTest), n), path.join(sourceFolder(to), n))
    const r = up(to, archive)
    assert.equal(r.code, 0, r.out)
    assert.deepEqual(indexVersions(to), ['0.9.81', VERSION].sort())
    return to
  }
  // Before: a failed index read wrote the index with this version alone, and a failed sha256sum moved the other
  // compression over the archive handed out, both exit 0
  for (const [label, failRe, given] of [
    ['the index read', "cat '[^']*/source/index\\.json'", archive],
    ['the sizes and sums', 'sha256sum', other],
    ["the archive's .sha256", "cat '[^']*source\\.tar\\.gz\\.sha256'", other],
    ["the archive's bytes", "cat '[^']*source\\.tar\\.gz';", other],
    ['the lock', "mkdir '[^']*upload-lock'", archive],
  ]) {
    const to = seed(), was = folderState(to)
    const r = up(to, given, { FAIL_RE: failRe })
    assert.equal(r.code, 1, `${label}: ${r.out}`)
    assert.match(r.out, /\(ssh exited 255: the connection failed or dropped\)/, label)
    assert.match(r.out, /the upload stopped here/, label)
    assert.deepEqual(folderState(to), was, `${label}: the folder as it was`)
  }
  // With every read answered: the one there stays, and both versions are listed
  const to = seed(), archiveWas = readFileSync(path.join(sourceFolder(to), name))
  const r = up(to, other)
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /is there already, compressed otherwise/)
  assert.deepEqual(readFileSync(path.join(sourceFolder(to), name)), archiveWas)
  assert.deepEqual(indexVersions(to), ['0.9.81', VERSION].sort())
  // --check: an archive in source/ the index doesn't name (an upload that stopped before its index) fails
  const checked = () => upload(['--to', seedTest, '--check', '--variant', 'test'])
  assert.equal(checked().code, 0)
  cpSync(path.join(sourceFolder(seedTest), 'slandr-0.9.81-source.tar.gz'), path.join(sourceFolder(seedTest), 'slandr-0.9.70-source.tar.gz'))
  const c = checked()
  assert.equal(c.code, 1, c.out)
  assert.match(c.out, /source\/index\.json doesn't name slandr-0\.9\.70-source\.tar\.gz, there in source\/: upload that version again \(--run its release run, or --source with --from\) to list it/)
})

test('one upload at a time writes the source index (fix round 2, A2-S1): two at once are both listed; a lock left behind is said, with how to clear it, and never broken', { skip }, async () => {
  const tool = path.join(mini_(), 'apps/desktop/scripts/upload.mjs')
  const versions = ['0.9.81', '0.9.82']
  const froms = versions.map((v) => release(fresh(`r-lock-${v}`), { version: v }))
  const archives = versions.map((v) => sourceArchive(path.join(scratch, `s-lock-${v}`), v))
  const env = { ...process.env, TMPDIR: path.join(scratch, 'tmp'), NODE_PATH: path.join(app, 'node_modules') }
  const args = (to, i) => [tool, '--to', to, '--from', froms[i], '--variant', 'test', '--version', versions[i], '--unsigned', '--source', archives[i]]
  const go = (to, i) => new Promise((resolve) => {
    const child = spawn(process.execPath, args(to, i), { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { out += d })
    child.on('close', (code) => resolve({ code, out }))
  })
  // Before: each read the index, then wrote it whole, and the later one dropped the other's version (6 of 6 trials)
  for (let trial = 0; trial < 4; trial++) {
    const to = fresh(`f-lock-${trial}`)
    const [a, b] = await Promise.all([go(to, 0), go(to, 1)])
    assert.equal(a.code, 0, a.out); assert.equal(b.code, 0, b.out)
    assert.deepEqual(indexVersions(to), versions, `trial ${trial}`)
    assert.ok(!existsSync(path.join(sourceFolder(to), '.upload-lock')), 'the lock removed')
  }
  // One left behind (an upload stopped part way): waited for, then said, with how to clear it; nothing sent, the lock kept
  const to = fresh('f-lock-stale')
  assert.equal((await go(to, 0)).code, 0)
  mkdirSync(path.join(sourceFolder(to), '.upload-lock'))
  const was = folderState(to)
  const r = spawnSync(process.execPath, args(to, 1), { encoding: 'utf8', env: { ...env, SLANDR_UPLOAD_LOCK_WAIT_S: '3' } })
  assert.equal(r.status, 1, r.stdout + r.stderr)
  assert.match(r.stdout, /another upload is writing .*'s source index, source\/\.upload-lock: waiting for it, up to 3 s/)
  assert.match(r.stderr, /source\/\.upload-lock is there \(since [^)]+\): another upload is writing the source index, or one that was stopped part way left it\. Once no other upload is running, remove it \(rm -r -- '[^']*\/source\/\.upload-lock'\) and upload again\. Nothing was sent/)
  assert.deepEqual(folderState(to), was)
  // and a refusal after the lock is taken removes it (an archive there with other contents)
  rmSync(path.join(sourceFolder(to), '.upload-lock'), { recursive: true })
  const thereFile = path.join(sourceFolder(to), 'slandr-0.9.81-source.tar.gz')
  const otherTar = gzip(writeTar([{ path: 'slandr-0.9.81/SOURCE-INFO.txt', buf: Buffer.from('another\n'), mode: 0o644 }], 1765300000))
  writeFileSync(thereFile, otherTar); writeFileSync(`${thereFile}.sha256`, `${sha256hex(otherTar)}  slandr-0.9.81-source.tar.gz\n`)
  const refused = await go(to, 0)
  assert.equal(refused.code, 1, refused.out)
  assert.match(refused.out, /with other contents/)
  assert.ok(!existsSync(path.join(sourceFolder(to), '.upload-lock')), 'the lock removed on a refusal')
})

test('only a plain gzip goes out as the source (fix round 2, A2-S2): a name, comment or extra field, a second member or bytes after it refused; the same tar recompressed plainly is taken', { skip }, () => {
  const from = release(fresh('r-plain'))
  const archive = sourceArchive(path.join(scratch, 's-plain'), '0.9.81'), bytes = readFileSync(archive), name = path.basename(archive)
  const payload = Buffer.from('anything at all, carried around the tar')
  const flagged = (flg, field) => Buffer.concat([bytes.subarray(0, 3), Buffer.from([flg]), bytes.subarray(4, 10), field, bytes.subarray(10)])
  const xlen = Buffer.alloc(2); xlen.writeUInt16LE(payload.length + 4)
  const sublen = Buffer.alloc(2); sublen.writeUInt16LE(payload.length)
  const variants = {
    name: flagged(0x08, Buffer.concat([Buffer.from('slandr.tar'), Buffer.from([0])])),
    comment: flagged(0x10, Buffer.concat([payload, Buffer.from([0])])),
    extra: flagged(0x04, Buffer.concat([xlen, Buffer.from('SX'), sublen, payload])),
    member: Buffer.concat([bytes, gzipSync(Buffer.alloc(0))]),
    trailing: Buffer.concat([bytes, payload]),
  }
  for (const [kind, buf] of Object.entries(variants)) {
    if (kind !== 'trailing') assert.deepEqual(gunzipSync(buf), gunzipSync(bytes), `${kind}: the same tar inside`)
    const dir = path.join(scratch, `s-plain-${kind}`), file = path.join(dir, name)
    mkdirSync(dir); writeFileSync(file, buf); writeFileSync(`${file}.sha256`, `${sha256hex(buf)}  ${name}\n`)
    const to = fresh(`f-plain-${kind}`)
    // Before: the name, comment, extra and member ones were taken, their bytes handed out and named
    const r = signedTest(to, from, '0.9.81', ['--source', file])
    assert.equal(r.code, 1, `${kind}: ${r.out}`)
    assert.match(r.out, /slandr-0\.9\.81-source\.tar\.gz isn't a plain gzip \(one member with no name, comment or extra field, and nothing after it\)/, kind)
    assert.equal(r.asked, 0)
    assert.deepEqual(listing(to), [], kind)
  }
  const plain = path.join(scratch, 's-plain-9', name), plainBytes = gzipSync(gunzipSync(bytes), { level: 9 })
  mkdirSync(path.dirname(plain)); writeFileSync(plain, plainBytes); writeFileSync(`${plain}.sha256`, `${sha256hex(plainBytes)}  ${name}\n`)
  const to = fresh('f-plain-9')
  assert.equal(signedTest(to, from, '0.9.81', ['--source', plain]).code, 0)
  assert.deepEqual(readFileSync(path.join(sourceFolder(to), name)), plainBytes)
})

// Fix round 3 (A3): every path takes only a plain gzip; a lost .sha256 comes back; a signal under the lock; leftovers
// The same bytes with a comment field (FCOMMENT) carrying something that isn't the tar's
const commented = (plain, text = 'PLANTED: not the tar\'s, not zlib\'s') => { const b = Buffer.from(plain); b[3] = 0x10; return Buffer.concat([b.subarray(0, 10), Buffer.from(`${text}\0`), b.subarray(10)]) }

test('an archive already in source/ that isn\'t a plain gzip is refused and left where it is, named nowhere; a lost or wrong .sha256 beside one that is comes back (fix round 3, A3-S1 and NIT 1)', { skip }, () => {
  const from = release(fresh('r-there'), { prefix: 'slandr', version: VERSION })
  const go = (to, env) => run(env.tool, ['--to', to, '--run', '42', '--key', key('current')], { answers: [PASS], env: env.env })
  const name = `slandr-${VERSION}-source.tar.gz`
  const indexFile = (to) => path.join(sourceFolder(to), 'index.json')
  for (const indexToo of [false, true]) {
    const to = fresh(`f-there-${indexToo}`)
    assert.equal(go(to, miniRun(from, `there-a-${indexToo}`)).code, 0)
    // the archive there wrapped in a comment, with its own .sha256 (and, the second time, the index naming it too)
    const file = path.join(sourceFolder(to), name), wrapped = commented(readFileSync(file))
    writeFileSync(file, wrapped); writeFileSync(`${file}.sha256`, `${sha256hex(wrapped)}  ${name}\n`)
    if (indexToo) {
      const index = JSON.parse(readFileSync(indexFile(to), 'utf8'))
      Object.assign(index.versions.find((v) => v.version === VERSION).archives[0], { sha256: sha256hex(wrapped), size: wrapped.length })
      writeFileSync(indexFile(to), `${JSON.stringify(index, null, 2)}\n`)
    }
    const was = folderState(to)
    // Before: exit 0, "compressed otherwise … that one stays, and is the one named": index.json and desktop.json named it
    const r = go(to, miniRun(from, `there-b-${indexToo}`))
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, new RegExp(`source/${name.replace(/\./g, '\\.')} is in .* already \\(sha256 ${sha256hex(wrapped)}\\), around the same tar, and isn't a plain gzip .*so archive\\.mjs didn't write it\\. This upload doesn't name it\\. Look at it, then move it and its \\.sha256 out of source/ and upload again\\. Nothing was sent`))
    assert.equal(r.asked, 0)
    assert.deepEqual(folderState(to), was, 'the folder as it was')
  }
  // A .sha256 lost between the two renames, or giving another sum: the next upload writes it from the archive's bytes.
  // Before: never put back, and --check failed with no way out but writing it by hand
  for (const [label, damage] of [['lost', (f) => rmSync(f)], ['wrong', (f) => writeFileSync(f, `${'0'.repeat(64)}  ${name}\n`)]]) {
    const to = fresh(`f-side-${label}`)
    assert.equal(go(to, miniRun(from, `side-a-${label}`)).code, 0)
    const side = path.join(sourceFolder(to), `${name}.sha256`), good = readFileSync(side, 'utf8')
    damage(side)
    const check = () => run(miniRun(from, `side-c-${label}`).tool, ['--to', to, '--check'])
    let c = check()
    assert.equal(c.code, 1, c.out)
    assert.match(c.out, new RegExp(`source/${name.replace(/\./g, '\\.')}\\.sha256 ${label === 'lost' ? "isn't there" : 'gives another sum'}: upload the release again, which writes it from the archive's bytes`))
    const r = go(to, miniRun(from, `side-b-${label}`))
    assert.equal(r.code, 0, r.out)
    assert.match(r.out, new RegExp(`\\(source/${name.replace(/\./g, '\\.')}\\.sha256 ${label === 'lost' ? "isn't there" : 'gives another sum'}: written again from the archive's bytes\\)`))
    assert.equal(readFileSync(side, 'utf8'), good)
    c = check()
    assert.equal(c.code, 0, c.out)
  }
})

test('a signal while the source lock is held stops the upload at the next step, the lock removed and nothing more sent; once the lock is gone it ends the upload at once (fix round 3, A3-S2)', { skip }, async () => {
  const tool = path.join(mini_(), 'apps/desktop/scripts/upload.mjs')
  const from = release(fresh('r-signal'), { prefix: 'slandr', version: VERSION })
  const archive = sourceArchive(path.join(scratch, 's-signal'), VERSION), name = path.basename(archive)
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: path.join(scratch, 'tmp'), NODE_PATH: path.join(app, 'node_modules'), SLOW_S: '3' }
  // SIGINT to the upload alone (as `kill -INT` does; a terminal's Ctrl-C reaches ssh too), half a second after `after`
  // is printed, while the stand-in ssh waits on the command SLOW_RE matches
  const interrupted = (to, slowRe, after) => new Promise((resolve) => {
    const child = spawn(process.execPath, [tool, '--to', `eric@example.invalid:${to}`, '--from', from, '--unsigned', '--source', archive], { env: { ...env, SLOW_RE: slowRe }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', sent = false
    const seen = (d) => { out += d; if (!sent && out.includes(after)) { sent = true; setTimeout(() => child.kill('SIGINT'), 500) } }
    child.stdout.on('data', seen); child.stderr.on('data', seen)
    child.on('close', (code, signal) => resolve({ code, signal, out, sent }))
  })
  // Under the lock: during the archive's rename. Before: the listener never ran, and the upload went on to the end, exit 0
  let to = fresh('f-signal-locked')
  let r = await interrupted(to, `mv -f -- '\\.upload-[0-9a-f]+\\.${name.replace(/\./g, '\\.')}'`, `sending source/${name}.sha256`)
  assert.ok(r.sent, r.out)
  assert.equal(r.code, 130, r.out)
  assert.match(r.out, /Stopped \(SIGINT\): nothing more is sent/)
  assert.doesNotMatch(r.out, /sending source\/index\.json|sending slandr-|Done:/)
  assert.ok(!existsSync(path.join(sourceFolder(to), '.upload-lock')), 'the lock removed')
  assert.deepEqual(listing(to), ['source'], 'no packages, no desktop.json')
  assert.deepEqual(listing(sourceFolder(to)), [name, `${name}.sha256`], 'the archive the step finished, and no index')
  // After the lock: during the packages' copy, the listener is gone, so the signal ends it there and then. Before: ignored,
  // exit 0, desktop.json sent
  to = fresh('f-signal-after')
  r = await interrupted(to, `chmod a\\+r -- 'slandr-${VERSION.replace(/\./g, '\\.')}-setup\\.exe'`, `sending slandr-${VERSION}-setup.exe `)
  assert.ok(r.sent, r.out)
  assert.equal(r.signal, 'SIGINT', r.out)
  assert.ok(!existsSync(path.join(to, 'desktop.json')), 'desktop.json not sent')
  assert.ok(!existsSync(path.join(sourceFolder(to), '.upload-lock')))
  assert.deepEqual(indexVersions(to), [VERSION])
})

test('a swap that fails takes its temporary files away; --check lists any left, and a lock with its age and the rmdir (fix round 3, A3 NIT 2 and 5)', { skip }, () => {
  const tool = path.join(mini_(), 'apps/desktop/scripts/upload.mjs')
  const from = release(fresh('r-left'), { prefix: 'slandr', version: VERSION })
  const archive = sourceArchive(path.join(scratch, 's-left'), VERSION)
  const up = (to, env = {}) => run(tool, ['--to', `eric@example.invalid:${to}`, '--from', from, '--unsigned', '--source', archive], { env })
  const temps = (to) => [...listing(to), ...listing(sourceFolder(to)).map((n) => `source/${n}`)].filter((n) => /(^|\/)\.upload-[0-9a-f]/.test(n))
  // The index's renames drop: before, its three .upload-<hex>.* files stayed in source/ for good
  let to = fresh('f-left')
  let r = up(to, { FAIL_RE: "mv -f -- '\\.upload-[0-9a-f]+\\.index\\.json'" })
  assert.equal(r.code, 1, r.out)
  assert.deepEqual(temps(to), [])
  // here too: a rename that fails (a folder where index.html goes)
  const local = fresh('f-left-local')
  assert.equal(run(tool, ['--to', local, '--from', from, '--unsigned', '--source', archive]).code, 0)
  rmSync(path.join(sourceFolder(local), 'index.html')); mkdirSync(path.join(sourceFolder(local), 'index.html', 'x'), { recursive: true })
  r = run(tool, ['--to', local, '--from', from, '--unsigned', '--source', archive])
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /couldn't write .*'s source\/ \(E[A-Z]+\)\. What was sent before this is listed above; run the upload again/)
  assert.deepEqual(temps(local), [])
  // The removal drops too: said, and --check lists them, with the command that clears them
  to = fresh('f-left-kept')
  r = up(to, { FAIL_RE: "mv -f -- '\\.upload-[0-9a-f]+\\.index\\.json'|rm -f -- '\\.upload-" })
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /couldn't remove \.upload-[0-9a-f]{12}\.index\.json, .* --check lists them/)
  assert.equal(temps(to).length, 3)
  const checked = () => run(tool, ['--to', `eric@example.invalid:${to}`, '--check', '--web', 'none'])
  let c = checked()
  assert.match(c.out, new RegExp(`left by an upload that stopped part way: ${temps(to).map((n) => n.replace(/\./g, '\\.')).join(', ')}\\. No app or page reads them; once no upload is running, remove them \\(ssh eric@example\\.invalid 'cd '\\\\''.*'\\\\'' && rm -f -- '\\\\''source/\\.upload-`))
  assert.doesNotMatch(c.out, /upload-lock/)
  // A lock left behind: before, --check said nothing of it
  mkdirSync(path.join(sourceFolder(to), '.upload-lock'))
  c = checked()
  assert.match(c.out, /source\/\.upload-lock is there \(since \d{4}-\d\d-\d\dT[\d:.]+Z, 0 minutes ago\): an upload is writing the source index now, or one that was stopped part way left it, and the next upload waits 120 s for it, then stops\. Once no upload is running, remove it: ssh eric@example\.invalid 'rm -r -- '\\''.*\/source\/\.upload-lock'\\'''/)
})

// Fix round 4 (A4 N5): --check's commands name the folder quoted, so they work in a folder with a space in its name.
// Before: "cd: too many arguments" (exit 2) for the files, and the lock's rmdir failed (exit 1)
test('--check\'s commands for what an upload left work in a folder with a space in its name, over SSH and here (fix round 4, A4 N5)', { skip }, () => {
  const tool = path.join(mini_(), 'apps/desktop/scripts/upload.mjs')
  const from = release(fresh('r-space'), { prefix: 'slandr', version: VERSION })
  const archive = sourceArchive(path.join(scratch, 's-space'), VERSION)
  const temps = (to) => [...listing(to), ...listing(sourceFolder(to)).map((n) => `source/${n}`)].filter((n) => /(^|\/)\.upload-[0-9a-f]/.test(n))
  for (const over of ['ssh', 'here']) {
    const to = fresh(`f space ${over}`), where = over === 'ssh' ? `eric@example.invalid:${to}` : to
    // three left (the index's renames and their removal drop over SSH; here, put there as a drop would leave them)
    if (over === 'ssh') assert.equal(run(tool, ['--to', where, '--from', from, '--unsigned', '--source', archive], { env: { FAIL_RE: "mv -f -- '\\.upload-[0-9a-f]+\\.index\\.json'|rm -f -- '\\.upload-" } }).code, 1)
    else {
      assert.equal(run(tool, ['--to', where, '--from', from, '--unsigned', '--source', archive]).code, 0)
      for (const n of ['index.json', 'SHA256SUMS', 'index.html']) writeFileSync(path.join(sourceFolder(to), `.upload-0123456789ab.${n}`), 'x')
    }
    mkdirSync(path.join(sourceFolder(to), '.upload-lock', 'another-upload'), { recursive: true })
    assert.equal(temps(to).length, 3, over)
    const c = run(tool, ['--to', where, '--check', '--web', 'none'])
    const files = /remove them \((.*)\)$/m.exec(c.out)?.[1], lock = /remove it: (.*)$/m.exec(c.out)?.[1]
    assert.ok(files && lock, c.out)
    for (const command of [files, lock]) {
      const r = spawnSync('bash', ['-c', command], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
      assert.equal(r.status, 0, `${over}: ${command}: ${r.stderr}`)
    }
    assert.deepEqual(temps(to), [], over)
    assert.ok(!existsSync(path.join(sourceFolder(to), '.upload-lock')), `${over}: the lock cleared`)
  }
})

// Fix round 4 (A4 N1, N2 and the passphrase): a signal as the lock is made or removed, a terminal's Ctrl-C (to the whole
// process group, so the ssh running then ends too), and Ctrl-C at the passphrase prompt each stop the upload, said as
// stopped, with no lock left. Before: the lock stayed in the first three, and the next three ended "Error: …", exit 1
test('a signal as the source lock is made or removed, a Ctrl-C that ends the ssh running then, or Ctrl-C at the passphrase: stopped, exit 130, no lock left (fix round 4, A4 N1 and N2)', { skip }, async () => {
  const tool = path.join(mini_(), 'apps/desktop/scripts/upload.mjs')
  const from = release(fresh('r-stop'), { prefix: 'slandr', version: VERSION })
  const archive = sourceArchive(path.join(scratch, 's-stop'), VERSION), name = path.basename(archive)
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: path.join(scratch, 'tmp'), NODE_PATH: path.join(app, 'node_modules'), SLOW_S: '3' }
  const lockThere = (to) => existsSync(path.join(sourceFolder(to), '.upload-lock'))
  // SIGINT to the upload alone or to its process group (as a terminal's Ctrl-C), 300 ms after `ready`, while the
  // stand-in ssh waits on the command SLOW_RE matches (before running it, or after with SLOW_WHEN=after)
  const stopped = (to, { slowRe, when = 'before', ready, group, more = {} }) => new Promise((resolve) => {
    const child = spawn(process.execPath, [tool, '--to', `eric@example.invalid:${to}`, '--from', from, '--unsigned', '--source', archive], { env: { ...env, SLOW_RE: slowRe, SLOW_WHEN: when, ...more }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    let out = '', sent = false
    child.stdout.on('data', (d) => { out += d }); child.stderr.on('data', (d) => { out += d })
    const poll = setInterval(() => {
      if (sent || !ready(out)) return
      sent = true; clearInterval(poll)
      setTimeout(() => process.kill(group ? -child.pid : child.pid, 'SIGINT'), 300)
    }, 50)
    child.on('close', (code, signal) => { clearInterval(poll); resolve({ code, signal, out, sent }) })
  })
  const cases = [
    // the mkdir window: the lock made, the ssh not back yet
    { label: 'as the lock is made, to the upload', slowRe: "mkdir '[^']*upload-lock'", when: 'after', ready: (_, to) => lockThere(to), group: false, left: [] },
    { label: 'as the lock is made, to the group', slowRe: "mkdir '[^']*upload-lock'", when: 'after', ready: (_, to) => lockThere(to), group: true, left: [] },
    // the rmdir window: the index written, the lock's removal not run yet (the group's Ctrl-C ends that ssh)
    { label: 'as the lock is removed, to the group', slowRe: "rmdir '[^']*upload-lock/", ready: (_, to) => existsSync(path.join(sourceFolder(to), 'index.json')), group: true, left: ['source'], index: true },
    // a terminal's Ctrl-C while an ssh under the lock runs: the index read, the archive's rename
    { label: 'during the index read, to the group', slowRe: "index\\.json'; elif|cat '[^']*/source/index\\.json'", ready: (_, to) => lockThere(to), group: true, left: [] },
    { label: 'during the index read, to the group, its ssh ending 255', slowRe: "index\\.json'; elif|cat '[^']*/source/index\\.json'", ready: (_, to) => lockThere(to), group: true, left: [], more: { INT_255: '1' } },
    { label: "during the archive's rename, to the group", slowRe: `mv -f -- '\\.upload-[0-9a-f]+\\.${name.replace(/\./g, '\\.')}'`, ready: (out) => out.includes(`sending source/${name}.sha256`), group: true, left: [] },
  ]
  for (const c of cases) {
    const to = fresh(`f-stop-${cases.indexOf(c)}`)
    const r = await stopped(to, { ...c, ready: (out) => c.ready(out, to) })
    assert.ok(r.sent, `${c.label}: ${r.out}`)
    assert.equal(r.code, 130, `${c.label}: ${r.out}`)
    assert.match(r.out, /Stopped \(SIGINT\): nothing more is sent/, c.label)
    assert.doesNotMatch(r.out, /^Error:/m, c.label)
    assert.ok(!lockThere(to), `${c.label}: no lock left`)
    assert.deepEqual(listing(to), c.left, `${c.label}: no packages, no desktop.json`)
    if (c.index) assert.deepEqual(indexVersions(to), [VERSION], c.label)
    if (c.more) assert.match(r.out, /Killed by signal 2\./, `${c.label}: the ssh ended 255`)
  }
  // Ctrl-C at the passphrase prompt (read raw, so it comes as a character): before, "Error: Stopped", exit 1
  const to = fresh('f-stop-passphrase')
  mkdirSync(to)
  const { tool: signed, env: runEnv } = miniRun(from, 'stop-passphrase')
  const r = run(signed, ['--to', `eric@example.invalid:${to}`, '--run', '42', '--key', key('current')], { answers: ['\u0003'], env: runEnv })
  assert.equal(r.asked, 1, r.out)
  assert.equal(r.code, 130, r.out)
  assert.match(r.out, /Stopped \(SIGINT\): nothing more is sent, and .*'s source\/\.upload-lock is removed as it ends/)
  assert.ok(!lockThere(to), 'no lock left')
  assert.deepEqual(listing(to), [], 'nothing sent')
})

// Fix round 5 (A5 N2): the lock's mkdir ran and the connection then dropped and stayed down: the lock was left with no
// word about it (the next upload waited 120 s, then refused); and a lock made without its owner folder was left empty,
// which no upload removes. Now the first is said with how to clear it, and the second is taken away as it's made.
test('a lock made as the connection drops and stays down is said, with how to clear it; one made without its owner folder is taken away (fix round 5, A5 N2)', { skip }, () => {
  const tool = path.join(mini_(), 'apps/desktop/scripts/upload.mjs')
  const from = release(fresh('r-down'), { prefix: 'slandr', version: VERSION })
  const archive = sourceArchive(path.join(scratch, 's-down'), VERSION)
  const lock = (to) => path.join(sourceFolder(to), '.upload-lock')
  const up = (to, env) => run(tool, ['--to', `eric@example.invalid:${to}`, '--from', from, '--unsigned', '--source', archive], { env: { SLANDR_UPLOAD_LOCK_WAIT_S: '2', ...env } })
  const to = fresh('f-down it\'s'), down = path.join(scratch, 'down')
  rmSync(down, { force: true })
  const r = up(to, { DOWN_RE: "^if mkdir .*upload-lock' 2>", DOWN_FILE: down })
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /couldn't make source\/\.upload-lock in .* \(ssh exited 255: the connection failed or dropped\)/)
  const said = /source\/\.upload-lock may be left, made by this upload as the connection failed: if --check lists it, remove it \((ssh .*)\) once no other upload is running/.exec(r.out)
  assert.ok(said, r.out)
  assert.equal(readdirSync(lock(to)).length, 1, 'the lock, with its owner folder')
  assert.deepEqual(listing(to), ['source'], 'nothing sent')
  // the connection back: the command as said clears it, and the next upload goes through
  rmSync(down)
  const cleared = spawnSync('bash', ['-c', said[1]], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
  assert.equal(cleared.status, 0, cleared.stderr)
  assert.ok(!existsSync(lock(to)), 'the command removed the lock')
  assert.equal(up(to).code, 0)
  assert.ok(!existsSync(lock(to)))
  // The owner folder's mkdir fails: the lock goes with it, and nothing is said about a lock left
  const to2 = fresh('f-down-owner')
  const r2 = up(to2, { MKDIR_FAIL_RE: 'upload-lock/[0-9]+-[0-9a-f]+$' })
  assert.equal(r2.code, 1, r2.out)
  assert.match(r2.out, /couldn't make source\/\.upload-lock in /)
  assert.doesNotMatch(r2.out, /may be left/)
  assert.ok(!existsSync(lock(to2)), 'no lock left')
  // (a connection that comes back: the lock this upload made is removed as it ends, and nothing is said about it)
  const to3 = fresh('f-down-back')
  const r3 = up(to3, { DOWN_RE: "^if mkdir .*upload-lock' 2>" })
  assert.equal(r3.code, 1, r3.out)
  assert.doesNotMatch(r3.out, /may be left/)
  assert.ok(!existsSync(lock(to3)), 'no lock left')
})

// Fix round 5 (A5 N3): a terminal closed at the passphrase prompt reached it as the end of its input, the promise never
// settled, and Node ended with 13 (its "unsettled top-level await"); now it's a hang-up's stop
test('a terminal closed at the passphrase prompt: stopped as a hang-up, exit 129, no lock left, nothing sent (fix round 5, A5 N3)', { skip }, () => {
  const from = release(fresh('r-hangup'), { prefix: 'slandr', version: VERSION })
  const to = fresh('f-hangup')
  mkdirSync(to)
  const { tool, env } = miniRun(from, 'hangup')
  for (let i = 0; i < 3; i++) {
    const r = run(tool, ['--to', `eric@example.invalid:${to}`, '--run', '42', '--key', key('current')], { answers: [null], env })
    assert.equal(r.asked, 1, r.out)
    assert.equal(r.code, 129, `try ${i + 1}: ${r.out}`)
    assert.ok(!existsSync(path.join(sourceFolder(to), '.upload-lock')), 'no lock left')
    assert.deepEqual(listing(to).filter((n) => n !== 'source'), [], 'nothing sent')
  }
})

test('--from with package.mjs\'s lockfile beside the packages: the archive\'s must be that one (fix round 2, A2 NIT 2)', { skip }, () => {
  const from = release(fresh('r-fromlock'))
  mkdirSync(path.join(from, 'desktop-lock'))
  writeFileSync(path.join(from, 'desktop-lock', 'package-lock.json'), RUN_LOCK)
  const made = '{"name":"slandr","lockfileVersion":3,"packages":{"node_modules/x":{"version":"6.6.6"}}}\n'
  for (const unsigned of [false, true]) {
    const tryIt = (archive) => { const to = fresh(`f-fromlock-${unsigned}`); return { to, r: signedTest(to, from, '0.9.81', ['--source', archive]) } }
    const tryUnsigned = (archive) => { const to = fresh(`f-fromlock-${unsigned}`); return { to, r: run(path.join(mini_(), 'apps/desktop/scripts/upload.mjs'), ['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--unsigned', '--source', archive]) } }
    const attempt = unsigned ? tryUnsigned : tryIt
    // Before: a made-up lockfile in the archive was taken, and SOURCE-INFO said it named what the packages carry
    const made_ = attempt(sourceArchive(path.join(scratch, `s-fromlock-made-${unsigned}`), '0.9.81', { lock: made }))
    assert.equal(made_.r.code, 1, made_.r.out)
    assert.match(made_.r.out, /slandr-0\.9\.81-source\.tar\.gz's apps\/desktop\/desktop-lock\.json isn't .*desktop-lock\/package-lock\.json, the lockfile package\.mjs kept beside these packages, so it isn't the source of these packages/)
    assert.deepEqual(listing(made_.to), [])
    const none = attempt(sourceArchive(path.join(scratch, `s-fromlock-none-${unsigned}`), '0.9.81'))
    assert.equal(none.r.code, 1, none.r.out)
    assert.match(none.r.out, /holds no apps\/desktop\/desktop-lock\.json: the source of these packages carries the lockfile they were built with/)
    assert.deepEqual(listing(none.to), [])
    const same = attempt(sourceArchive(path.join(scratch, `s-fromlock-same-${unsigned}`), '0.9.81', { lock: RUN_LOCK }))
    assert.equal(same.r.code, 0, same.r.out)
  }
})

test('a folder under the archive\'s name stops the upload before anything is sent, here and over SSH (fix round 2, A2 NIT 3)', { skip }, () => {
  const to = fresh('f-dirname')
  mkdirSync(path.join(sourceFolder(to), 'slandr-0.9.81-source.tar.gz'), { recursive: true })
  let r = signedTest(to, release(fresh('r-dirname')), '0.9.81', ['--source', sourceArchive(path.join(scratch, 's-dirname'), '0.9.81')])
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, /source\/slandr-0\.9\.81-source\.tar\.gz in .* is there, and isn't a file: move it aside\. Nothing more was sent/)
  assert.equal(r.asked, 0)
  assert.deepEqual(folderState(to), { 'source/': 'folder', 'source/slandr-0.9.81-source.tar.gz/': 'folder' })
  const to2 = fresh('f-dirname-ssh'), name = `slandr-${VERSION}-source.tar.gz`
  mkdirSync(path.join(sourceFolder(to2), name), { recursive: true })
  r = run(path.join(mini_(), 'apps/desktop/scripts/upload.mjs'), ['--to', `eric@example.invalid:${to2}`, '--from', release(fresh('r-dirname-ssh'), { prefix: 'slandr', version: VERSION }), '--unsigned', '--source', sourceArchive(path.join(scratch, 's-dirname-ssh'), VERSION)])
  assert.equal(r.code, 1, r.out)
  assert.match(r.out, new RegExp(`source/${name.replace(/\./g, '\\.')} in .* is there, and isn't a file: move it aside`))
  assert.deepEqual(folderState(to2), { 'source/': 'folder', [`source/${name}/`]: 'folder' })
})

// ------------------------------------------------------------ slandr.dev's feed (1.0.0): --feed
const site = (name) => path.join(fresh(name), 'public', 'desktop')
const RELEASE_AT = `https://github.com/slandrhq/slandr/releases/download/v${VERSION}/`
const updater = createRequire(path.join(app, 'package.json'))('electron-updater/out/providers/Provider.js')
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** A test key in a folder of its own, so its record is its own. */
const keyIn = (dir, role = 'current') => {
  const d = path.join(scratch, dir), file = path.join(d, `TEST-ONLY-slandr-update-${role}.key`)
  if (!existsSync(file)) { mkdirSync(d, { recursive: true }); cpSync(testKeyFile(role), file) }
  return file
}
/**
 * The release v<version> as gh api gives it, for the stand-in gh: `from`'s four packages as its assets, each with its
 * sha256 digest (none with digests false), one byte of `change` changed, `omit` left off, `rename` under other names;
 * an asset's state other than "uploaded" in `states` (GitHub's "starter": an upload never finished; gh 2.46.0 measured
 * 2026-12-13 gives state "uploaded" and digest null on assets from 2026-12-09); no release at all with tag null.
 * Returns the stand-in's settings.
 */
function ghRelease(from, name, { version = VERSION, prefix = 'slandr', draft = false, digests = true, omit = [], change = null, rename = {}, states = {}, tag = `v${version}` } = {}) {
  const dir = fresh(`release-${name}`)
  mkdirSync(path.join(dir, 'assets'), { recursive: true })
  const names = [`${prefix}-${version}-setup.exe`, `${prefix}-${version}-setup.exe.blockmap`, `${prefix}-${version}-x86_64.AppImage`, `${prefix}-${version}-linux-amd64.deb`]
  const assets = names.filter((n) => !omit.includes(n)).map((n, i) => {
    const bytes = Buffer.from(readFileSync(path.join(from, n)))
    if (n === change) bytes[100] ^= 1
    writeFileSync(path.join(dir, 'assets', String(9000 + i)), bytes)
    return { id: 9000 + i, name: rename[n] ?? n, size: bytes.length, state: states[n] ?? 'uploaded', digest: digests ? `sha256:${createHash('sha256').update(bytes).digest('hex')}` : null }
  })
  writeFileSync(path.join(dir, 'releases.json'), JSON.stringify([{ tag_name: 'v0.9.70', draft: false, assets: [] }, ...(tag ? [{ tag_name: tag, draft, assets }] : [])]))
  return { GH_RELEASES: path.join(dir, 'releases.json'), GH_ASSETS: path.join(dir, 'assets') }
}
/** Each line of a feed file against the run's: the url: lines under files: and path: on `base`, every other the same. */
function onlyLocations(before, after, base) {
  const b = before.split('\n'), a = after.split('\n')
  assert.equal(a.length, b.length)
  let changed = 0, top = null
  for (const [i, line] of b.entries()) {
    if (/^\S/.test(line)) top = line
    const moved = (/^path: /.test(line) || (top === 'files:' && /^ {2}- url: /.test(line))) && !line.includes('://')
    assert.equal(a[i], moved ? line.replace(/^( {2}- url: |path: )/, `$1${base}`) : line)
    changed += moved ? 1 : 0
  }
  return changed
}

test('--feed: the run\'s update files signed into a folder outside the checkout, each package on the release and every other byte the same; the record names the feed; a draft in a private repository said; a dry run writes nothing', { skip }, () => {
  const from = release(fresh('r-feed'), { prefix: 'slandr', version: VERSION })
  const { tool, env } = miniRun(from, 'feed')
  const to = site('site-feed')
  mkdirSync(to, { recursive: true })
  writeFileSync(path.join(to, 'README.txt'), 'the site\'s own\n')
  rmSync(path.join(bin, 'gh.log'), { force: true })
  const r = run(tool, ['--feed', '--to', to, '--run', '42', '--key', key('current')], { answers: [PASS], env: { ...env, ...ghRelease(from, 'gh-feed') } })
  assert.equal(r.code, 0, r.out)
  assert.equal(r.asked, 1)
  // where the packages are, said before the passphrase
  const said = r.out.indexOf(`The feed's packages: ${RELEASE_AT}<name>, the release v${VERSION} of slandrhq/slandr (this clone's repository)`)
  assert.ok(said >= 0 && said < r.out.indexOf('Passphrase for '), r.out)
  assert.deepEqual(listing(to), ['README.txt', 'latest-linux.yml', 'latest-linux.yml.sig', 'latest.yml', 'latest.yml.sig'])
  assert.match(r.out, /also in .*, left as they are: README\.txt/)
  for (const name of ['latest.yml', 'latest-linux.yml']) {
    const before = readFileSync(path.join(from, name), 'utf8'), after = readFileSync(path.join(to, name))
    assert.equal(onlyLocations(before, after.toString('utf8'), RELEASE_AT), 2)
    const check = verify({ file: name, yml: after, sig: readFileSync(path.join(to, `${name}.sig`)), keys })
    assert.ok(check.ok, check.reason)
    // as the app resolves them, against its feed
    const info = updater.parseUpdateInfo(after.toString('utf8'), name, 'https://slandr.dev/desktop/')
    assert.deepEqual(updater.resolveFiles(info, new URL('https://slandr.dev/desktop/')).map((f) => f.url.href), [`${RELEASE_AT}${/url: (\S+)/.exec(before)[1]}`])
  }
  const signed = record().slice(-2)
  assert.deepEqual(signed.map((e) => [e.to, e.file, e.version]), [['https://slandr.dev/desktop', 'latest.yml', VERSION], ['https://slandr.dev/desktop', 'latest-linux.yml', VERSION]])
  // the packages by GitHub's digest; no source asked of the run
  const log = readFileSync(path.join(bin, 'gh.log'), 'utf8')
  assert.match(log, /^repo view --json nameWithOwner$/m)
  assert.match(log, /^api repos\/slandrhq\/slandr\/releases\?per_page=100$/m)
  assert.doesNotMatch(log, /-n source|releases\/assets/)
  // A draft in a private repository: signed, and said; with no digests, each asset downloaded with gh and compared. A
  // dry run: nothing written, no record
  const count = record().length
  const dry = site('site-feed-dry')
  const d = run(tool, ['--feed', '--to', dry, '--run', '42', '--key', key('current'), '--dry-run'], { answers: [PASS], env: { ...env, ...ghRelease(from, 'gh-feed-draft', { draft: true, digests: false }), GH_PRIVATE: 'true' } })
  assert.equal(d.code, 0, d.out)
  assert.match(d.out, /the release is a draft, and in a private repository \(slandrhq\/slandr\): apps can't download its packages until both are public/)
  assert.match(d.out, new RegExp(`${esc(`slandr-${VERSION}-linux-amd64.deb`)}: GitHub gives no digest for it, so it was downloaded with gh and compared`))
  assert.match(d.out, /signed latest\.yml with key .* \(checked; not sent\)/)
  assert.ok(!existsSync(dry), 'nothing written')
  assert.equal(record().length, count)
  // signed again later: over the live files, which the new signature postdates
  const again = run(tool, ['--feed', '--to', to, '--run', '42', '--key', key('current')], { answers: [PASS], env: { ...env, ...ghRelease(from, 'gh-feed-again') } })
  assert.equal(again.code, 0, again.out)
  assert.equal(record().length, count + 2)
})

test('--feed: refused before the passphrase with nothing written: no release, a missing .blockmap, one changed byte (by digest, or downloaded), another version\'s asset, an upload never finished (with a digest or none), no repository; --to over SSH or inside the checkout', { skip }, () => {
  const from = release(fresh('r-feed-no'), { prefix: 'slandr', version: VERSION })
  const { tool, env } = miniRun(from, 'feed-no')
  const to = site('site-feed-no')
  const exe = `slandr-${VERSION}-setup.exe`
  for (const [gh, said] of [
    [ghRelease(from, 'gh-no-1', { tag: null }), new RegExp(`slandrhq/slandr has no release v${esc(VERSION)}: release\\.yml's desktop-release job attaches the run's packages to it`)],
    [ghRelease(from, 'gh-no-2', { omit: [`${exe}.blockmap`] }), new RegExp(`the packages at ${esc(RELEASE_AT)} aren't run 42's: ${esc(exe)}\\.blockmap isn't on it`)],
    [ghRelease(from, 'gh-no-3', { change: `slandr-${VERSION}-x86_64.AppImage` }), /x86_64\.AppImage there has other bytes than the run's \(its sha256\)/],
    [ghRelease(from, 'gh-no-4', { change: `slandr-${VERSION}-linux-amd64.deb`, digests: false }), /linux-amd64\.deb there has other bytes than the run's/],
    [ghRelease(from, 'gh-no-5', { rename: { [exe]: 'slandr-0.9.70-setup.exe' } }), new RegExp(`${esc(exe)} isn't on it`)],
    // an upload GitHub never finished, its bytes the run's: never taken as attached, with a digest or without (fix round 1, S-4b)
    [ghRelease(from, 'gh-no-8', { states: { [exe]: 'starter' } }), new RegExp(`${esc(exe)} is "starter" there, not uploaded`)],
    [ghRelease(from, 'gh-no-9', { states: { [exe]: 'starter' }, digests: false }), new RegExp(`${esc(exe)} is "starter" there, not uploaded`)],
    [{ ...ghRelease(from, 'gh-no-6'), GH_REPO_FAIL: '1' }, /gh repo view failed \(none of the git remotes point to a known GitHub host \(stand-in\)\)/],
  ]) {
    const r = run(tool, ['--feed', '--to', to, '--run', '42', '--key', key('current')], { answers: [PASS], env: { ...env, ...gh } })
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, said)
    assert.match(r.out, /Nothing was signed or written/)
    assert.equal(r.asked, 0)
    assert.ok(!existsSync(to), 'nothing written')
  }
  // where it writes: never over SSH, never inside this checkout (through a link too); nothing for a folder of packages
  const link = path.join(fresh('feed-link'), 'clone')
  mkdirSync(path.dirname(link))
  symlinkSync(mini_(), link)
  const gh = ghRelease(from, 'gh-no-7')
  for (const [args, said] of [
    [['--to', `eric@example.invalid:${to}`, '--run', '42'], /--feed writes into a folder on this computer .*, never over SSH/],
    [['--to', path.join(mini_(), 'site/public/desktop'), '--run', '42'], /is inside this checkout/],
    [['--to', path.join(link, 'public/desktop'), '--run', '42'], /is inside this checkout/],
    [['--to', to, '--run', '42', '--keep', '1'], /--keep is for a folder that holds the packages: --feed writes the update files and their signatures only/],
    [['--to', to, '--resign'], /--resign of the feed isn't built yet/],
  ]) {
    const r = run(tool, ['--feed', ...args, '--key', key('current')], { answers: [PASS], env: { ...env, ...gh } })
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, said)
    assert.equal(r.asked, 0)
  }
  assert.ok(!existsSync(to))
  assert.ok(!existsSync(path.join(mini_(), 'site')))
  // a test build's feed says where its packages are
  assert.match(upload(['--feed', '--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current')]).out, /a test build's feed needs --packages-at/)
  assert.match(upload(['--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--key', key('current'), '--packages-at', 'https://x.example/v0.9.81/']).out, /--packages-at is for --feed/)
})

test('--feed rewrites only where the packages are: a releaseNotes block hiding url: and path: lines stays byte for byte; Codex\'s flow-syntax file refused at the run\'s packages, and a flow-syntax file of the real ones refused as not electron-builder\'s', { skip }, () => {
  const from = release(fresh('r-feed-notes'), { prefix: 'slandr', version: VERSION })
  const name = `slandr-${VERSION}-x86_64.AppImage`
  const real = readFileSync(path.join(from, name))
  const notes = `releaseNotes: |\n  - url: ${name}\n    sha512: ${sha512(randomBytes(8))}\n  path: ${name}\n`
  const yml = readFileSync(path.join(from, 'latest-linux.yml'), 'utf8')
  writeFileSync(path.join(from, 'latest-linux.yml'), yml.replace('releaseDate:', `${notes}releaseDate:`))
  const { tool, env } = miniRun(from, 'feed-notes')
  const gh = ghRelease(from, 'gh-feed-notes')
  const to = site('site-feed-notes')
  const r = run(tool, ['--feed', '--to', to, '--run', '42', '--key', key('current')], { answers: [PASS], env: { ...env, ...gh } })
  assert.equal(r.code, 0, r.out)
  const after = readFileSync(path.join(to, 'latest-linux.yml'), 'utf8')
  assert.ok(after.includes(notes), 'the notes as they were')
  assert.equal(onlyLocations(readFileSync(path.join(from, 'latest-linux.yml'), 'utf8'), after, RELEASE_AT), 2)
  const parse = (t) => updater.parseUpdateInfo(t, 'latest-linux.yml', 'https://slandr.dev/desktop/')
  const strip = (i) => { const c = JSON.parse(JSON.stringify(i)); delete c.path; for (const f of c.files) delete f.url; return c }
  assert.deepEqual(strip(parse(after)), strip(parse(readFileSync(path.join(from, 'latest-linux.yml'), 'utf8'))))
  // Codex's example (upload.test's flow-syntax files naming other bytes, under notes naming the real ones): the run's
  // packages don't match it, as in folder mode
  const evil = randomBytes(200_000)
  const date = new Date(Date.now() - 3600000).toISOString()
  for (const [text, said] of [
    [`version: ${VERSION}\nfiles: [{url: ${name}, sha512: ${sha512(evil)}, size: ${evil.length}}]\npath: ${name}\n"sha512": ${sha512(evil)}\nreleaseNotes: |\n  - url: ${name}\n    sha512: ${sha512(real)}\n    size: ${real.length}\nreleaseDate: '${date}'\n`, new RegExp(`${esc(name)}'s sha512 here isn't the one in latest-linux\\.yml`)],
    [`version: ${VERSION}\nfiles: [{url: ${name}, sha512: ${sha512(real)}, size: ${real.length}}]\npath: ${name}\nsha512: ${sha512(real)}\nreleaseDate: '${date}'\n`, /latest-linux\.yml isn't in the form electron-builder writes/],
  ]) {
    writeFileSync(path.join(from, 'latest-linux.yml'), text)
    const { tool: t2, env: e2 } = miniRun(from, 'feed-notes-2')
    const bad = run(t2, ['--feed', '--to', site('site-feed-notes-2'), '--run', '42', '--key', key('current')], { answers: [PASS], env: { ...e2, ...gh } })
    assert.equal(bad.code, 1, bad.out)
    assert.match(bad.out, said)
    assert.equal(bad.asked, 0)
  }
})

test('the bridge is signed first: signing a folder while the record holds a feed signature says apps that take it refuse the feed\'s as replayed, with the command that signs the feed again; --resign of it after the feed is refused unless --after-feed-ok; the bridge never names another host: the session would go there', { skip }, () => {
  const from = release(fresh('r-order'), { prefix: 'slandr', version: VERSION })
  const { tool, env } = miniRun(from, 'order')
  const k = keyIn('tkeys-order')
  const bridge = fresh('f-order'), feedTo = site('site-order')
  const gh = ghRelease(from, 'gh-order')
  // the bridge first, then the feed: nothing to say
  let r = run(tool, ['--to', bridge, '--run', '42', '--key', k], { answers: [PASS], env: { ...env, ...gh } })
  assert.equal(r.code, 0, r.out)
  assert.doesNotMatch(r.out, /NOTE|sign the feed again/)
  r = run(tool, ['--feed', '--to', feedTo, '--run', '42', '--key', k], { answers: [PASS], env: { ...env, ...gh } })
  assert.equal(r.code, 0, r.out)
  // the bridge signed after the feed: said before the passphrase, and again at the end
  r = run(tool, ['--to', bridge, '--run', '42', '--key', k], { answers: [PASS], env: { ...env, ...gh } })
  assert.equal(r.code, 0, r.out)
  const note = r.out.indexOf("NOTE: https://slandr.dev/desktop's latest.yml was signed at ")
  assert.ok(note >= 0 && note < r.out.indexOf('Passphrase for '), r.out)
  assert.match(r.out, new RegExp(`An app that takes this folder's latest\\.yml, signed now, then refuses the feed's as replayed \\(older than the one it took\\)\\. Sign the feed again after this, from the same run: node apps/desktop/scripts/upload\\.mjs --feed --to <the slandr-site checkout>/public/desktop --run 42 --key ${esc(k)}`))
  assert.match(r.out, /NOTE: https:\/\/slandr\.dev\/desktop's latest-linux\.yml was signed at /)
  assert.match(r.out, /And sign the feed again, so its latest\.yml and latest-linux\.yml are newer than this folder's: node apps\/desktop\/scripts\/upload\.mjs --feed/)
  // which the feed then is
  r = run(tool, ['--feed', '--to', feedTo, '--run', '42', '--key', k], { answers: [PASS], env: { ...env, ...gh } })
  assert.equal(r.code, 0, r.out)
  const order = JSON.parse(readFileSync(path.join(path.dirname(k), 'slandr-update-signed.json'), 'utf8')).signed.filter((e) => e.file === 'latest.yml')
  assert.deepEqual(order.map((e) => (e.to === 'https://slandr.dev/desktop' ? 'feed' : 'bridge')), ['bridge', 'feed', 'bridge', 'feed'])
  assert.ok(Date.parse(order[3].signedAt) > Date.parse(order[2].signedAt))
  // A run built more than 30 days ago is refused before the passphrase; the hint never sends the bridge (the feed has
  // signed its files since) or the feed to --resign (fix round 2, N-10)
  const stale = release(fresh('r-order-stale'), { prefix: 'slandr', version: VERSION, releaseDate: new Date(Date.now() - 31 * 86400000).toISOString() })
  const { tool: staleTool, env: staleEnv } = miniRun(stale, 'order-stale')
  const staleGh = ghRelease(stale, 'gh-order-stale')
  r = run(staleTool, ['--to', bridge, '--run', '42', '--key', k], { answers: [PASS], env: { ...staleEnv, ...staleGh } })
  assert.equal(r.code, 1, r.out)
  assert.equal(r.asked, 0)
  assert.match(r.out, /more than 30 days ago: is this computer's clock right\? A release goes up within days of its build \(not this folder: https:\/\/slandr\.dev\/desktop has signed latest(-linux)?\.yml since, so --resign refuses it, and slandr\.app's bridge, signed once for 1\.0\.0, lapses\)\. Nothing was signed/)
  assert.doesNotMatch(r.out, /keeps a live one fresh/)
  r = run(staleTool, ['--feed', '--to', feedTo, '--run', '42', '--key', k], { answers: [PASS], env: { ...staleEnv, ...staleGh } })
  assert.equal(r.code, 1, r.out)
  assert.equal(r.asked, 0)
  assert.match(r.out, /A release goes up within days of its build \(the feed has no --resign yet: the next release signs it again\)\. Nothing was signed/)
  assert.doesNotMatch(r.out, /keeps a live one fresh/)
  // --resign of the bridge after the feed (fix round 1, S-1): the 100-day chore once run against slandr.app. Refused
  // before the passphrase, nothing changed, unless --after-feed-ok, which then says to sign the feed again
  const sigBefore = readFileSync(path.join(bridge, 'latest.yml.sig'))
  r = run(tool, ['--to', bridge, '--resign', '--key', k], { answers: [PASS], env })
  assert.equal(r.code, 1, r.out)
  assert.equal(r.asked, 0)
  assert.match(r.out, /https:\/\/slandr\.dev\/desktop has latest\.yml signed at [^ ]+ \([^)]+\) and latest-linux\.yml signed at [^ ]+ \([^)]+\) in .*\. A 0\.10\.x app that crosses after this folder is signed again takes their newer signatures, then refuses the feed's latest\.yml and latest-linux\.yml as replayed \(older than the one it took\), and gets no update from https:\/\/slandr\.dev\/desktop until the feed is signed later than this: from the feed's release run within 30 days of it \(node apps\/desktop\/scripts\/upload\.mjs --feed --to <the slandr-site checkout>\/public\/desktop --run <the feed's release run> --key [^)]+\), or by the next release\. The bridge \(slandr\.app's folder\) is signed once, for 1\.0\.0, and never again\. Nothing was signed\. If this folder must be signed again anyway and you will sign the feed after it, add --after-feed-ok/)
  assert.deepEqual(readFileSync(path.join(bridge, 'latest.yml.sig')), sigBefore)
  const dryAfter = run(tool, ['--to', bridge, '--resign', '--key', k, '--dry-run'], { answers: [PASS], env })
  assert.equal(dryAfter.code, 1, dryAfter.out)
  assert.equal(dryAfter.asked, 0)
  const misplaced = run(tool, ['--feed', '--to', feedTo, '--run', '42', '--key', k, '--after-feed-ok'], { answers: [PASS], env: { ...env, ...gh } })
  assert.equal(misplaced.code, 1, misplaced.out)
  assert.match(misplaced.out, /--after-feed-ok is for --resign of a folder whose update files the feed has signed since/)
  r = run(tool, ['--to', bridge, '--resign', '--key', k, '--after-feed-ok'], { answers: [PASS], env })
  assert.equal(r.code, 0, r.out)
  const resignNote = r.out.indexOf("NOTE (--after-feed-ok): https://slandr.dev/desktop's latest.yml was signed at ")
  assert.ok(resignNote >= 0 && resignNote < r.out.indexOf('Passphrase for '), r.out)
  assert.match(r.out, /And sign the feed again, so its latest\.yml and latest-linux\.yml are newer than this folder's: node apps\/desktop\/scripts\/upload\.mjs --feed/)
  assert.notDeepEqual(readFileSync(path.join(bridge, 'latest.yml.sig')), sigBefore)
  // and before any feed signature, --resign of the bridge is as it was: no word of the feed
  const k2 = keyIn('tkeys-order-2'), bridge2 = fresh('f-order-2')
  r = run(tool, ['--to', bridge2, '--run', '42', '--key', k2], { answers: [PASS], env: { ...env, ...gh } })
  assert.equal(r.code, 0, r.out)
  r = run(tool, ['--to', bridge2, '--resign', '--key', k2], { answers: [PASS], env })
  assert.equal(r.code, 0, r.out)
  assert.doesNotMatch(r.out, /NOTE|after-feed-ok|sign the feed again/)
  // The bridge never names another host (0.10.x apps send their session to slandr.app's folder, and requestHeaders go
  // with every request the updater makes): a package at an absolute address is refused, nothing sent
  const abroad = release(fresh('r-abroad'), { prefix: 'slandr', version: VERSION })
  const yml = readFileSync(path.join(abroad, 'latest.yml'), 'utf8')
  writeFileSync(path.join(abroad, 'latest.yml'), yml.replace(/^( {2}- url: |path: )/gm, `$1${RELEASE_AT}`))
  const { tool: t2, env: e2 } = miniRun(abroad, 'abroad')
  const out = fresh('f-abroad')
  const refused = run(t2, ['--to', out, '--run', '42', '--key', k], { answers: [PASS], env: e2 })
  assert.equal(refused.code, 1, refused.out)
  assert.match(refused.out, new RegExp(`latest\\.yml names "${esc(RELEASE_AT)}slandr-${esc(VERSION)}-setup\\.exe", which isn't a package in this folder`))
  assert.equal(refused.asked, 0)
  assert.deepEqual(listing(out), [])
})

// Three local servers, as the real path has them: A the feed (slandr.dev), B the release's address (github.com), which
// answers 302 to C, the asset host (release-assets.githubusercontent.com), on another origin. What each answers is in
// a control file, read at every request; every request is written down.
const FEED_WEB = `import http from 'node:http'; import { appendFileSync, readFileSync } from 'node:fs'; import path from 'node:path'
const [feedDir, assetDir, control] = process.argv.slice(2)
const mode = () => { try { return JSON.parse(readFileSync(control, 'utf8')) } catch { return {} } }
const note = (who, q) => appendFileSync(control + '.log', JSON.stringify({ who, method: q.method, url: q.url, range: q.headers.range ?? null, cookie: q.headers.cookie ?? null }) + '\\n')
const read = (dir, n) => { try { return readFileSync(path.join(dir, n)) } catch { return null } }
const a = http.createServer((q, r) => {
  note('A', q); const m = mode(); const [p, query] = q.url.split('?')
  if (m.feed === 'access') { r.writeHead(302, { Location: 'https://slandr.cloudflareaccess.com/cdn-cgi/access/login/slandr.dev?redirect_url=%2Fdesktop%2Flatest.yml' }); return r.end() }
  let b = read(feedDir, path.basename(p)); if (!b) { r.writeHead(404); return r.end() }
  if (m.feed === 'query' && query) b = Buffer.concat([b, Buffer.from('#')])
  r.writeHead(200); r.end(b)
})
const c = http.createServer((q, r) => {
  note('C', q); const m = mode(); const n = path.basename(q.url.split('?')[0])
  let b = m.asset === '404' ? null : read(assetDir, n); if (!b) { r.writeHead(404); return r.end() }
  if (m.asset === 'changed' && n.endsWith('.AppImage')) { b = Buffer.from(b); b[150000] ^= 1 }
  if (m.asset === 'short' && n.endsWith('.AppImage')) b = b.subarray(1)
  const range = q.headers.range
  if (range && m.asset !== 'no-range') {
    const parts = range.replace(/^bytes=/, '').split(',').map((s) => s.trim().split('-').map(Number))
    if (parts.length === 1) { const [s, e] = parts[0]; r.writeHead(206, { 'Content-Range': 'bytes ' + s + '-' + e + '/' + b.length, 'Content-Length': e - s + 1 }); return r.end(b.subarray(s, e + 1)) }
    if (m.asset !== 'no-multi') {
      const body = Buffer.concat(parts.flatMap(([s, e]) => [Buffer.from('--x\\r\\nContent-Range: bytes ' + s + '-' + e + '/' + b.length + '\\r\\n\\r\\n'), b.subarray(s, e + 1), Buffer.from('\\r\\n')]).concat([Buffer.from('--x--\\r\\n')]))
      r.writeHead(206, { 'Content-Type': 'multipart/byteranges; boundary=x', 'Content-Length': body.length }); return r.end(body)
    }
  }
  r.writeHead(200, { 'Content-Length': b.length, 'Accept-Ranges': 'bytes' }); r.end(b)
})
const bServer = http.createServer((q, r) => { note('B', q); r.writeHead(302, { Location: 'http://127.0.0.1:' + c.address().port + '/assets/' + path.basename(q.url.split('?')[0]) + '?signed=1' }); r.end() })
let up = 0
for (const s of [a, bServer, c]) s.listen(0, '127.0.0.1', () => { if (++up === 3) console.log(JSON.stringify({ a: a.address().port, b: bServer.address().port, c: c.address().port })) })
`

test('--check --feed: through the web with ?noCache= as the app asks, each package anonymously through the release\'s redirect (size and sha512), the .blockmap, Range; a query answered otherwise, a 404, other bytes or no Range fail; Access said; --quick', { skip }, async () => {
  const from = release(fresh('r-feed-web'))
  // (the exe's .blockmap as electron-builder writes one: gzipped JSON)
  writeFileSync(path.join(from, 'slandr-test-0.9.81-setup.exe.blockmap'), gzipSync(JSON.stringify({ version: '2', files: [{ name: 'file', offset: 0, checksums: [], sizes: [] }] })))
  const to = site('site-feed-web'), control = path.join(scratch, 'feed-web.json')
  writeFileSync(path.join(scratch, 'feed-web.mjs'), FEED_WEB)
  writeFileSync(control, '{}')
  const server = spawn(process.execPath, [path.join(scratch, 'feed-web.mjs'), to, from, control], { stdio: ['ignore', 'pipe', 'inherit'] })
  try {
    const ports = JSON.parse(await new Promise((resolve) => server.stdout.once('data', (d) => resolve(String(d)))))
    const at = `http://127.0.0.1:${ports.b}/slandrhq/slandr/releases/download/v0.9.81/`
    const sign = () => upload(['--feed', '--to', to, '--from', from, '--variant', 'test', '--version', '0.9.81', '--packages-at', at, '--key', key('current')], { answers: [PASS] })
    // A test build's packages are checked over HTTP before the passphrase: other bytes at the host refused
    writeFileSync(control, '{"asset":"changed"}')
    let r = sign()
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /slandr-test-0\.9\.81-x86_64\.AppImage at http:\/\/127\.0\.0\.1:\d+\/slandrhq\/slandr\/releases\/download\/v0\.9\.81\/ has other bytes than these/)
    assert.equal(r.asked, 0)
    writeFileSync(control, '{}')
    r = sign()
    assert.equal(r.code, 0, r.out)
    const check = (mode, ...extra) => { writeFileSync(control, JSON.stringify(mode)); rmSync(`${control}.log`, { force: true }); return upload(['--feed', '--to', to, '--check', '--variant', 'test', '--web', `http://127.0.0.1:${ports.a}/desktop`, ...extra], { tty: false }) }
    const asked = () => readFileSync(`${control}.log`, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    r = check({})
    assert.equal(r.code, 0, r.out)
    assert.match(r.out, /latest\.yml through http:\/\/127\.0\.0\.1:\d+\/desktop, with \?noCache= as the app asks: the same bytes, with its signature/)
    assert.match(r.out, new RegExp(`slandr-test-0\\.9\\.81-x86_64\\.AppImage: downloaded from ${esc(at)}slandr-test-0\\.9\\.81-x86_64\\.AppImage \\(through 302 to 127\\.0\\.0\\.1:${ports.c}\\), 200000 bytes, its sha512 the update file's`))
    assert.match(r.out, /slandr-test-0\.9\.81-setup\.exe: downloaded from .*, 300000 bytes/)
    assert.match(r.out, /slandr-test-0\.9\.81-setup\.exe\.blockmap: there, \d+ bytes/)
    assert.match(r.out, /a Range request to slandr-test-0\.9\.81-setup\.exe answers 206, as the differential download needs/)
    assert.match(r.out, /a request for several parts of slandr-test-0\.9\.81-setup\.exe answers 206 in parts \(multipart\/byteranges\)/)
    let log = asked()
    assert.ok(log.filter((q) => q.who === 'A').length === 4 && log.filter((q) => q.who === 'A').every((q) => /\?noCache=[0-9a-v]+$/.test(q.url)), JSON.stringify(log))
    assert.ok(log.filter((q) => q.who === 'B').length >= 2 && log.filter((q) => q.who === 'C').length >= 2)
    assert.ok(log.every((q) => q.cookie === null), 'no cookie anywhere')
    assert.ok(log.some((q) => q.who === 'C' && q.range === 'bytes=0-9, 20-29'))
    // The update files answered otherwise when asked with a query (as the app asks): the same bytes without one
    r = check({ feed: 'query' })
    assert.equal(r.code, 1, r.out)
    assert.match(r.out, /latest\.yml through .*, with \?noCache= as the app asks: NOT the folder's latest\.yml/)
    assert.deepEqual(Buffer.from(await (await fetch(`http://127.0.0.1:${ports.a}/desktop/latest.yml`)).arrayBuffer()), readFileSync(path.join(to, 'latest.yml')))
    // Cloudflare Access's wall: said, not failed; --quick asks each package for its first byte only
    r = check({ feed: 'access' }, '--quick')
    assert.equal(r.code, 0, r.out)
    assert.match(r.out, /latest\.yml through .*: closed by Cloudflare Access \(a 302 to slandr\.cloudflareaccess\.com\): apps get it once Access is off; run this again then/)
    assert.match(r.out, /slandr-test-0\.9\.81-x86_64\.AppImage: 200000 bytes at .* \(through 302 to 127\.0\.0\.1:\d+\); not downloaded \(--quick\)/)
    assert.match(r.out, /the feed itself is closed by Cloudflare Access \(above\)\.$/m)
    log = asked()
    assert.ok(log.filter((q) => q.who === 'C' && !q.url.includes('.blockmap')).every((q) => q.range), 'no whole download with --quick')
    // A release that isn't public, other bytes, a short package (--quick), no Range: each fails
    for (const [mode, extra, said] of [
      [{ asset: '404' }, [], /slandr-test-0\.9\.81-x86_64\.AppImage: 404 at .*: the release isn't public yet \(a draft, or the repository is private\): apps can't download it/],
      [{ asset: 'changed' }, [], /slandr-test-0\.9\.81-x86_64\.AppImage: other bytes at .*, not the ones the update file names: an app's download would fail its sha512 check/],
      [{ asset: 'short' }, ['--quick'], /slandr-test-0\.9\.81-x86_64\.AppImage: 199999 bytes there, the update file says 200000 at /],
      [{ asset: 'no-range' }, [], /a Range request to slandr-test-0\.9\.81-setup\.exe answers 200, not 206 with the part: the differential download would fail/],
    ]) {
      r = check(mode, ...extra)
      assert.equal(r.code, 1, `${JSON.stringify(mode)}: ${r.out}`)
      assert.match(r.out, said)
    }
    // several parts in one answer: said, not failed
    r = check({ asset: 'no-multi' })
    assert.equal(r.code, 0, r.out)
    assert.match(r.out, /a request for several parts of .* answers 200, not in parts: electron-updater then downloads the whole package \("Cannot download differentially" in updates\.log\); said, not failed/)
    // the feed's files themselves: one changed byte refused, as in a folder
    writeFileSync(path.join(to, 'latest-linux.yml'), readFileSync(path.join(to, 'latest-linux.yml'), 'utf8').replace('size: 200000', 'size: 200001'))
    r = check({}, '--quick')
    assert.equal(r.code, 1)
    assert.match(r.out, /latest-linux\.yml: REFUSED, bad-signature/)
  } finally { server.kill() }
  // A folder over SSH names its address through the web, now that the app's own is slandr.dev's feed
  const ssh = upload(['--to', `eric@example.invalid:${fresh('f-ssh-web')}`, '--check'])
  assert.equal(ssh.code, 1)
  assert.match(ssh.out, /--check of a folder over SSH needs --web, the folder's address through the web: --web https:\/\/slandr\.app\/desktop for slandr\.app's \(the bridge\), or --web none\. The app's own address, https:\/\/slandr\.dev\/desktop, is slandr\.dev's feed since 1\.0\.0 \(--feed\)/)
})
