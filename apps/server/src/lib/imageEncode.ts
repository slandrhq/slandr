import { cpus } from 'node:os'
import sharp from 'sharp'
import { AUDIO_BRANDS, IMAGE_BRANDS, VIDEO_TYPES, VideoNotReady, majorBrand, prepareVideo, sniffOtherVideo, sniffVideo, stripVideo, videoToolsAvailable } from './video.js'
import { MetadataNotRemovable, isPsd, otherPicture, otherRaw, tiffKind, zeroHeifMetadata, zeroPsdMetadata, zeroTiffMetadata } from './pictureMeta.js'
import { config } from '../config.js'
import { pictureFormat } from './pictureBytes.js'
import { tk } from '@slandr/shared'
import { Refusal } from './i18n.js'

/*
 * An upload, read and re-encoded (3.18, 3.19; moved here from lib/attachments.ts in 0.9.18). Images (JPEG, PNG, GIF,
 * WebP, recognised by decoding them, not by their name) become WebP: that drops location and camera data and anything
 * hidden in the file, applies the camera's orientation, keeps GIF animation, and caps the size at 4096 px. Large ones
 * also get a 1280 px copy to show in the message. Every other file is kept byte for byte.
 *
 * A PNG is kept lossless (0.9.18): every pixel's colour, at 8 bits a channel (a 16-bit PNG comes out 8-bit), as lossless
 * WebP. That costs several times a lossy encode's CPU and memory (a 6000 × 4000 PNG: about 5 s and 700 MB), so lossless
 * encodes take turns, one at a time unless LOSSLESS_ENCODES says more (never more than the cores but one). A JPEG stays
 * lossy at 85, a GIF or an animated WebP as it was, and the 1280 px copy is lossy for all.
 */

const LANES = Math.max(1, Math.min(Number(process.env.LOSSLESS_ENCODES) || 1, cpus().length - 1))
/** Lossless encodes one person may have waiting for a lane at once */
export const LOSSLESS_WAITING_MAX = 3
/** How long one waits for a lane before its picture is kept lossy instead, well inside a proxy's time for the request */
const WAIT_MS = Number(process.env.LOSSLESS_WAIT_MS) || 120_000

/** Too many of one person's uploads waiting already: try again in a moment. `what` says whose turn they wait for. */
export class LaneFull extends Error {
  constructor(readonly what: 'pictures' | 'videos' = 'pictures') { super(what) }
}
/** The upload was given up (the request went away, or the file was removed) while it waited. */
export class LaneAbandoned extends Error {}

/**
 * Work that takes turns: at most `lanes` at once, the rest waiting in order. Waiting past `waitMs` it isn't run: `null`
 * comes back. A person with `waitingMax` waiting already is turned away (LaneFull); one whose request is aborted while
 * it waits leaves the queue (LaneAbandoned).
 */
function makeLane(o: { lanes: number; waitingMax: number; waitMs: number; what: 'pictures' | 'videos' }) {
  let active = 0, peak = 0
  const waiting: { owner: string | null; go: () => void }[] = []
  const waitingFor = (owner: string | null) => (owner ? waiting.filter((w) => w.owner === owner).length : 0)
  async function run<T>(work: () => Promise<T>, p: { owner?: string | null; signal?: AbortSignal; waitMs?: number } = {}): Promise<T | null> {
    const owner = p.owner ?? null
    if (p.signal?.aborted) throw new LaneAbandoned()
    if (active >= o.lanes) {
      if (waitingFor(owner) >= o.waitingMax) throw new LaneFull(o.what)
      const turn = await new Promise<'go' | 'late' | 'gone'>((settle) => {
        const entry = { owner, go: () => { done(); settle('go') } }
        const leave = (why: 'late' | 'gone') => { const i = waiting.indexOf(entry); if (i >= 0) waiting.splice(i, 1); done(); settle(why) }
        // No time limit at all (an import's videos: Infinity), else leave the queue when it's up
        const ms = p.waitMs ?? o.waitMs
        const timer = Number.isFinite(ms) ? setTimeout(() => leave('late'), ms) : undefined
        const onAbort = () => leave('gone')
        const done = () => { clearTimeout(timer); p.signal?.removeEventListener('abort', onAbort) }
        p.signal?.addEventListener('abort', onAbort)
        waiting.push(entry)
      })
      if (turn === 'gone') throw new LaneAbandoned()
      if (turn === 'late') return null
    }
    active++
    peak = Math.max(peak, active)
    try { return await work() } finally {
      active--
      waiting.shift()?.go()
    }
  }
  return { run, peak: () => peak }
}

