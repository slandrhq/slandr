import { randomBytes } from 'node:crypto'
import type { FastifyBaseLogger, FastifyInstance } from 'fastify'
import { sql } from 'drizzle-orm'
import { SOUND_MAX_BYTES, SOUND_MAX_MS, SOUND_SLACK_MS } from '@slandr/shared'
import { getStorage } from './storage.js'
import { FILLED_IN_LATER, tk } from '@slandr/shared'
import { Refusal } from './i18n.js'

/**
 * A server's soundboard sounds (0.9.11): short audio files played into a
 * call. A file is checked as it arrives by reading it, not by believing its
 * name: it has to parse as MP3, Ogg (Vorbis or Opus) or WAV, and its length
 * comes from its own frames. Nothing is decoded on the server. Since 0.10.0
 * (F6, S72) only the sound is kept, with the headers a player needs, each cut
 * to its own length: a WAV's format, fact and data chunks; an MP3's frames, without ID3, APE or Lyrics3
 * tags; an Ogg's first stream, with its comments emptied. Whatever came
 * before or after the sound goes. What's inside the frames, pages and samples
 * is the sound as far as a check that doesn't decode can tell, and stays.
 * Stored under a name that says which of the three it is.
 */
/** Why a sound can't be kept (0.9.20: a Refusal, said in the uploader's words where it's sent) */
export class SoundError extends Refusal {}
export type SoundType = 'mp3' | 'ogg' | 'wav'
export const SOUND_MIME: Record<SoundType, string> = { mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav' }
/** What a sound is, how long it runs, and the file to keep: the sound and its players' headers, nothing else */
export interface SoundInfo { type: SoundType; durationMs: number; bytes: Buffer }

const ascii = (b: Buffer, at: number, n: number) => b.toString('latin1', at, at + n)
const NOT_KEPT = () => new SoundError(tk('That isn’t a sound Slandr can keep. Use an MP3, Ogg or WAV file.'))

// ------------------------------------------------------------------ WAV
interface Wav { ms: number; fmt: Buffer; fact: Buffer | null; data: Buffer }

function wav(b: Buffer): Wav | null {
  if (b.length < 44 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 4) !== 'WAVE') return null
  let byteRate = 0, fmt: Buffer | null = null, fact: Buffer | null = null
  for (let at = 12; at + 8 <= b.length;) {
    const id = ascii(b, at, 4), size = b.readUInt32LE(at + 4)
    if (id === 'fmt ' && at + 20 <= b.length) { byteRate = b.readUInt32LE(at + 16); fmt = b.subarray(at, at + 8 + size) }
    if (id === 'fact') fact = b.subarray(at, at + 8 + size)
    if (id === 'data') {
      if (!byteRate || !fmt) throw new SoundError(tk('That WAV file has no format.'))
      // A size of 0 or all ones is a stream that never wrote it: the rest of the file is the sound.
      const bytes = size === 0 || size === 0xffffffff ? b.length - at - 8 : Math.min(size, b.length - at - 8)
      return { ms: (bytes / byteRate) * 1000, fmt, fact, data: b.subarray(at + 8, at + 8 + bytes) }
    }
    at += 8 + size + (size % 2)
  }
  throw new SoundError(tk('That WAV file has no sound in it.'))
}

const chunk = (id: string, body: Buffer) => {
  const head = Buffer.alloc(8)
  head.write(id, 0, 'latin1')
  head.writeUInt32LE(body.length, 4)
  return Buffer.concat([head, body, Buffer.alloc(body.length % 2)])
}

/**
 * A new RIFF/WAVE of the format chunk as found, as long as its format says it is (PCM's 16 bytes, another format's 18
 * and the extension it counts), the fact chunk's sample count if there was one, and the data the length came from
 */
function cleanWav(w: Wav): Buffer {
  const fmt = w.fmt.subarray(8), fact = w.fact?.subarray(8, 12)
  const fmtBytes = fmt.length < 18 || fmt.readUInt16LE(0) === 1 ? Math.min(16, fmt.length) : Math.min(fmt.length, 18 + fmt.readUInt16LE(16))
  const parts = [chunk('fmt ', fmt.subarray(0, fmtBytes)), ...(fact ? [chunk('fact', fact)] : []), chunk('data', w.data)]
  const head = Buffer.alloc(12)
  head.write('RIFFxxxxWAVE', 0, 'latin1')
  head.writeUInt32LE(4 + parts.reduce((n, p) => n + p.length, 0), 4)
  return Buffer.concat([head, ...parts])
}

