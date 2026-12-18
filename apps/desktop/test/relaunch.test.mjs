// Installing an update (0.9.18, relaunch.js): silently, starting the app
// again, through elevate.exe where Windows must allow it; the note the old
// version leaves the new one. Also checks the electron-builder pieces this
// relies on still do what relaunch.js says (an upgrade that changed them
// would bring the installer's pages or the lost pin back). Plain Node:
//   node --test apps/desktop/test/relaunch.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NOTE_MAX_AGE_MS, createRun, fitBounds, forLog, installOnQuit, installUpdate, justUpdated, note, pathOn, readNote, waitForLock, withTimeout } from '../src/relaunch.js'

const here = path.dirname(fileURLToPath(import.meta.url))

/** A stand-in for electron-updater's autoUpdater: writes down quitAndInstall's arguments. */
function fakeUpdater({ info = { fileName: 'slandr-0.9.18-setup.exe', sha512: 'x', isAdminRightsRequired: false } } = {}) {
  const calls = []
  return { calls, downloadedUpdateHelper: info ? { downloadedFileInfo: info } : null, quitAndInstall: (...args) => calls.push(args) }
}

test('an update installs silently and starts the app again', () => {
  const u = fakeUpdater()
  assert.deepEqual(installUpdate(u), { silent: true, runAfter: true, admin: false })
  assert.deepEqual(u.calls, [[true, true]])
  assert.equal(u.downloadedUpdateHelper.downloadedFileInfo.isAdminRightsRequired, false)
})

test('installed for everyone, the installer goes through elevate.exe', () => {
  const u = fakeUpdater()
  assert.deepEqual(installUpdate(u, { needsAdmin: true }), { silent: true, runAfter: true, admin: true })
  assert.equal(u.downloadedUpdateHelper.downloadedFileInfo.isAdminRightsRequired, true)
  assert.deepEqual(u.calls, [[true, true]])
  const bare = fakeUpdater({ info: null })
  assert.deepEqual(installUpdate(bare, { needsAdmin: true }), { silent: true, runAfter: true, admin: false })
  assert.deepEqual(bare.calls, [[true, true]], 'still installs')
})

test('an install for everyone doesn\'t also install on quitting', () => {
  assert.equal(installOnQuit(false), true)
  assert.equal(installOnQuit(true), false)
})

test('updater.js installs through installUpdate, never a bare quitAndInstall', () => {
  const src = readFileSync(path.join(here, '../src/updater.js'), 'utf8')
  assert.match(src, /installUpdate\(u, \{ needsAdmin: state\.admin \}\)/)
  assert.doesNotMatch(src, /quitAndInstall\(\)/)
  assert.match(src, /autoInstallOnAppQuit = installOnQuit\(admin\)/)
})

test('the new version knows it was started by an update', () => {
  assert.equal(justUpdated(['Slandr.exe', '--updated'], {}), true, 'the Windows installer')
  assert.equal(justUpdated(['slandr'], { APPIMAGE_SILENT_INSTALL: 'true' }), true, 'an AppImage')
  assert.equal(justUpdated(['Slandr.exe', '--hidden'], {}), false)
})

test('the note: fresh and well formed, or nothing', () => {
  const now = 1_800_000_000_000
  const n = note({ version: '0.9.17', to: '0.9.18', bounds: { x: 10.4, y: 20, width: 1280, height: 800 }, maximized: true, instanceId: 'abc', url: 'https://slandr.app/channels/1', now })
  const read = readNote(JSON.parse(JSON.stringify(n)), now + 5000)
  assert.deepEqual(read, { at: now, from: '0.9.17', to: '0.9.18', bounds: { x: 10, y: 20, width: 1280, height: 800 }, maximized: true, fullScreen: false, instanceId: 'abc', url: 'https://slandr.app/channels/1' })
  assert.equal(readNote(n, now + NOTE_MAX_AGE_MS + 1), null, 'from an update that never came back')
  assert.equal(readNote(n, now - 120000), null, 'from the future')
  assert.equal(readNote(null, now), null)
  assert.equal(readNote({ at: 'yesterday' }, now), null)
  assert.equal(readNote({ ...n, bounds: { x: 0, y: 0, width: -5, height: 10 } }, now).bounds, null, 'odd bounds are dropped, the rest kept')
  assert.equal(readNote({ ...n, instanceId: 42 }, now).instanceId, null)
})

