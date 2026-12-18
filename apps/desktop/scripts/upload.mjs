// Puts the desktop app's packages where an instance hands them out and where
// the app looks for updates (0.9.7): the deployment's deploy/desktop folder,
// which its web container serves at /desktop/. Signs the update files as it
// goes (0.10.0 K10).
//
//   node apps/desktop/scripts/upload.mjs --to you@chat.example.com:slandr/deploy/desktop --run <release run id> --key <file> \
//     [--ssh "-i ~/.ssh/key -o IdentitiesOnly=yes"] [--keep 3] [--signed] [--dry-run]
//   node apps/desktop/scripts/upload.mjs --to … --from apps/dist --unsigned [--source <archive>]
//   node apps/desktop/scripts/upload.mjs --to … --check [--web <url>|none]
//   node apps/desktop/scripts/upload.mjs --to … --resign --key <file> [--dry-run] [--after-feed-ok]
//   node apps/desktop/scripts/upload.mjs --feed --to <slandr-site>/public/desktop --run <release run id> --key <file> [--dry-run]
//   node apps/desktop/scripts/upload.mjs --feed --to <slandr-site>/public/desktop --check [--web <url>|none] [--quick]
//
// --feed (1.0.0): slandr.dev's feed, the one the app looks at (electron-builder.yml's publish url). Its update files
// are files in the slandr-site checkout (public/desktop/, deployed by the site's push), and its packages are on the
// GitHub release that holds the run's: this clone's repository on GitHub (gh repo view), release v<version>, where
// release.yml's desktop-release job attaches them. It writes latest.yml and latest-linux.yml with their signatures into
// --to, a folder on this computer outside this checkout, and nothing else (no packages, source/, desktop.json or
// --keep): under temporary names renamed into place together, anything else there left as it is. The update files are
// the run's (--run, checked against its packages as above) with each package's `url:` line and `path:` made absolute
// on the release (scripts/update-feed.mjs), every other byte the same, and checked again with the app's parser. Before
// the passphrase it prints where the packages are and checks that the release holds each of the four with the run's
// bytes (GitHub's sha256 digest, or the asset downloaded with gh where there is none): no release, a missing one or
// other bytes stop it with nothing written. A draft or a private repository is said (apps can't download until both
// are public). The record beside the key names the feed's web address. --packages-at <url> names another place for
// the packages, ending in /v<version>/ (a GitHub release's is checked with gh, any other over HTTP; plain http only
// for a test build, which needs it). The order (D6): slandr.app's folder (the bridge for 0.10.x apps) is signed first,
// then the feed. A file signed later for the same name is newer to an app that took it, so an app that takes the
// bridge's latest.yml refuses an older feed latest.yml as replayed: signing a folder while the record holds a feed
// signature for the file says so, with the command that signs the feed again.
// --check --feed: the folder's update files (signature, age, each package an absolute address on one release), then
// through the web at the feed's address (--web, by default electron-builder.yml's), each with a ?noCache= query as the
// app asks: the same bytes, or "closed by Cloudflare Access" (a redirect to *.cloudflareaccess.com), said and not
// failed. Then each package fetched as an app does, anonymously through its redirects: its size and sha512 (a 404 is
// a release that isn't public yet), the exe's .blockmap, one Range request (206 for the differential download) and
// whether a multi-range one answers in parts (said, not failed: electron-updater downloads the whole package
// otherwise). --quick asks each package for its first byte only (its size), no whole download.
//
// --run: the release run (release.yml) whose packages go up: downloaded here with `gh run download`, into a folder of
// this run's own, right before they're checked and signed, and only from a finished run of the release workflow that
// built this checkout's commit (a "publish again" run is dispatched with --ref v<version> for that). A
// release signed with --key takes its packages from --run only (fix round 1: not from a folder something else filled).
// The source (1.0.0): every upload puts the version's source archive (scripts/source/archive.mjs: the web client and
// the desktop app as they were at the tag, with the staged lockfile of what the app ships) into the folder's source/,
// with its .sha256, and writes that folder's index.json, index.html and SHA256SUMS again with archive.mjs's own code
// (scripts/source/lib/index.mjs), the versions already there kept as they are. The web image serves source/ to
// anyone, signed in or not, whatever DESKTOP_DOWNLOADS says. desktop.json names it (`source`) for the Install page.
// Nothing handed out in source/ is ever removed or replaced: --keep leaves it alone, and an archive already there
// with other contents stops the upload (one that matches neither its .sha256 nor index.json, what an interrupted copy
// leaves, is replaced, and said). The archive is checked before anything is sent: archive.mjs's own code makes the
// archive of v<version> again here, from this checkout's tag, with the archive's own lockfile or dependency list, and
// the two tars must be the same bytes, in a plain gzip (the one given, and one already there: fix round 3, A3-S1);
// with --run, that lockfile must be the run's desktop-lock/package-lock.json, and with --from, package.mjs's beside the
// packages. --run takes the run's `source` artifact (release.yml's source job): every release run from 1.0.0 on has
// one, and a run without it stops the upload (a release before 1.0.0 goes up again with its own tag's upload.mjs).
// --source <archive> (beside its .sha256) is for --from: an --unsigned upload or a test build. One upload at a time
// writes the index (source/.upload-lock), and a read of the folder that fails stops the upload: it is never "not
// there". A signal (Ctrl-C) while the lock is held stops the upload at the next step, with the lock removed (A3-S2).
// --from: the folders with the packages (scripts/package.mjs's apps/dist), for --unsigned and a test build; several
// are fine, one per platform. A platform that isn't there keeps what the folder has.
// --to: user@host:folder over SSH, or a folder on this machine.
// --keep: how many versions' packages stay in the folder (the older ones go).
// --signed: the packages are signed (Authenticode), so the Install page drops
// its note about Windows' warning.
// --key: the update key (scripts/update-key.mjs), its passphrase asked here.
// It must be src/updateKeys.js's `current`, and for a release this checkout
// must be a clean one at the release's tag (v<version>, nothing changed under
// apps/desktop): the tracked scripts and app code that hold the passphrase
// are the tag's (node_modules is the install's: the README's release step
// installs with a pnpm store of its own). Each
// latest.yml and latest-linux.yml is read with electron-updater's own parser
// (the app's), every package it resolves to is checked against the packages
// on this machine (sha512 and size), and it is signed and sent with its
// signature, latest.yml.sig and latest-linux.yml.sig, which the app checks
// before it downloads anything. It won't sign while this computer's clock is
// more than 10 minutes off the server's, or when the time is before the
// update file's releaseDate (CI's clock) or more than 30 days after it. What it
// signed is written down beside the key (slandr-update-signed.json: each update
// file's sha256, version and time signed, by destination), never in a
// repository.
// --unsigned: send the update files without signatures, for a folder no app
// updates from (an Install page only). No app from 0.10.0 on takes an update
// from it, so it refuses a folder whose update files carry a good signature.
// --check: what an app would accept from the folder as it is now: each
// signature against src/updateKeys.js, its age, and each package's sha512 and
// size against the update file; then the same two files through the web, as an
// app fetches them (--web: a folder over SSH needs it since 1.0.0, when the app's
// own address became slandr.dev's feed; the bridge's is https://slandr.app/desktop;
// a sign-in page there is said, not failed). And the source
// desktop.json names: there in source/, its bytes those of its .sha256 and of
// index.json's entry, and through the web with no sign-in. Run it after every
// upload. It also lists what an upload that stopped part way left: temporary
// .upload-* files, and source/.upload-lock with its age and how to clear it.
// --resign: the folder's update files signed again with a new time and
// nothing else changed, for a quiet stretch (an app refuses a signature older
// than 120 days). Only the update file this tool last signed for that folder
// (the record beside the key, byte for byte), carrying a good signature, over
// packages that still match it: an older signed file put back is refused.
// It says which files and versions it will sign again before it asks for the
// passphrase. For a folder on this computer the clock is checked only against
// the update files' releaseDate (not before it): there's no server to ask.
// A folder whose update file the feed has signed since (the record says so) is
// refused (fix round 1, S-1): an app that took it would refuse the feed's as
// replayed. The bridge is never signed again; --after-feed-ok if a folder must
// be anyway, and the feed is signed again after it.
// --dry-run: everything but sending (with --key it signs into a scratch
// folder and checks the signatures).
// --variant test --version 0.9.81: a test build's packages (package.mjs
// --variant test), signed with a test key (test/fixtures/), to a folder on
// this machine only.
//
// The packages go up first and the small files that name them last
// (latest.yml and latest-linux.yml with their signatures, under temporary
// names renamed into place together, then desktop.json for the Install page),
// so nothing ever points at a file that isn't there yet.
import { accessSync, chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { constants as osConstants, tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkKeys, keyId, sign, signatureAge, verify, MAX_SIG_BYTES, MAX_YML_BYTES, SIGNATURE_AGE } from '../src/updateSignature.js'
import { UPDATE_KEYS } from '../src/updateKeys.js'
import { keyFileInfo, openKey, readPassphrase, testKeys } from './signing.mjs'
import { publishUrl } from './packaged-feed.mjs'
import { feedPackagesIn, packagesBase, readUpdateFile, REPOSITORY, rewriteForFeed } from './update-feed.mjs'
import { gunzipSync, inflateRawSync } from 'node:zlib'
import { ARCHIVE, archiveInfo, indexFiles, readIndex, versionEntry } from '../../../scripts/source/lib/index.mjs'
import { DEPS, LOCK, makeArchive, parsePaths } from '../../../scripts/source/archive.mjs'
import { readFileAt } from '../../../scripts/source/lib/git.mjs'
import { readTar } from '../../../scripts/source/lib/tar.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../..')
const argv = process.argv.slice(2)
const flag = (name) => argv.includes(`--${name}`)
const values = (name) => argv.flatMap((a, i) => (a === `--${name}` && argv[i + 1] ? [argv[i + 1]] : []))
// While the source lock's listeners are on (below), a step that fails first lets a signal that came during it be seen:
// a terminal's Ctrl-C reaches the ssh or scp running then too, and its failure is that Ctrl-C (fix round 4, A4 N2)
class Failed extends Error {}
let listening = false
const fail = (message) => {
  if (listening) throw new Failed(message)
  console.error(`Error: ${message}`)
  process.exit(1)
}
// (an ssh or scp ended by a signal: the upload was stopped, whoever the signal was sent to)
let childSignal = null
const ended = (r) => { if (r.signal) childSignal ??= r.signal; return r }

const to = values('to')[0]
if (!to) fail('--to is required: user@host:folder, or a folder here')
const run = values('run')[0]
if (flag('run') && !run) fail('--run needs the release run\'s id (gh run list --workflow release.yml)')
if (run && !/^\d{1,20}$/.test(run)) fail(`--run ${run}: a run's id is digits`)
if (run && values('from').length) fail('--run or --from, not both')
let from = values('from').length ? values('from') : [path.join(repo, 'apps/dist')]
const web = values('web')[0]
const keep = Math.max(1, Number(values('keep')[0] ?? 3) || 3)
const sshOptions = (values('ssh')[0] ?? '').split(/\s+/).filter(Boolean)
const dry = flag('dry-run')
const keyPath = values('key')[0]
const sourceArg = values('source')[0]
const mode = flag('check') ? 'check' : flag('resign') ? 'resign' : 'upload'
const variant = values('variant')[0]
if (variant && variant !== 'test') fail(`unknown variant: ${variant}`)
const test = variant === 'test'
if (flag('check') && flag('resign')) fail('--check or --resign, not both')
if (flag('unsigned') && (keyPath || mode !== 'upload')) fail('--unsigned sends the update files without a signature: not with --key, --check or --resign')
if (mode === 'check' && keyPath) fail('--check needs no key')
if (mode === 'resign' && !keyPath) fail('--resign needs --key')
if (flag('key') && !keyPath) fail('--key needs the key file')
if (mode === 'upload' && !keyPath && !flag('unsigned')) {
  fail('the update files need a signature: --key <your update key> (scripts/update-key.mjs). For a folder no app updates from (an Install page only), --unsigned')
}
if (run && mode !== 'upload') fail('--run is for an upload')
if (flag('source') && !sourceArg) fail('--source needs the archive: node scripts/source/archive.mjs --ref v<version> --out <a folder outside the checkout> makes it, with its .sha256')
if (sourceArg && mode !== 'upload') fail('--source is for an upload')
if (sourceArg && run) fail('--source is for --from (an --unsigned upload or a test build): --run takes its run\'s own source artifact')
if (web && mode !== 'check') fail('--web is for --check')
// slandr.dev's feed (1.0.0): its update files in a folder here, its packages on the release
const feed = flag('feed')
const packagesAt = values('packages-at')[0]
const quick = flag('quick')
if (flag('packages-at') && !packagesAt) fail('--packages-at needs the address the packages are at, ending in /v<version>/')
if (packagesAt && !(feed && mode === 'upload')) fail('--packages-at is for --feed, when it signs')
if (quick && !(feed && mode === 'check')) fail('--quick is for --check --feed')
if (flag('after-feed-ok') && (feed || mode !== 'resign')) fail('--after-feed-ok is for --resign of a folder whose update files the feed has signed since')
if (feed && mode === 'resign') fail('--resign of the feed isn\'t built yet (after 1.0.0): sign it again from its run, --feed --run <id> --key <file>, within 30 days of the run')
if (feed && flag('unsigned')) fail('--feed signs the update files: the app takes nothing unsigned from it')
if (feed) for (const other of ['keep', 'signed', 'source']) if (flag(other)) fail(`--${other} is for a folder that holds the packages: --feed writes the update files and their signatures only`)
// (the feed's address: electron-builder.yml's publish url, which every package looks at)
const FEED_ADDRESS = publishUrl(readFileSync(path.join(here, '../electron-builder.yml'), 'utf8'))?.replace(/\/+$/, '') ?? null
if (feed && !FEED_ADDRESS) fail('electron-builder.yml has no publish url, the feed\'s address')
if (values('version').length && !test) fail('--version is for --variant test; a release is package.json\'s version')
const version = test ? values('version')[0] : JSON.parse(readFileSync(path.join(here, '../package.json'), 'utf8')).version
if (test && mode === 'upload' && !/^\d+\.\d+\.\d+$/.test(version ?? '')) fail('--variant test needs --version, the test build\'s (package.mjs --version)')
const prefix = test ? 'slandr-test' : 'slandr'
// A release signed with --key takes its packages from the release run itself, never a folder prepared elsewhere (fix
// round 1, R-SHOULD 4a: this one constant puts --from back)
const SIGNED_RELEASE_FROM_RUN_ONLY = true
if (SIGNED_RELEASE_FROM_RUN_ONLY && !test && mode === 'upload' && keyPath && !run) {
  fail('a signed release takes its packages from its release run: --run <id> (gh run list --workflow release.yml), which downloads them here itself. --from is for --unsigned and test builds')
}
// The release workflow (.github/workflows/release.yml's name) and the artifacts it keeps, one per platform
const RELEASE_WORKFLOW = 'Release images'
const RUN_ARTIFACTS = ['desktop-windows-latest', 'desktop-ubuntu-latest']
// …and the source archive its source job made (1.0.0)
const RUN_SOURCE = 'source'
// Where the source archives go, in the folder (1.0.0; nginx.conf's location /desktop/source/)
const SOURCE_DIR = 'source'

