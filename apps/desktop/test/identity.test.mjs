// Who the app is to Windows (0.9.18, identity.js): the AppUserModelID the
// installer stamps on its shortcuts, set before anything opens, and the
// one-time repair of the person's own shortcuts from before. Plain Node, no
// Electron or Windows: the repair runs on stand-ins for Electron's
// shell.readShortcutLink and writeShortcutLink.
//   node --test apps/desktop/test/identity.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_ID, appIdFrom, claim, legacyIdOf, repairComplete, repairDue, repairShortcuts, shortcutFolders } from '../src/identity.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const EXE = 'C:\\Users\\someone\\AppData\\Local\\Programs\\Slandr\\Slandr.exe'

test('the id is electron-builder.yml\'s appId, which the installer stamps on the shortcuts', () => {
  const yml = readFileSync(path.join(here, '../electron-builder.yml'), 'utf8')
  assert.equal(yml.match(/^appId: (\S+)$/m)?.[1], DEFAULT_ID)
  assert.equal(DEFAULT_ID, 'app.slandr.Slandr')
  assert.equal(legacyIdOf('Slandr'), 'electron.app.Slandr')
})

test('a package carries its own id (a test build), and anything odd falls back to the default', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'slandr-identity-'))
  try {
    assert.equal(appIdFrom(dir), DEFAULT_ID, 'no package.json')
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'slandr' }))
    assert.equal(appIdFrom(dir), DEFAULT_ID, 'no slandrAppId')
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ slandrAppId: 'app.slandr.Slandr.Test' }))
    assert.equal(appIdFrom(dir), 'app.slandr.Slandr.Test')
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ slandrAppId: 'bad id; with spaces' }))
    assert.equal(appIdFrom(dir), DEFAULT_ID, 'not an id')
    writeFileSync(path.join(dir, 'package.json'), '{ not json')
    assert.equal(appIdFrom(dir), DEFAULT_ID, 'unreadable')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the id is set on Windows only', () => {
  const calls = []
  const app = { setAppUserModelId: (id) => calls.push(id) }
  assert.equal(claim(app, DEFAULT_ID, 'win32'), true)
  assert.deepEqual(calls, [DEFAULT_ID])
  assert.equal(claim(app, DEFAULT_ID, 'linux'), false)
  assert.deepEqual(calls, [DEFAULT_ID])
})

test('main.js sets the id first, before the lock, the window, the tray or a notification', () => {
  const src = readFileSync(path.join(here, '../src/main.js'), 'utf8')
  const at = src.indexOf('claim(app, APP_ID)')
  assert.ok(at > 0, 'main.js claims the id')
  // At the top level: no indentation, so not inside a function that might run late
  assert.match(src, /^claim\(app, APP_ID\)$/m)
  for (const later of ['requestSingleInstanceLock()', 'app.whenReady()', 'views.createWindow(', 'tray.create(', 'new Notification(']) {
    const where = src.indexOf(later)
    assert.ok(where > at, `${later} comes after the id is set`)
  }
})

test('the repair gives this app\'s shortcuts the id, and leaves everything else alone', () => {
  const links = {
    'C:\\pins\\Slandr (2).lnk': { target: EXE, appUserModelId: 'electron.app.Slandr' },
    'C:\\start\\Slandr.lnk': { target: EXE.toLowerCase(), appUserModelId: DEFAULT_ID },
    'C:\\start\\Old.lnk': { target: EXE, appUserModelId: '' },
    'C:\\start\\Firefox.lnk': { target: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe', appUserModelId: '308046B0AF4A39CB' },
    'C:\\all users\\Slandr.lnk': { target: EXE, appUserModelId: 'electron.app.Slandr' },
    'C:\\desktop\\Slandr.lnk': { target: EXE, appUserModelId: 'electron.app.Slandr', denied: true },
  }
  const writes = []
  const results = repairShortcuts({
    // The Start menu for everyone is only read (write: false), never written
    links: [...Object.keys(links).map((p) => (p.startsWith('C:\\all users') ? { path: p, write: false } : p)), 'C:\\start\\broken.lnk'],
    exe: EXE,
    id: DEFAULT_ID,
    read: (link) => { if (!links[link]) throw new Error('not a link'); return links[link] },
    write: (link, details) => { if (links[link].denied) throw new Error('Access is denied'); writes.push([link, details]); return true },
  })
  assert.deepEqual(writes, [
    ['C:\\pins\\Slandr (2).lnk', { appUserModelId: DEFAULT_ID }],
    ['C:\\start\\Old.lnk', { appUserModelId: DEFAULT_ID }],
  ], 'only the id is written')
  const by = Object.fromEntries(results.map((r) => [r.link, r.result]))
  assert.equal(by['C:\\pins\\Slandr (2).lnk'], 'repaired')
  assert.equal(by['C:\\start\\Slandr.lnk'], 'right', 'the same path in another case is this app')
  assert.equal(by['C:\\start\\Old.lnk'], 'repaired')
  assert.equal(by['C:\\start\\Firefox.lnk'], undefined, 'another app is not looked at further')
  assert.equal(by['C:\\all users\\Slandr.lnk'], 'not written (for everyone)')
  assert.match(by['C:\\desktop\\Slandr.lnk'], /^failed: Access is denied/)
  assert.equal(repairComplete(results), false, 'a failed write means the repair runs again next time')
  assert.equal(repairComplete(results.filter((r) => !r.result.startsWith('failed'))), true, 'a link for everyone left as it is still counts as done')
  assert.equal(by['C:\\start\\broken.lnk'], undefined, 'an unreadable link is skipped')
  assert.equal(results.find((r) => r.link === 'C:\\pins\\Slandr (2).lnk').was, 'electron.app.Slandr')
})

test('a write that reports failure is a failure', () => {
  const results = repairShortcuts({ links: ['a.lnk'], exe: EXE, id: DEFAULT_ID, read: () => ({ target: EXE, appUserModelId: 'x' }), write: () => false })
  assert.equal(results[0].result, 'failed: not written')
})

test('where the shortcuts are looked for: the Start menu, the taskbar pins, the desktop, and (read only) the Start menu for everyone', () => {
  const folders = shortcutFolders({ appData: 'C:\\Users\\a\\AppData\\Roaming', desktop: 'C:\\Users\\a\\Desktop', programData: 'C:\\ProgramData' })
  assert.deepEqual(folders, [
    { dir: 'C:\\Users\\a\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs', write: true },
    { dir: 'C:\\Users\\a\\AppData\\Roaming\\Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar', write: true },
    { dir: 'C:\\Users\\a\\Desktop', write: true },
    { dir: 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs', write: false },
  ])
})

test('the repair runs once per id, on Windows, in a packaged app', () => {
  assert.equal(repairDue({ platform: 'win32', packaged: true, done: undefined, id: DEFAULT_ID }), true)
  assert.equal(repairDue({ platform: 'win32', packaged: true, done: DEFAULT_ID, id: DEFAULT_ID }), false)
  assert.equal(repairDue({ platform: 'win32', packaged: true, done: 'something.else', id: DEFAULT_ID }), true)
  assert.equal(repairDue({ platform: 'win32', packaged: false, done: undefined, id: DEFAULT_ID }), false)
  assert.equal(repairDue({ platform: 'linux', packaged: true, done: undefined, id: DEFAULT_ID }), false)
})
