// Packages the desktop app (0.9.7): copies what the app needs into a staging
// folder outside the pnpm workspace (electron-builder can't follow pnpm's
// linked node_modules), installs the runtime dependencies there with plain
// npm, puts the built web client beside them, and runs electron-builder.
//
//   node scripts/package.mjs [--linux|--win] [--variant test] [--version 0.9.80] [--out <folder>]
//
// --variant test makes a build that installs beside the real app without
// touching it: its own appId (app.slandr.Slandr.Test, so its own
// AppUserModelID, registry key and shortcuts), name "Slandr Test" (its own
// folder, data folder and single-instance lock) and package name
// slandr-test (its own update cache), and its updates from a local feed
// (http://127.0.0.1:8095, scripts/packaged-feed.mjs) rather than slandr.dev. --version sets the version, for an
// update test's two builds. --out puts the packages somewhere other than
// apps/dist (so a test build leaves the real latest.yml alone).
//
// The Windows package also carries the share's sound helper for Windows 10 (0.10.2, windows/share-sound), compiled here
// by the C# compiler inside Windows (scripts/share-sound.mjs), so a --win build runs on Windows and stops if the
// helper can't be built: without it the call would be heard in a share on Windows 10 again.
//
// Needs apps/client/dist (pnpm --filter client build). The packages land in
// apps/dist, with the update files (latest.yml, latest-linux.yml) the app's
// updater reads; scripts/upload.mjs signs those. After electron-builder, every unpacked app's
// resources/app-update.yml must name the staged config's publish url, and that url must be src/updateSession.js's
// FEED_URL (https://slandr.dev/desktop; a test build's http://127.0.0.1:8095), or the build stops: a release run proves
// its packages look at slandr.dev.
//
// The keys the app trusts for its updates (0.10.0 K10) are src/updateKeys.js's: a real build stops while that file
// holds the placeholder or a test key, so a release can't ship an app that trusts nothing or trusts a test key. A
// test build trusts the test keys in test/fixtures/ instead, in its own copy of the file, never the real ones.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { checkKeys } from '../src/updateSignature.js'
import { UPDATE_KEYS } from '../src/updateKeys.js'
import { keysModule, testKeys } from './signing.mjs'
import { EXE_NAME, buildShareSound } from './share-sound.mjs'
import { FEED_LINE, TEST_FEED, checkPackagedFeed, publishUrl } from './packaged-feed.mjs'
import { FEED_URL } from '../src/updateSession.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(here, '..')
const clientDist = path.resolve(app, '../client/dist')
const staging = path.resolve(app, '../dist/desktop-staging')
const args = process.argv.slice(2)
const platform = args.includes('--win') ? '--win' : args.includes('--linux') ? '--linux' : process.platform === 'win32' ? '--win' : '--linux'
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const variant = option('--variant')
const versionOverride = option('--version')
if (variant && variant !== 'test') { console.error(`Unknown variant: ${variant}`); process.exit(1) }
if (versionOverride && !/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(versionOverride)) { console.error(`Not a version: ${versionOverride}`); process.exit(1) }

// Which keys the build trusts: a real build only real ones, a test build only the test ones
const test = testKeys()
if (variant !== 'test') {
  const keys = checkKeys(UPDATE_KEYS)
  const why = keys.placeholder ? 'it still holds the placeholder. The key ceremony fills it first (scripts/update-key.mjs, the README)'
    : UPDATE_KEYS.some((k) => test.some((t) => t.id === k.id || t.x === k.x)) ? 'it holds a test key from test/fixtures/, which anyone can sign with'
      : !keys.ok ? keys.problems.join('; ') : null
  if (why) {
    console.error(`A release build trusts the update keys in src/updateKeys.js, and ${why}. Not built: an app built now couldn't verify its updates, or would take anyone's. A build to try things is --variant test.`)
    process.exit(1)
  }
}

if (!existsSync(path.join(clientDist, 'index.html'))) {
  console.error('The web client is not built: pnpm --filter client build')
  process.exit(1)
}

