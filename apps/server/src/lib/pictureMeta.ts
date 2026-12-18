/*
 * Pictures the server can't re-encode, their metadata taken out where they lie (0.9.19, part eleven: no picture is
 * stored with its location, camera or dates). JPEG, PNG, GIF, WebP, AVIF and TIFF are re-encoded (lib/imageEncode.ts),
 * which leaves their metadata behind; these two are kept as downloads instead, with the bytes that hold it zeroed and
 * everything else (the structure, the picture) untouched:
 *  - HEIC and HEIF (an iPhone's photos; no decoder here): the `Exif` item and any XMP item (`mime`, application/rdf+xml)
 *    found through the `meta` box's `iinf` and `iloc`, every `udta` box (an image sequence's), and an XMP `uuid` box;
 *  - DNG (a raw that names itself so): every IFD's location (the GPS IFD emptied), maker notes, XMP, IPTC and Photoshop
 *    blocks, dates (the preview's too), serial numbers, owner, artist, copyright, descriptions, Windows' XP tags,
 *    software and the original raw file's name and data, and (0.9.19, part twelve) its Make, Model
 *    and UniqueCameraModel: blanked, so a raw editor may fall back to a generic colour profile. Its embedded JPEG
 *    previews lose their own Exif and XMP (APP1) and IPTC (APP13). What reading it needs stays: ActiveArea, the colour
 *    profiles (AsShotICCProfile, ExtraCameraProfiles' offsets) and the rest of its structure.
 * HEIF image sequences (msf1, heis: a `moov` with tracks, 0.9.19 part twelve) are refused: their tracks may carry timed
 * metadata. Other raws (a camera's own TIFF-based NEF, ARW, CR2 and the like, a CR3, RAF, ORF, RW2, CRW, X3F or MRW) are refused: their maker
 * notes are needed to read them, so they can't be cleaned without breaking them. Anything that doesn't parse is refused
 * too, never kept as it came.
 */

/** The file can't be kept without its metadata (it doesn't parse as what it starts as, or it's a raw that can't be cleaned). */
export class MetadataNotRemovable extends Error {
  constructor(readonly why: 'raw' | 'unreadable' | 'placed', detail: string) { super(detail) }
}
function fail(detail: string): never { throw new MetadataNotRemovable('unreadable', detail) }

// ------------------------------------------------------------------ ISO media (HEIF, HEIC, AVIF)

interface Box { type: string; start: number; body: number; end: number }

function boxes(data: Buffer, from: number, to: number): Box[] {
  const out: Box[] = []
  let at = from
  while (at + 8 <= to) {
    let size = data.readUInt32BE(at)
    const type = data.toString('latin1', at + 4, at + 8)
    let body = at + 8
    if (size === 1) {
      if (at + 16 > to) fail('a box cut short')
      const large = data.readBigUInt64BE(at + 8)
      if (large > BigInt(to - at)) fail('a box past its end')
      size = Number(large)
      body = at + 16
    } else if (size === 0) size = to - at
    if (size < body - at || at + size > to) fail(`the box ${JSON.stringify(type)} doesn't fit`)
    out.push({ type, start: at, body, end: at + size })
    if (out.length > 10_000) fail('too many boxes')
    at += size
  }
  return out
}

const cstring = (data: Buffer, at: number, end: number) => {
  const zero = data.indexOf(0, at)
  const stop = zero < 0 || zero >= end ? end : zero
  return { text: data.toString('utf8', at, stop), next: Math.min(end, stop + 1) }
}
const uint = (data: Buffer, at: number, size: number) => {
  if (size === 0) return 0
  if (size === 4) return data.readUInt32BE(at)
  if (size === 8) { const v = data.readBigUInt64BE(at); if (v > BigInt(Number.MAX_SAFE_INTEGER)) fail('an offset too large'); return Number(v) }
  if (size === 2) return data.readUInt16BE(at)
  return fail(`a field of ${size} bytes`)
}

// Adobe's XMP in a `uuid` box: BE7ACFCB-97A9-42E8-9C71-999491E3AFAC
const XMP_UUID = Buffer.from('be7acfcb97a942e89c71999491e3afac', 'hex')
// Boxes that hold other boxes, walked for `udta` (a sequence's track metadata)
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'edts', 'dinf', 'stbl'])

