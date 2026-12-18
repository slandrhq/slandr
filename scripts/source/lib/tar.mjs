// A deterministic tar.gz writer and a reader for what it (and GNU tar or pax) writes, with nothing installed: the
// source archives (scripts/source/archive.mjs) are made and read with this alone. The tar is the same bytes from the
// same files anywhere; the gzip around it is Node's zlib's, so two runs of one tag gave one SHA-256 where that was
// measured (x86-64, Node 24.21), and another machine's zlib may compress the same tar differently: compare tars.
import { gzipSync, gunzipSync } from 'node:zlib'

const BLOCK = 512
const enc = (s) => Buffer.from(s, 'utf8')

/** An octal field of `width` bytes, NUL-terminated, as POSIX tar writes it */
function octal(n, width) {
  const s = n.toString(8)
  if (s.length > width - 1) throw new Error(`a tar field of ${width} bytes can't hold ${n}`)
  return s.padStart(width - 1, '0') + '\0'
}

function header({ name, prefix = '', size, mode, mtime, type }) {
  const h = Buffer.alloc(BLOCK, 0)
  const put = (value, at, width) => { const b = Buffer.isBuffer(value) ? value : enc(value); if (b.length > width) throw new Error(`a tar field of ${width} bytes can't hold "${value}"`); b.copy(h, at) }
  put(name, 0, 100)
  put(octal(mode, 8), 100, 8)
  put(octal(0, 8), 108, 8) // uid
  put(octal(0, 8), 116, 8) // gid
  put(octal(size, 12), 124, 12)
  put(octal(mtime, 12), 136, 12)
  h.fill(0x20, 148, 156) // the checksum is summed with its own field as spaces
  put(type, 156, 1)
  put('ustar\0', 257, 6)
  put('00', 263, 2)
  put(prefix, 345, 155)
  let sum = 0
  for (const byte of h) sum += byte
  put(octal(sum, 7) + ' ', 148, 8)
  return h
}

const pad = (n) => Buffer.alloc((BLOCK - (n % BLOCK)) % BLOCK, 0)

/** A pax record, "<length> path=<value>\n", where the length counts itself */
function paxRecord(key, value) {
  const body = ` ${key}=${value}\n`
  let len = Buffer.byteLength(body) + 1
  while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body)
  return enc(`${len}${body}`)
}

/** ustar's name and prefix for `path`, or null when it needs a pax header */
function split(path) {
  const b = enc(path)
  if (b.length <= 100) return { name: path, prefix: '' }
  for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
    const prefix = path.slice(0, i), name = path.slice(i + 1)
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100 && name) return { name, prefix }
  }
  return null
}

/**
 * The tar of `files` ([{ path, buf, mode }], mode 0o644 or 0o755), in the order given, every entry owned by uid and
 * gid 0 with no user or group name and the one `mtime` (seconds): nothing of the machine that made it.
 */
export function writeTar(files, mtime) {
  const parts = []
  for (const f of files) {
    const fits = split(f.path)
    // (a name too long for ustar goes in a pax header; the ustar field then holds the file's own name, or a stand-in)
    const base = f.path.split('/').pop()
    const short = Buffer.byteLength(base) <= 90 ? base : 'long-name'
    if (!fits) {
      const rec = paxRecord('path', f.path)
      parts.push(header({ name: `PaxHeader/${short}`, size: rec.length, mode: 0o644, mtime, type: 'x' }), rec, pad(rec.length))
    }
    const { name, prefix } = fits ?? { name: short, prefix: '' }
    parts.push(header({ name, prefix, size: f.buf.length, mode: f.mode, mtime, type: '0' }), f.buf, pad(f.buf.length))
  }
  parts.push(Buffer.alloc(BLOCK * 2, 0))
  return Buffer.concat(parts)
}

/** gzip with no name and no time in its header (gzip -n), the OS byte fixed so it doesn't name the machine's */
export function gzip(buf) {
  const out = gzipSync(buf, { level: 9 })
  out[9] = 0xff
  return out
}

const field = (h, at, width) => { const b = h.subarray(at, at + width); const end = b.indexOf(0); return (end === -1 ? b : b.subarray(0, end)).toString('utf8') }
const num = (h, at, width) => parseInt(field(h, at, width).trim() || '0', 8)

/** Every member of a tar (or a tar.gz, by its first two bytes) as { path, type, mode, mtime, buf } */
export function readTar(input) {
  const buf = input[0] === 0x1f && input[1] === 0x8b ? gunzipSync(input) : input
  const out = []
  let at = 0, longName = null, pax = {}
  while (at + BLOCK <= buf.length) {
    const h = buf.subarray(at, at + BLOCK)
    if (h.every((b) => b === 0)) break
    let sum = 0
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i]
    if (sum !== num(h, 148, 8)) throw new Error(`a tar header at byte ${at} has a wrong checksum`)
    const size = num(h, 124, 12), type = String.fromCharCode(h[156] || 0x30)
    const body = buf.subarray(at + BLOCK, at + BLOCK + size)
    at += BLOCK + size + ((BLOCK - (size % BLOCK)) % BLOCK)
    if (type === 'x') {
      // "<length> <key>=<value>\n" records, the length in bytes (counting itself), so read by byte offset
      for (let i = 0; i < body.length;) {
        const space = body.indexOf(0x20, i)
        const len = space > i ? Number(body.subarray(i, space).toString('latin1')) : NaN
        if (!Number.isSafeInteger(len) || len <= space - i + 1 || i + len > body.length || body[i + len - 1] !== 0x0a) throw new Error(`a pax header before byte ${at} is malformed`)
        const rec = body.subarray(space + 1, i + len - 1), eq = rec.indexOf(0x3d)
        if (eq < 1) throw new Error(`a pax header before byte ${at} is malformed`)
        pax[rec.subarray(0, eq).toString('utf8')] = rec.subarray(eq + 1).toString('utf8')
        i += len
      }
      continue
    }
    if (type === 'g') continue
    if (type === 'L') { longName = body.toString('utf8').replace(/\0+$/, ''); continue }
    const prefix = field(h, 345, 155)
    const path = pax.path ?? longName ?? (prefix ? `${prefix}/${field(h, 0, 100)}` : field(h, 0, 100))
    out.push({ path, type, mode: num(h, 100, 8), mtime: num(h, 136, 12), linkname: pax.linkpath ?? field(h, 157, 100), buf: Buffer.from(body) })
    longName = null
    pax = {}
  }
  return out
}
