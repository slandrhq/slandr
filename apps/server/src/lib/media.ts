import { randomBytes } from 'node:crypto'
import sharp, { type Metadata, type Sharp } from 'sharp'
import type { FastifyBaseLogger, FastifyInstance } from 'fastify'
import { getStorage } from './storage.js'
import { FILLED_IN_LATER, inEnglish, tk, type Translate } from '@slandr/shared'
import { Refusal } from './i18n.js'
import { pictureFormat, webPicture } from './pictureBytes.js'

/** The most any kind of image may be uploaded at (banners, GIFs); each kind has its own below. */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
const ACCEPTED = new Set(['jpeg', 'png', 'gif', 'webp'])

/** Why an image can't be kept (0.9.20: a Refusal, said in the uploader's words where it's sent; its English in .message) */
export class ImageError extends Refusal {}

/**
 * What each kind of image becomes (0.7.7). Stills are re-encoded at the
 * first size; animated ones (GIFs, animated WebP) stay animated at the
 * second, within a running time and a stored size, re-encoded at lower
 * quality before being refused.
 */
export type ImageKind = 'avatar' | 'icon' | 'banner' | 'serverBanner' | 'emoji' | 'gif' | 'badge'
const SPEC: Record<ImageKind, {
  upload: number; size: [number, number]; animSize: [number, number]; fit: 'cover' | 'inside'; stored: number; seconds: number
  /** Kept still whatever was sent (a GIF's first frame), and cut to a circle (transparent outside it) */
  still?: true; circle?: true
}> = {
  avatar: { upload: 8 << 20, size: [512, 512], animSize: [256, 256], fit: 'cover', stored: 1 << 20, seconds: 10 },
  icon: { upload: 8 << 20, size: [512, 512], animSize: [256, 256], fit: 'cover', stored: 1 << 20, seconds: 10 },
  banner: { upload: 10 << 20, size: [960, 384], animSize: [960, 384], fit: 'cover', stored: 3 << 20, seconds: 10 },
  // A server's banner (0.9.18): one 3 : 1 crop, shown whole on its page, its cards and its channel list; the profile banner's rules otherwise
  serverBanner: { upload: 10 << 20, size: [1500, 500], animSize: [960, 320], fit: 'cover', stored: 3 << 20, seconds: 10 },
  emoji: { upload: 1 << 20, size: [128, 128], animSize: [128, 128], fit: 'inside', stored: 256 << 10, seconds: 5 },
  gif: { upload: 10 << 20, size: [480, 480], animSize: [480, 480], fit: 'inside', stored: 3 << 20, seconds: 10 },
  // A badge's picture (0.9.19, part nine): the emoji's upload, kept still and round, at 160 px (a 72 px badge on a 2x screen)
  badge: { upload: 1 << 20, size: [160, 160], animSize: [160, 160], fit: 'cover', stored: 256 << 10, seconds: 5, still: true, circle: true },
}
/** Each kind's limits said whole (0.9.20): its upload's size, how long it may move, how large it may be kept */
const LIMIT_WORDS: Record<ImageKind, { upload: string; moves: string; kept: string }> = {
  avatar: { upload: tk('Avatars can be up to {{size}}.', FILLED_IN_LATER), moves: tk('That GIF runs for {{seconds}} seconds. Avatars can move for up to {{most}} seconds.', FILLED_IN_LATER), kept: tk('That animation is too heavy to keep. Avatars can be about {{size}} once saved: try a shorter or smaller one.', FILLED_IN_LATER) },
  icon: { upload: tk('Server icons can be up to {{size}}.', FILLED_IN_LATER), moves: tk('That GIF runs for {{seconds}} seconds. Server icons can move for up to {{most}} seconds.', FILLED_IN_LATER), kept: tk('That animation is too heavy to keep. Server icons can be about {{size}} once saved: try a shorter or smaller one.', FILLED_IN_LATER) },
  banner: { upload: tk('Banners can be up to {{size}}.', FILLED_IN_LATER), moves: tk('That GIF runs for {{seconds}} seconds. Banners can move for up to {{most}} seconds.', FILLED_IN_LATER), kept: tk('That animation is too heavy to keep. Banners can be about {{size}} once saved: try a shorter or smaller one.', FILLED_IN_LATER) },
  serverBanner: { upload: tk('Banners can be up to {{size}}.', FILLED_IN_LATER), moves: tk('That GIF runs for {{seconds}} seconds. Banners can move for up to {{most}} seconds.', FILLED_IN_LATER), kept: tk('That animation is too heavy to keep. Banners can be about {{size}} once saved: try a shorter or smaller one.', FILLED_IN_LATER) },
  emoji: { upload: tk('Emoji can be up to {{size}}.', FILLED_IN_LATER), moves: tk('That GIF runs for {{seconds}} seconds. Emoji can move for up to {{most}} seconds.', FILLED_IN_LATER), kept: tk('That animation is too heavy to keep. Emoji can be about {{size}} once saved: try a shorter or smaller one.', FILLED_IN_LATER) },
  gif: { upload: tk('GIFs can be up to {{size}}.', FILLED_IN_LATER), moves: tk('That GIF runs for {{seconds}} seconds. GIFs can move for up to {{most}} seconds.', FILLED_IN_LATER), kept: tk('That animation is too heavy to keep. GIFs can be about {{size}} once saved: try a shorter or smaller one.', FILLED_IN_LATER) },
  badge: { upload: tk('Badge pictures can be up to {{size}}.', FILLED_IN_LATER), moves: tk('That GIF runs for {{seconds}} seconds. Badge pictures can move for up to {{most}} seconds.', FILLED_IN_LATER), kept: tk('That animation is too heavy to keep. Badge pictures can be about {{size}} once saved: try a shorter or smaller one.', FILLED_IN_LATER) },
}
export const uploadLimit = (kind: ImageKind) => SPEC[kind].upload
const mb = (n: number) => `${Math.round(n / 1024 / 1024 * 10) / 10} MB`
/** How large an upload of a kind may be, a whole sentence in the asker's words (0.9.20) */
export const tooLarge = (kind: ImageKind, t: Translate = inEnglish) => t(LIMIT_WORDS[kind].upload, { size: mb(SPEC[kind].upload).replace('.0 ', ' ') })