const lossless = makeLane({ lanes: LANES, waitingMax: LOSSLESS_WAITING_MAX, waitMs: WAIT_MS, what: 'pictures' })
/**
 * Runs a lossless encode when a lane is free. Waiting past WAIT_MS it isn't run: `null` comes back, and the caller keeps
 * the picture lossy.
 */
export const losslessLane = lossless.run
/** The most lossless encodes that ran at once (tests), and the lanes there are. */
export const losslessPeak = () => ({ peak: lossless.peak(), lanes: LANES })

/*
 * Videos (0.9.18, lib/video.ts) take turns too: copying one and taking its cover is ffmpeg's work, one at a time unless
 * VIDEO_PREPARES says more (never more than the cores but one), three of one person's waiting at most. One that waits
 * past VIDEO_WAIT_MS, or past VIDEO_BUDGET_MS all told, is kept as a file instead, saying why.
 */
export const VIDEO_LANES = Math.max(1, Math.min(Number(process.env.VIDEO_PREPARES) || 1, cpus().length - 1))
export const VIDEO_WAITING_MAX = 3
const VIDEO_WAIT_MS = Number(process.env.VIDEO_WAIT_MS) || 120_000
const videos = makeLane({ lanes: VIDEO_LANES, waitingMax: VIDEO_WAITING_MAX, waitMs: VIDEO_WAIT_MS, what: 'videos' })
/**
 * All a video may take, its wait for a turn included, before it's kept as a file instead (VIDEO_BUDGET_MS): inside a
 * proxy's time for the request (nginx gives uploads 300 s), so an upload never ends in a 504
 */
const VIDEO_BUDGET_MS = Number(process.env.VIDEO_BUDGET_MS) || 240_000
export const videoLane = videos.run
export const videoPeak = () => ({ peak: videos.peak(), lanes: VIDEO_LANES })

/**
 * A video that can't be copied without its metadata now (0.9.19, part ten): ffmpeg isn't there ('tools'), or the server
 * was too busy to get it ready within its time ('busy'). Refused, never kept as it came (its location and camera data
 * with it), where it used to be kept as a file; the routes answer 503 with the message.
 */
export class VideoUnavailable extends Refusal {
  // `audio`: an audio-only file (an M4A, 0.9.19 part twelve), copied the same way, and said so
  constructor(readonly why: 'tools' | 'busy', audio = false) { super(audio ? tk('Audio files can’t be accepted right now: try again in a moment.') : tk('Videos can’t be accepted right now: try again in a moment.')) }
}

/**
 * A picture whose metadata can't be taken out (0.9.19, part eleven): a camera's raw other than a DNG (its maker notes
 * are needed to read it), or a HEIC or DNG that doesn't parse. Refused (422), never kept as it came.
 */
export class PictureUnkeepable extends Refusal {
  // 'placed' (0.9.19, part twelve): a Photoshop file holding placed or embedded photos, whose own metadata can't be reached
  constructor(readonly why: 'raw' | 'unreadable' | 'placed') {
    super(why === 'raw'
      ? tk('Raw camera files can’t be kept here without their location and camera details. Send it as a DNG, or export a JPEG or PNG, then send it.')
      : why === 'placed'
        ? tk('This Photoshop file holds placed photos with their location or camera data. Flatten it or export it as a picture first.')
        : tk('That picture can’t be read here, so it can’t be kept without its location and camera details. Export it as JPEG or PNG, then send it.'))
  }
}
/** Its refusal's code: PICTURE_RAW, PICTURE_PLACED or PICTURE_UNREADABLE. */
export const unkeepableCode = (e: PictureUnkeepable) => (e.why === 'raw' ? 'PICTURE_RAW' : e.why === 'placed' ? 'PICTURE_PLACED' : 'PICTURE_UNREADABLE')