// What a release has, by platform. The names are electron-builder.yml's.
const PACKAGES = [
  { kind: 'windows', name: `${prefix}-${version}-setup.exe`, extra: [`${prefix}-${version}-setup.exe.blockmap`], updates: 'latest.yml' },
  { kind: 'appimage', name: `${prefix}-${version}-x86_64.AppImage`, extra: [], updates: 'latest-linux.yml' },
  { kind: 'deb', name: `${prefix}-${version}-linux-amd64.deb`, extra: [], updates: null },
]
const UPDATE_FILES = ['latest.yml', 'latest-linux.yml']
const PACKAGE_NAME = new RegExp(`^${prefix}-(\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.]+)?)-(?:setup\\.exe(?:\\.blockmap)?|x86_64\\.AppImage|linux-amd64\\.deb)$`)

// The keys the app trusts: src/updateKeys.js, or for a test build the test keys
const trusted = test ? testKeys() : UPDATE_KEYS
const keysOk = checkKeys(trusted)

// The folder: over SSH, or here.
const remote = /^([^/:]+@[^/:]+|[A-Za-z0-9.-]{2,}):(.+)$/.exec(to)
if (test && remote) fail('a test build\'s signatures go to a folder on this machine only (the test build\'s own feed)')
if (feed && remote) fail('--feed writes into a folder on this computer (the slandr-site checkout\'s public/desktop, which its push deploys), never over SSH')
if (feed && mode === 'upload' && test && !packagesAt) fail('a test build\'s feed needs --packages-at, where its packages are (ending in /v<version>/)')
// A folder over SSH is the bridge (slandr.app) or an instance's own: its address through the web is said, since the
// app's own is slandr.dev's feed from 1.0.0
if (mode === 'check' && !feed && remote && !test && !web) fail(`--check of a folder over SSH needs --web, the folder's address through the web: --web https://slandr.app/desktop for slandr.app's (the bridge), or --web none. The app's own address, ${FEED_ADDRESS ?? 'electron-builder.yml\'s'}, is slandr.dev's feed since 1.0.0 (--feed)`)
// (--check of a folder over SSH names its address through the web)
const webHint = remote && !test ? ' --web <its address: https://slandr.app/desktop for slandr.app\'s>' : ''
const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`
function ssh(command, cleanup = null) {
  const r = ended(spawnSync('ssh', [...sshOptions, remote[1], command], { stdio: 'inherit' }))
  if (r.status !== 0) cleanup?.()
  if (r.status !== 0) fail(`ssh ${remote[1]} failed${r.status === 255 ? ' (exit 255: the connection failed or dropped)' : ''}. What was sent before this is listed above; run the upload again`)
}
/** A command over SSH whose output is read: its exit status and output, never taken for anything else. */
function sshRead(command, { bytes = false } = {}) {
  const r = ended(spawnSync('ssh', [...sshOptions, remote[1], command], { stdio: ['ignore', 'pipe', 'inherit'], encoding: bytes ? 'buffer' : 'utf8', maxBuffer: 1024 * 1024 * 1024 }))
  return { status: r.error ? null : r.status, why: r.error ? r.error.message : r.status === 255 ? 'ssh exited 255: the connection failed or dropped' : `exit ${r.status}`, stdout: r.stdout }
}
/**
 * A read that failed (1.0.0 fix round 2, A2-B1): never "not there". It stops the upload where it is; every read of the
 * folder comes before what it decides is sent, so a read for the source stops it before anything in source/ changes.
 */
const readFailed = (what, why) => fail(`couldn't read ${what} in ${to} (${why}): a read that fails isn't taken for a file that isn't there, so the upload stopped here. What was sent before this is listed above (nothing, if no "sending" line is); run it again`)
const notAFile = (what) => fail(`${what} in ${to} is there, and isn't a file: move it aside. Nothing more was sent`)
/** A path here that is there in any form (a link to nothing too). */
const lexists = (p) => { try { lstatSync(p); return true } catch { return false } }
const folder = remote ? remote[2] : path.resolve(to)
const outerFolder = folder
/** The folder as the record beside the key names it; the feed by its web address, wherever its files were written. */
const destination = feed ? FEED_ADDRESS : remote ? `${remote[1]}:${folder}` : folder
// The feed's folder is another checkout's (slandr-site's), never this one: the clone at the tag stays clean, and its
// files are deployed by the site's push. Its real place, through any link, from the nearest part that exists.
if (feed) {
  const real = (p) => { let at = path.resolve(p), rest = []; for (;;) { try { return path.join(realpathSync(at), ...rest) } catch { if (path.dirname(at) === at) return path.resolve(p); rest.unshift(path.basename(at)); at = path.dirname(at) } } }
  const inside = path.relative(real(repo), real(folder))
  if (!inside || (inside !== '..' && !inside.startsWith(`..${path.sep}`) && !path.isAbsolute(inside))) fail(`--to ${to} is inside this checkout (${repo}): the feed's files go into the slandr-site checkout's public/desktop, outside it`)
}
// source/'s lock (below), and the command that clears one an upload left. In it, a folder named for this upload (fix
// round 4, A4 N1): an upload whose ssh was stopped as it made the lock can't know whether it did, and removes the lock
// only if that folder in it is its own
const LOCK_DIR = `${SOURCE_DIR}/.upload-lock`
const LOCK_OWNER = `${LOCK_DIR}/${process.pid}-${randomBytes(6).toString('hex')}`
const clearLock = remote ? `ssh ${remote[1]} ${quote(`rm -r -- ${quote(`${folder}/${LOCK_DIR}`)}`)}` : `rm -r -- ${quote(path.join(folder, LOCK_DIR))}`
// (SLANDR_UPLOAD_LOCK_WAIT_S: a shorter wait, for the tests)
const LOCK_WAIT_S = /^\d{1,4}$/.test(process.env.SLANDR_UPLOAD_LOCK_WAIT_S ?? '') ? Number(process.env.SLANDR_UPLOAD_LOCK_WAIT_S) : 120