/** A HEIF/HEIC/AVIF file with its Exif and XMP items, `udta` boxes and XMP `uuid` box zeroed: a copy. */
export function zeroHeifMetadata(original: Buffer): Buffer {
  const data = Buffer.from(original)
  const top = boxes(data, 0, data.length)
  if (top[0]?.type !== 'ftyp') fail('no ftyp box first')
  // An image sequence (msf1, heis, hevs; 0.9.19, part twelve): its tracks may carry timed metadata (a location per
  // frame) this doesn't take apart, so it's refused rather than kept with it
  if (top.some((b) => b.type === 'moov')) fail('an image sequence, whose tracks may carry timed metadata')
  // Every byte zeroed is charged to one budget, twice the file's size (0.9.21): extents that name the same long run again
  // and again (an iloc can hold 100,000 of them) are zeroed once, and a file that asks for more is refused
  const zeroed = new Set<string>()
  let budget = 2 * data.length
  const zero = (from: number, to: number) => {
    if (from < 0 || to > data.length || from > to) fail('an extent outside the file')
    const key = `${from}:${to}`
    if (zeroed.has(key)) return
    zeroed.add(key)
    budget -= to - from
    if (budget < 0) fail('more to zero than twice its size')
    data.fill(0, from, to)
  }

  const walk = (list: Box[]) => {
    for (const b of list) {
      if (b.type === 'udta') zero(b.body, b.end)
      else if (b.type === 'uuid' && b.end - b.body >= 16 && data.subarray(b.body, b.body + 16).equals(XMP_UUID)) zero(b.body + 16, b.end)
      else if (CONTAINERS.has(b.type)) walk(boxes(data, b.body, b.end))
      // A track's or a movie's own `meta` (keys and ilst: a sequence's location, make and model)
      else if (b.type === 'meta' && list !== top) zero(b.body, b.end)
    }
  }
  walk(top)

  const metas = top.filter((b) => b.type === 'meta')
  if (metas.length > 1) fail('more than one meta box')
  const meta = metas[0]
  if (!meta) return data
  // A FullBox: its version and flags first
  const inner = boxes(data, meta.body + 4, meta.end)
  const iinf = inner.find((b) => b.type === 'iinf'), iloc = inner.find((b) => b.type === 'iloc'), idat = inner.find((b) => b.type === 'idat')
  if (!iinf) return data
  if (!iloc) fail('items without locations')

  // ---- which items are metadata
  const doomed = new Set<number>()
  const iv = data[iinf.body]!
  const entriesAt = iinf.body + 4 + (iv === 0 ? 2 : 4)
  for (const infe of boxes(data, entriesAt, iinf.end)) {
    if (infe.type !== 'infe') continue
    const v = data[infe.body]!
    let at = infe.body + 4
    if (v >= 2) {
      const id = v === 2 ? data.readUInt16BE(at) : data.readUInt32BE(at)
      at += (v === 2 ? 2 : 4) + 2
      const type = data.toString('latin1', at, at + 4)
      at += 4
      const name = cstring(data, at, infe.end)
      let content = ''
      if (type === 'mime') content = cstring(data, name.next, infe.end).text.toLowerCase()
      if (type === 'Exif' || (type === 'mime' && /rdf\+xml|xmp/.test(content))) doomed.add(id)
    } else {
      // Versions 0 and 1: an item named by its content type, like a `mime` item
      const id = data.readUInt16BE(at)
      at += 4
      const name = cstring(data, at, infe.end)
      const content = cstring(data, name.next, infe.end).text.toLowerCase()
      if (/rdf\+xml|xmp|exif/.test(content)) doomed.add(id)
    }
  }
  if (!doomed.size) return data

  // ---- where they are
  const v = data[iloc.body]!
  if (v > 2) fail(`iloc version ${v}`)
  let at = iloc.body + 4
  const offsetSize = data[at]! >> 4, lengthSize = data[at]! & 15, baseSize = data[at + 1]! >> 4, indexSize = v === 1 || v === 2 ? data[at + 1]! & 15 : 0
  at += 2
  const count = v < 2 ? data.readUInt16BE(at) : data.readUInt32BE(at)
  at += v < 2 ? 2 : 4
  // Its extents bounded by its size (0.9.21): an extent of no stated size takes no bytes, so a small iloc could
  // otherwise name billions of them and hold the server while they were walked
  const mostExtents = Math.max(64, Math.min(100_000, (iloc.end - iloc.body) / 2))
  let extentsSeen = 0
  for (let i = 0; i < count; i++) {
    if (at > iloc.end) fail('iloc cut short')
    const id = v < 2 ? data.readUInt16BE(at) : data.readUInt32BE(at)
    at += v < 2 ? 2 : 4
    let method = 0
    if (v === 1 || v === 2) { method = data.readUInt16BE(at) & 15; at += 2 }
    const reference = data.readUInt16BE(at)
    at += 2
    const base = uint(data, at, baseSize)
    at += baseSize
    const extents = data.readUInt16BE(at)
    at += 2
    extentsSeen += extents
    if (extentsSeen > mostExtents) fail('more extents than its iloc could hold')
    for (let e = 0; e < extents; e++) {
      at += indexSize
      const offset = uint(data, at, offsetSize)
      at += offsetSize
      const length = uint(data, at, lengthSize)
      at += lengthSize
      if (!doomed.has(id)) continue
      if (reference !== 0) fail('a metadata item in another file')
      if (length === 0) fail('a metadata item of no stated length')
      if (method === 0) zero(base + offset, base + offset + length)
      else if (method === 1) {
        if (!idat) fail('an item in an idat that isn’t there')
        if (idat!.body + base + offset + length > idat!.end) fail('an extent past its idat')
        zero(idat!.body + base + offset, idat!.body + base + offset + length)
      } else fail(`a metadata item built another way (${method})`)
    }
  }
  return data
}

