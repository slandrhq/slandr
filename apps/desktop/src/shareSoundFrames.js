// The share sound helper's frames (0.10.2, windows/share-sound/ShareSound.cs writes them; src/shareSound.js reads
// them): an 8-byte header, 'S' 'S' type flags length (u32, little-endian), then that many bytes. Pure, so it runs
// anywhere (test/shareSound.test.mjs, and the Node stand-in test/stand-in/share-sound-stub.mjs writes with it).
//
// The reader trusts nothing: a bad magic, an unknown type, a flag, a length over its type's cap or a PCM length that
// isn't whole stereo frames stops it at the header, before a byte of the payload is kept, and it reads nothing more.
// The most it ever holds is one frame's payload (19,200 bytes of PCM), so a helper gone wrong (or something else on
// its stdout) can't make the app allocate what a length says.

export const HELLO = 1
export const PCM = 2
export const SILENCE = 3
export const BEAT = 4
export const ERROR = 5
export const TYPE_NAMES = Object.freeze({ [HELLO]: 'hello', [PCM]: 'pcm', [SILENCE]: 'silence', [BEAT]: 'beat', [ERROR]: 'error' })

export const HEADER = 8
/** 100 ms of 48 kHz 16-bit stereo. */
export const MAX_PCM = 19_200
/** Each type's largest payload (and, for SILENCE and BEAT, the only size). */
export const CAPS = Object.freeze({ [HELLO]: 256, [PCM]: MAX_PCM, [SILENCE]: 4, [BEAT]: 0, [ERROR]: 1024 })
/** What the helper's HELLO must say: protocol 1, 48 kHz, stereo, signed 16-bit. */
export const FORMAT = Object.freeze({ v: 1, rate: 48_000, channels: 2, format: 's16' })

const M = 0x53 // 'S'

/** Why a header is refused, or null when it is a frame this reader takes. */
export function checkHeader(h) {
  if (h[0] !== M || h[1] !== M) return 'magic'
  const type = h[2]
  if (!(type in CAPS)) return 'type'
  if (h[3] !== 0) return 'flags'
  const len = (h[4] | (h[5] << 8) | (h[6] << 16)) + h[7] * 0x1000000
  if (type === SILENCE || type === BEAT ? len !== CAPS[type] : len > CAPS[type]) return 'length'
  if (type === PCM && (len === 0 || len % 4 !== 0)) return 'length'
  return null
}

/** One frame as bytes (the stand-in and the tests write with it). */
export function encodeFrame(type, payload = Buffer.alloc(0)) {
  const body = ArrayBuffer.isView(payload) ? Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength) : Buffer.from(payload)
  const out = Buffer.allocUnsafe(HEADER + body.length)
  out[0] = M; out[1] = M; out[2] = type; out[3] = 0
  out.writeUInt32LE(body.length, 4)
  body.copy(out, HEADER)
  return out
}

export const encodeHello = (hello = FORMAT) => encodeFrame(HELLO, JSON.stringify(hello))
export const encodeSilence = (frames) => { const b = Buffer.alloc(4); b.writeUInt32LE(frames >>> 0, 0); return encodeFrame(SILENCE, b) }
export const encodeBeat = () => encodeFrame(BEAT)
export const encodeError = (stage, hr) => encodeFrame(ERROR, JSON.stringify({ stage, hr }))

/** A HELLO's payload says the format this app reads, or it's refused. */
export function helloOk(payload) {
  try {
    const h = JSON.parse(Buffer.from(payload).toString('utf8'))
    return h && h.v === FORMAT.v && h.rate === FORMAT.rate && h.channels === FORMAT.channels && h.format === FORMAT.format
  } catch { return false }
}

/**
 * A reader for the helper's stdout: push() each chunk as it comes, however it was split. onFrame(type, payload) gets
 * each whole frame (payload a Buffer, which the reader doesn't touch again: keep it or copy it); onBad(reason) once,
 * at the first header refused, after which the reader ignores everything (the supervisor kills the helper).
 */
export function createFrameReader({ onFrame, onBad }) {
  const header = Buffer.alloc(HEADER)
  let have = 0 // bytes of the header so far
  let type = 0
  let body = null // the payload being filled, never larger than its type's cap
  let filled = 0
  let dead = false
  let frames = 0

  function push(chunk) {
    let i = 0
    while (!dead && i < chunk.length) {
      if (body === null) {
        const n = Math.min(HEADER - have, chunk.length - i)
        chunk.copy(header, have, i, i + n)
        have += n; i += n
        if (have < HEADER) return
        const why = checkHeader(header)
        if (why) { dead = true; have = 0; onBad?.(why); return }
        type = header[2]
        const len = header.readUInt32LE(4)
        have = 0
        if (len === 0) { frames++; onFrame(type, Buffer.alloc(0)); continue }
        // A whole payload already in this chunk is handed on as a slice of it, else gathered into its own buffer
        if (chunk.length - i >= len) { frames++; onFrame(type, chunk.subarray(i, i + len)); i += len; continue }
        body = Buffer.allocUnsafe(len)
        filled = 0
      }
      const n = Math.min(body.length - filled, chunk.length - i)
      chunk.copy(body, filled, i, i + n)
      filled += n; i += n
      if (filled === body.length) { const b = body; body = null; frames++; onFrame(type, b) }
    }
  }

  return {
    push,
    get dead() { return dead },
    get frames() { return frames },
    /** Bytes held for a frame not yet whole (the tests check it never passes a cap). */
    get held() { return have + (body ? body.length : 0) },
  }
}