/** A crop of the source image, as fractions of its width and height (from the crop dialog). */
export interface Crop { x: number; y: number; w: number; h: number }
export function parseCrop(value: unknown): Crop | null {
  if (typeof value !== 'string' || !value) return null
  try {
    const c = JSON.parse(value) as Crop
    const ok = [c.x, c.y, c.w, c.h].every((n) => typeof n === 'number' && Number.isFinite(n)) && c.w > 0 && c.h > 0
    return ok ? { x: Math.max(0, Math.min(1, c.x)), y: Math.max(0, Math.min(1, c.y)), w: Math.min(1, c.w), h: Math.min(1, c.h) } : null
  } catch { return null }
}

export interface Processed { data: Buffer; still: Buffer | null; animated: boolean; width: number; height: number }

/**
 * Re-encode an uploaded image as WebP (5.3, 0.7.7). Decoding it for real (not
 * trusting the name or type header) rejects anything that isn't an image;
 * re-encoding drops all metadata (location, camera). An animated GIF or WebP
 * stays animated, with a still of its first frame beside it for people who
 * turned animation off.
 */
export async function processImage(input: Buffer, kind: ImageKind, crop: Crop | null = null): Promise<Processed> {
  const spec = SPEC[kind]
  // Only a JPEG, PNG, GIF or WebP by its first bytes reaches sharp (0.9.21, lib/pictureBytes.ts): an SVG never does
  // A picture of another kind (HEIC, AVIF, TIFF) gets the shorter answer it always had
  if (!webPicture(input)) throw new ImageError(pictureFormat(input) ? tk('Try a JPG, PNG, GIF or WebP.') : tk('That file is not an image. Try a JPG, PNG, GIF or WebP.'))
  let meta: Metadata
  try {
    meta = await sharp(input, { animated: true }).metadata()
  } catch {
    throw new ImageError(tk('That file is not an image. Try a JPG, PNG, GIF or WebP.'))
  }
  if (!meta.format || !ACCEPTED.has(meta.format)) throw new ImageError(tk('Try a JPG, PNG, GIF or WebP.'))
  const pages = meta.pages ?? 1
  // A kind kept still takes the first frame of a moving one
  const animated = pages > 1 && !spec.still
  const width = meta.width ?? 0, pageHeight = meta.pageHeight ?? meta.height ?? 0
  if (!width || !pageHeight) throw new ImageError(tk('That image couldn’t be read. Try another one.'))
  if (animated) {
    const seconds = (meta.delay ?? []).reduce((a: number, d: number) => a + (d || 100), 0) / 1000
    if (seconds > spec.seconds + 0.05) {
      throw new ImageError(LIMIT_WORDS[kind].moves, { seconds: Math.round(seconds), most: spec.seconds })
    }
  }
  const region = crop && {
    left: Math.round(crop.x * width), top: Math.round(crop.y * pageHeight),
    width: Math.max(1, Math.min(width - Math.round(crop.x * width), Math.round(crop.w * width))),
    height: Math.max(1, Math.min(pageHeight - Math.round(crop.y * pageHeight), Math.round(crop.h * pageHeight))),
  }
  const shape = (s: Sharp, [w, h]: [number, number]) => {
    let out = s
    if (region) out = out.extract(region)
    return out.resize(w, h, { fit: spec.fit, withoutEnlargement: spec.fit === 'inside' })
  }
  // A circle's corners are cut away (transparent): the mask keeps only what lies inside it
  const round = (s: Sharp) => (spec.circle
    ? s.ensureAlpha().composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${spec.size[0]}" height="${spec.size[1]}"><circle cx="${spec.size[0] / 2}" cy="${spec.size[1] / 2}" r="${Math.min(...spec.size) / 2}"/></svg>`), blend: 'dest-in' }])
    : s)
  const stillOf = () => round(shape(sharp(input, { pages: 1 }).rotate(), spec.size)).webp({ quality: 85 }).toBuffer({ resolveWithObject: true })

  if (!animated) {
    const { data, info } = await stillOf()
    return { data, still: null, animated: false, width: info.width, height: info.height }
  }
  // Animated: lower the quality until it fits, then give up.
  for (const quality of [80, 65, 50, 35]) {
    const { data, info } = await shape(sharp(input, { animated: true }), spec.animSize).webp({ quality, effort: 4, loop: 0 }).toBuffer({ resolveWithObject: true })
    if (data.length <= spec.stored) {
      const still = (await stillOf()).data
      return { data, still, animated: true, width: info.width, height: info.pageHeight ?? info.height }
    }
  }
  throw new ImageError(LIMIT_WORDS[kind].kept, { size: mb(spec.stored) })
}