// The tracked code that holds the passphrase is the release's own (fix round 1, R-SHOULD 4c; node_modules isn't
// looked at, so the release step installs with a store of its own): a release key signs only from a
// clean checkout whose HEAD is the v<version> tag, with nothing changed or added under apps/desktop. A fresh clone at
// the tag is the way (the README's release step). Its commit, for --run's check.
let head = null
if (keyPath && !test) {
  const git = (...args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
  const at = git('rev-parse', 'HEAD')
  if (at.status !== 0) fail(`a release key signs from a clone of the repository at v${version}: ${repo} isn't a Git checkout`)
  head = at.stdout.trim()
  const tag = git('rev-parse', '--verify', '-q', `refs/tags/v${version}^{commit}`)
  if (tag.status !== 0 || tag.stdout.trim() !== head) fail(`a release key signs only from a clean clone at v${version}, the release's tag: this checkout is at ${head.slice(0, 12)}${tag.status === 0 ? `, v${version} is ${tag.stdout.trim().slice(0, 12)}` : `, and has no tag v${version}`}. git clone --branch v${version} <the repository> <a new folder>, pnpm install --frozen-lockfile there, and run this from it`)
  // (scripts/source too, 1.0.0: its index code runs here, beside the passphrase)
  const changed = git('status', '--porcelain', '--untracked-files=all', '--', 'apps/desktop', 'scripts/source')
  if (changed.status !== 0 || changed.stdout.trim()) {
    const lines = changed.stdout.trim().split('\n')
    const where = [...new Set(lines.map((l) => (/^\S*\s+"?scripts\/source\//.test(l) ? 'scripts/source' : 'apps/desktop')))].join(' and ')
    fail(`a release key signs only from a clean clone at v${version}: ${where} ${where.includes(' and ') ? 'have' : 'has'} changes here (${lines.slice(0, 3).join('; ')})`)
  }
}

// The record of what this tool signed, beside the key (fix round 1, C-SHOULD 1): --resign signs again only what it
// last signed for a folder. Never in a repository.
const RECORD_FILE = 'slandr-update-signed.json'
const recordPath = keyPath ? path.join(path.dirname(path.resolve(keyPath)), RECORD_FILE) : null
if (recordPath) {
  for (let dir = path.dirname(recordPath); ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, '.git'))) fail(`${keyPath} is inside a Git checkout (${dir}): what a key signed is written down beside it, and that never goes in a repository. Keep the key outside one${test ? ' (copy a test key out first)' : ''}`)
    if (path.dirname(dir) === dir) break
  }
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
function readRecord() {
  let text
  try { text = readFileSync(recordPath, 'utf8') } catch (error) { if (error.code === 'ENOENT') return []; fail(`can't read ${recordPath}: ${error.message}`) }
  let record
  try { record = JSON.parse(text) } catch { fail(`${recordPath} isn't JSON: move it aside (it lists what this key signed) and upload the release again`) }
  if (!Array.isArray(record?.signed)) fail(`${recordPath} isn't a record of signed update files: move it aside and upload the release again`)
  return record.signed.filter((e) => e && typeof e.to === 'string' && typeof e.file === 'string' && /^[0-9a-f]{64}$/.test(e.sha256 ?? '') && typeof e.signedAt === 'string')
}
/** The newest entry for an update file in this folder, or null. */
const lastSigned = (file) => readRecord().filter((e) => e.to === destination && e.file === file).sort((a, b) => Date.parse(b.signedAt) - Date.parse(a.signedAt))[0] ?? null
/** The record's newest feed signature of an update file (the feed's web address), or null. */
const feedSigned = (file) => (recordPath ? readRecord().filter((e) => e.to === FEED_ADDRESS && e.file === file).sort((a, b) => Date.parse(b.signedAt) - Date.parse(a.signedAt))[0] ?? null : null)
function writeRecord(entries) {
  const signed = [...readRecord(), ...entries].slice(-500)
  const temporary = `${recordPath}.${process.pid}.tmp`
  writeFileSync(temporary, `${JSON.stringify({ format: 'slandr-update-signed/1', note: 'What upload.mjs signed with the key beside this file, by folder: --resign signs again only the newest one. Not secret.', signed }, null, 2)}\n`, { mode: 0o600 })
  renameSync(temporary, recordPath)
}

// A file's sha512 (base64, as electron-builder writes it), sha256 (hex, as GitHub gives a release asset's digest) and
// size, read in pieces
function hashFile(file) {
  const hash = createHash('sha512'), hash256 = createHash('sha256'), buffer = Buffer.alloc(4 * 1024 * 1024), fd = openSync(file, 'r')
  let size = 0
  try { for (let n; (n = readSync(fd, buffer, 0, buffer.length, null)) > 0; size += n) { hash.update(buffer.subarray(0, n)); hash256.update(buffer.subarray(0, n)) } } finally { closeSync(fd) }
  return { size, sha512: hash.digest('base64'), sha256: hash256.digest('hex') }
}

/** A name in the folder here as a file to hash, or null when it isn't there; a folder or an unreadable file stops. */
function localFile(name) {
  const f = path.join(folder, name)
  let st
  try { st = statSync(f) } catch (error) { if (error.code === 'ENOENT' && !lexists(f)) return null; readFailed(name, error.code ?? error.message) }
  if (!st.isFile()) notAFile(name)
  try { accessSync(f, constants.R_OK) } catch (error) { readFailed(name, error.code ?? error.message) }
  return f
}
/**
 * Over SSH, each name's size and sum (`tool`): one command whose status is checked (A2-B1). A name not there is left
 * out; anything else (the connection, a folder under the name, a file it can't read) stops the upload.
 */
function remoteSums(names, tool) {
  const d = quote(folder)
  const r = sshRead(`cd ${d} 2>/dev/null || { [ -e ${d} ] && exit 4; exit 0; }; for f in ${names.map(quote).join(' ')}; do if [ -f "$f" ]; then stat -c '%s %n' -- "$f" && ${tool} -- "$f" || exit 5; elif [ -e "$f" ] || [ -L "$f" ]; then printf 'X %s\\n' "$f"; elif [ -e "$(dirname -- "$f")" ] && [ ! -x "$(dirname -- "$f")" ]; then exit 4; fi; done`)
  if (r.status !== 0) readFailed(names.join(', '), r.status === 4 ? 'its folder can\'t be looked in' : r.status === 5 ? 'a file there can\'t be read' : r.why)
  const lines = r.stdout.split('\n')
  const other = lines.find((l) => l.startsWith('X '))
  if (other) notAFile(other.slice(2))
  return { sizes: lines.map((l) => /^(\d+) (.+)$/.exec(l)).filter(Boolean), sums: lines }
}

const target = {
  prepare(sub = null) {
    if (dry) return
    const dir = sub ? `${folder}/${sub}` : folder
    // (a sub folder, source/, is opened to everyone: the web container isn't you, and a umask of 027 would close it)
    if (remote) ssh(`mkdir -p ${quote(dir)} && test -w ${quote(dir)}${sub ? ` && chmod a+rx ${quote(dir)}` : ''} || { echo "can't write to ${dir} (made by Docker as root? chown it to you)" >&2; exit 1; }`)
    else { mkdirSync(dir, { recursive: true }); if (sub) chmodSync(dir, statSync(dir).mode | 0o555) }
  },
  /** A file's text, or null when it isn't there; any other failure (a dropped connection, a folder under its name) stops. */
  read(name) { const b = this.readBytes(name); return b == null ? null : b.toString('utf8') },
  /** A file's bytes exactly, or null when it isn't there (as read). */
  readBytes(name) {
    if (remote) {
      // there in any form → cat (which fails on a folder or a closed file); not there → 3, if its folder can be looked in
      const f = quote(`${folder}/${name}`), dir = quote(path.posix.dirname(`${folder}/${name}`))
      const r = sshRead(`if [ -e ${f} ] || [ -L ${f} ]; then cat ${f}; elif [ ! -e ${dir} ] || [ -x ${dir} ]; then exit 3; else exit 4; fi`, { bytes: true })
      if (r.status === 3) return null
      if (r.status !== 0) readFailed(name, r.status === 4 ? `its folder can't be looked in` : r.why)
      return r.stdout
    }
    const f = path.join(folder, name)
    try { return readFileSync(f) } catch (error) { if (error.code === 'ENOENT' && !lexists(f)) return null; readFailed(name, error.code ?? error.message) }
  },
  /** The names in the folder (or a sub folder of it); none when it isn't there. */
  list(sub = null) {
    const dir = sub ? `${folder}/${sub}` : folder
    if (remote) {
      const r = sshRead(`if [ -d ${quote(dir)} ]; then ls -1A ${quote(dir)}; elif [ -e ${quote(dir)} ]; then exit 4; else exit 3; fi`)
      if (r.status === 3) return []
      if (r.status !== 0) readFailed(sub ? `${sub}/` : 'the folder', r.status === 4 ? 'not a folder' : r.why)
      return r.stdout.split('\n').filter(Boolean)
    }
    try { return readdirSync(dir) } catch (error) { if (error.code === 'ENOENT') return []; readFailed(sub ? `${sub}/` : 'the folder', error.code ?? error.message) }
  },
  /**
   * A folder made here only if it isn't there (atomic, over SSH too), with `owner` in it: true if this made it, false
   * if it was there. One made without its `owner` is taken away again before this says so (fix round 5, A5 N2).
   */
  mkdirOnce(name, owner) {
    if (remote) {
      const d = quote(`${folder}/${name}`)
      const r = sshRead(`if mkdir ${d} 2>/dev/null; then mkdir ${quote(`${folder}/${owner}`)} && exit 0; rmdir ${d}; exit 1; fi; [ -d ${d} ] && exit 3; exit 1`)
      if (r.status === 0 || r.status === 3) return r.status === 0
      fail(`couldn't make ${name} in ${to} (${r.why}), so the upload stopped here. Nothing was sent; run it again`)
    }
    try { mkdirSync(path.join(folder, name)) } catch (error) { if (error.code === 'EEXIST') return false; fail(`couldn't make ${name} in ${to} (${error.code ?? error.message}), so the upload stopped here. Nothing was sent; run it again`) }
    try { mkdirSync(path.join(folder, owner)); return true } catch (error) { try { rmdirSync(path.join(folder, name)) } catch {} fail(`couldn't make ${owner} in ${to} (${error.code ?? error.message}), so the upload stopped here. Nothing was sent; run it again`) }
  },
  /**
   * That folder taken away, only if `owner` is in it: 'gone'; 'not-mine' when `owner` isn't there; 'left' when it
   * couldn't be removed or looked at (over SSH, a connection that failed; fix round 5, A5 N2).
   */
  rmdirOwned(name, owner) {
    if (remote) {
      const o = quote(`${folder}/${owner}`)
      const r = sshRead(`if [ -d ${o} ]; then rmdir ${o} 2>/dev/null && rmdir ${quote(`${folder}/${name}`)} 2>/dev/null && exit 0; exit 1; fi; exit 3`)
      return r.status === 0 ? 'gone' : r.status === 3 ? 'not-mine' : 'left'
    }
    try { rmdirSync(path.join(folder, owner)) } catch (error) { return error.code === 'ENOENT' ? 'not-mine' : 'left' }
    try { rmdirSync(path.join(folder, name)); return 'gone' } catch { return 'left' }
  },
  /** When a file or folder was last changed, as the folder's computer says it (a Date), or null. */
  changedAt(name) {
    if (remote) { const r = sshRead(`stat -c %Y ${quote(`${folder}/${name}`)} 2>/dev/null`); return r.status === 0 && /^\d+$/.test(r.stdout.trim()) ? new Date(Number(r.stdout.trim()) * 1000) : null }
    try { return statSync(path.join(folder, name)).mtime } catch { return null }
  },
  rmdir(name) {
    if (remote) return sshRead(`rmdir ${quote(`${folder}/${name}`)} 2>/dev/null`).status === 0
    try { rmdirSync(path.join(folder, name)); return true } catch { return false }
  },
  /** Each file's size and sha256 (hex) in the folder (names may be in a sub folder: source/…); a missing one isn't in the map. */
  sha256s(names) {
    const found = new Map()
    if (!names.length) return found
    if (!remote) {
      for (const n of names) { const f = localFile(n); if (f) found.set(n, { size: statSync(f).size, sha256: sha256(readFileSync(f)) }) }
      return found
    }
    const { sizes, sums } = remoteSums(names, 'sha256sum')
    const size = new Map(sizes.map((m) => [m[2], Number(m[1])]))
    for (const m of sums.map((l) => /^([0-9a-f]{64}) [ *](.+)$/.exec(l)).filter(Boolean)) if (size.has(m[2])) found.set(m[2], { size: size.get(m[2]), sha256: m[1] })
    return found
  },
  /** Each file's size and sha512 (base64) in the folder; a missing one isn't in the map. */
  hashes(names) {
    const found = new Map()
    if (!names.length) return found
    if (!remote) {
      for (const n of names) { const f = localFile(n); if (f) found.set(n, hashFile(f)) }
      return found
    }
    const { sizes, sums } = remoteSums(names, 'sha512sum')
    const size = new Map(sizes.map((m) => [m[2], Number(m[1])]))
    for (const m of sums.map((l) => /^([0-9a-f]{128}) [ *](.+)$/.exec(l)).filter(Boolean)) {
      if (size.has(m[2])) found.set(m[2], { size: size.get(m[2]), sha512: Buffer.from(m[1], 'hex').toString('base64') })
    }
    return found
  },
  put(files, sub = null) {
    for (const f of files) console.log(`  ${dry ? 'would send' : 'sending'} ${sub ? `${sub}/` : ''}${path.basename(f)} (${Math.round(statSync(f).size / 1024 / 1024 * 10) / 10} MB)`)
    if (dry || !files.length) return
    // Readable by everyone once they're there: the web container isn't you, and a
    // file built on Windows and copied over arrives as its owner's alone (a 403).
    const names = files.map((f) => path.basename(f))
    const dir = sub ? `${folder}/${sub}` : folder
    if (remote) {
      const r = ended(spawnSync('scp', ['-q', ...sshOptions, ...files, `${remote[1]}:${dir}/`], { stdio: 'inherit' }))
      if (r.status !== 0) fail('scp failed')
      ssh(`cd ${quote(dir)} && chmod a+r -- ${names.map(quote).join(' ')}`)
    } else for (const f of files) { const there = path.join(dir, path.basename(f)); copyFileSync(f, there); chmodSync(there, statSync(there).mode | 0o444) }
  },
  /**
   * The update files and their signatures, together: sent under temporary names, then renamed into place in one
   * step (each rename is atomic), with `drop` removed in the same step (a signature that would no longer match).
   * An app that checks between two renames sees a mismatch once and is fine at its next check.
   */
  swap(files, drop = [], sub = null) {
    const folder = sub ? `${outerFolder}/${sub}` : outerFolder
    for (const f of files) console.log(`  ${dry ? 'would send' : 'sending'} ${sub ? `${sub}/` : ''}${path.basename(f)} (${statSync(f).size} bytes)`)
    for (const n of drop) console.log(`  ${dry ? 'would remove' : 'removing'} ${n} (it would no longer match)`)
    if (dry || (!files.length && !drop.length)) return
    const tag = `.upload-${randomBytes(6).toString('hex')}`
    const staged = files.map((f) => { const t = path.join(path.dirname(f), `${tag}.${path.basename(f)}`); copyFileSync(f, t); return { temp: path.basename(t), name: path.basename(f), local: t } })
    // A swap that fails takes its temporary names away again (fix round 3, A3 NIT 2); what a dropped connection keeps
    // it from removing, --check lists
    const where = `${to}${sub ? `'s ${sub}/` : ''}`
    const cleanup = () => {
      if (!staged.length) return
      const r = sshRead(`cd ${quote(folder)} && rm -f -- ${staged.map((s) => quote(s.temp)).join(' ')}`)
      if (r.status !== 0) console.error(`(couldn't remove ${staged.map((s) => s.temp).join(', ')} from ${where} (${r.why}): no app or page reads them, and --check lists them)`)
    }
    if (remote) {
      if (staged.length) {
        const r = ended(spawnSync('scp', ['-q', ...sshOptions, ...staged.map((s) => s.local), `${remote[1]}:${folder}/`], { stdio: 'inherit' }))
        if (r.status !== 0) { cleanup(); fail('scp failed') }
      }
      const steps = [`cd ${quote(folder)}`]
      if (staged.length) steps.push(`chmod a+r -- ${staged.map((s) => quote(s.temp)).join(' ')}`)
      if (drop.length) steps.push(`rm -f -- ${drop.map(quote).join(' ')}`)
      for (const s of staged) steps.push(`mv -f -- ${quote(s.temp)} ${quote(s.name)}`)
      ssh(steps.join(' && '), cleanup)
    } else {
      try {
        for (const s of staged) { const t = path.join(folder, s.temp); copyFileSync(s.local, t); chmodSync(t, statSync(t).mode | 0o444) }
        for (const n of drop) rmSync(path.join(folder, n), { force: true })
        for (const s of staged) renameSync(path.join(folder, s.temp), path.join(folder, s.name))
      } catch (error) {
        for (const s of staged) rmSync(path.join(folder, s.temp), { force: true })
        fail(`couldn't write ${where} (${error.code ?? error.message}). What was sent before this is listed above; run the upload again`)
      }
    }
    for (const s of staged) rmSync(s.local, { force: true })
  },
  remove(names) {
    for (const n of names) console.log(`  ${dry ? 'would remove' : 'removing'} ${n}`)
    if (dry || !names.length) return
    if (remote) ssh(`cd ${quote(folder)} && rm -f -- ${names.map(quote).join(' ')}`)
    else for (const n of names) rmSync(path.join(folder, n), { force: true })
  },
}

// electron-updater's own reading of an update file (fix round 1, C-SHOULD 2): the parser and the file resolution the
// app runs (src/updateProvider.js parses with the same parseUpdateInfo), from the copy installed here, which package.mjs
// pins to the one the app ships
const fromApp = createRequire(path.join(here, '../package.json'))
let updaterCode = null
function updaterReads() {
  if (updaterCode) return updaterCode
  try {
    const { parseUpdateInfo, resolveFiles } = fromApp('electron-updater/out/providers/Provider.js')
    return (updaterCode = { parseUpdateInfo, resolveFiles })
  } catch (error) { fail(`electron-updater isn't installed in this checkout (pnpm install --frozen-lockfile): upload.mjs reads the update files with the app's own code (${error.message})`) }
}

// An update file as the app reads it: its version, path, releaseDate, and every package it resolves to (url, sha512,
// size). Throws on what it can't check: not UTF-8, not an update file, a package that isn't a plain name in the same
// folder, a missing sha512 or size, a path that isn't one of its files, a web installer's package list.
// A package elsewhere is refused here: the bridge (slandr.app's folder, which 0.10.x apps send their session to) never
// names another host, which the session would go to (requestHeaders go with every request the updater makes).
function packagesIn(name, bytes) {
  const base = new URL('https://update.invalid/desktop/')
  const { info, resolved } = readUpdateFile(name, bytes, base, updaterReads())
  const packages = resolved.map(({ url, info: file }) => {
    const plain = url.origin === base.origin && path.posix.dirname(url.pathname) === '/desktop' && !url.search && !url.hash
    const fileName = plain ? decodeURIComponent(path.posix.basename(url.pathname)) : null
    if (!fileName || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(fileName) || String(file.url) !== fileName) throw new Error(`${name} names ${JSON.stringify(String(file.url)).slice(0, 120)}, which isn't a package in this folder`)
    const size = typeof file.size === 'string' && /^\d+$/.test(file.size) ? Number(file.size) : file.size
    if (typeof file.sha512 !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512) || !Number.isSafeInteger(size) || size < 0) throw new Error(`${name}: ${fileName} has no sha512 or size`)
    return { name: fileName, sha512: file.sha512, size }
  })
  if (info.path != null) {
    const named = packages.find((p) => p.name === info.path)
    if (!named) throw new Error(`${name}'s path (${String(info.path).slice(0, 120)}) isn't one of its files`)
    if (info.sha512 != null && info.sha512 !== named.sha512) throw new Error(`${name}'s sha512 for ${info.path} differs from its files' entry`)
  }
  const released = info.releaseDate instanceof Date ? info.releaseDate.toISOString() : typeof info.releaseDate === 'string' ? info.releaseDate : null
  return { version: info.version, path: info.path ?? null, releaseDate: released, packages }
}

// Every package an update file names matches what's here (or there): the one point where the release manager's
// hands vouch for what CI built
function matches(name, listed, actual, where) {
  const problems = []
  for (const p of listed) {
    const got = actual.get(p.name)
    if (!got) problems.push(`${p.name} isn't ${where}`)
    else if (got.size !== p.size) problems.push(`${p.name} is ${got.size} bytes ${where}, ${name} says ${p.size}`)
    else if (got.sha512 !== p.sha512) problems.push(`${p.name}'s sha512 ${where} isn't the one in ${name}`)
  }
  return problems
}

// The signing key: opened once, and it must be the one the app trusts
async function signingKey() {
  if (!keyPath) return null
  let text
  try { text = readFileSync(keyPath, 'utf8') } catch { fail(`can't read ${keyPath}`) }
  let info
  try { info = keyFileInfo(text) } catch (error) { fail(`${keyPath}: ${error.message}`) }
  if (!test && keysOk.placeholder) fail('src/updateKeys.js still holds the placeholder, so this key isn\'t the one the app trusts: the key ceremony (scripts/update-key.mjs, the README) fills it first')
  if (!test && !keysOk.ok) fail(`src/updateKeys.js isn't usable: ${keysOk.problems.join('; ')}`)
  const trust = test ? trusted : trusted.filter((k) => k.role === 'current')
  if (!trust.some((k) => k.id === info.id && k.x === info.x)) {
    fail(`this key (${info.id}) isn't the one the app trusts: ${test ? 'a test build trusts only the test keys in test/fixtures/' : `src/updateKeys.js's current is ${trusted.find((k) => k.role === 'current')?.id}`}`)
  }
  let passphrase
  // (Ctrl-C at the prompt, which reads the terminal raw, so the key comes as a character, not a signal: a stop as one is)
  try { passphrase = await readPassphrase(`Passphrase for ${path.basename(keyPath)}: `) } catch (error) {
    if (error.signal) { stoppedBy = error.signal; stopNow() }
    fail(error.message)
  }
  try { return openKey(text, passphrase) } catch (error) { fail(`${keyPath}: ${error.message}`) }
}

// This computer's clock, against the server's for a folder over SSH (fix round 1, R-SHOULD 2): a signature carries this
// computer's time, and one dated far ahead would be every app's newest for as long as it's ahead
const CLOCK_SLACK_S = 10 * 60
function clockChecked() {
  if (!remote) return
  const r = sshRead('date -u +%s'), said = r.status === 0 ? r.stdout.trim() : ''
  if (!/^\d+$/.test(said)) fail(`can't read ${remote[1]}'s clock (date -u +%s), so nothing is signed`)
  const off = Math.round(Date.now() / 1000) - Number(said)
  if (Math.abs(off) > CLOCK_SLACK_S) fail(`this computer's clock is ${Math.abs(off)} s ${off > 0 ? 'ahead of' : 'behind'} ${remote[1]}'s, more than ${CLOCK_SLACK_S / 60} minutes: set the right time (on WSL: sudo hwclock -s, or wsl --shutdown) and run this again. Nothing was signed`)
}

// --resign into a folder on this computer (fix round 2): there is no other clock here to compare with, so only that this
// computer's time isn't before the update files' releaseDate (CI's clock when it built them). A clock ahead isn't caught.
function localClockChecked(ready) {
  const now = Date.now()
  for (const r of ready) {
    const built = Date.parse(r.releaseDate ?? '')
    if (!Number.isFinite(built)) fail(`${r.name} has no releaseDate (electron-builder writes one): upload the release again from its run`)
    if (now + CLOCK_SLACK_S * 1000 < built) fail(`this computer's time (${new Date(now).toISOString()}) is before ${r.name}'s releaseDate (${r.releaseDate}, when CI built it): is this computer's clock right? Nothing was signed`)
  }
  console.log(`  (${to} is on this computer, so its clock is checked only against the update files' releaseDate: not before it. Check the time is right before going on)`)
}

// A fresh upload's time against the update file's releaseDate (CI's clock when it built the package)
const RELEASE_WINDOW_DAYS = 30
// What keeps live update files fresh instead (fix round 2, N-10): --resign for a folder, but not the feed (not built)
// and not a folder whose file the feed has signed since (the bridge, signed once for 1.0.0: --resign refuses it)
function freshHint(file) {
  if (feed) return 'the feed has no --resign yet: the next release signs it again'
  if (feedSigned(file)) return `not this folder: ${FEED_ADDRESS} has signed ${file} since, so --resign refuses it, and slandr.app's bridge, signed once for 1.0.0, lapses`
  return '--resign keeps a live one fresh'
}
function releaseDateChecked(name, releaseDate, file = path.basename(name)) {
  const built = Date.parse(releaseDate ?? '')
  if (!Number.isFinite(built)) fail(`${name} has no releaseDate (electron-builder writes one): package the release again`)
  const now = Date.now()
  if (now < built) fail(`this computer's time (${new Date(now).toISOString()}) is before ${name}'s releaseDate (${releaseDate}, when CI built it): is this computer's clock right? Nothing was signed`)
  if (now - built > RELEASE_WINDOW_DAYS * 86400000) fail(`${name} was built on ${releaseDate}, more than ${RELEASE_WINDOW_DAYS} days ago: is this computer's clock right? A release goes up within days of its build (${freshHint(file)}). Nothing was signed`)
}

// A new signature, checked as the app will check it, and later than the one the folder has (or every app that took
// that one would refuse this one as replayed). A live one dated well after this computer's time (more than an hour:
// signed on a clock that was wrong) is no obstacle: an app's newest is never past its own time (updateProvider.js).
const AHEAD_NOTE_MS = 60 * 60 * 1000
function signFor(name, bytes, key, scratch) {
  const live = verify({ file: name, yml: target.readBytes(name) ?? '', sig: target.readBytes(`${name}.sig`), keys: trusted })
  const sig = sign({ file: name, yml: bytes, privateKey: key })
  const check = verify({ file: name, yml: bytes, sig, keys: trusted })
  if (!check.ok) fail(`${name}'s new signature doesn't verify (${check.reason}): nothing was sent`)
  const ahead = live.ok ? Date.parse(live.signedAt) - Date.parse(check.signedAt) : -1
  if (ahead >= 0 && ahead <= AHEAD_NOTE_MS) {
    fail(`the folder's ${name}.sig was signed at ${live.signedAt}, not before this computer's time (${check.signedAt}): apps that took it would refuse this one. Wait until ${live.signedAt} has passed, then run this again`)
  }
  if (ahead > AHEAD_NOTE_MS) console.log(`  (the folder's ${name}.sig is dated ${live.signedAt}, after this computer's time: it was signed on a clock that was wrong. Apps that took it hold no later than when they took it, so this one is taken)`)
  const file = path.join(scratch, `${name}.sig`)
  writeFileSync(file, sig)
  console.log(`  signed ${name} with key ${keyId(key)} at ${check.signedAt}${dry ? ' (checked; not sent)' : ''}`)
  return { file, entry: { to: destination, file: name, sha256: sha256(bytes), version: null, signedAt: check.signedAt } }
}

const scratch = mkdtempSync(path.join(tmpdir(), 'slandr-upload-'))
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }))