const run = (cmd, argv, cwd) => {
  const r = spawnSync(cmd, argv, { cwd, stdio: 'inherit', shell: process.platform === 'win32' })
  if (r.status !== 0) process.exit(r.status ?? 1)
}

// A clean staging copy: the app's files, its runtime dependencies, the client.
rmSync(staging, { recursive: true, force: true })
mkdirSync(staging, { recursive: true })
// (dictionaries: the English one the app spells with, 0.10.0 DA, src/spelling.js)
for (const dir of ['src', 'assets', 'installer', 'dictionaries', 'stubs']) cpSync(path.join(app, dir), path.join(staging, dir), { recursive: true })
if (variant === 'test') {
  writeFileSync(path.join(staging, 'src/updateKeys.js'), keysModule(test, 'A TEST BUILD\'S KEYS (package.mjs --variant test): the test keys in test/fixtures/, never the real ones.'))
  const staged = (await import(`${pathToFileURL(path.join(staging, 'src/updateKeys.js')).href}?${Date.now()}`)).UPDATE_KEYS
  if (!checkKeys(staged).ok || JSON.stringify(staged) !== JSON.stringify(test)) { console.error('The test build\'s updateKeys.js isn\'t the test keys'); process.exit(1) }
  console.log(`staged: the test update keys ${test.map((k) => k.id).join(', ')}`)
}
let config = readFileSync(path.join(app, 'electron-builder.yml'), 'utf8')
// A test build never looks to the real feed: its updates come from a local folder (SLANDR_UPDATE_URL, or this address)
if (variant === 'test') {
  // Each replacement must take: a test build that kept the real appId, name or feed would be the real app
  for (const [pattern, replacement, what] of [
    [/^appId: .*$/m, 'appId: app.slandr.Slandr.Test', 'appId'],
    [/^productName: .*$/m, 'productName: Slandr Test', 'productName'],
    [FEED_LINE, `$1${TEST_FEED}`, 'the update feed (publish url)'],
  ]) {
    const changed = config.replace(pattern, replacement)
    if (changed === config) { console.error(`The test variant couldn't change ${what} in electron-builder.yml`); process.exit(1) }
    config = changed
  }
}
const out = option('--out') ? path.resolve(option('--out')) : path.resolve(app, '../dist')
config = config.replace(/^( {2}output: ).*$/m, `$1${JSON.stringify(out)}`)
writeFileSync(path.join(staging, 'electron-builder.yml'), config)
// The id the installer stamps on the shortcuts, for the app to claim (src/identity.js)
const appId = config.match(/^appId: (\S+)$/m)?.[1]
if (!appId) { console.error('electron-builder.yml has no appId'); process.exit(1) }
cpSync(clientDist, path.join(staging, 'client'), { recursive: true })
const pkg = JSON.parse(readFileSync(path.join(app, 'package.json'), 'utf8'))
const electronVersion = pkg.devDependencies.electron
// The share's sound helper, into the staging copy's share-sound/ (electron-builder.yml's win.extraResources)
if (platform === '--win') {
  let exe
  try { exe = buildShareSound({ version: versionOverride ?? pkg.version }) } catch (err) {
    console.error(`The Windows package carries the share's sound helper (windows/share-sound), and it wasn't built: ${err.message}`)
    process.exit(1)
  }
  mkdirSync(path.join(staging, 'share-sound'), { recursive: true })
  cpSync(exe, path.join(staging, 'share-sound', EXE_NAME))
  console.log(`staged: share-sound/${EXE_NAME}`)
}
// slandrBuiltAt (0.10.0 K10): the app refuses an update file signed before it was built (src/updateProvider.js), the
// floor a fresh install starts from
const builtAt = new Date().toISOString()
writeFileSync(path.join(staging, 'package.json'), JSON.stringify({
  name: variant === 'test' ? 'slandr-test' : 'slandr', productName: variant === 'test' ? 'Slandr Test' : pkg.productName,
  version: versionOverride ?? pkg.version, description: pkg.description, license: pkg.license, author: 'Eric Gallegos',
  homepage: 'https://slandr.dev', main: pkg.main, type: pkg.type, desktopName: pkg.desktopName, slandrAppId: appId, slandrBuiltAt: builtAt, dependencies: pkg.dependencies,
  devDependencies: { electron: electronVersion },
  // dbus-next names usocket as optional; npm has no way to leave one optional package out (--omit=optional also drops
  // electron-updater), so a stand-in of our own takes its place and its node-gyp 7 chain stays out (stubs/usocket)
  // semver 7.8.6 under electron-updater (1.0.0's release run): electron-updater 6.8.12 asks for ~7.7.3, and 7.7.4 has
  // GHSA-rfgr-cjwv-66j6 (a crafted range); the app parses only its own versions and the update file's
  overrides: { usocket: 'file:./stubs/usocket', 'electron-updater': { semver: '7.8.6' } },
}, null, 2))
// Plain npm here: real folders under node_modules, no workspace links.
run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--ignore-scripts', '--loglevel=error'], staging)
// What the app ships, kept for the advisory scan (scripts/scan-staged.sh): npm's lockfile names every package of the
// install above, other platforms' optional ones too, so the Linux build's copy reads for the Windows one as well
mkdirSync(path.join(out, 'desktop-lock'), { recursive: true })
cpSync(path.join(staging, 'package-lock.json'), path.join(out, 'desktop-lock', 'package-lock.json'))
run('npm', ['install', '--no-save', '--no-audit', '--no-fund', '--loglevel=error', `electron@${electronVersion.replace(/^\^/, '')}`], staging)
// The staging install has no lockfile, so the one package the updater leans on is pinned in package.json (0.10.0 K10),
// and a staged copy of it, or of Electron, other than the pinned one stops the build
const stagedVersion = (name) => JSON.parse(readFileSync(path.join(staging, 'node_modules', name, 'package.json'), 'utf8')).version
if (stagedVersion('electron-updater') !== pkg.dependencies['electron-updater']) {
  console.error(`The staged electron-updater is ${stagedVersion('electron-updater')}, not the pinned ${pkg.dependencies['electron-updater']}`); process.exit(1)
}
if (stagedVersion('electron') !== electronVersion.replace(/^\^/, '')) {
  console.error(`The staged Electron is ${stagedVersion('electron')}, not ${electronVersion.replace(/^\^/, '')}`); process.exit(1)
}
// usocket absent (a later dbus-next without it) is fine too
const stagedUsocket = existsSync(path.join(staging, 'node_modules', 'usocket')) ? stagedVersion('usocket') : null
if ((stagedUsocket !== null && stagedUsocket !== '0.0.0-left-out') || existsSync(path.join(staging, 'node_modules', 'node-gyp'))) {
  console.error(`The staged usocket is ${stagedUsocket}, not the stand-in in stubs/usocket, or node-gyp came with it`); process.exit(1)
}
console.log(`staged: Electron ${stagedVersion('electron')}, electron-updater ${stagedVersion('electron-updater')}, built ${builtAt}`)
const builder = path.join(app, 'node_modules', '.bin', process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder')
run(builder, [platform, '--config', 'electron-builder.yml', '--publish', 'never'], staging)
// The feed the packages look at (1.0.0): each unpacked app's app-update.yml names the staged config's publish url, and
// that url is the app's FEED_URL (a test build's TEST_FEED)
const feed = checkPackagedFeed({ out, platform, expected: publishUrl(config), required: variant === 'test' ? TEST_FEED : FEED_URL })
if (!feed.ok) {
  console.error(`The packages don't look for updates where electron-builder.yml says: ${feed.problems.join('; ')}`)
  process.exit(1)
}
for (const { file, url } of feed.checked) console.log(`feed: ${path.relative(out, file)} names ${url}`)
console.log('packages in', out)
rmSync(staging, { recursive: true, force: true })