// ------------------------------------------------------------------ TIFF (DNG, and telling raws from plain TIFFs)

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 }
const T = {
  NEW_SUBFILE: 254, SUB_IFDS: 330, EXIF: 34665, GPS: 34853, INTEROP: 40965, MAKER_NOTE: 37500, DNG_VERSION: 50706,
}
// Zeroed wherever they are (with the GPS IFD emptied and the maker note): descriptions, dates, people, serials, software,
// XMP, IPTC, Photoshop, Windows' XP tags (40091–40095), the original raw's name and data, DNG's private data, the
// preview's date (50971), and (0.9.19, part twelve) the camera: Make, Model and UniqueCameraModel. Never what reading the
// picture needs: ActiveArea (50829), AsShotICCProfile (50831) and ExtraCameraProfiles (50933, IFD offsets) stay
const ZEROED = new Set([
  269, 270, 271, 272, 285, 305, 306, 315, 316, 700, 33432, 33723, 34377, 36867, 36868, 36880, 36881, 36882, 37510, 37520, 37521, 37522,
  40091, 40092, 40093, 40094, 40095, 42016, 42032, 42033, 42034, 42035, 42036, 42037, 50708, 50709, 50735, 50740, 50781, 50827, 50828,
  50932, 50934, 50971, T.MAKER_NOTE,
])
// Where an IFD's picture lies: its strips or tiles, or an old-style JPEG's interchange format
const COMPRESSION = 259, STRIP_OFFSETS = 273, STRIP_BYTES = 279, TILE_OFFSETS = 324, TILE_BYTES = 325, JPEG_AT = 513, JPEG_LENGTH = 514
const RAW_EXTENSIONS = /\.(nef|nrw|arw|srf|sr2|cr2|crw|pef|ptx|srw|3fr|fff|erf|kdc|dcr|dcs|mos|mef|iiq|rwl|x3f|raw|orf|rw2|raf|cr3|gpr|mrw)$/i

interface Tiff { little: boolean; u16: (at: number) => number; u32: (at: number) => number }
function tiffHeader(data: Buffer): Tiff | null {
  if (data.length < 8) return null
  const mark = data.toString('latin1', 0, 2)
  if (mark !== 'II' && mark !== 'MM') return null
  const little = mark === 'II'
  const u16 = (at: number) => (at + 2 <= data.length ? (little ? data.readUInt16LE(at) : data.readUInt16BE(at)) : fail('a TIFF field past the end'))
  const u32 = (at: number) => (at + 4 <= data.length ? (little ? data.readUInt32LE(at) : data.readUInt32BE(at)) : fail('a TIFF field past the end'))
  return u16(2) === 42 ? { little, u16, u32 } : null
}