test('the window opens where it was, if that\'s still on a screen', () => {
  const areas = [{ x: 0, y: 0, width: 1920, height: 1040 }, { x: 1920, y: -400, width: 1080, height: 1880 }]
  assert.deepEqual(fitBounds({ x: 100, y: 80, width: 1280, height: 800 }, areas), { x: 100, y: 80, width: 1280, height: 800 })
  assert.deepEqual(fitBounds({ x: 2000, y: -300, width: 1000, height: 1700 }, areas), { x: 2000, y: -300, width: 1000, height: 1700 }, 'the portrait display')
  assert.deepEqual(fitBounds({ x: 2000, y: 0, width: 1000, height: 1700 }, areas), { x: 2000, y: -220, width: 1000, height: 1700 }, 'moved up to be wholly on it')
  assert.equal(fitBounds({ x: 5000, y: 5000, width: 800, height: 600 }, areas), null, 'a display that was unplugged')
  assert.deepEqual(fitBounds({ x: -50, y: 10, width: 2400, height: 1200 }, areas), { x: 0, y: 0, width: 1920, height: 1040 }, 'no bigger than its display, and on it')
  assert.equal(fitBounds(null, areas), null)
})

test('the log names a page by its origin and path only, never its query or hash', () => {
  assert.equal(forLog('https://slandr.app/reset-password?token=s3cret#x'), 'https://slandr.app/reset-password')
  assert.equal(forLog('not a url'), 'an unknown page')
  const updating = readFileSync(path.join(here, '../src/updating.js'), 'utf8')
  const main = readFileSync(path.join(here, '../src/main.js'), 'utf8')
  assert.match(updating, /on \$\{record\.url \? forLog\(record\.url\)/)
  assert.match(main, /open again on \$\{current \? updating\.forLog\(/)
})

test('the page opens again only on the instance\'s own origin', () => {
  assert.equal(pathOn('https://slandr.app/channels/1/2?x=1#m', 'https://slandr.app'), '/channels/1/2?x=1#m')
  assert.equal(pathOn('https://elsewhere.example/a', 'https://slandr.app'), '/')
  assert.equal(pathOn('not a url', 'https://slandr.app'), '/')
})

/** Timers you move by hand: the run's waits happen when the test says. */
function fakeTimers() {
  let now = 0
  let id = 0
  const queue = new Map()
  return {
    setTimeout: (fn, ms) => { queue.set(++id, { at: now + ms, fn }); return id },
    clearTimeout: (t) => queue.delete(t),
    advance: async (ms) => {
      now += ms
      for (const [t, q] of [...queue].sort((a, b) => a[1].at - b[1].at)) if (q.at <= now) { queue.delete(t); q.fn() }
      await new Promise((r) => setImmediate(r))
    },
  }
}
const tick = () => new Promise((r) => setImmediate(r))

test('withTimeout: the value, or the fallback once the wait is over (a capture that never answers)', async () => {
  assert.equal(await withTimeout(Promise.resolve('picture'), 1000, null), 'picture')
  assert.equal(await withTimeout(Promise.reject(new Error('gone')), 1000, null), null, 'a failure is the fallback too')
  const timers = fakeTimers()
  const never = withTimeout(new Promise(() => {}), 10000, 'fallback', timers)
  await timers.advance(10000)
  assert.equal(await never, 'fallback')
})

test('waitForLock: tries again until the old version lets go, and gives up after its tries', async () => {
  let tries = 0
  assert.equal(await waitForLock(() => ++tries === 3, { sleep: async () => {} }), true)
  assert.equal(tries, 3)
  tries = 0
  assert.equal(await waitForLock(() => { tries++; return false }, { tries: 5, sleep: async () => {} }), false)
  assert.equal(tries, 5)
})

/** A run with stand-ins for what updating.js gives it, writing down what happened. */
function fakeRun(over = {}) {
  const timers = fakeTimers()
  const did = []
  const run = createRun({
    install: () => did.push('install'),
    onFail: (why) => did.push(`fail: ${why}`),
    relaunch: (why) => did.push(`relaunch: ${why}`),
    timers, standInWaitMs: 8000, stillHereMs: 15000,
    ...over(did),
  })
  return { run, did, timers }
}
const plain = () => ({})

test('the run: the stand-in, then the install, once', async () => {
  const { run, did } = fakeRun((did) => ({ standIn: async () => { did.push('stand-in'); return true } }))
  assert.equal(await run.go({ x: 1, y: 2, size: 22 }), true)
  assert.equal(await run.go({ x: 1, y: 2, size: 22 }), false, 'a second go does nothing')
  assert.deepEqual(did, ['stand-in', 'install'])
  assert.equal(run.phase, 'installing')
})

test('the run: a stand-in that never comes up holds the install only so long', async () => {
  const { run, did, timers } = fakeRun(() => ({ standIn: () => new Promise(() => {}) }))
  const going = run.go({ x: 0, y: 0, size: 22 })
  await timers.advance(9999)
  assert.deepEqual(did, [], 'still waiting within the wait plus two seconds')
  await timers.advance(1)
  assert.equal(await going, true)
  assert.deepEqual(did, ['install'])
})

test('the run: one that failed while its stand-in came up never installs (a stale run)', async () => {
  let release
  const { run, did } = fakeRun(() => ({ standIn: () => new Promise((r) => { release = r }) }))
  const going = run.go({ x: 0, y: 0, size: 22 })
  await tick()
  assert.equal(run.fail('given up'), true)
  release(true)
  assert.equal(await going, false)
  assert.deepEqual(did, ['fail: given up'])
})

test('the run: an install() that throws (not this run any more) fails it, and installs nothing', async () => {
  const { run, did } = fakeRun(() => ({ install: () => { throw new Error('this update was already given up') } }))
  assert.equal(await run.go(null), false)
  assert.deepEqual(did, ['fail: this update was already given up'])
})

test('the run: an updater error before the install began is not the run\'s', async () => {
  const { run, did } = fakeRun(plain)
  assert.equal(run.installError('a background check failed'), 'not this run')
  assert.equal(run.phase, 'showing')
  assert.deepEqual(did, [])
})

test('the run: an install error before the quit began fails it, and the quit is refused', async () => {
  const { run, did } = fakeRun(plain)
  await run.go(null)
  assert.equal(run.installError('spawn EACCES'), 'failed')
  let prevented = false
  assert.equal(run.quitStarting({ preventDefault: () => { prevented = true } }), 'kept')
  assert.equal(prevented, true)
  assert.deepEqual(did, ['install', 'fail: spawn EACCES'])
})

test('the run: an install error once the quit began starts the app again after it', async () => {
  const { run, did } = fakeRun(plain)
  await run.go(null)
  assert.equal(run.quitStarting({ preventDefault: () => assert.fail('a quit under way is not refused') }), 'quitting')
  assert.equal(run.installError('spawn ENOENT'), 'started again')
  assert.equal(run.fail('late'), false, 'nothing to bring back: the app is quitting')
  assert.deepEqual(did, ['install', 'relaunch: spawn ENOENT'])
})

test('the run: still here long after the install began, it failed', async () => {
  const { run, did, timers } = fakeRun(plain)
  await run.go(null)
  await timers.advance(14999)
  assert.deepEqual(did, ['install'])
  await timers.advance(1)
  assert.deepEqual(did, ['install', 'fail: the app was still running after the install began'])
})

test('the run: quitting in time, the still-here check does nothing', async () => {
  const { run, did, timers } = fakeRun(plain)
  await run.go(null)
  run.quitStarting({})
  await timers.advance(20000)
  assert.deepEqual(did, ['install'])
})

// The electron-builder pieces, as installed: the facts relaunch.js's notes depend on
const require = createRequire(path.join(here, '../package.json'))
const updaterDir = path.dirname(require.resolve('electron-updater/package.json'))
const builderDir = path.dirname(createRequire(require.resolve('electron-builder/package.json')).resolve('app-builder-lib/package.json'))

test('electron-updater: quitAndInstall(true, true) runs the installer with --updated /S --force-run', () => {
  const nsis = readFileSync(path.join(updaterDir, 'out/NsisUpdater.js'), 'utf8')
  assert.match(nsis, /const args = \["--updated"\]/)
  assert.match(nsis, /if \(options\.isSilent\) \{\s*args\.push\("\/S"\)/)
  assert.match(nsis, /if \(options\.isForceRunAfter\) \{\s*args\.push\("--force-run"\)/)
  assert.match(nsis, /if \(options\.isAdminRightsRequired\) \{[\s\S]*?callUsingElevation\(\)/)
  const base = readFileSync(path.join(updaterDir, 'out/BaseUpdater.js'), 'utf8')
  assert.match(base, /this\.install\(isSilent, isSilent \? isForceRunAfter : this\.autoRunAppAfterInstall\)/)
  assert.match(readFileSync(path.join(updaterDir, 'out/DownloadedUpdateHelper.js'), 'utf8'), /get downloadedFileInfo\(\)/)
})

test('electron-builder\'s installer: an update keeps the shortcuts, starts the app through them, silently', () => {
  const t = path.join(builderDir, 'templates/nsis')
  const util = readFileSync(path.join(t, 'include/installUtil.nsh'), 'utf8')
  // With a choosable folder, only an update (--updated) keeps the shortcuts
  assert.match(util, /!macro setIsTryToKeepShortcuts\s+StrCpy \$isTryToKeepShortcuts "true"\s+!ifdef allowToChangeInstallationDirectory\s+\$\{ifNot\} \$\{isUpdated\}\s+StrCpy \$isTryToKeepShortcuts "false"/)
  assert.match(util, /StrCpy \$0 "\$0 --keep-shortcuts"/)
  const section = readFileSync(path.join(t, 'installSection.nsh'), 'utf8')
  assert.match(section, /\$\{if\} \$\{isForceRun\}\s+\$\{andIf\} \$\{Silent\}\s+!insertmacro doStartApp/)
  const installer = readFileSync(path.join(t, 'include/installer.nsh'), 'utf8')
  assert.match(installer, /WinShell::SetLnkAUMI "\$newStartMenuLink" "\$\{APP_ID\}"/)
  const uninstaller = readFileSync(path.join(t, 'uninstaller.nsh'), 'utf8')
  assert.match(uninstaller, /\$\{ifNot\} \$\{isKeepShortcuts\}\s+WinShell::UninstAppUserModelId/)
  const target = readFileSync(path.join(builderDir, 'out/targets/nsis/NsisTarget.js'), 'utf8')
  assert.match(target, /APP_ID: appInfo\.id/)
})

test('the installer\'s pictures are the bitmaps NSIS takes', () => {
  const dir = path.join(here, '../installer')
  const sizes = { 'installerHeader.bmp': [150, 57], 'installerSidebar.bmp': [164, 314] }
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.bmp'))) {
    const b = readFileSync(path.join(dir, file))
    assert.equal(b.toString('latin1', 0, 2), 'BM', file)
    assert.deepEqual([b.readInt32LE(18), b.readInt32LE(22), b.readUInt16LE(28)], [...sizes[file], 24], file)
  }
})