// ------------------------------------------------------------------ Ogg
interface OggPage { flags: number; granule: bigint; serial: number; lacing: number[]; body: Buffer }
interface Ogg { ms: number; opus: boolean; pages: OggPage[] }

/**
 * The first logical stream's pages (the serial of the first page), from its first page to its last whole one or its
 * end-of-stream page: another stream beside it, a stream chained after it, and anything after the last whole page are
 * not the sound. Its length is its own last granule position.
 */
function ogg(b: Buffer): Ogg | null {
  if (b.length < 58 || ascii(b, 0, 4) !== 'OggS') return null
  let rate = 0, preSkip = 0, last = 0n, opus = false
  const pages: OggPage[] = []
  for (let at = 0; at + 27 <= b.length;) {
    if (ascii(b, at, 4) !== 'OggS') throw new SoundError(tk('That Ogg file is damaged.'))
    const flags = b[at + 5], granule = b.readBigUInt64LE(at + 6), serial = b.readUInt32LE(at + 14), segments = b[at + 26]
    if (at + 27 + segments > b.length) break
    const lacing = [...b.subarray(at + 27, at + 27 + segments)]
    const body = lacing.reduce((n, x) => n + x, 0)
    const data = at + 27 + segments
    if (data + body > b.length) break
    if (pages.length === 0) {
      if (ascii(b, data, 8) === 'OpusHead' && data + 19 <= b.length) { rate = 48000; preSkip = b.readUInt16LE(data + 10); opus = true }
      else if (b[data] === 1 && ascii(b, data + 1, 6) === 'vorbis' && data + 16 <= b.length) rate = b.readUInt32LE(data + 12)
      else throw new SoundError(tk('Ogg files need Vorbis or Opus sound in them.'))
    }
    at = data + body
    if (pages.length && serial !== pages[0].serial) continue
    // All ones: no packet ends on this page.
    if (granule !== 0xffffffffffffffffn && granule > last) last = granule
    pages.push({ flags, granule, serial, lacing, body: b.subarray(data, data + body) })
    if (flags & 4) break
  }
  if (!rate || pages.length < 3) throw new SoundError(tk('That Ogg file has no sound in it.'))
  return { ms: (Math.max(0, Number(last) - preSkip) / rate) * 1000, opus, pages }
}

// Ogg's CRC-32: polynomial 0x04c11db7, not reflected, starting at 0, over the page with its CRC field zeroed
const CRC = new Uint32Array(256).map((_, i) => {
  let r = i << 24
  for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1
  return r >>> 0
})
export function oggCrc(page: Buffer) {
  let crc = 0
  for (const x of page) crc = ((crc << 8) ^ CRC[((crc >>> 24) ^ x) & 0xff]) >>> 0
  return crc
}

const NO_GRANULE = 0xffffffffffffffffn
function writePage(p: OggPage, seq: number) {
  const out = Buffer.alloc(27 + p.lacing.length + p.body.length)
  out.write('OggS', 0, 'latin1')
  out[5] = p.flags
  out.writeBigUInt64LE(p.granule, 6)
  out.writeUInt32LE(p.serial, 14)
  out.writeUInt32LE(seq, 18)
  out[26] = p.lacing.length
  out.set(p.lacing, 27)
  p.body.copy(out, 27 + p.lacing.length)
  out.writeUInt32LE(oggCrc(out), 22)
  return out
}

/** Header packets laid out on fresh pages as libogg would: each page at most 255 segments, granule 0 where one ends */
function headerPages(packets: Buffer[], serial: number, flags: number): OggPage[] {
  const pages: OggPage[] = []
  // continued: this page begins inside a packet; ended: a packet ends on it
  let lacing: number[] = [], parts: Buffer[] = [], continued = false, ended = false
  const flush = () => {
    pages.push({ flags: (pages.length === 0 ? flags : 0) | (continued ? 1 : 0), granule: ended ? 0n : NO_GRANULE, serial, lacing, body: Buffer.concat(parts) })
    lacing = []; parts = []; ended = false
  }
  for (const packet of packets) {
    for (let off = 0; ; off += 255) {
      const n = Math.min(255, packet.length - off)
      if (lacing.length === 255) { flush(); continued = off > 0 }
      lacing.push(n)
      parts.push(packet.subarray(off, off + n))
      if (n < 255) { ended = true; break }
    }
  }
  if (lacing.length) flush()
  return pages
}