interface Entry { at: number; tag: number; type: number; count: number; valueAt: number; bytes: number }
function ifd(data: Buffer, t: Tiff, at: number): { entries: Entry[]; next: number } {
  if (at < 8 || at + 2 > data.length) fail('an IFD outside the file')
  const n = t.u16(at)
  if (n > 4096 || at + 2 + n * 12 + 4 > data.length) fail('an IFD past the end')
  const entries: Entry[] = []
  for (let i = 0; i < n; i++) {
    const e = at + 2 + i * 12
    const type = t.u16(e + 2), count = t.u32(e + 4)
    const bytes = (TYPE_SIZE[type] ?? 1) * count
    const valueAt = bytes <= 4 ? e + 8 : t.u32(e + 8)
    if (valueAt + bytes > data.length) fail('a TIFF value past the end')
    entries.push({ at: e, tag: t.u16(e), type, count, valueAt, bytes })
  }
  return { entries, next: t.u32(at + 2 + n * 12) }
}
const offsets = (t: Tiff, e: Entry, max = 64) => Array.from({ length: Math.min(e.count, max) }, (_, i) => (e.type === 3 ? t.u16(e.valueAt + i * 2) : t.u32(e.valueAt + i * 4)))

/**
 * A JPEG's own metadata zeroed in place (a DNG's embedded preview, 0.9.19, part twelve): the payload of each APP1 (Exif,
 * XMP) and APP13 (IPTC, Photoshop) segment before its picture starts; the segments themselves and the picture stay.
 * Anything that isn't a JPEG there is left alone (a raw's own strips).
 */
function zeroJpegMetadata(data: Buffer, from: number, to: number): number {
  if (to - from < 4 || data[from] !== 0xff || data[from + 1] !== 0xd8) return 0
  let at = from + 2
  while (at + 4 <= to) {
    if (data[at] !== 0xff) fail('a JPEG preview’s segments don’t parse')
    const marker = data[at + 1]!
    // Fill bytes, and markers with no length
    if (marker === 0xff) { at++; continue }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue }
    // Its picture starts (or it ends): nothing more of its metadata
    if (marker === 0xda || marker === 0xd9) return at - from
    const length = data.readUInt16BE(at + 2)
    if (length < 2 || at + 2 + length > to) fail('a JPEG preview’s segment past its end')
    if (marker === 0xe1 || marker === 0xed) data.fill(0, at + 4, at + 2 + length)
    at += 2 + length
  }
  // The bytes it walked: a fill run is walked a byte at a time
  return at - from
}

/**
 * What a TIFF-shaped file is: a DNG (it says so), a camera's raw (a CR2's mark, a reduced-resolution first image or
 * sub-images, as raws start, or a raw's file name), or a plain TIFF the pictures' rules re-encode. Null: not a TIFF.
 * A TIFF-like raw with another mark (ORF's IIRO, RW2's IIU) and the other raws (CR3, RAF) are rawKind's.
 */
export function tiffKind(data: Buffer, name: string): 'dng' | 'raw' | 'tiff' | null {
  const t = tiffHeader(data)
  if (!t) {
    // A BigTIFF (43): re-encoded when sharp reads it, else refused; a raw by its name all the same
    const mark = data.toString('latin1', 0, 4)
    return mark === 'II+\0' || mark === 'MM\0+' ? (RAW_EXTENSIONS.test(name) ? 'raw' : 'tiff') : null
  }
  if (data.toString('latin1', 8, 10) === 'CR') return 'raw'
  let first: Entry[]
  try { first = ifd(data, t, t.u32(4)).entries } catch { return RAW_EXTENSIONS.test(name) ? 'raw' : 'tiff' }
  if (first.some((e) => e.tag === T.DNG_VERSION)) return 'dng'
  const sub = first.find((e) => e.tag === T.NEW_SUBFILE)
  if ((sub && (t.u32(sub.valueAt) & 1)) || first.some((e) => e.tag === T.SUB_IFDS) || RAW_EXTENSIONS.test(name)) return 'raw'
  return 'tiff'
}

/**
 * A raw that isn't TIFF-shaped by its first bytes: Canon's CR3, Fujifilm's RAF, Olympus's ORF, Panasonic's RW2, and
 * (0.9.19, part twelve) older ones: Canon's CRW (a CIFF heap), Sigma's X3F and Minolta's MRW.
 */
export function otherRaw(data: Buffer) {
  if (data.length >= 12 && data.toString('latin1', 4, 12) === 'ftypcrx ') return true
  if (data.toString('latin1', 0, 15) === 'FUJIFILMCCD-RAW') return true
  if (data.length >= 14 && data.toString('latin1', 0, 2) === 'II' && data.toString('latin1', 6, 14) === 'HEAPCCDR') return true
  const mark = data.toString('latin1', 0, 4)
  return mark === 'IIRO' || mark === 'IIRS' || mark === 'MMOR' || mark === 'IIU\0' || mark === 'FOVb' || mark === '\0MRM'
}