/** A video ffmpeg can't read as what its first bytes say (0.9.19): refused (422), since its metadata can't be taken out. */
export class VideoUnreadable extends Refusal {
  constructor() { super(tk('That video can’t be read here, so it can’t be kept without its location and camera details. Export it again as MP4 or WebM, then send it.')) }
}

// The integration tests (VIDEO_TEST_ENDPOINTS, on outside production): Redis stands in for ffmpeg missing ('off') or a
// turn that never comes in time ('busy': for the queue, 0.9.19 part twelve, its room used up), under
// slandr:test:video-lane; and for the queue, 'hold' (nothing taken from it) and 'cutoff' (every step cut off)
const TEST_LANE_KEY = 'slandr:test:video-lane'
let testRedis: { get(key: string): Promise<string | null> } | null = null
export function useVideoTestLane(redis: NonNullable<typeof testRedis>) {
  if (config.VIDEO_TEST_ENDPOINTS === 'on') testRedis = redis
}
/** What the tests stand in for now, if anything (never outside them). */
export async function videoTestFlag(): Promise<'off' | 'busy' | 'hold' | 'cutoff' | null> {
  const v = testRedis ? await testRedis.get(TEST_LANE_KEY).catch(() => null) : null
  return v === 'off' || v === 'busy' || v === 'hold' || v === 'cutoff' ? v : null
}
async function testLane() {
  const v = await videoTestFlag()
  return v === 'off' || v === 'busy' ? v : null
}

/** Whether videos can be got ready here: ffmpeg and ffprobe found (and, in the tests, not stood in for as missing). */
export async function videoToolsReady() {
  return (await testLane()) !== 'off' && (await videoToolsAvailable())
}

// Re-encoded, which leaves their metadata behind: AVIF (sharp's 'heif', when it decodes) and TIFF since 0.9.19, part eleven;
// JPEG XL and JPEG 2000 where sharp decodes them (part twelve; else refused)
const IMAGE_FORMATS = new Set(['jpeg', 'png', 'gif', 'webp', 'heif', 'tiff', 'jxl', 'jp2'])
const MAX_SIDE = 4096
const PREVIEW_SIDE = 1280
// Refuse images that would take too much memory to decode (a "decompression bomb").
const MAX_PIXELS = 64_000_000

export interface Processed {
  data: Buffer
  preview: Buffer | null
  contentType: string
  filename: string
  width: number | null
  height: number | null
  // A PNG kept lossy after all (0.9.18): it waited too long for a lossless encode
  lossy?: boolean
  // A video's length (0.9.18); its preview is its cover
  durationMs?: number
  // A video's copy is a file on disk, not read into memory (0.9.18): `data` is empty, `path` and `bytes` are it, and
  // release() takes the work folder away (storeUpload does, once it's stored)
  path?: string
  bytes?: number
  release?: () => Promise<void>
}

/** How big what's to be stored is. */
export const sizeOf = (p: Processed) => p.bytes ?? p.data.length

/** A file name safe to show and to offer as a download name. */
export function cleanFilename(name: string | undefined): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? ''
  // eslint-disable-next-line no-control-regex
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/^\.+/, '').trim().slice(0, 180)
  return clean || 'file'
}

export const withExtension = (name: string, ext: string) => (name.includes('.') ? name.replace(/\.[^.]*$/, `.${ext}`) : `${name}.${ext}`)

/** What a declared type says, if it looks like a type at all (for the file card's label). */
function declaredType(type: string | undefined) {
  const t = type?.toLowerCase()
  // Only files we decoded ourselves are images.
  return t && !t.startsWith('image/') && /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/.test(t) ? t : 'application/octet-stream' // i18n-english: a media type
}