// What the web serves, as an app asks for it (fix round 1, R-NIT 3): at most `max` bytes, or the status
async function webBytes(url, max) {
  let response
  try { response = await fetch(url, { headers: { 'Cache-Control': 'no-cache' }, redirect: 'follow', signal: AbortSignal.timeout(30000) }) } catch (error) { return { error: error.message } }
  if (!response.ok) { await response.body?.cancel(); return { status: response.status } }
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > max) { await response.body.cancel().catch(() => {}); return { status: response.status, tooBig: true } }
    chunks.push(Buffer.from(chunk))
  }
  return { status: response.status, bytes: Buffer.concat(chunks) }
}

/**
 * A request as the app's updater makes it (the feed, 1.0.0): no cookie or session, each redirect followed here (as
 * builder-util-runtime does), at most 10. Returns { response, url, hops } for the answer that isn't a redirect, or
 * { access: host } at a redirect to Cloudflare Access's sign-in (*.cloudflareaccess.com), or { error }.
 */
async function anonymous(url, { method = 'GET', headers = {}, timeout = 30000 } = {}) {
  const hops = []
  let at = url
  const signal = AbortSignal.timeout(timeout)
  for (let i = 0; i <= 10; i++) {
    let response
    try { response = await fetch(at, { method, headers: { 'Cache-Control': 'no-cache', ...headers }, redirect: 'manual', signal }) } catch (error) { return { error: error.cause?.code ?? error.message, hops } }
    const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null
    if (!location) return { response, url: at, hops }
    await response.body?.cancel().catch(() => {})
    let next
    try { next = new URL(location, at) } catch { return { error: `a redirect to ${location.slice(0, 120)}, which isn't an address`, hops } }
    if (/(^|\.)cloudflareaccess\.com$/i.test(next.hostname)) return { access: next.hostname, status: response.status, hops }
    hops.push(`${response.status} to ${next.host}`)
    at = next.href
  }
  return { error: 'more than 10 redirects', hops }
}
/** A whole answer read with its size and sha512 (base64), or its bytes when `keep` and at most `max`. */
async function readAnswer(response, { keep = false, max = Infinity } = {}) {
  const hash = createHash('sha512'), chunks = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    size += chunk.length
    if (size > max) { await response.body.cancel().catch(() => {}); return { tooBig: true, size } }
    hash.update(chunk)
    if (keep) chunks.push(Buffer.from(chunk))
  }
  return { size, sha512: hash.digest('base64'), bytes: keep ? Buffer.concat(chunks) : null }
}
/** What an answer that isn't the file says, for a person. */
const answered = (r) => (r.error ? `fails (${r.error})` : r.access ? `is closed by Cloudflare Access (${r.status} to ${r.access})` : `answers ${r.response.status}`)

/**
 * Whether everyone can read each file (the web container isn't the folder's owner): the names that they can't. A name
 * ending in / is a folder, which everyone must be able to go into (x: the web container serves the files it names, and
 * lists nothing; fix round 2, A2 NIT 5).
 */
function unreadable(names) {
  if (!names.length) return []
  const need = (n) => (n.endsWith('/') ? 0o001 : 0o004)
  if (remote) {
    const r = sshRead(`cd ${quote(folder)} && stat -c '%a %n' -- ${names.map(quote).join(' ')} 2>/dev/null; true`)
    if (r.status !== 0) readFailed(names.join(', '), r.why)
    const out = r.stdout
    const modes = new Map(out.split('\n').map((l) => /^([0-7]{3,4}) (.+)$/.exec(l)).filter(Boolean).map((m) => [m[2], parseInt(m[1], 8)]))
    return names.filter((n) => modes.has(n) && (modes.get(n) & need(n)) !== need(n))
  }
  return names.filter((n) => { try { return (statSync(path.join(folder, n)).mode & need(n)) !== need(n) } catch { return false } })
}