const JXL_BOX = Buffer.from('0000000c4a584c200d0a870a', 'hex')
const JP2_BOX = Buffer.from('0000000c6a5020200d0a870a', 'hex')
/**
 * A JPEG XL or a JPEG 2000 (0.9.19, part twelve), by its first bytes: redrawn where sharp decodes it, else refused, since
 * its Exif and XMP can't be taken out here.
 */
export function otherPicture(data: Buffer): 'jxl' | 'jp2' | null {
  if (data.length >= 12 && data.subarray(0, 12).equals(JXL_BOX)) return 'jxl'
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0x0a) return 'jxl'
  if (data.length >= 12 && data.subarray(0, 12).equals(JP2_BOX)) return 'jp2'
  if (data.length >= 4 && data.readUInt32BE(0) === 0xff4fff51) return 'jp2'
  return null
}

/** A DNG with its metadata zeroed in place (see the top of this file): a copy. */
export function zeroTiffMetadata(original: Buffer): Buffer {
  const data = Buffer.from(original)
  const t = tiffHeader(data) ?? fail('not a TIFF')
  const seen = new Set<number>()
  // The work bounded by the file's size (0.9.21): each value zeroed once and each strip or tile walked once, however many
  // entries or IFDs name it, and no more than twice the file's bytes zeroed and walked in all (one budget), so values or
  // strips that all point at one long run can't hold the server
  const walked = new Set<string>()
  let budget = 2 * data.length
  const zero = (from: number, to: number) => {
    const key = `z${from}:${to}`
    if (walked.has(key)) return
    walked.add(key)
    budget -= to - from
    if (budget < 0) fail('more to zero than twice its size')
    data.fill(0, from, to)
  }
  // IFDs to read, each queued once (0.9.21): a pointer to an IFD already queued is passed over, every pointer read costs
  // four bytes of the budget, and the queue is walked by its index, so entries listing the same IFDs again and again
  // can't hold the server. No real DNG has more than a few hundred entries in all: past 65,536 it's refused
  const queue: { at: number; gps: boolean }[] = []
  const queued = new Set<number>()
  const enqueue = (at: number, gps: boolean) => {
    budget -= 4
    if (budget < 0) fail('more IFD pointers than twice its size')
    if (!at || queued.has(at)) return
    queued.add(at)
    queue.push({ at, gps })
  }
  enqueue(t.u32(4), false)
  let entriesRead = 0
  for (let qi = 0; qi < queue.length; qi++) {
    const { at, gps } = queue[qi]!
    if (seen.has(at)) continue
    if (seen.size > 256) fail('too many IFDs')
    seen.add(at)
    const { entries, next } = ifd(data, t, at)
    entriesRead += entries.length
    if (entriesRead > 65_536) fail('more IFD entries than a picture has')
    if (gps) {
      // Every value of the GPS IFD, then the IFD itself emptied: no entries, no next
      for (const e of entries) zero(e.valueAt, e.valueAt + e.bytes)
      zero(at, at + 2 + entries.length * 12 + 4)
      continue
    }
    for (const e of entries) {
      if (e.tag === T.GPS) { for (const o of offsets(t, e)) enqueue(o, true); continue }
      if (e.tag === T.EXIF || e.tag === T.SUB_IFDS || e.tag === T.INTEROP) { for (const o of offsets(t, e)) enqueue(o, false); continue }
      if (ZEROED.has(e.tag)) zero(e.valueAt, e.valueAt + e.bytes)
    }
    // A JPEG picture in this IFD (a preview, compression 6 or 7): its own Exif, XMP and IPTC go too
    const compression = entries.find((e) => e.tag === COMPRESSION)
    if (compression && [6, 7].includes(t.u16(compression.valueAt))) {
      const pairs: [number, number][] = [[STRIP_OFFSETS, STRIP_BYTES], [TILE_OFFSETS, TILE_BYTES], [JPEG_AT, JPEG_LENGTH]]
      for (const [o, l] of pairs) {
        const oe = entries.find((e) => e.tag === o), le = entries.find((e) => e.tag === l)
        if (!oe || !le) continue
        // The same lists named again (another IFD's): walked once
        const lists = `${oe.valueAt}:${le.valueAt}:${oe.count}:${le.count}`
        if (walked.has(lists)) continue
        walked.add(lists)
        const starts = offsets(t, oe, 100_000), lengths = offsets(t, le, 100_000)
        for (let i = 0; i < Math.min(starts.length, lengths.length); i++) {
          if (starts[i]! + lengths[i]! > data.length) fail('a picture past the end')
          // Each strip read costs its eight bytes of the budget too
          budget -= 8
          if (budget < 0) fail('its previews walk past twice its size')
          const key = `${starts[i]}:${lengths[i]}`
          if (walked.has(key)) continue
          walked.add(key)
          budget -= zeroJpegMetadata(data, starts[i]!, starts[i]! + lengths[i]!)
          if (budget < 0) fail('its previews walk past twice its size')
        }
      }
    }
    if (next) enqueue(next, false)
  }
  return data
}