const OPUS_TAGS = Buffer.concat([Buffer.from('OpusTags', 'latin1'), Buffer.alloc(8)]) // no vendor, no comments
const VORBIS_COMMENT = Buffer.concat([Buffer.from([3]), Buffer.from('vorbis', 'latin1'), Buffer.alloc(8), Buffer.from([1])]) // and its framing bit

// An identification header as long as it says it is: Vorbis's 30 bytes, OpusHead's 19 (21 and a byte a channel with a
// channel mapping table)
const idHeader = (packet: Buffer, opus: boolean) =>
  packet.subarray(0, opus ? (packet.length > 18 && packet[18] !== 0 ? 21 + packet[9] : 19) : 30)

/**
 * The first stream again: its identification header as found (cut to its own length), an empty comment header, Vorbis's setup header as
 * found, on fresh pages (Opus's comments on a page of their own, RFC 7845); then its sound pages as they were, numbered
 * again from there, each page's CRC worked out again.
 */
function cleanOgg(o: Ogg): Buffer {
  const need = o.opus ? 2 : 3
  const packets: Buffer[] = []
  let cur: Buffer[] = [], p = 0, seg = 0, off = 0
  find: for (; p < o.pages.length; p++) {
    off = 0
    for (seg = 0; seg < o.pages[p].lacing.length; seg++) {
      const n = o.pages[p].lacing[seg]
      cur.push(o.pages[p].body.subarray(off, off + n))
      off += n
      if (n < 255) {
        packets.push(Buffer.concat(cur)); cur = []
        if (packets.length === need) { seg++; break find }
      }
    }
  }
  if (packets.length < need) throw NOT_KEPT()
  const vorbis = (packet: Buffer, kind: number) => packet[0] === kind && ascii(packet, 1, 6) === 'vorbis'
  if (o.opus ? ascii(packets[1], 0, 8) !== 'OpusTags' : !vorbis(packets[0], 1) || !vorbis(packets[1], 3) || !vorbis(packets[2], 5)) throw NOT_KEPT()
  const serial = o.pages[0].serial
  const out: OggPage[] = o.opus
    ? [...headerPages([idHeader(packets[0], true)], serial, 2), ...headerPages([OPUS_TAGS], serial, 0)]
    : [...headerPages([idHeader(packets[0], false)], serial, 2), ...headerPages([VORBIS_COMMENT, packets[2]], serial, 0)]
  // Sound packets that shared the last header page keep that page's granule and end on a page of their own
  const split = o.pages[p]
  if (seg < split.lacing.length) out.push({ flags: split.flags & 4, granule: split.granule, serial, lacing: split.lacing.slice(seg), body: split.body.subarray(off) })
  else if (split.flags & 4) out[out.length - 1].flags |= 4
  for (const page of o.pages.slice(p + 1)) out.push({ ...page, flags: page.flags & ~2 })
  return Buffer.concat(out.map(writePage))
}

// ------------------------------------------------------------------ MP3
// MPEG audio: kbit/s by bitrate index for [MPEG 1, MPEG 2 and 2.5] in layers III and II, and the sample rates by version.
const KBPS = { 3: [[0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]],
  2: [[0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]] } as Record<number, number[][]>
const RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }
interface Mp3 { ms: number; start: number; end: number }