if (mode === 'check' && feed) {
  // What an app would take from slandr.dev's feed: the files here, then through the web as the app asks, then each
  // package where the files say it is, as the app downloads it
  const webBase = web === 'none' ? null : (web ?? (test ? null : FEED_ADDRESS))?.replace(/\/+$/, '') ?? null
  console.log(`What an app would accept from the feed in ${to}${webBase ? ` and at ${webBase}` : ''}${test ? ' (a test build: the test keys)' : ''}:`)
  if (!test && keysOk.placeholder) console.log('  (src/updateKeys.js holds the placeholder: no app trusts any signature yet)')
  const reads = updaterReads()
  const feedUrl = new URL(`${FEED_ADDRESS}/`)
  let bad = 0, seen = 0, closed = false
  const named = new Map() // url → { name, sha512, size }
  for (const name of UPDATE_FILES) {
    const bytes = target.readBytes(name)
    if (bytes == null) { console.log(`  ${name}: not there`); continue }
    seen++
    const sigBytes = target.readBytes(`${name}.sig`)
    const result = verify({ file: name, yml: bytes, sig: sigBytes, keys: trusted })
    if (!result.ok) { bad++; console.log(`  ${name}: REFUSED, ${result.reason} (${result.detail})`); continue }
    const age = signatureAge(result.signedAt)
    let listed
    try { listed = feedPackagesIn(name, bytes, feedUrl, reads, { test }) } catch (error) { bad++; console.log(`  ${name}: signed, but the download would fail: ${error.message}`); continue }
    if (age.expired) { bad++; console.log(`  ${name}: REFUSED, signed ${age.days} days ago, past ${SIGNATURE_AGE.limitDays} (sign the feed again from a release run)`) }
    else {
      console.log(`  ${name}: ${listed.version}, signed with key ${result.key} (${result.role}) at ${result.signedAt}, ${age.days} days ago; its packages at ${listed.base}: ${listed.packages.map((p) => p.name).join(', ')}`)
      if (age.warn) console.log(`    over ${SIGNATURE_AGE.warnDays} days: This computer says so; sign the feed again before ${SIGNATURE_AGE.limitDays}`)
      if (Date.parse(result.signedAt) > Date.now() + CLOCK_SLACK_S * 1000) console.log('    dated after this computer\'s time: apps take it and age it from when each first sees it; the next signing signs over it')
    }
    for (const p of listed.packages) {
      const other = named.get(p.url)
      if (other && (other.sha512 !== p.sha512 || other.size !== p.size)) { bad++; console.log(`  ${p.name}: the two update files give it other sizes or sha512s`) }
      named.set(p.url, p)
    }
    if (!webBase) continue
    // Through the web, as the app asks: each file with its own ?noCache= query (electron-updater adds one when it
    // sends no headers of its own), no session; a host that serves other bytes for the query is an app that fails
    const ask = (n) => anonymous(`${webBase}/${n}?noCache=${Date.now().toString(32)}`)
    const [y, s] = [await ask(name), await ask(`${name}.sig`)]
    if (y.access || s.access) { closed = true; console.log(`  ${name} through ${webBase}: closed by Cloudflare Access (a ${(y.access ? y : s).status} to ${y.access ?? s.access}): apps get it once Access is off; run this again then`); continue }
    const [yb, sb] = [y.response?.ok ? await readAnswer(y.response, { keep: true, max: MAX_YML_BYTES }) : null, s.response?.ok ? await readAnswer(s.response, { keep: true, max: MAX_SIG_BYTES }) : null]
    if (yb?.bytes && sb?.bytes) {
      if (!yb.bytes.equals(bytes) || !sb.bytes.equals(sigBytes)) { bad++; console.log(`  ${name} through ${webBase}, with ?noCache= as the app asks: NOT the folder's ${!yb.bytes.equals(bytes) ? name : `${name}.sig`} (the site not deployed yet, a cache, or a host that answers a query otherwise)`) }
      else console.log(`  ${name} through ${webBase}, with ?noCache= as the app asks: the same bytes, with its signature`)
    } else { bad++; console.log(`  ${name} through ${webBase}: ${yb?.bytes || (y.response?.ok && !yb?.tooBig) ? `${name}.sig ${sb?.tooBig ? 'is over the app\'s limit' : answered(s)}` : `${name} ${yb?.tooBig ? 'is over the app\'s limit' : answered(y)}`}: an app would fail`) }
  }
  if (!seen) fail(`no update files in ${to}`)
  // Each package where the update files say it is, as the app downloads it: anonymously, through the release's
  // redirects (GitHub answers 302 to its asset host). Its size and sha512 (--quick: its first byte, for the size)
  const notPublic = 'the release isn\'t public yet (a draft, or the repository is private): apps can\'t download it'
  let probe = null
  for (const p of named.values()) {
    if (quick) {
      const r = await anonymous(p.url, { headers: { Range: 'bytes=0-0' } })
      const status = r.response?.status
      const total = status === 206 ? Number(/\/(\d+)$/.exec(r.response.headers.get('content-range') ?? '')?.[1]) : status === 200 ? Number(r.response.headers.get('content-length')) : NaN
      await r.response?.body?.cancel().catch(() => {})
      if (status === 404) { bad++; console.log(`  ${p.name}: 404 at ${p.url}: ${notPublic}`) }
      else if (!Number.isFinite(total) || total !== p.size) { bad++; console.log(`  ${p.name}: ${status === 206 || status === 200 ? `${Number.isFinite(total) ? `${total} bytes` : 'no size'} there, the update file says ${p.size}` : answered(r)} at ${p.url}: an app would fail`) }
      else { console.log(`  ${p.name}: ${total} bytes at ${p.url}${r.hops.length ? ` (through ${r.hops.join(', ')})` : ''}; not downloaded (--quick)`); probe ??= { ...p, range: status } }
      continue
    }
    const r = await anonymous(p.url, { timeout: 15 * 60 * 1000 })
    if (r.response?.status === 404) { await r.response.body?.cancel().catch(() => {}); bad++; console.log(`  ${p.name}: 404 at ${p.url}: ${notPublic}`); continue }
    if (!r.response?.ok) { await r.response?.body?.cancel().catch(() => {}); bad++; console.log(`  ${p.name}: ${answered(r)} at ${p.url}: an app would fail`); continue }
    let got
    try { got = await readAnswer(r.response) } catch (error) { bad++; console.log(`  ${p.name}: the download from ${p.url} failed (${error.cause?.code ?? error.message})`); continue }
    if (got.size !== p.size || got.sha512 !== p.sha512) { bad++; console.log(`  ${p.name}: ${got.size !== p.size ? `${got.size} bytes` : 'other bytes'} at ${p.url}, not the ones the update file names: an app's download would fail its sha512 check`) }
    else { console.log(`  ${p.name}: downloaded from ${p.url}${r.hops.length ? ` (through ${r.hops.join(', ')})` : ''}, ${got.size} bytes, its sha512 the update file's`); probe ??= p }
  }
  // Windows' differential download reads the exe's .blockmap beside it (and the older version's, at the same address
  // with that version in place of this one: on the older release)
  for (const p of [...named.values()].filter((x) => x.name.endsWith('.exe'))) {
    const r = await anonymous(`${p.url}.blockmap`)
    const got = r.response?.ok ? await readAnswer(r.response, { keep: true, max: 64 * 1024 * 1024 }) : null
    let map = null
    try { map = got?.bytes ? JSON.parse(gunzipSync(got.bytes).toString('utf8')) : null } catch { /* said below */ }
    if (Array.isArray(map?.files)) console.log(`  ${p.name}.blockmap: there, ${got.size} bytes`)
    else { if (r.response && !got) await r.response.body?.cancel().catch(() => {}); bad++; console.log(`  ${p.name}.blockmap: ${got?.bytes ? 'not a block map' : got?.tooBig ? 'too big' : answered(r)} at ${p.url}.blockmap: the differential download would fail, and apps would download the whole package each time`) }
  }
  // The differential download asks for parts of a package: one part, and several in one request as electron-updater
  // writes it (it reads a multipart answer; without one it downloads the whole package: "Cannot download differentially")
  if (probe) {
    const one = await anonymous(probe.url, { headers: { Range: 'bytes=0-99' } })
    const oneGot = one.response?.status === 206 ? await readAnswer(one.response, { keep: true, max: 1024 }) : (await one.response?.body?.cancel().catch(() => {}), null)
    if (oneGot?.bytes?.length === 100) console.log(`  a Range request to ${probe.name} answers 206, as the differential download needs`)
    else { bad++; console.log(`  a Range request to ${probe.name} ${one.response ? `answers ${one.response.status}${oneGot ? ` with ${oneGot.size ?? 'too many'} bytes` : ''}` : answered(one)}, not 206 with the part: the differential download would fail`) }
    const many = await anonymous(probe.url, { headers: { Range: 'bytes=0-9, 20-29' } })
    const type = many.response?.headers.get('content-type') ?? ''
    await many.response?.body?.cancel().catch(() => {})
    if (many.response?.status === 206 && /^multipart\/byteranges/i.test(type)) console.log(`  a request for several parts of ${probe.name} answers 206 in parts (multipart/byteranges)`)
    else console.log(`  a request for several parts of ${probe.name} ${many.response ? `answers ${many.response.status}${type ? ` (${type.split(';')[0]})` : ''}` : answered(many)}, not in parts: electron-updater then downloads the whole package ("Cannot download differentially" in updates.log); said, not failed`)
  }
  if (bad) fail(`${bad} problem${bad === 1 ? '' : 's'} in the feed: an app would refuse or fail`)
  console.log(closed ? 'Every update file here would be accepted, and their packages are there; the feed itself is closed by Cloudflare Access (above).' : `Every update file ${webBase ? 'there' : 'here'} would be accepted, and their packages are there.`)
  process.exit(0)
}

if (mode === 'check') {
  // (no key here, so no record to say whether the feed has signed this folder's files since: the bridge is named, fix
  // round 2, N-10)
  const BRIDGE_LAPSES = "never slandr.app's bridge once the feed is signed: it lapses, and a 0.10.x app past it downloads Slandr again from slandr.dev/app"
  // What an app would take from the folder now
  console.log(`What an app would accept from ${to}${test ? ' (a test build: the test keys)' : ''}:`)
  if (!test && keysOk.placeholder) console.log('  (src/updateKeys.js holds the placeholder: no app trusts any signature yet)')
  // (a folder over SSH names its address, above; one here is asked through the web only when --web says where)
  const webBase = web === 'none' ? null : web ?? null
  let bad = 0, seen = 0
  for (const name of UPDATE_FILES) {
    const bytes = target.readBytes(name)
    if (bytes == null) { console.log(`  ${name}: not there`); continue }
    seen++
    const sigBytes = target.readBytes(`${name}.sig`)
    const result = verify({ file: name, yml: bytes, sig: sigBytes, keys: trusted })
    if (!result.ok) { bad++; console.log(`  ${name}: REFUSED, ${result.reason} (${result.detail})`); continue }
    const age = signatureAge(result.signedAt)
    let listed = { packages: [] }, problems
    try { listed = packagesIn(name, bytes); problems = matches(name, listed.packages, target.hashes(listed.packages.map((p) => p.name)), 'in the folder') } catch (error) { problems = [error.message] }
    const closed = unreadable([name, `${name}.sig`, ...listed.packages.map((p) => p.name)])
    if (closed.length) problems.push(`not readable by everyone, so the web container can't serve ${closed.join(', ')} (chmod a+r)`)
    if (age.expired) { bad++; console.log(`  ${name}: REFUSED, signed ${age.days} days ago, past ${SIGNATURE_AGE.limitDays} (upload.mjs --resign; ${BRIDGE_LAPSES})`) }
    else if (problems.length) { bad++; console.log(`  ${name}: signed, but the download would fail: ${problems.join('; ')}`) }
    else {
      console.log(`  ${name}: ${listed.version}, signed with key ${result.key} (${result.role}) at ${result.signedAt}, ${age.days} days ago; ${listed.packages.map((p) => p.name).join(', ')} match`)
      if (age.warn) console.log(`    over ${SIGNATURE_AGE.warnDays} days: This computer says so; upload.mjs --resign before ${SIGNATURE_AGE.limitDays} (${BRIDGE_LAPSES})`)
      if (Date.parse(result.signedAt) > Date.now() + CLOCK_SLACK_S * 1000) console.log(`    dated after this computer's time: apps take it and age it from when each first sees it; the next upload signs over it`)
    }
    if (!webBase) continue
    // Through the web, as an app asks: the same bytes, or a sign-in page (slandr.app's packages are for signed-in
    // accounts, and this tool has no session)
    const url = (n) => `${webBase.replace(/\/+$/, '')}/${n}`
    const [y, s] = [await webBytes(url(name), MAX_YML_BYTES), await webBytes(url(`${name}.sig`), MAX_SIG_BYTES)]
    const said = (r) => (r.error ? `fails (${r.error})` : r.tooBig ? `is over the app's limit` : `answers ${r.status}`)
    if (y.bytes && s.bytes) {
      if (!y.bytes.equals(bytes) || !s.bytes.equals(sigBytes)) { bad++; console.log(`  ${name} through ${webBase}: NOT the folder's ${!y.bytes.equals(bytes) ? name : `${name}.sig`} (is --web the folder's address?)`) }
      else console.log(`  ${name} through ${webBase}: the same bytes, with its signature`)
    } else if ((y.status === 401 && !y.bytes) || (s.status === 401 && !s.bytes)) {
      console.log(`  ${name} through ${webBase}: asks for a sign-in (${y.status}, ${s.status}): an app signed in there gets them; the files are readable by everyone`)
    } else { bad++; console.log(`  ${name} through ${webBase}: ${y.bytes ? `${name}.sig ${said(s)}` : `${name} ${said(y)}`}: an app would fail`) }
  }
  // The source desktop.json names (1.0.0): there and whole, listed, and open to anyone through the web
  let sourceBad = 0
  let manifest = null
  try { manifest = JSON.parse(target.read('desktop.json') ?? 'null') } catch { /* not ours: said below */ }
  const listed = manifest && typeof manifest === 'object' ? manifest.source : null
  if (!manifest || typeof manifest !== 'object') console.log('  source: no desktop.json here, so nothing names a source archive')
  else if (!listed) {
    if (test) console.log('  source: desktop.json names none (a test build\'s feed)')
    else { sourceBad++; console.log(`  source: desktop.json names no source archive for ${manifest.version}: upload the release again with its source (--run takes the run's; --source is for --from)`) }
  } else {
    const problems = []
    const name = typeof listed.name === 'string' && ARCHIVE.test(listed.name) ? listed.name : null
    if (!name) problems.push(`desktop.json's source names ${JSON.stringify(listed.name ?? null).slice(0, 80)}, which isn't a source archive`)
    else {
      const rel = `${SOURCE_DIR}/${name}`
      if (ARCHIVE.exec(name)[1] !== manifest.version || listed.version !== manifest.version) problems.push(`${name} is the source of ${ARCHIVE.exec(name)[1]}, and desktop.json is for ${manifest.version}`)
      const got = target.sha256s([rel]).get(rel)
      if (!got) problems.push(`${rel} isn't in the folder`)
      else if (got.sha256 !== listed.sha256 || got.size !== listed.size) problems.push(`${rel}'s bytes aren't the ones desktop.json names`)
      const side = target.read(`${rel}.sha256`)
      if (side !== `${listed.sha256}  ${name}\n`) problems.push(`${rel}.sha256 ${side == null ? 'isn\'t there' : 'gives another sum'}${got && got.sha256 === listed.sha256 ? ': upload the release again, which writes it from the archive\'s bytes' : ''}`)
      const indexText = target.read(`${SOURCE_DIR}/index.json`)
      let index = null
      if (indexText == null) problems.push(`${SOURCE_DIR}/index.json isn't there`)
      else try { index = readIndex(indexText) } catch (error) { problems.push(`${SOURCE_DIR}/${error.message}`) }
      if (index && !index.versions.some((v) => v.version === manifest.version && v.archives[0].name === name && v.archives[0].sha256 === listed.sha256)) problems.push(`${SOURCE_DIR}/index.json doesn't list it with that sum`)
      // An archive there that the index doesn't name (fix round 2, A2-B1): handed out by an upload that stopped before
      // its index, or written over by two at once; uploading that version again lists it
      if (index) {
        const named = new Set(index.versions.flatMap((v) => v.archives.map((x) => x.name)))
        const unnamed = target.list(SOURCE_DIR).filter((n) => ARCHIVE.test(n) && !named.has(n))
        if (unnamed.length) problems.push(`${SOURCE_DIR}/index.json doesn't name ${unnamed.join(', ')}, there in ${SOURCE_DIR}/: upload ${unnamed.length === 1 ? 'that version' : 'those versions'} again (--run ${unnamed.length === 1 ? 'its' : 'their'} release run, or --source with --from) to list ${unnamed.length === 1 ? 'it' : 'them'}`)
      }
      if (!(target.read(`${SOURCE_DIR}/SHA256SUMS`) ?? '').split('\n').includes(`${listed.sha256}  ${name}`)) problems.push(`${SOURCE_DIR}/SHA256SUMS doesn't list it`)
      if (unreadable([`${SOURCE_DIR}/`]).length) problems.push(`${SOURCE_DIR}/ can't be opened by everyone, so the web container can serve nothing in it (chmod a+rx ${SOURCE_DIR})`)
      const closed = unreadable([rel, `${rel}.sha256`, ...['index.json', 'index.html', 'SHA256SUMS'].map((n) => `${SOURCE_DIR}/${n}`)])
      if (closed.length) problems.push(`not readable by everyone, so the web container can't serve ${closed.join(', ')} (chmod a+r)`)
      // Through the web with no session, as anyone who got a package asks for its source
      if (webBase && !problems.length) {
        const base = `${webBase.replace(/\/+$/, '')}/${SOURCE_DIR}`
        const [s, i] = [await webBytes(`${base}/${name}.sha256`, 4096), await webBytes(`${base}/index.json`, 16 * 1024 * 1024)]
        const said = (r) => (r.error ? `fails (${r.error})` : r.tooBig ? 'is too big' : `answers ${r.status}`)
        if (s.bytes && i.bytes) {
          if (s.bytes.toString('utf8') !== side) problems.push(`${base}/${name}.sha256 isn't the folder's (is --web the folder's address?)`)
          else console.log(`  source through ${base}/: open to anyone, with no sign-in`)
        } else if (s.status === 401 || i.status === 401) problems.push(`${base}/ asks for a sign-in, and the source must be open to anyone: the web image from 1.0.0 serves it so whatever DESKTOP_DOWNLOADS says`)
        else problems.push(`${base}/${s.bytes ? `index.json ${said(i)}` : `${name}.sha256 ${said(s)}`}`)
      }
    }
    if (problems.length) { sourceBad++; console.log(`  source: ${problems.join('; ')}`) }
    else console.log(`  source: ${name}, ${listed.size} bytes, sha256 ${listed.sha256}, in index.json and SHA256SUMS`)
  }
  // What an upload that stopped part way left (fix round 3, A3 NIT 2 and 5): said, not failed (no app or page reads
  // them, and a lock may be an upload running now)
  const inSource = target.list().includes(SOURCE_DIR) ? target.list(SOURCE_DIR) : []
  const leftovers = [...target.list().filter((n) => n.startsWith('.upload-')), ...inSource.filter((n) => n.startsWith('.upload-') && `${SOURCE_DIR}/${n}` !== LOCK_DIR).map((n) => `${SOURCE_DIR}/${n}`)]
  if (leftovers.length) console.log(`  left by an upload that stopped part way: ${leftovers.join(', ')}. No app or page reads them; once no upload is running, remove them (${remote ? `ssh ${remote[1]} ${quote(`cd ${quote(folder)} && rm -f -- ${leftovers.map(quote).join(' ')}`)}` : `cd ${quote(folder)} && rm -f -- ${leftovers.map(quote).join(' ')}`})`)
  if (inSource.includes(path.posix.basename(LOCK_DIR))) {
    const since = target.changedAt(LOCK_DIR)
    const minutes = since ? Math.max(0, Math.round((Date.now() - since.getTime()) / 60000)) : null
    console.log(`  ${LOCK_DIR} is there${since ? ` (since ${since.toISOString()}, ${minutes} minute${minutes === 1 ? '' : 's'} ago)` : ''}: an upload is writing the source index now, or one that was stopped part way left it, and the next upload waits ${LOCK_WAIT_S} s for it, then stops. Once no upload is running, remove it: ${clearLock}`)
  }
  if (!seen) fail(`no update files in ${to}`)
  if (bad) fail(`${bad} problem${bad === 1 ? '' : 's'} in ${seen} update file${seen === 1 ? '' : 's'}: an app would refuse or fail${sourceBad ? ', and the source isn\'t right (above)' : ''}`)
  if (sourceBad) fail('the update files are fine, and the source isn\'t right (above)')
  console.log('Every update file there would be accepted.')
  process.exit(0)
}

