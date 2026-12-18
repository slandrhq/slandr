// The keys folder's modes (0.10.0 DA, DA-D6): the keys folder and each instance's folder 0700, every file 0600,
// whatever the umask, and an older app's 0755 folders and 0644 files tightened at start and at the next write.
// Plain Node (keyfiles.js has no Electron).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { FILE_MODE, FOLDER_MODE, ownFolder, tightenAll, writeOwn } from '../src/keyfiles.js'

const mode = (p) => statSync(p).mode & 0o777
const scratch = () => mkdtempSync(path.join(process.env.SLANDR_TEST_TMP ?? tmpdir(), 'slandr-keyfiles-'))

test('a new record file is 0600 in 0700 folders, under the usual umask and a loose one', { skip: process.platform === 'win32' }, () => {
  const dir = scratch()
  const was = process.umask(0o022)
  try {
    const root = path.join(dir, 'keys')
    const f = path.join(root, 'https%3A%2F%2Fa.example', 'devices.json')
    writeOwn(f, '{}', root)
    assert.equal(mode(root).toString(8), '700')
    assert.equal(mode(path.dirname(f)).toString(8), '700')
    assert.equal(mode(f).toString(8), '600')
    process.umask(0o000)
    const g = path.join(root, 'http%3A%2F%2Fb.lan', 'mls.json')
    writeOwn(g, '{}', root)
    assert.equal(mode(path.dirname(g)).toString(8), '700')
    assert.equal(mode(g).toString(8), '600')
  } finally { process.umask(was); rmSync(dir, { recursive: true, force: true }) }
})

test('an older app\'s 0755 and 0644 are tightened: at start (tightenAll) and at the next write', { skip: process.platform === 'win32' }, () => {
  const dir = scratch()
  try {
    const root = path.join(dir, 'keys')
    const inst = path.join(root, 'a.example')
    mkdirSync(inst, { recursive: true })
    for (const n of ['devices.json', 'device.json']) writeFileSync(path.join(inst, n), '{}')
    chmodSync(root, 0o755); chmodSync(inst, 0o755)
    for (const n of ['devices.json', 'device.json']) chmodSync(path.join(inst, n), 0o644)
    assert.deepEqual(tightenAll(root), { folders: 2, files: 2 })
    assert.deepEqual([mode(root), mode(inst), mode(path.join(inst, 'devices.json')), mode(path.join(inst, 'device.json'))], [FOLDER_MODE, FOLDER_MODE, FILE_MODE, FILE_MODE])
    assert.deepEqual(tightenAll(root), { folders: 0, files: 0 })
    // A write into a folder and over a file left loose
    chmodSync(inst, 0o755); chmodSync(path.join(inst, 'devices.json'), 0o644)
    writeOwn(path.join(inst, 'devices.json'), '{"a":1}', root)
    assert.deepEqual([mode(inst), mode(path.join(inst, 'devices.json'))], [FOLDER_MODE, FILE_MODE])
    // No keys folder yet: nothing to do, no error
    assert.deepEqual(tightenAll(path.join(dir, 'none')), { folders: 0, files: 0 })
    ownFolder(path.join(dir, 'made'))
    assert.equal(mode(path.join(dir, 'made')), FOLDER_MODE)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
