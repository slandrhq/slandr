// Theme packages read with yauzl (0.10.0 F6, S70): an entry is unpacked only as far as the size its zip's directory
// gives, so a theme.json that says 16 KB and inflates to a gigabyte costs 16 KB and is refused, where fflate inflated
// all of it on the event loop (about 2 s per MB uploaded). Stored and deflated entries read the same; other methods
// and encrypted entries are refused; data descriptors and zip64 entries, as tools write them, still read.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { crc32, createDeflateRaw, deflateRawSync } from 'node:zlib'
import { createRequire } from 'node:module'
import { ZipDamaged, readEntry, zipDirectory } from '../../src/lib/zipEntries.ts'
import { readThemeUpload } from '../../src/lib/themes.ts'

const { zipSync, strToU8 } = createRequire(import.meta.url)('fflate')
const REPO = new URL('../../../../', import.meta.url).pathname
const font = readFileSync(`${REPO}apps/client/public/fonts/public-sans-latin.woff2`)
const { fonts: _, ...arcade } = JSON.parse(readFileSync(`${REPO}apps/server/test/integration/fixtures/themes/arcade.slandr-theme.json`, 'utf8'))
const theme = { ...arcade, name: 'Zip Test' }
const DAMAGED = 'The package can’t be opened. It may be damaged.'
const FONTS_DAMAGED = 'The package’s fonts can’t be opened. It may be damaged.'