if (mode === 'resign') {
  clockChecked()
  // Checked before the passphrase: only the file this tool last signed for this folder, byte for byte (an older signed
  // release put back is refused), still carrying a good signature, over packages that still match. A file someone else
  // put there is never signed here.
  const ready = []
  for (const name of UPDATE_FILES) {
    const bytes = target.readBytes(name)
    if (bytes == null) continue
    const last = lastSigned(name)
    if (!last) {
      // A spelling slip in --to (a trailing slash, a name for the address) reads differently from a folder never signed
      const elsewhere = [...new Set(readRecord().filter((e) => e.file === name).map((e) => e.to))]
      fail(`${recordPath} has no record of signing ${name} for ${destination}: --resign signs again only what this tool last signed there, with this key's folder. ${elsewhere.length ? `It has ${name} signed for ${elsewhere.slice(-5).join(', ')}${elsewhere.length > 5 ? ` and ${elsewhere.length - 5} more` : ''}: is --to written the same way?` : `It has no ${name} signed for any folder.`} Otherwise upload the release again from its run`)
    }
    if (last.sha256 !== sha256(bytes)) fail(`the folder's ${name} isn't the one last signed for it (${last.version ?? 'a release'}, signed ${last.signedAt}): it may be an older signed release put back. Nothing was signed; upload the release again from its run instead`)
    const result = verify({ file: name, yml: bytes, sig: target.readBytes(`${name}.sig`), keys: trusted })
    if (!result.ok) fail(`the folder's ${name} isn't signed by a key the app trusts (${result.reason}): upload the release again from its packages instead`)
    let problems, listed
    try { listed = packagesIn(name, bytes); problems = matches(name, listed.packages, target.hashes(listed.packages.map((p) => p.name)), 'in the folder') } catch (error) { problems = [error.message] }
    if (problems.length) fail(`${name}: ${problems.join('; ')}`)
    ready.push({ name, bytes, version: listed.version, releaseDate: listed.releaseDate, last })
  }
  if (!ready.length) fail(`no update files in ${to}`)
  if (!remote) localClockChecked(ready)
  if (!dry) { try { accessSync(path.dirname(recordPath), constants.W_OK) } catch { fail(`can't write beside the key (${path.dirname(recordPath)}), where what it signed is written down: nothing was signed`) } }
  // The bridge is signed once, for 1.0.0, and never again (D6; fix round 1, S-1). An app keeps the newest signing time
  // it took per file name, whichever host it came from: a 0.10.x app that crosses after this folder is signed again
  // takes the new time, and then refuses the feed's older file of that name as replayed until the feed is signed
  // later than this, which only its run can do (--feed --run, within 30 days of the run) or the next release. So it's
  // refused before the passphrase unless --after-feed-ok says the feed will be signed again after it.
  const feedBefore = ready.map((r) => ({ name: r.name, entry: feedSigned(r.name) })).filter((f) => f.entry)
  const feedAgainResign = `node apps/desktop/scripts/upload.mjs --feed --to <the slandr-site checkout>/public/desktop --run <the feed's release run> --key ${keyPath}`
  if (feedBefore.length && !flag('after-feed-ok')) {
    fail(`${FEED_ADDRESS} has ${feedBefore.map((f) => `${f.name} signed at ${f.entry.signedAt}${f.entry.version ? ` (${f.entry.version})` : ''}`).join(' and ')} in ${recordPath}. A 0.10.x app that crosses after this folder is signed again takes ${feedBefore.length === 1 ? 'its newer signature' : 'their newer signatures'}, then refuses the feed's ${feedBefore.map((f) => f.name).join(' and ')} as replayed (older than the one it took), and gets no update from ${FEED_ADDRESS} until the feed is signed later than this: from the feed's release run within 30 days of it (${feedAgainResign}), or by the next release. The bridge (slandr.app's folder) is signed once, for 1.0.0, and never again. Nothing was signed. If this folder must be signed again anyway and you will sign the feed after it, add --after-feed-ok`)
  }
  for (const f of feedBefore) console.log(`  NOTE (--after-feed-ok): ${FEED_ADDRESS}'s ${f.name} was signed at ${f.entry.signedAt}, before this. Sign the feed again after this: ${feedAgainResign}, then commit and push it`)
  // What it will sign, before the passphrase (fix round 2): a version older than the newest release is the sign to stop
  console.log(`Signing ${to}'s update files again${dry ? ' (a dry run: nothing is changed)' : ''}: ${ready.map((r) => `${r.name} ${r.version} (last signed ${r.last.signedAt})`).join(', ')}`)
  const key = await signingKey()
  const sigs = [], entries = []
  for (const r of ready) {
    const signed = signFor(r.name, r.bytes, key, scratch)
    sigs.push(signed.file)
    entries.push({ ...signed.entry, version: r.version })
  }
  target.swap(sigs)
  if (!dry) writeRecord(entries)
  console.log(`Done: ${sigs.length} signature${sigs.length === 1 ? '' : 's'} ${dry ? 'checked' : 'replaced'}. Then: upload.mjs --to ${to}${test ? ' --variant test' : ''} --check${webHint}`)
  if (!dry && feedBefore.length) console.log(`And sign the feed again, so its ${feedBefore.map((f) => f.name).join(' and ')} ${feedBefore.length === 1 ? 'is' : 'are'} newer than this folder's: ${feedAgainResign}`)
  process.exit(0)
}

// The release run's packages, downloaded here (fix round 1, R-SHOULD 4a): from a run that finished and built this
// checkout's commit, into this run's own folder
let runHead = null, runSource = null
if (run) {
  const gh = (args, options = {}) => spawnSync('gh', args, { encoding: 'utf8', ...options })
  const view = gh(['run', 'view', run, '--json', 'headSha,status,conclusion,workflowName'], { stdio: ['ignore', 'pipe', 'inherit'] })
  if (view.error || view.status !== 0) fail(`gh run view ${run} failed${view.error ? ` (${view.error.message})` : ''}: is gh signed in, and is this a clone of the repository on GitHub?`)
  let facts
  try { facts = JSON.parse(view.stdout) } catch { fail(`gh run view ${run} said something that isn't JSON`) }
  if (facts.workflowName !== RELEASE_WORKFLOW) fail(`run ${run} is a run of ${JSON.stringify(facts.workflowName ?? null)}, not ${JSON.stringify(RELEASE_WORKFLOW)} (.github/workflows/release.yml), which builds the desktop packages: gh run list --workflow release.yml`)
  if (facts.status !== 'completed' || facts.conclusion !== 'success') fail(`run ${run} is ${facts.status}${facts.conclusion ? `, ${facts.conclusion}` : ''}: only a finished, successful release run goes up`)
  if (head && facts.headSha !== head) fail(`run ${run} built ${String(facts.headSha).slice(0, 12)}, not this checkout's v${version} (${head.slice(0, 12)})`)
  const into = path.join(scratch, `run-${run}`)
  from = RUN_ARTIFACTS.map((name) => path.join(into, name))
  for (const [i, name] of RUN_ARTIFACTS.entries()) {
    console.log(`  downloading ${name} from run ${run}`)
    const got = gh(['run', 'download', run, '-n', name, '-D', from[i]], { stdio: ['ignore', 'inherit', 'inherit'] })
    if (got.error || got.status !== 0) fail(`gh run download ${run} -n ${name} failed`)
  }
  runHead = facts.headSha
  // The run's own source goes up with its packages (fix round 3, A3 NIT 3): every release run from 1.0.0 on keeps one.
  // (The feed carries no source: the release holds it, from release.yml's source job.)
  if (!feed) {
    const dir = path.join(into, RUN_SOURCE)
    console.log(`  downloading ${RUN_SOURCE} from run ${run}`)
    const got = gh(['run', 'download', run, '-n', RUN_SOURCE, '-D', dir], { stdio: ['ignore', 'inherit', 'inherit'] })
    if (got.error || got.status !== 0) fail(`run ${run} has no ${RUN_SOURCE} artifact (gh run download ${run} -n ${RUN_SOURCE} failed), and the packages go up with their source. Every release run from 1.0.0 on keeps one (release.yml's source job): a release before 1.0.0 goes up again with its own tag's upload.mjs. Nothing was sent`)
    runSource = path.join(dir, `slandr-${version}-source.tar.gz`)
  }
}

const find = (name) => from.map((dir) => path.join(dir, name)).find((file) => existsSync(file)) ?? null
const found = []   // { kind, name, size, version }
const packages = [] // local files, uploaded first
const updates = []  // { name, file, bytes, version }, uploaded after them
for (const p of PACKAGES) {
  const file = find(p.name)
  if (!file) continue
  found.push({ kind: p.kind, name: p.name, size: statSync(file).size, version })
  packages.push(file)
  for (const extra of p.extra) { const f = find(extra); if (f) packages.push(f) }
  if (p.updates) {
    const yml = find(p.updates)
    if (!yml) fail(`${p.name} is here but ${p.updates} isn't: the app's updater needs it`)
    const bytes = readFileSync(yml)
    let listed
    try { listed = packagesIn(p.updates, bytes) } catch (error) { fail(`${yml}: ${error.message}`) }
    if (listed.version !== version) fail(`${yml} is for ${listed.version}, the app is at ${version}: package again`)
    if (listed.path !== p.name) fail(`${yml} names ${listed.path}, not ${p.name}`)
    // Every package the app would resolve from it, hashed here
    const onDisk = new Map(listed.packages.map((l) => [l.name, find(l.name)]).filter(([, f]) => f).map(([n, f]) => [n, hashFile(f)]))
    const problems = matches(p.updates, listed.packages, onDisk, 'here')
    if (problems.length) fail(`${yml}: ${problems.join('; ')}`)
    if (keyPath) releaseDateChecked(yml, listed.releaseDate, p.updates)
    updates.push({ name: p.updates, file: yml, bytes, version: listed.version })
  }
}
if (!found.length) fail(`no packages for ${version} in ${from.join(', ')} (node apps/desktop/scripts/package.mjs makes them)`)