/**
 * A preview image for shared links (0.9.18: the front page's, a public server's): one 1.91 : 1 crop, the shape link
 * previews use, kept as a 1200 × 630 JPEG (what every app reads), still (a GIF's first frame). Too small to show large
 * is refused.
 */
export const PREVIEW_SIZE = [1200, 630] as const
export const PREVIEW_MIN = [600, 315] as const
export async function processPreview(input: Buffer, crop: Crop | null): Promise<Processed> {
  if (!webPicture(input)) throw new ImageError(pictureFormat(input) ? tk('Try a JPG, PNG or WebP.') : tk('That file is not an image. Try a JPG, PNG or WebP.'))
  let meta: Metadata
  try {
    meta = await sharp(input, { pages: 1 }).metadata()
  } catch {
    throw new ImageError(tk('That file is not an image. Try a JPG, PNG or WebP.'))
  }
  if (!meta.format || !ACCEPTED.has(meta.format)) throw new ImageError(tk('Try a JPG, PNG or WebP.'))
  const width = meta.width ?? 0, height = meta.pageHeight ?? meta.height ?? 0
  const region = crop ? {
    left: Math.round(crop.x * width), top: Math.round(crop.y * height),
    width: Math.max(1, Math.min(width - Math.round(crop.x * width), Math.round(crop.w * width))),
    height: Math.max(1, Math.min(height - Math.round(crop.y * height), Math.round(crop.h * height))),
  } : null
  const [w, h] = region ? [region.width, region.height] : [width, height]
  if (w < PREVIEW_MIN[0] || h < PREVIEW_MIN[1]) throw new ImageError(tk('That picture is {{width}} × {{height}} pixels. A preview image needs at least {{minWidth}} × {{minHeight}}; {{bestWidth}} × {{bestHeight}} shows large in most apps.', FILLED_IN_LATER), { width: w, height: h, minWidth: PREVIEW_MIN[0], minHeight: PREVIEW_MIN[1], bestWidth: PREVIEW_SIZE[0], bestHeight: PREVIEW_SIZE[1] })
  let out = sharp(input, { pages: 1 }).rotate()
  if (region) out = out.extract(region)
  const { data, info } = await out.resize(PREVIEW_SIZE[0], PREVIEW_SIZE[1], { fit: 'cover' }).flatten({ background: '#ffffff' }).jpeg({ quality: 86, mozjpeg: true }).toBuffer({ resolveWithObject: true })
  return { data, still: null, animated: false, width: info.width, height: info.height }
}