/** A zip written by hand: each entry's bytes as given, its declared size, method and flags as given */
function zipOf(entries) {
  const locals = [], centrals = []
  let offset = 0
  for (const e of entries) {
    const name = Buffer.from(e.name)
    const crc = e.crc ?? 0
    const z64 = !!e.zip64, dd = !!e.descriptor
    const flags = (e.flags ?? 0) | (dd ? 8 : 0)
    const extra = z64 ? Buffer.alloc(20) : Buffer.alloc(0)
    if (z64) { extra.writeUInt16LE(1, 0); extra.writeUInt16LE(16, 2); extra.writeBigUInt64LE(BigInt(e.size), 4); extra.writeBigUInt64LE(BigInt(e.data.length), 12) }
    const l = Buffer.alloc(30)
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(z64 ? 45 : 20, 4); l.writeUInt16LE(flags, 6); l.writeUInt16LE(e.method, 8)
    l.writeUInt32LE(dd ? 0 : crc, 14); l.writeUInt32LE(dd ? 0 : z64 ? 0xffffffff : e.data.length, 18); l.writeUInt32LE(dd ? 0 : z64 ? 0xffffffff : e.size, 22)
    l.writeUInt16LE(name.length, 26); l.writeUInt16LE(dd ? 0 : extra.length, 28)
    const descriptor = dd ? Buffer.alloc(16) : Buffer.alloc(0)
    if (dd) { descriptor.writeUInt32LE(0x08074b50, 0); descriptor.writeUInt32LE(crc, 4); descriptor.writeUInt32LE(e.data.length, 8); descriptor.writeUInt32LE(e.size, 12) }
    locals.push(l, name, dd ? Buffer.alloc(0) : extra, e.data, descriptor)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(z64 ? 45 : 20, 4); c.writeUInt16LE(z64 ? 45 : 20, 6); c.writeUInt16LE(flags, 8); c.writeUInt16LE(e.method, 10)
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(z64 ? 0xffffffff : e.data.length, 20); c.writeUInt32LE(z64 ? 0xffffffff : e.size, 24)
    c.writeUInt16LE(name.length, 28); c.writeUInt16LE(extra.length, 30); c.writeUInt32LE(offset, 42)
    centrals.push(c, name, extra)
    offset += 30 + name.length + (dd ? 0 : extra.length) + e.data.length + descriptor.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}
const deflated = (name, bytes, more = {}) => ({ name, method: 8, size: bytes.length, crc: crc32(bytes), data: deflateRawSync(bytes), ...more })
const stored = (name, bytes, more = {}) => ({ name, method: 0, size: bytes.length, crc: crc32(bytes), data: bytes, ...more })
/** An entry with the encrypted flag, its 12-byte encryption header in front of its bytes, as ZipCrypto writes it */
const encrypted = (name, bytes) => ({ name, method: 0, flags: 1, size: bytes.length, crc: crc32(bytes), data: Buffer.concat([Buffer.alloc(12, 7), bytes]) })
/** Raw deflate of `mb` MB of zeros (about `mb` KB), made a megabyte at a time, as any deflater writes it */
async function zeros(mb) {
  const d = createDeflateRaw({ level: 9 }), parts = []
  d.on('data', (c) => parts.push(c))
  const done = new Promise((resolve) => d.on('end', resolve))
  const block = Buffer.alloc(1 << 20)
  for (let i = 0; i < mb; i++) if (!d.write(block)) await new Promise((resolve) => d.once('drain', resolve))
  d.end()
  await done
  return Buffer.concat(parts)
}
async function readAll(zipBytes, max = 1 << 20) {
  const { zip, entries } = await zipDirectory(zipBytes)
  try {
    const out = {}
    for (const e of entries) out[e.fileName] = await readEntry(zip, e, max).catch((err) => (err instanceof ZipDamaged ? 'damaged' : err))
    return out
  } finally { zip.close() }
}
const json = Buffer.from(JSON.stringify(theme))
const fails = (read) => read.checks.filter((c) => !c.ok).map((c) => c.text)

test('an entry that inflates one byte past its declared size is refused; one exactly at it is read', async () => {
  const bytes = Buffer.alloc(5000, 'x')
  const read = await readAll(zipOf([deflated('at.txt', bytes), deflated('past.txt', bytes, { size: 4999 }), deflated('short.txt', bytes, { size: 5001 })]))
  assert.ok(Buffer.isBuffer(read['at.txt']) && read['at.txt'].equals(bytes))
  assert.equal(read['past.txt'], 'damaged')
  assert.equal(read['short.txt'], 'damaged')
  // …and as a theme: theme.json one byte past what it says is the damaged-package refusal
  const past = await readThemeUpload(zipOf([deflated('theme.json', json, { size: json.length - 1 })]))
  assert.deepEqual([past.theme, fails(past)], [null, [DAMAGED]])
  const at = await readThemeUpload(zipOf([deflated('theme.json', json)]))
  assert.equal(at.theme?.name, 'Zip Test')
})

test('a stored entry and a deflated one read the same', async () => {
  const bytes = Buffer.from('the same bytes, stored and deflated '.repeat(200))
  const read = await readAll(zipOf([stored('a.txt', bytes), deflated('b.txt', bytes)]))
  assert.ok(read['a.txt'].equals(bytes) && read['b.txt'].equals(bytes))
  const s = await readThemeUpload(zipOf([stored('theme.json', json)])), d = await readThemeUpload(zipOf([deflated('theme.json', json)]))
  assert.deepEqual(s.theme, d.theme)
  assert.equal(s.theme?.name, 'Zip Test')
})

test('bzip2 (method 12) and an encrypted entry are refused, as an entry and as a theme', async () => {
  const bytes = Buffer.from('not really bzip2')
  const read = await readAll(zipOf([{ name: 'b.txt', method: 12, size: bytes.length, data: bytes }, encrypted('e.txt', bytes)]))
  assert.deepEqual([read['b.txt'], read['e.txt']], ['damaged', 'damaged'])
  for (const entry of [{ name: 'theme.json', method: 12, size: json.length, data: json }, encrypted('theme.json', json)]) {
    assert.deepEqual(fails(await readThemeUpload(zipOf([entry]))), [DAMAGED])
  }
  // A font of either kind: the fonts' refusal, the theme.json beside it read
  const withFont = { ...theme, fonts: [{ family: 'Zipped', file: 'fonts/z.woff2', weight: 400 }] }
  const j = Buffer.from(JSON.stringify(withFont))
  for (const f of [{ name: 'fonts/z.woff2', method: 12, size: font.length, data: font }, encrypted('fonts/z.woff2', font)]) {
    assert.ok(fails(await readThemeUpload(zipOf([stored('theme.json', j), f]))).includes(FONTS_DAMAGED))
  }
})

test('a theme.json that says 16 KB and inflates to a gigabyte is refused at once', async () => {
  const bomb = zipOf([{ name: 'theme.json', method: 8, size: 16 * 1024, data: await zeros(1000) }])
  assert.ok(bomb.length < 1024 * 1024 + 4096)
  const started = performance.now()
  const read = await readThemeUpload(bomb, { server: { instance: 'Here' } })
  const ms = performance.now() - started
  // fflate took about 2 s for this (all of it inflated, on the event loop); 16 KB of it is a few milliseconds
  assert.ok(ms < 500, `took ${ms} ms`)
  assert.deepEqual(fails(read), [DAMAGED])
})

test('three fonts that each say 600 KB and inflate to 200 MB are refused at once, saying the fonts are damaged', async () => {
  const names = ['one', 'two', 'three']
  const j = Buffer.from(JSON.stringify({ ...theme, fonts: names.map((n) => ({ family: `Bomb ${n}`, file: `fonts/${n}.woff2`, weight: 400 })) }))
  const z = await zeros(200)
  const started = performance.now()
  const read = await readThemeUpload(zipOf([stored('theme.json', j), ...names.map((n) => ({ name: `fonts/${n}.woff2`, method: 8, size: 600 * 1024, data: z }))]))
  const ms = performance.now() - started
  // (fflate: about 1.2 s)
  assert.ok(ms < 500, `took ${ms} ms`)
  assert.ok(fails(read).includes(FONTS_DAMAGED))
  assert.equal(read.fonts.size, 0)
})

test('a real package (fflate) reads its theme.json and its font', async () => {
  const withFont = { ...theme, fonts: [{ family: 'Packed Sans', file: 'fonts/packed.woff2', weight: 400 }] }
  const pkg = Buffer.from(zipSync({ 'theme.json': strToU8(JSON.stringify(withFont)), 'fonts/packed.woff2': new Uint8Array(font), 'LICENSE': strToU8('OFL') }))
  const read = await readThemeUpload(pkg)
  assert.deepEqual(fails(read), [])
  assert.ok(read.fonts.get('fonts/packed.woff2')?.equals(font))
})

test('a data descriptor and a zip64 entry, as other tools write them, still read', async () => {
  const withFont = { ...theme, fonts: [{ family: 'Packed Sans', file: 'fonts/packed.woff2', weight: 400 }] }
  const j = Buffer.from(JSON.stringify(withFont))
  for (const more of [{ descriptor: true }, { zip64: true }]) {
    const read = await readThemeUpload(zipOf([deflated('theme.json', j, more), deflated('fonts/packed.woff2', font, more)]))
    assert.deepEqual(fails(read), [], JSON.stringify(more))
    assert.ok(read.fonts.get('fonts/packed.woff2')?.equals(font))
  }
})

test("Python's zipfile: streamed (data descriptors) and zip64", (t) => {
  if (spawnSync('python3', ['--version']).status !== 0) return t.skip('no python3 here')
  const withFont = { ...theme, fonts: [{ family: 'Packed Sans', file: 'fonts/packed.woff2', weight: 400 }] }
  // Written to a pipe, zipfile can't seek back, so every entry gets a data descriptor; force_zip64 writes zip64 sizes
  const script = `import sys, zipfile
class Pipe:
    def __init__(s, f): s.f = f; s.n = 0
    def write(s, b): s.n += len(b); return s.f.write(b)
    def tell(s): return s.n
    def flush(s): s.f.flush()
theme = sys.stdin.buffer.read()
with zipfile.ZipFile(Pipe(sys.stdout.buffer), 'w', zipfile.ZIP_DEFLATED) as z:
    for name, data in [('theme.json', theme), ('fonts/packed.woff2', open(sys.argv[2], 'rb').read())]:
        with z.open(name, 'w', force_zip64=sys.argv[1] == '64') as f:
            f.write(data)`
  return Promise.all(['dd', '64'].map(async (kind) => {
    const made = spawnSync('python3', ['-I', '-c', script, kind, `${REPO}apps/client/public/fonts/public-sans-latin.woff2`], { input: JSON.stringify(withFont), maxBuffer: 1 << 22 })
    assert.equal(made.status, 0, made.stderr?.toString())
    const zipped = made.stdout
    assert.ok(zipped.includes(Buffer.from([0x50, 0x4b, 0x07, 0x08])), 'has a data descriptor')
    // (zip64: the version needed to read it is 4.5, and the local header's sizes are in its zip64 field)
    assert.equal(zipped.readUInt16LE(4), kind === '64' ? 45 : 20)
    const read = await readThemeUpload(zipped)
    assert.deepEqual(fails(read), [], kind)
    assert.ok(read.fonts.get('fonts/packed.woff2')?.equals(font))
  }))
})
