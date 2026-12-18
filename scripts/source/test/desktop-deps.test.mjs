// scripts/source/desktop-deps.mjs's reading of app.asar, on archives made here in asar's own layout: every
// node_modules package found with its version and licence, a file left unpacked read from beside it, nothing that
// only looks like a package counted, and an archive whose header points outside it refused.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readAsar, listDependencies, StopError } from '../desktop-deps.mjs'

/** An asar archive of `files` (path → string), the ones in `unpacked` left out of it */
function asar(files, unpacked = []) {
  const root = { files: {} }
  const bodies = []
  let offset = 0
  for (const [p, body] of Object.entries(files)) {
    const parts = p.split('/')
    let dir = root
    for (const part of parts.slice(0, -1)) dir = (dir.files[part] ??= { files: {} })
    const buf = Buffer.from(body)
    if (unpacked.includes(p)) { dir.files[parts.at(-1)] = { size: buf.length, unpacked: true }; continue }
    dir.files[parts.at(-1)] = { size: buf.length, offset: String(offset) }
    bodies.push(buf)
    offset += buf.length
  }
  const json = Buffer.from(JSON.stringify(root))
  const pad = (4 - (json.length % 4)) % 4
  const header = Buffer.alloc(8 + json.length + pad)
  header.writeUInt32LE(4 + json.length + pad, 0)
  header.writeUInt32LE(json.length, 4)
  json.copy(header, 8)
  const size = Buffer.alloc(8)
  size.writeUInt32LE(4, 0)
  size.writeUInt32LE(header.length, 4)
  return Buffer.concat([size, header, ...bodies])
}

const pkg = (name, version, extra = {}) => JSON.stringify({ name, version, ...extra })

test('every package under node_modules, scoped and nested, with its licence however it is written, in the order of their package.json paths', () => {
  const buf = asar({
    'package.json': pkg('slandr', '1.2.3', { main: 'src/main.js', dependencies: { a: '1.0.0' }, slandrBuiltAt: '2026-01-01T00:00:00Z' }),
    'src/main.js': '// the app\n',
    'node_modules/a/package.json': pkg('a', '1.0.0', { license: 'MIT' }),
    'node_modules/@s/b/package.json': pkg('@s/b', '2.0.0', { license: { type: 'ISC' } }),
    'node_modules/a/node_modules/c/package.json': pkg('c', '3.0.0', { licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] }),
    'node_modules/a/test/fixture/package.json': pkg('fixture', '0.0.0'),
    'node_modules/a/lib/package.json': JSON.stringify({ type: 'module' }),
    'node_modules/native/package.json': pkg('native', '4.0.0', { license: 'MIT' }),
  }, ['node_modules/native/package.json'])
  const unpacked = { 'node_modules/native/package.json': Buffer.from(pkg('native', '4.0.0', { license: 'MIT' })) }
  const r = listDependencies(buf, (p) => unpacked[p] ?? null)
  assert.deepEqual(r.packages.map((p) => [p.path, p.name, p.version, p.license]), [
    ['node_modules/@s/b', '@s/b', '2.0.0', 'ISC'],
    ['node_modules/a/node_modules/c', 'c', '3.0.0', 'MIT OR Apache-2.0'],
    ['node_modules/a', 'a', '1.0.0', 'MIT'],
    ['node_modules/native', 'native', '4.0.0', 'MIT'],
  ])
  assert.deepEqual(r.app, { name: 'slandr', version: '1.2.3', main: 'src/main.js', dependencies: { a: '1.0.0' }, slandrBuiltAt: '2026-01-01T00:00:00Z' })
  assert.equal(r.unpacked, 1)
})

test('an unpacked package.json that is missing is listed by its path, not dropped', () => {
  const buf = asar({ 'node_modules/gone/package.json': pkg('gone', '1.0.0') }, ['node_modules/gone/package.json'])
  const r = listDependencies(buf)
  assert.deepEqual(r.packages, [{ path: 'node_modules/gone', name: null, version: null, license: null, unreadable: true }])
})

test('an archive that isn\'t asar, or whose file runs past its end, is refused', () => {
  assert.throws(() => readAsar(Buffer.from('not an asar archive at all')), StopError)
  const buf = asar({ 'a.txt': 'hello' })
  assert.throws(() => readAsar(buf.subarray(0, buf.length - 2)), /outside the archive/)
  assert.equal(readAsar(buf).get('a.txt').buf.toString(), 'hello')
})