/** The old name, still used where only a square still image makes sense. */
export async function toSquareWebp(input: Buffer) {
  return (await processImage(input, 'avatar')).data
}

// Stored as <kind>/<owner id>/<random>.webp (animated: <random>.anim.webp,
// with its first frame at <random>.webp) and served at /media/<key>. A new
// name per upload means a changed image never shows a cached old one.
// Two kinds are not WebP (0.9.18), for the apps that read them in shared links: a preview image an Admin or Principal
// uploaded, sharing/<instance or server>/<random>.jpg, and the card a server draws itself, cards/<server>/<random>.png
// (lib/serverCard.ts). And (0.9.19) a public server's tour video, tours/<server>/<random>.mp4 or .webm, with its poster
// beside it, tours/<server>/<random>.webp (routes/serverTours), served in byte ranges.
// And (0.9.19) badges' pictures, badges/<server or 'instance'>/<random>.webp.
export type MediaKind = 'avatars' | 'icons' | 'banners' | 'emoji' | 'gifs' | 'badges'
const KEY = /^(?:(avatars|icons|banners|emoji|gifs|badges)\/[A-Za-z0-9_-]+\/[a-f0-9]{32}(\.anim)?\.webp|sharing\/[A-Za-z0-9_-]+\/[a-f0-9]{32}\.jpg|cards\/[A-Za-z0-9_-]+\/[a-f0-9]{32}\.png|tours\/[A-Za-z0-9_-]+\/[a-f0-9]{32}\.(?:mp4|webm|webp))$/
/** What a stored picture (or, since 0.9.19, a tour video) is served as */
export const mediaType = (key: string) => (key.endsWith('.png') ? 'image/png' : key.endsWith('.jpg') ? 'image/jpeg' : key.endsWith('.mp4') ? 'video/mp4' : key.endsWith('.webm') ? 'video/webm' : 'image/webp')
/** A tour video's key (0.9.19): served in byte ranges, so skipping ahead doesn't wait for the whole file */
export const isVideoKey = (key: string) => KEY.test(key) && /\.(?:mp4|webm)$/.test(key)

/** A preview image for shared links, stored as sharing/<owner>/<random>.jpg */
export async function storePreview(fastify: FastifyInstance, ownerId: string, image: Processed) {
  const name = `sharing/${ownerId}/${randomBytes(16).toString('hex')}.jpg`
  await fastify.storage.put(name, image.data, 'image/jpeg')
  return `/media/${name}`
}

export async function storeImage(fastify: FastifyInstance, kind: MediaKind, ownerId: string, image: Buffer | Processed) {
  const p: Processed = Buffer.isBuffer(image) ? { data: image, still: null, animated: false, width: 0, height: 0 } : image
  const name = `${kind}/${ownerId}/${randomBytes(16).toString('hex')}`
  if (p.animated && p.still) await fastify.storage.put(`${name}.webp`, p.still, 'image/webp')
  // An animation that can't be written (a full disk, 0.9.18) takes its still with it
  await fastify.storage.put(`${name}${p.animated ? '.anim' : ''}.webp`, p.data, 'image/webp').catch(async (err) => {
    if (p.animated && p.still) await fastify.storage.remove(`${name}.webp`).catch(() => {})
    throw err
  })
  return `/media/${name}${p.animated ? '.anim' : ''}.webp`
}

/** Remove an image we stored (and an animated one's still); ignores anything that isn't one of ours. */
export async function deleteImage(fastify: { log: FastifyBaseLogger } | null, url: string | null | undefined) {
  const key = url?.startsWith('/media/') ? url.slice('/media/'.length) : null
  if (!key || !KEY.test(key)) return
  const keys = key.endsWith('.anim.webp') ? [key, key.replace(/\.anim\.webp$/, '.webp')] : [key]
  for (const k of keys) await getStorage().remove(k).catch((err) => fastify?.log.warn({ err, key: k }, 'could not delete image'))
}

export const isMediaKey = (key: string) => KEY.test(key)