// ------------------------------------------------------------------ Photoshop (PSD, PSB)

// The image resources that carry metadata, zeroed where they lie (0.9.19, part twelve's second read): IPTC (1028, a
// place, people), a URL (1035), Exif (1058, 1059: a camera, its GPS), XMP (1060: a location, people, dates) and the
// IPTC's digest (1061). The rest (resolution, guides, layers, the picture) stays, so the file still opens.
const PSD_METADATA = new Set([1028, 1035, 1058, 1059, 1060, 1061])
const PSD_SIGNATURES = new Set(['8BIM', 'MeSa', 'AgHg', 'PHUT', 'DCSR'])

/** Whether a file is a Photoshop document (PSD, or a large one, PSB), by its first bytes. */
export const isPsd = (data: Buffer) => data.length >= 26 && data.toString('latin1', 0, 4) === '8BPS' && [1, 2].includes(data.readUInt16BE(4))

/** A PSD or PSB with its metadata resources zeroed in place: a copy. Throws when its resources don't parse. */
export function zeroPsdMetadata(original: Buffer): Buffer {
  const data = Buffer.from(original)
  if (!isPsd(data)) fail('not a Photoshop document')
  let at = 26
  if (at + 4 > data.length) fail('cut short')
  at += 4 + data.readUInt32BE(at) // the colour mode data
  if (at + 4 > data.length) fail('cut short')
  const length = data.readUInt32BE(at)
  at += 4
  const start = at, end = at + length
  if (end > data.length) fail('its image resources past the end')
  let count = 0
  while (at < end) {
    if (++count > 10_000) fail('too many image resources')
    if (at + 6 > end) fail('an image resource cut short')
    if (!PSD_SIGNATURES.has(data.toString('latin1', at, at + 4))) fail('an image resource without its signature')
    const id = data.readUInt16BE(at + 4)
    at += 6
    // Its name: a Pascal string, padded to an even length
    if (at >= end) fail('an image resource cut short')
    const nameLength = 1 + data[at]!
    at += nameLength + (nameLength % 2)
    if (at + 4 > end) fail('an image resource cut short')
    const size = data.readUInt32BE(at)
    at += 4
    if (at + size > end) fail('an image resource past its end')
    if (PSD_METADATA.has(id)) data.fill(0, at, at + size)
    at += size + (size % 2)
  }
  // What the resources don't hold (0.9.19, part twelve's last read): a placed or embedded photo (a smart object, its file
  // kept whole in the layers: lnk2, lnk3, lnkD, lnkE) or any other Exif, XMP or IPTC outside them. Its metadata can't be
  // reached without rewriting the layers, so the file is refused
  // (an IPTC resource's own header, 8BIM 04 04, belongs in the resources: looked for only outside them)
  const rest = Buffer.concat([data.subarray(0, start), data.subarray(end)])
  if (PSD_LEFTOVERS.some((m) => data.includes(m)) || rest.includes(PSD_IPTC)) throw new MetadataNotRemovable('placed', 'a placed or embedded photo with its own metadata')
  return data
}

const PSD_IPTC = Buffer.concat([Buffer.from('8BIM'), Buffer.from([4, 4])])
const PSD_LEFTOVERS = [
  Buffer.from('Exif\0\0', 'latin1'), Buffer.from('<x:xmpmeta'), Buffer.from('http://ns.adobe.com/xap/1.0/'),
  ...['lnk2', 'lnk3', 'lnkD', 'lnkE'].flatMap((k) => [Buffer.from(`8BIM${k}`), Buffer.from(`8B64${k}`)]),
]