/** The frames: from the first one's first byte to the last whole one's last (a Xing, Info or VBRI frame is a frame) */
function mp3(b: Buffer): Mp3 | null {
  let at = 0
  if (b.length > 10 && ascii(b, 0, 3) === 'ID3') at = 10 + ((b[6] & 0x7f) << 21 | (b[7] & 0x7f) << 14 | (b[8] & 0x7f) << 7 | (b[9] & 0x7f)) + (b[5] & 0x10 ? 10 : 0)
  let frames = 0, ms = 0, start = -1
  const done = () => (frames >= 3 ? { ms, start, end: at } : null)
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff || (b[at + 1] & 0xe0) !== 0xe0) {
      // What may follow the sound: an ID3v1 tag, or padding.
      if (start >= 0 && (ascii(b, at, 3) === 'TAG' || b.subarray(at).every((x) => x === 0))) break
      // Before the first frame a little junk is put up with; once frames have begun, anything else isn't MP3 (an APE
      // or Lyrics3 tag, or bytes put after the sound): the sound ends there.
      if (start >= 0 || at > 4096) return done()
      at++
      continue
    }
    const version = (b[at + 1] >> 3) & 3, layer = (b[at + 1] >> 1) & 3, bitrateIndex = b[at + 2] >> 4, rateIndex = (b[at + 2] >> 2) & 3, padding = (b[at + 2] >> 1) & 1
    // layer bits: 1 is Layer III, 2 is Layer II
    const which = layer === 1 ? 3 : layer === 2 ? 2 : 0
    const kbps = which ? KBPS[which][version === 3 ? 0 : 1][bitrateIndex] : 0
    const rate = RATES[version]?.[rateIndex]
    if (version === 1 || !which || !kbps || !rate) { if (start >= 0) return done(); at++; continue }
    const samples = which === 3 ? (version === 3 ? 1152 : 576) : 1152
    const length = Math.floor((samples / 8) * (kbps * 1000) / rate) + padding
    if (length < 24) return null
    // A frame cut off by the end of the file isn't one
    if (at + length > b.length) break
    if (start < 0) start = at
    frames++
    ms += (samples / rate) * 1000
    at += length
  }
  return done()
}

// ------------------------------------------------------------------ all three
type Found = { type: 'wav'; ms: number; parsed: Wav } | { type: 'ogg'; ms: number; parsed: Ogg } | { type: 'mp3'; ms: number; parsed: Mp3 }
function read(data: Buffer): Found | null {
  const w = wav(data), o = ogg(data), m = mp3(data)
  return w ? { type: 'wav', ms: w.ms, parsed: w } : o ? { type: 'ogg', ms: o.ms, parsed: o } : m ? { type: 'mp3', ms: m.ms, parsed: m } : null
}
const clean = (f: Found, data: Buffer) => f.type === 'wav' ? cleanWav(f.parsed) : f.type === 'ogg' ? cleanOgg(f.parsed) : data.subarray(f.parsed.start, f.parsed.end)

/**
 * The sound in a file, and nothing else (0.10.0, F6): read, cut to the sound and its headers, and read again, which
 * has to find the same kind of file the same length (within 1 ms), or it isn't kept. A clean file comes back as it was.
 */
export function cleanSound(data: Buffer): { type: SoundType; ms: number; bytes: Buffer } | null {
  const found = read(data)
  if (!found) return null
  let bytes: Buffer, again: Found | null
  try {
    bytes = Buffer.from(clean(found, data))
    again = read(bytes)
  } catch (err) {
    if (err instanceof SoundError) throw NOT_KEPT()
    throw err
  }
  if (!again || again.type !== found.type || Math.abs(again.ms - found.ms) > 1) throw NOT_KEPT()
  return { type: found.type, ms: found.ms, bytes }
}

/** What a file is, how long it runs and the clean file to keep, or a SoundError saying why it isn't a sound that can be kept. */
export function soundInfo(data: Buffer): SoundInfo {
  const hit = cleanSound(data)
  if (!hit) throw NOT_KEPT()
  const durationMs = Math.round(hit.ms)
  if (durationMs < 100) throw new SoundError(tk('That sound is too short to hear.'))
  if (durationMs > SOUND_MAX_MS + SOUND_SLACK_MS) throw new SoundError(tk('It’s {{seconds}} seconds long, and a sound is {{most}} at most. Trim it and upload it again.', FILLED_IN_LATER), { seconds: (durationMs / 1000).toFixed(durationMs >= 10_000 ? 0 : 1), most: SOUND_MAX_MS / 1000 })
  return { type: hit.type, durationMs, bytes: hit.bytes }
}

// Stored as sounds/<server id>/<random>.<mp3|ogg|wav> and served at /media/<key>.
const KEY = /^sounds\/[A-Za-z0-9_-]+\/[a-f0-9]{32}\.(mp3|ogg|wav)$/
export const isSoundKey = (key: string) => KEY.test(key)
export const soundMime = (key: string) => SOUND_MIME[key.slice(key.lastIndexOf('.') + 1) as SoundType] ?? 'application/octet-stream'