if (feed) {
  // slandr.dev's feed (1.0.0): the run's update files with the packages on the release, signed into a folder here.
  // Nothing is written until every check below has passed and the key has signed.
  const done = 'Nothing was signed or written'
  // A release's feed has both platforms, and its release the four packages (the run builds them all)
  if (!test) {
    const missing = [...PACKAGES.flatMap((p) => [p.name, ...p.extra]).filter((n) => !packages.some((f) => path.basename(f) === n)), ...UPDATE_FILES.filter((n) => !updates.some((u) => u.name === n))]
    if (missing.length) fail(`${run ? `run ${run}'s artifacts don't` : `${from.join(', ')} doesn't`} hold ${missing.join(', ')}: the feed carries both platforms' update files, over the four packages on the release. ${done}`)
  }
  if (!updates.length) fail(`no update files for ${version} in ${from.join(', ')}: the feed carries latest.yml and latest-linux.yml. ${done}`)
  // Where the packages are: the release v<version> of this clone's repository on GitHub, where release.yml's
  // desktop-release job attaches the run's (or --packages-at)
  const ghJson = (args) => {
    const r = spawnSync('gh', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
    if (r.error || r.status !== 0) return { error: (r.error?.message ?? (r.stderr.trim().split('\n').pop() || `exit ${r.status}`)).slice(0, 300) }
    try { return { value: JSON.parse(r.stdout) } } catch { return { error: 'it said something that isn\'t JSON' } }
  }
  let repository = null
  if (!packagesAt) {
    const view = ghJson(['repo', 'view', '--json', 'nameWithOwner'])
    if (view.error) fail(`gh repo view failed (${view.error}): the feed names the packages on this clone's repository's release, so run this from a clone of it with gh signed in. ${done}`)
    repository = view.value?.nameWithOwner
    if (!REPOSITORY.test(repository ?? '')) fail(`gh repo view names ${JSON.stringify(repository ?? null).slice(0, 120)}, which isn't a repository. ${done}`)
  }
  let where
  try { where = packagesBase({ at: packagesAt ?? null, repository, version, test }) } catch (error) { fail(`${error.message}. ${done}`) }
  console.log(`The feed's packages: ${where.base}<name>${where.repository ? `, the release v${version} of ${where.repository}` : ''}${packagesAt ? ' (--packages-at)' : ' (this clone\'s repository)'}`)
  // The update files with their packages there, every other byte the same, checked with the app's parser
  const reads = updaterReads()
  for (const u of updates) {
    try { u.feed = rewriteForFeed({ name: u.name, bytes: u.bytes, base: where.base, feed: new URL(`${FEED_ADDRESS}/`), reads }) } catch (error) { fail(`${u.file}: ${error.message}. ${done}`) }
  }
  // The release holds each package with the run's bytes (the four: the update files name the exe, the AppImage and the
  // .deb, and Windows' differential download reads the exe's .blockmap beside it)
  const local = packages.map((f) => ({ name: path.basename(f), file: f, ...hashFile(f) }))
  const problems = []
  if (where.repository) {
    const listed = ghJson(['api', `repos/${where.repository}/releases?per_page=100`])
    if (listed.error || !Array.isArray(listed.value)) fail(`can't list ${where.repository}'s releases (gh api: ${listed.error ?? 'not a list'}), so the packages on its release can't be checked. ${done}`)
    const releases = listed.value.filter((r) => r?.tag_name === `v${version}`)
    if (!releases.length) fail(`${where.repository} has no release v${version}: release.yml's desktop-release job attaches the run's packages to it (or gh release upload v${version} --repo ${where.repository} <the four packages from the run>). ${done}`)
    if (releases.length > 1) fail(`${where.repository} has ${releases.length} releases tagged v${version} (a draft and another?): leave one. ${done}`)
    const release = releases[0]
    const assets = new Map((Array.isArray(release.assets) ? release.assets : []).map((a) => [a?.name, a]))
    for (const p of local) {
      const a = assets.get(p.name)
      if (!a) { problems.push(`${p.name} isn't on it`); continue }
      if (a.state !== 'uploaded') { problems.push(`${p.name} is ${JSON.stringify(a.state ?? null)} there, not uploaded`); continue }
      if (a.size !== p.size) { problems.push(`${p.name} is ${a.size} bytes there, ${p.size} in the run`); continue }
      if (typeof a.digest === 'string' && /^sha256:[0-9a-f]{64}$/.test(a.digest)) { if (a.digest.slice(7) !== p.sha256) problems.push(`${p.name} there has other bytes than the run's (its sha256)`); continue }
      // (no digest, as on an asset uploaded before GitHub kept them: the asset itself, through gh)
      if (!Number.isSafeInteger(a.id)) { problems.push(`${p.name} there has no id to download it by`); continue }
      const into = path.join(scratch, `asset-${a.id}`)
      const fd = openSync(into, 'w')
      const got = spawnSync('gh', ['api', '-H', 'Accept: application/octet-stream', `repos/${where.repository}/releases/assets/${a.id}`], { cwd: repo, stdio: ['ignore', fd, 'pipe'] })
      closeSync(fd)
      if (got.error || got.status !== 0) { problems.push(`${p.name} there couldn't be downloaded to compare (gh api: ${String(got.error?.message ?? got.stderr).trim().split('\n').pop().slice(0, 200)})`); continue }
      const there = hashFile(into)
      rmSync(into, { force: true })
      if (there.size !== p.size || there.sha512 !== p.sha512) problems.push(`${p.name} there has other bytes than the run's`)
      else console.log(`  (${p.name}: GitHub gives no digest for it, so it was downloaded with gh and compared)`)
    }
    if (!problems.length) {
      // Apps download anonymously: a draft, or a release in a private repository, answers them 404
      const facts = ghJson(['api', `repos/${where.repository}`])
      const shut = [release.draft === true && 'a draft', facts.value?.private === true && `in a private repository (${where.repository})`].filter(Boolean)
      if (shut.length) console.log(`  (the release is ${shut.join(', and ')}: apps can't download its packages until ${shut.length > 1 ? 'both are' : 'it is'} public. Signing goes on; --check after it's published)`)
      else if (facts.error) console.log(`  (couldn't tell whether ${where.repository} is public: gh api said ${facts.error})`)
    }
  } else {
    // Not a GitHub release (a test build's, or another host's): each package fetched as an app does, anonymously
    for (const p of local) {
      const r = await anonymous(`${where.base}${p.name}`, { timeout: 15 * 60 * 1000 })
      if (!r.response?.ok) { await r.response?.body?.cancel().catch(() => {}); problems.push(`${p.name} ${answered(r)} at ${where.base}`); continue }
      let got
      try { got = await readAnswer(r.response) } catch (error) { problems.push(`${p.name}'s download from ${where.base} failed (${error.cause?.code ?? error.message})`); continue }
      if (got.size !== p.size || got.sha512 !== p.sha512) problems.push(`${p.name} at ${where.base} has other bytes than ${run ? 'the run\'s' : 'these'}`)
    }
  }
  if (problems.length) fail(`the packages at ${where.base} aren't ${run ? `run ${run}'s` : 'these'}: ${problems.join('; ')}. The feed would name packages an app's download refuses. ${done}`)
  console.log(`  ${local.map((p) => p.name).join(', ')}: there, ${run ? `run ${run}'s` : 'these'} bytes`)
  if (!dry) { try { accessSync(path.dirname(recordPath), constants.W_OK) } catch { fail(`can't write beside the key (${path.dirname(recordPath)}), where what it signed is written down. ${done}`) } }
  console.log(`Slandr ${version} → the feed, ${FEED_ADDRESS}: its files into ${folder}${dry ? ' (a dry run: nothing is changed)' : ''}`)
  const key = await signingKey()
  const swapped = [], entries = []
  for (const u of updates) {
    const file = path.join(scratch, u.name)
    writeFileSync(file, u.feed.bytes)
    swapped.push(file)
    const signed = signFor(u.name, u.feed.bytes, key, scratch)
    swapped.push(signed.file)
    entries.push({ ...signed.entry, version: u.version })
  }
  const ours = new Set(UPDATE_FILES.flatMap((n) => [n, `${n}.sig`]))
  target.prepare()
  const others = target.list().filter((n) => !ours.has(n))
  target.swap(swapped)
  if (!dry) writeRecord(entries)
  if (others.length) console.log(`  (also in ${folder}, left as they are: ${others.join(', ')})`)
  console.log(`Done: ${updates.map((u) => `${u.name} ${u.version}`).join(', ')}, signed for ${FEED_ADDRESS}, the packages on ${where.base}.`)
  if (!dry) console.log(`Then: commit and push ${folder} in its checkout (the site's push deploys it), and node apps/desktop/scripts/upload.mjs --feed --to ${to}${test ? ' --variant test' : ''} --check`)
  process.exit(0)
}

// Slandr.app's folder, the bridge for 0.10.x apps, is signed before the feed (D6): an app that takes this folder's file
// refuses an older one of the same name from the feed as replayed, so a feed signature already in the record is said,
// with the command that signs the feed again after this one
const feedFirst = keyPath ? updates.map((u) => ({ name: u.name, entry: feedSigned(u.name) })).filter((f) => f.entry) : []
const feedAgain = `node apps/desktop/scripts/upload.mjs --feed --to <the slandr-site checkout>/public/desktop ${run ? `--run ${run}` : '--run <this release\'s run>'} --key ${keyPath}`
for (const f of feedFirst) console.log(`  NOTE: ${FEED_ADDRESS}'s ${f.name} was signed at ${f.entry.signedAt}${f.entry.version ? ` (${f.entry.version})` : ''}, before this. An app that takes this folder's ${f.name}, signed now, then refuses the feed's as replayed (older than the one it took). Sign the feed again after this, from the same run: ${feedAgain}, then commit and push it`)

// This computer's date (the uploader's own day, not UTC's), for the index's "put here on"
const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// The source of this version (1.0.0), checked before anything is sent: an archive archive.mjs made for this version
// (its SOURCE-INFO's tag, and with --key or --run the commit they name), beside its .sha256
function sourceChecked(file) {
  const name = path.basename(file)
  const m = ARCHIVE.exec(name)
  if (!m) fail(`${file}: not a source archive (slandr-<version>-source.tar.gz, from scripts/source/archive.mjs)`)
  if (m[1] !== version) fail(`${name} is the source of ${m[1]}, and this upload is ${version}`)
  let buf, side
  try { buf = readFileSync(file) } catch { fail(`can't read ${file}`) }
  try { side = readFileSync(`${file}.sha256`, 'utf8') } catch { fail(`${name}.sha256 isn't beside it (archive.mjs writes the two together)`) }
  return sourceVerified({ name, buf, side, from: file })
}
/**
 * Only a plain gzip (fix round 2, A2-S2): a 10-byte header with no flags (no name, comment or extra field), one member,
 * and nothing after its 8-byte trailer, so every byte handed out is the tar's or zlib's. archive.mjs (Node's gzip)
 * writes one so.
 */
function plainGzip(buf) {
  if (buf.length < 18 || buf[0] !== 0x1f || buf[1] !== 0x8b || buf[2] !== 8 || buf[3] !== 0) return false
  try { const { engine } = inflateRawSync(buf.subarray(10), { info: true }); return 10 + engine.bytesWritten + 8 === buf.length } catch { return false }
}
/** The lockfile package.mjs kept beside the packages given with --from (apps/dist/desktop-lock), or null. */
const fromLock = () => (run ? null : from.map((dir) => path.join(dir, 'desktop-lock', 'package-lock.json')).find((f) => existsSync(f)) ?? null)
/**
 * What a source archive holds, checked: its .sha256, a plain gzip, its SOURCE-INFO, its lockfile against the run's (or
 * package.mjs's beside --from), and the tar made again here from the tag. `from` says where it came from, for the words.
 */
function sourceVerified({ name, buf, side, from: where }) {
  const sum = sha256(buf)
  if (side !== `${sum}  ${name}\n`) fail(`${name}'s bytes aren't the ones its .sha256 names: make it again`)
  if (!plainGzip(buf)) fail(`${name} isn't a plain gzip (one member with no name, comment or extra field, and nothing after it), as archive.mjs writes: only the tar's bytes go out as Slandr's source. Make it again with archive.mjs`)
  let info = null
  try { info = archiveInfo(buf) } catch { /* said below */ }
  if (!info?.commit) fail(`${name} has no SOURCE-INFO.txt first in it, so it isn't one archive.mjs made`)
  if (!test && info.tag !== `v${version}`) fail(`${name} was made from ${info.tag ?? 'no tag'}, not v${version}`)
  const built = runHead ?? head
  if (built && info.commit !== built) fail(`${name} was made from ${info.commit.slice(0, 12)}, not ${runHead ? `run ${run}'s` : 'this checkout\'s'} commit (${built.slice(0, 12)})`)
  // What it holds, not what it says (fix round 1, A-S2): archive.mjs's code makes the archive of the tag again here,
  // with the archive's own dependency list or lockfile, and the two tars must be the same bytes (the gzip around them
  // may differ between machines)
  let tar, members
  try { tar = gunzipSync(buf); members = readTar(tar) } catch { fail(`${name} isn't a tar.gz that can be read`) }
  const top = `slandr-${version}/`
  const member = (p) => members.find((x) => x.path === `${top}${p}` && x.type === '0')
  const deps = member(DEPS), lock = member(LOCK)
  let depsSource = null
  if (deps) { try { depsSource = JSON.parse(deps.buf.toString('utf8')).reconstructedFrom ?? null } catch { /* the rebuild below differs */ } }
  // A test build's archive may be of a commit with no tag; a release's is of its tag
  const ref = test && !/^v\d/.test(info.tag ?? '') ? info.commit : `v${version}`
  // the lockfile the packages were built with, when there is one: the run's Linux leg's (release.yml keeps it in the
  // artifact; its source job puts it in the archive), or package.mjs's beside --from (fix round 2, A2 NIT 2)
  const builtLock = run ? path.join(from[RUN_ARTIFACTS.indexOf('desktop-ubuntu-latest')], 'desktop-lock', 'package-lock.json') : fromLock()
  const whose = run ? `run ${run}'s desktop-lock/package-lock.json` : `${builtLock}, the lockfile package.mjs kept beside these packages`
  if (builtLock && existsSync(builtLock)) {
    if (!lock) fail(`${name} holds no ${LOCK}: the source of these packages carries the lockfile they were built with (archive.mjs --lock <${whose}>)`)
    if (!lock.buf.equals(readFileSync(builtLock))) fail(`${name}'s ${LOCK} isn't ${whose}, so it isn't the source of these packages`)
  } else if (run) fail(`run ${run} kept no desktop-lock/package-lock.json beside its Linux packages, so ${name}'s lockfile can't be checked against what the packages carry`)
  let again
  try {
    const listed = readFileAt(repo, ref, 'scripts/source/paths.json') ?? readFileSync(path.join(repo, 'scripts/source/paths.json'))
    again = makeArchive({ repo, ref, paths: parsePaths(listed.toString('utf8')), extra: [...(deps ? [{ path: DEPS, buf: deps.buf }] : []), ...(lock ? [{ path: LOCK, buf: lock.buf }] : [])], depsSource })
  } catch (error) { fail(`${name} can't be checked: making ${ref}'s archive again here failed (${error.message}). This checks it against the tag in this checkout (git fetch --tags)`) }
  if (!gunzipSync(again.buf).equals(tar)) fail(`${name} isn't the source of ${ref}: archive.mjs makes another archive from it here (${again.files} files, sha256 ${again.sha256}). Make it with node scripts/source/archive.mjs --ref ${ref}${lock ? ' --lock <the lockfile>' : ''}, or take the run's`)
  return { file: where, name, size: buf.length, sha256: sum, buf, side, tar }
}
const sourcePath = sourceArg ? path.resolve(sourceArg) : runSource
let source = sourcePath ? sourceChecked(sourcePath) : null
const sourceRel = (name) => `${SOURCE_DIR}/${name}`

// One upload at a time writes the source index (fix round 2, A2-S1): source/.upload-lock, made in one step (mkdir), held
// from the index's reading to its writing, and removed when this ends however it ends. One that's there is waited for
// a while, then said with how to clear it; it is never broken here.
// A signal (fix round 3, A3-S2): its listener runs only when Node's event loop turns, and the upload is synchronous, so
// the loop is turned between the steps (lockedStep), and the upload stops there, the lock removed. Fix round 4 (A4 N1,
// N2): the listeners are on from before the lock is made until after it is removed, and the wait for another upload's
// lock turns the loop; a step that fails under them turns it once before saying so (fail, above), so a terminal's Ctrl-C,
// which ends the ssh or scp running then too, is said as a stop; and the lock is "maybe" from its mkdir on, so an
// upload stopped as it made the lock removes it if its own folder is in it. The listeners go after the lock, so a
// signal after that ends the upload at once, as before.
let lock = 'none', madeSourceDir = false, stoppedBy = null, lockMaybeLeft = false
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
function stopNow() {
  const signal = stoppedBy ?? childSignal ?? 'SIGINT'
  console.error(`Stopped (${signal}): nothing more is sent${lock === 'none' ? '' : `, and ${to}'s ${LOCK_DIR} is removed as it ends${lock === 'maybe' ? ' if this upload made it' : ''}`}. What was sent before this is listed above; run the upload again`)
  process.exit(128 + (osConstants.signals[signal] ?? 2))
}
const onSignal = (signal) => { stoppedBy = signal; stopNow() }
// (a failure under the listeners: the loop turns once, and a signal that came is said instead)
const onFailure = (error) => {
  setImmediate(() => {
    if (stoppedBy || childSignal) stopNow()
    console.error(error instanceof Failed ? `Error: ${error.message}` : error)
    process.exit(1)
  })
}
/** Between two steps under the lock: a signal that came during the last one stops the upload here. */
async function lockedStep() {
  if (!listening) return
  await new Promise((resolve) => setImmediate(resolve))
  if (stoppedBy || childSignal) stopNow()
}
/** The lock taken away, if this upload made it (or may have): false if it made it and it's still there. */
function releaseLock() {
  if (lock !== 'none') {
    const removed = target.rmdirOwned(LOCK_DIR, LOCK_OWNER)
    if (removed !== 'gone' && lock === 'held') return false
    // (stopped as it made the lock, with no folder of its own in one there: nothing of its to remove; but when the
    // folder couldn't be looked at, as when the connection dropped as the lock was made and stayed down, it may be its
    // own, and that is said as it ends: fix round 5, A5 N2)
    if (removed === 'left') lockMaybeLeft = true
    lock = 'none'
  }
  // (a source/ this upload made and left empty, as when it stopped before sending anything, goes too; rmdir takes only
  // an empty one)
  if (madeSourceDir) { madeSourceDir = false; target.rmdir(SOURCE_DIR) }
  return true
}
function onExit() {
  listening = false
  if (!releaseLock()) console.error(`Couldn't remove ${to}'s ${LOCK_DIR}: remove it (${clearLock}) once no other upload is running`)
  else if (lockMaybeLeft) console.error(`${to}'s ${LOCK_DIR} may be left, made by this upload as the connection failed: if --check lists it, remove it (${clearLock}) once no other upload is running`)
}
function listen(on) {
  listening = on
  for (const signal of SIGNALS) process[on ? 'on' : 'off'](signal, onSignal)
  process[on ? 'on' : 'off']('uncaughtException', onFailure)
}
async function lockSource() {
  process.on('exit', onExit)
  listen(true)
  madeSourceDir = !target.list().includes(SOURCE_DIR)
  target.prepare(SOURCE_DIR)
  const until = Date.now() + LOCK_WAIT_S * 1000
  for (let said = false; ; said = true) {
    lock = 'maybe'
    if (target.mkdirOnce(LOCK_DIR, LOCK_OWNER)) break
    lock = 'none'
    if (Date.now() > until) {
      const since = target.changedAt(LOCK_DIR)
      fail(`${to}'s ${LOCK_DIR} is there${since ? ` (since ${since.toISOString()})` : ''}: another upload is writing the source index, or one that was stopped part way left it. Once no other upload is running, remove it (${clearLock}) and upload again. Nothing was sent`)
    }
    if (!said) console.log(`  (another upload is writing ${to}'s source index, ${LOCK_DIR}: waiting for it, up to ${LOCK_WAIT_S} s)`)
    await new Promise((resolve) => setTimeout(resolve, 2000))
    await lockedStep()
  }
  lock = 'held'
  await lockedStep()
}
/** The lock removed on the way through: then a last look for a signal, then the listeners go. */
async function unlockSource() {
  const gone = releaseLock()
  await lockedStep()
  if (!gone) console.error(`Couldn't remove ${to}'s ${LOCK_DIR} (it is tried again as this ends): if it stays, remove it (${clearLock}) once no other upload is running`)
  listen(false)
}
// (a signed release always has its source: its run's)
const indexWritten = !dry && !!source
if (indexWritten) await lockSource()

// The folder's source index as it is, and this version's entry in it (the versions already there kept as they are)
let liveIndex = null
const liveIndexText = target.read(sourceRel('index.json'))
if (liveIndexText != null) {
  try { liveIndex = readIndex(liveIndexText) } catch (error) {
    if (source) fail(`${to}'s ${SOURCE_DIR}/${error.message}: it isn't one archive.mjs or this tool wrote, so it isn't written over. Move it aside and upload again`)
  }
}
await lockedStep()
let sourceFiles = [], sourceListed = null
if (source) {
  const there = target.sha256s([sourceRel(source.name)]).get(sourceRel(source.name))
  const previous = liveIndex?.versions.find((v) => v.version === version)
  if (there && there.sha256 !== source.sha256) {
    // What's there under the name: an archive handed out (its .sha256 or the index names those bytes), or what an
    // interrupted copy left (neither does), which is replaced
    const sideThere = target.read(`${sourceRel(source.name)}.sha256`)
    const listedThere = previous?.archives[0]?.name === source.name && previous.archives[0].sha256 === there.sha256
    if (sideThere !== `${there.sha256}  ${source.name}\n` && !listedThere) {
      console.log(`  ${SOURCE_DIR}/${source.name} is there with bytes neither its .sha256 nor index.json names (sha256 ${there.sha256}, ${there.size} bytes): a copy that didn't finish, so it is replaced`)
      source.leftover = true
    } else {
      // Handed out: kept as it is. The same contents compressed by another zlib are the same archive; anything else stops
      const bytes = target.readBytes(sourceRel(source.name))
      let same = false
      try { same = !!bytes && gunzipSync(bytes).equals(source.tar) } catch { /* not a gzip: not the same */ }
      if (!same) fail(`${SOURCE_DIR}/${source.name} is in ${to} already, with other contents (sha256 ${there.sha256}): an archive that was handed out stays as it is. Nothing was sent`)
      // (fix round 3, A3-S1: a gzip with a name, comment or extra field, or more after it, carries bytes that aren't
      // the tar's; archive.mjs and this tool never write one, so it came from elsewhere and is named nowhere)
      if (!plainGzip(bytes)) fail(`${SOURCE_DIR}/${source.name} is in ${to} already (sha256 ${there.sha256}), around the same tar, and isn't a plain gzip (one member with no name, comment or extra field, and nothing after it), so archive.mjs didn't write it. This upload doesn't name it. Look at it, then move it and its .sha256 out of ${SOURCE_DIR}/ and upload again. Nothing was sent`)
      console.log(`  (${SOURCE_DIR}/${source.name} is there already, compressed otherwise (sha256 ${there.sha256}) around the same tar: that one stays, and is the one named)`)
      Object.assign(source, { buf: bytes, size: bytes.length, sha256: there.sha256, side: `${there.sha256}  ${source.name}\n`, keepThere: true })
    }
  }
  source.already = !!there && !source.leftover
  // (fix round 3, A3 NIT 1: an archive there whose .sha256 is missing or wrong, as a drop between the two renames
  // leaves, gets its .sha256 back, written from the bytes checked here)
  if (source.already) {
    const sideThere = target.read(`${sourceRel(source.name)}.sha256`)
    if (sideThere !== source.side) source.sideFix = sideThere == null ? 'isn\'t there' : 'gives another sum'
  }
  await lockedStep()
  const warnings = []
  const entry = versionEntry({ name: source.name, buf: source.buf, side: source.side, distributed: previous?.distributed ?? { uploaded: localDate() }, warnings })
  if (previous) entry.archives.push(...previous.archives.slice(1))
  for (const w of warnings) fail(`${w}: nothing was sent`)
  const files = indexFiles({ about: liveIndex?.about, correction: liveIndex?.correction ?? null, versions: [...(liveIndex?.versions ?? []).filter((v) => v.version !== version), entry] })
  mkdirSync(path.join(scratch, SOURCE_DIR))
  sourceFiles = Object.entries(files).map(([n, bytes]) => { const f = path.join(scratch, SOURCE_DIR, n); writeFileSync(f, bytes); return f })
  sourceListed = { name: source.name, size: source.size, sha256: source.sha256, version }
} else {
  // Without one (an Install page only, a test build): the folder's own archive of this version, if it has one whole
  const a = liveIndex?.versions.find((v) => v.version === version)?.archives[0]
  if (a && target.sha256s([sourceRel(a.name)]).get(sourceRel(a.name))?.sha256 === a.sha256) sourceListed = { name: a.name, size: a.size, sha256: a.sha256, version }
  console.log(sourceListed ? `  (the source: ${SOURCE_DIR}/${a.name}, already there)` : `  NO SOURCE ARCHIVE FOR ${version} (--source): the Install page offers none, and whoever gets these packages is owed it`)
}

// --unsigned over a folder apps update from would take its signatures off (fix round 1, R-NIT 2)
if (!keyPath) {
  for (const u of updates) {
    const live = verify({ file: u.name, yml: target.readBytes(u.name) ?? '', sig: target.readBytes(`${u.name}.sig`), keys: trusted })
    if (live.ok) fail(`the folder's ${u.name} carries a good signature (key ${live.key}, ${live.signedAt}): --unsigned would take it off, and every app from 0.10.0 on would refuse this folder until the next signed upload. Sign this upload (--key), or send to a folder no app updates from`)
  }
}

if (keyPath) clockChecked()
await lockedStep()
const key = await signingKey()
console.log(`Slandr ${version} → ${to}${dry ? ' (a dry run: nothing is changed)' : ''}`)
if (!key) console.log('  THE UPDATE FILES GO UP UNSIGNED (--unsigned): NO APP FROM 0.10.0 ON TAKES AN UPDATE FROM THIS FOLDER. For an Install page only.')
target.prepare()

// The page's list: this release's packages, and for a platform that isn't in it, what the folder already offers.
let before = []
// (read outside the try: a read that fails stops the upload, fail above)
const beforeText = target.read('desktop.json')
try { before = JSON.parse(beforeText ?? '{}').files ?? [] } catch { /* none yet, or not ours */ }
const files = PACKAGES.map((p) => found.find((f) => f.kind === p.kind) ?? before.find((f) => f?.kind === p.kind && PACKAGE_NAME.test(f.name ?? ''))).filter(Boolean)
for (const f of files) if (f.version !== version) console.log(`  (${f.kind} stays at ${f.version}: no package for ${version} here)`)
const manifest = { version, updated: new Date().toISOString(), unsigned: !flag('signed'), files, ...(sourceListed && { source: sourceListed }) }
const manifestFile = path.join(scratch, 'desktop.json')
writeFileSync(manifestFile, JSON.stringify(manifest, null, 2) + '\n')

// Signed before anything is sent, so a refusal leaves the folder as it was
const swapped = [], entries = []
for (const u of updates) {
  const local = path.join(scratch, u.name)
  writeFileSync(local, u.bytes)
  swapped.push(local)
  if (key) { const signed = signFor(u.name, u.bytes, key, scratch); swapped.push(signed.file); entries.push({ ...signed.entry, version: u.version }) }
}
if (key && !dry) { try { accessSync(path.dirname(recordPath), constants.W_OK) } catch { fail(`can't write beside the key (${path.dirname(recordPath)}), where what it signed is written down: nothing was sent`) } }
// The source first (1.0.0), so nothing is offered before its source is there: the archive and its .sha256, then the
// index's three files renamed into place together
if (source) {
  await lockedStep()
  target.prepare(SOURCE_DIR)
  mkdirSync(path.join(scratch, 'source-up'))
  const up = path.join(scratch, 'source-up', source.name)
  writeFileSync(`${up}.sha256`, source.side)
  if (source.already) {
    if (!source.keepThere) console.log(`  (${SOURCE_DIR}/${source.name} is there already, byte for byte)`)
    if (source.sideFix) { console.log(`  (${SOURCE_DIR}/${source.name}.sha256 ${source.sideFix}: written again from the archive's bytes)`); target.swap([`${up}.sha256`], [], SOURCE_DIR) }
  }
  // (under temporary names renamed into place, so a copy cut off part way never sits under the archive's name)
  // (the bytes checked above, from this run's scratch folder: not the file again, which could have changed since)
  else {
    writeFileSync(up, source.buf)
    target.swap([up, `${up}.sha256`], [], SOURCE_DIR)
  }
  await lockedStep()
  target.swap(sourceFiles, [], SOURCE_DIR)
  madeSourceDir = false
  await lockedStep()
  await unlockSource()
}
target.put(packages)
target.swap(swapped, key ? [] : updates.map((u) => `${u.name}.sig`).filter((n) => target.list().includes(n)))
if (key && !dry) writeRecord(entries)
target.put([manifestFile])

// Older versions' packages go, past the newest few; never one the page still offers. Never anything in source/ (1.0.0):
// the list is the folder's own names, and "source" isn't a package's.
const compare = (a, b) => { const x = a.split(/[.-]/), y = b.split(/[.-]/); for (let i = 0; i < 3; i++) { const d = Number(x[i]) - Number(y[i]); if (d) return d } return a < b ? -1 : a > b ? 1 : 0 }
const there = (dry ? [...new Set([...target.list(), ...packages.map((f) => path.basename(f))])] : target.list()).filter((n) => PACKAGE_NAME.test(n))
const versions = [...new Set(there.map((n) => PACKAGE_NAME.exec(n)[1]))].sort(compare).reverse()
const stale = new Set(versions.slice(keep))
const offered = new Set(files.map((f) => f.name))
target.remove(there.filter((n) => stale.has(PACKAGE_NAME.exec(n)[1]) && !offered.has(n) && !offered.has(n.replace(/\.blockmap$/, ''))))

console.log(`Done: ${files.map((f) => `${f.kind} ${f.version}`).join(', ')}${sourceListed ? `, and the source (${SOURCE_DIR}/${sourceListed.name})` : ''}. The Install page offers them, and apps on an older version update to ${version}.`)
if (key && !dry) console.log(`Then: node apps/desktop/scripts/upload.mjs --to ${to}${test ? ' --variant test' : ''} --check${webHint}`)
if (key && !dry && feedFirst.length) console.log(`And sign the feed again, so its ${feedFirst.map((f) => f.name).join(' and ')} ${feedFirst.length === 1 ? 'is' : 'are'} newer than this folder's: ${feedAgain}`)
