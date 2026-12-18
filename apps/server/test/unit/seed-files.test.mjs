// A showcase seed's files (0.9.19, src/scripts/seedFiles.ts): only plain files inside the seed's folder, checked when
// the seed is read and read later through a handle that must be the same file, never past their size.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync, appendFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Refused, jsonOf, plainFile, readChecked } from '../../src/scripts/seedFiles.ts'

const fresh = () => realpathSync(mkdtempSync(path.join(os.tmpdir(), 'slandr-seed-files-')))
const refused = (fn, words) => assert.throws(fn, (e) => e instanceof Refused && words.test(e.message), `expected ${words}`)

test('a plain file inside the folder is read; one outside it, or a link, is refused', () => {
  const dir = fresh()
  try {
    mkdirSync(path.join(dir, 'media'))
    writeFileSync(path.join(dir, 'media/a.svg'), '<svg/>')
    assert.equal(readChecked(plainFile(dir, 'media/a.svg', 100)).toString(), '<svg/>')
    refused(() => plainFile(dir, '../x', 100), /outside the seed's folder/)
    refused(() => plainFile(dir, 'media/none.svg', 100), /isn’t in/)
    symlinkSync('/proc/self/environ', path.join(dir, 'media/env.svg'))
    refused(() => plainFile(dir, 'media/env.svg', 100), /is a symbolic link/)
    symlinkSync(path.join(dir, 'media'), path.join(dir, 'linked'))
    refused(() => plainFile(dir, 'linked/a.svg', 100), /reached through a symbolic link/)
    refused(() => plainFile(dir, 'media', 100), /isn’t a plain file/)
    refused(() => plainFile(dir, 'media/a.svg', 3), /at most/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the folder may be / (deploy/slandr mounts an overlay at /seed-overlay/overlay.json; a file at the root of any folder is in it)', () => {
  const dir = fresh()
  try {
    writeFileSync(path.join(dir, 'overlay.json'), '{"format":1}')
    // As the tool names it: the file's own folder as the root, and the root itself
    assert.deepEqual(jsonOf(plainFile(dir, 'overlay.json', 100), 'overlay.json'), { format: 1 })
    assert.deepEqual(jsonOf(plainFile('/', path.relative('/', path.join(dir, 'overlay.json')), 100), 'overlay.json'), { format: 1 })
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('checked, then swapped before it is read: a link, another file, a file that grew', () => {
  const dir = fresh()
  try {
    const at = path.join(dir, 'pic.svg')
    writeFileSync(at, '<svg/>')
    // Swapped for a link to the container's secrets after the check: the read doesn't follow it
    const toLink = plainFile(dir, 'pic.svg', 100)
    unlinkSync(at)
    symlinkSync('/proc/self/environ', at)
    refused(() => readChecked(toLink), /is a symbolic link now/)
    // Swapped for another plain file (a rename over it): not the file that was checked
    unlinkSync(at)
    writeFileSync(at, '<svg/>')
    const toOther = plainFile(dir, 'pic.svg', 100)
    writeFileSync(path.join(dir, 'other.svg'), '<svg>other</svg>')
    renameSync(path.join(dir, 'other.svg'), at)
    refused(() => readChecked(toOther), /isn’t the file that was checked/)
    // The folder above it swapped for a link to somewhere else: also another file
    mkdirSync(path.join(dir, 'media'))
    writeFileSync(path.join(dir, 'media/a.svg'), '<svg/>')
    const inFolder = plainFile(dir, 'media/a.svg', 100)
    renameSync(path.join(dir, 'media'), path.join(dir, 'media-was'))
    mkdirSync(path.join(dir, 'elsewhere'))
    writeFileSync(path.join(dir, 'elsewhere/a.svg'), '<svg/>')
    symlinkSync(path.join(dir, 'elsewhere'), path.join(dir, 'media'))
    refused(() => readChecked(inFolder), /isn’t the file that was checked/)
    // The same file, grown past its limit since: stops at the limit
    const grows = plainFile(dir, 'media-was/a.svg', 10)
    appendFileSync(path.join(dir, 'media-was/a.svg'), 'x'.repeat(50))
    refused(() => readChecked(grows), /more than/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('a file that says it is empty (a /proc file) is still cut off at its limit', () => {
  const proc = `/proc/${process.pid}`
  const environ = plainFile(proc, 'environ', 10)
  refused(() => readChecked(environ), /more than/)
})

test('JSON: where it stopped, never what it says', () => {
  const dir = fresh()
  try {
    writeFileSync(path.join(dir, 'seed.json'), '{ "format": 1,\n  SECRET-WORDS }')
    assert.throws(() => jsonOf(plainFile(dir, 'seed.json', 100), 'seed.json'), (e) => e instanceof Refused && /isn’t JSON/.test(e.message) && !e.message.includes('SECRET'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