/** A checked sound (soundInfo's), stored: its clean bytes, under a name that says its kind */
export async function storeSound(fastify: FastifyInstance, serverId: string, info: SoundInfo) {
  const key = `sounds/${serverId}/${randomBytes(16).toString('hex')}.${info.type}`
  await fastify.storage.put(key, info.bytes, SOUND_MIME[info.type])
  return `/media/${key}`
}
export async function deleteSound(fastify: { log: FastifyBaseLogger } | null, url: string | null | undefined) {
  const key = url?.startsWith('/media/') ? url.slice('/media/'.length) : null
  if (!key || !KEY.test(key)) return
  await getStorage().remove(key).catch((err) => fastify?.log.warn({ err, key }, 'could not delete sound'))
}

// ------------------------------------------------------------------ the sounds kept before 0.10.0
const CLEAN_LOCK = 0x736e_6463
const BATCH = 50
export interface SoundsCleaned { checked: number; cleaned: number; left: number; missing: number }

async function readStored(key: string): Promise<Buffer | null> {
  let stream
  try { stream = await getStorage().get(key) } catch { return null }
  const parts: Buffer[] = []
  let n = 0
  for await (const part of stream as AsyncIterable<Buffer>) {
    n += part.length
    // Nothing over twice a sound's limit was ever kept as one: left as it is
    if (n > 2 * SOUND_MAX_BYTES) { stream.destroy(); throw new Error('larger than a sound') } // i18n-english: an operator's log
    parts.push(part)
  }
  return Buffer.concat(parts)
}

/**
 * Every stored sound cleaned where it lies (0.10.0, F6, S72): sounds kept before this version were stored as they came,
 * tags and all. Each is read, cleaned, and written back at the same key when that changed it, its row's size with it,
 * so no message or soundboard changes. Run at start, by one process at a time (an advisory lock: two nodes starting at
 * once don't both do it; null for the one that didn't), 50 rows at a time. A clean file comes back unchanged, so a
 * second run rewrites nothing. A file that can't be read or cleaned is left as it was and counted.
 */
export async function cleanStoredSounds(fastify: Pick<FastifyInstance, 'db' | 'log'>): Promise<SoundsCleaned | null> {
  const client = await fastify.db.$client.connect()
  try {
    const [{ locked }] = (await client.query<{ locked: boolean }>('select pg_try_advisory_lock($1) as locked', [CLEAN_LOCK])).rows
    if (!locked) return null
    try {
      return await cleanAll(fastify)
    } finally {
      await client.query('select pg_advisory_unlock($1)', [CLEAN_LOCK]).catch(() => {})
    }
  } finally {
    client.release()
  }
}

async function cleanAll(fastify: Pick<FastifyInstance, 'db' | 'log'>): Promise<SoundsCleaned> {
  const counts: SoundsCleaned = { checked: 0, cleaned: 0, left: 0, missing: 0 }
  for (let after = '00000000-0000-0000-0000-000000000000'; ;) {
    const rows = (await fastify.db.execute<{ id: string; url: string; bytes: number }>(sql`
      select id, url, bytes from server_sounds where id > ${after}::uuid order by id limit ${BATCH}`)).rows
    if (!rows.length) break
    after = rows[rows.length - 1].id
    for (const row of rows) {
      counts.checked++
      const key = row.url.startsWith('/media/') ? row.url.slice('/media/'.length) : ''
      if (!isSoundKey(key)) { counts.left++; continue }
      try {
        const data = await readStored(key)
        if (!data) { counts.missing++; continue }
        const hit = cleanSound(data)
        if (!hit || hit.type !== key.slice(key.lastIndexOf('.') + 1)) { counts.left++; continue }
        if (hit.bytes.equals(data)) {
          if (row.bytes !== data.length) await fastify.db.execute(sql`update server_sounds set bytes = ${data.length} where id = ${row.id}::uuid`)
          continue
        }
        await getStorage().put(key, hit.bytes, SOUND_MIME[hit.type])
        const kept = (await fastify.db.execute(sql`update server_sounds set bytes = ${hit.bytes.length} where id = ${row.id}::uuid and url = ${row.url} returning id`)).rows
        // Deleted while this ran: its file goes too, as the delete meant
        if (!kept.length) await getStorage().remove(key).catch(() => {})
        counts.cleaned++
      } catch (err) {
        fastify.log.warn({ err, key }, 'a stored sound could not be cleaned; left as it was')
        counts.left++
      }
    }
  }
  return counts
}