/** An upload, ready to store. */
/** `lane`: whose upload it is, and its request's signal, for a PNG's turn at a lossless encode. */
export async function processUpload(data: Buffer, filename: string | undefined, mimetype: string | undefined, lane: { owner?: string | null; signal?: AbortSignal; waitMs?: number; maxBytes?: number; budgetMs?: number } = {}): Promise<Processed> {
  const name = cleanFilename(filename)
  // An MP4 or a WebM, by its first bytes: copied without its metadata, with a cover (lib/video.ts), in its turn. One that
  // isn't playable here, and (0.9.19) a QuickTime .mov, a 3GP, any other ISO media video (XAVC, CMAF, F4V), a Matroska
  // .mkv, an AVI, an MPEG transport stream (.ts, .mts, .m2ts), a WMV and an FLV, is a download, copied without its
  // metadata all the same. One that can't be copied now, with ffmpeg missing, the server too busy to get it ready in
  // its time or a step cut off, is refused, and so is one ffmpeg can't read: never kept as it came, metadata and all.
  const kind = sniffVideo(data)
  const other = kind ? null : sniffOtherVideo(data)
  if (kind || other) {
    const audio = AUDIO_BRANDS.has(majorBrand(data) ?? '')
    if (!(await videoToolsReady())) throw new VideoUnavailable('tools', audio)
    const budget = lane.budgetMs ?? VIDEO_BUDGET_MS
    const deadline = Number.isFinite(budget) ? AbortSignal.timeout(budget) : null
    const signal = deadline && lane.signal ? AbortSignal.any([lane.signal, deadline]) : deadline ?? lane.signal
    // Its turn waited for within the budget; with no budget (an import), as long as it takes
    const waitMs = Number.isFinite(budget) ? Math.min(budget, lane.waitMs ?? VIDEO_WAIT_MS) : (lane.waitMs ?? Infinity)
    try {
      const maxBytes = lane.maxBytes ?? data.length * 2
      const turn = await testLane() === 'busy' ? null
        : await videos.run(async () => ({ ready: kind ? await prepareVideo(data, kind, { signal, maxBytes }) : await stripVideo(data, other!, { signal, maxBytes }) }), { owner: lane.owner, signal: lane.signal, waitMs })
      if (!turn) throw new VideoUnavailable('busy', audio)
      const r = turn.ready
      // A download, its metadata gone
      if (r.kind === 'stripped') {
        const keeps = (r.keeps ?? [r.extension]).some((e) => name.toLowerCase().endsWith(`.${e}`))
        return { data: Buffer.alloc(0), path: r.path, bytes: r.bytes, release: r.release, preview: null, contentType: r.contentType, filename: keeps ? name : withExtension(name, r.extension), width: null, height: null }
      }
      return { data: Buffer.alloc(0), path: r.path, bytes: r.bytes, release: r.release, preview: r.cover, contentType: VIDEO_TYPES[r.kind], filename: withExtension(name, r.kind), width: r.width, height: r.height, durationMs: r.durationMs }
    } catch (err) {
      // Its time ran out (not the request's going away), or a step was cut off
      if (err instanceof VideoNotReady) throw err.why === 'busy' ? new VideoUnavailable('busy', audio) : new VideoUnreadable()
      if (!(err instanceof VideoUnavailable) && deadline?.aborted && !lane.signal?.aborted) throw new VideoUnavailable('busy', audio)
      throw err
    }
  }
  // Pictures that keep their metadata where sharp can't re-encode them (0.9.19, part eleven, lib/pictureMeta.ts): a raw
  // is refused unless it's a DNG, whose metadata is zeroed where it lies; a HEIC's (or an AVIF sharp can't decode) too
  const asFile = (bytes: Buffer): Processed => ({ data: bytes, preview: null, contentType: declaredType(mimetype), filename: name, width: null, height: null })
  // Anything a parser throws on a crafted file (a RangeError past its end, 0.9.19 part twelve) is a picture that can't be
  // read: refused, and an import skips it rather than stopping
  const unkeepable = (err: unknown) => new PictureUnkeepable(err instanceof MetadataNotRemovable ? err.why : 'unreadable')
  let tiff: ReturnType<typeof tiffKind>
  try { tiff = tiffKind(data, name) } catch (err) { throw unkeepable(err) }
  if (tiff === 'raw' || otherRaw(data)) throw new PictureUnkeepable('raw')
  // A Photoshop document (0.9.19, part twelve): a file, its Exif, XMP and IPTC zeroed where they lie
  if (isPsd(data)) { try { return asFile(zeroPsdMetadata(data)) } catch (err) { throw unkeepable(err) } }
  if (tiff === 'dng') { try { return asFile(zeroTiffMetadata(data)) } catch (err) { throw unkeepable(err) } }
  // Only a picture's own first bytes reach sharp (0.9.21, lib/pictureBytes.ts): anything else (an SVG among them) is a
  // file, as it always was, never parsed by libvips first
  if (!pictureFormat(data)) return asFile(data)
  const heif = IMAGE_BRANDS.has(majorBrand(data) ?? '')
  let format: string | undefined
  let pages = 1
  try {
    const meta = await sharp(data, { limitInputPixels: MAX_PIXELS }).metadata()
    format = meta.format
    pages = meta.pages ?? 1
  } catch {
    format = undefined
  }
  // A TIFF sharp can't read: never kept as it came
  if (tiff === 'tiff' && format !== 'tiff') throw new PictureUnkeepable('unreadable')
  if (!format || !IMAGE_FORMATS.has(format)) {
    if (heif) { try { return asFile(zeroHeifMetadata(data)) } catch (err) { throw unkeepable(err) } }
    // A JPEG XL or JPEG 2000 sharp can't decode here (0.9.19, part twelve): its metadata can't be taken out, so it's refused
    if (otherPicture(data)) throw new PictureUnkeepable('unreadable')
    return asFile(data)
  }
  if (format === 'heif') {
    // An AVIF sharp decodes is re-encoded below; a HEIC (no decoder here) is kept with its metadata zeroed
    const decodes = await sharp(data, { limitInputPixels: MAX_PIXELS }).resize(16, 16, { fit: 'inside' }).toBuffer().then(() => true, () => false)
    if (!decodes) { try { return asFile(zeroHeifMetadata(data)) } catch (err) { throw unkeepable(err) } }
  }
  const animated = pages > 1 && (format === 'gif' || format === 'webp')
  const encode = (side: number, lossless = false) => sharp(data, { animated, limitInputPixels: MAX_PIXELS })
    .rotate()
    .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
    // Lossless at effort 1: the same size as effort 4 within a fraction of a percent (a 6000 × 4000 photo and a
    // screenshot, measured 2026-10-20), a little faster; effort 0 is up to four times larger
    .webp(lossless ? { lossless: true, effort: 1 } : { quality: 85, effort: 4 })
    .toBuffer({ resolveWithObject: true })
  // A PNG's lossless encode costs several times a photo's CPU and memory: they take turns (losslessLane)
  // A TIFF is kept lossless as a PNG is (0.9.19, part eleven)
  const lossless = format === 'png' || format === 'tiff'
  const kept = lossless ? await losslessLane(() => encode(MAX_SIDE, true), lane) : null
  const full = kept ?? await encode(MAX_SIDE)
  const lossy = lossless && !kept
  const width = full.info.width
  // An animated image's height is all frames stacked; one frame is what's shown.
  const height = animated ? Math.round(full.info.height / Math.max(1, full.info.pages ?? pages)) : full.info.height
  const preview = Math.max(width, height) > PREVIEW_SIDE ? (await encode(PREVIEW_SIDE)).data : null
  return { data: full.data, preview, contentType: 'image/webp', filename: withExtension(name, 'webp'), width, height, ...(lossy && { lossy: true }) }
}
