import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Readable } from 'node:stream'
import sharp, { type OverlayOptions } from 'sharp'
import { and, eq, isNull } from 'drizzle-orm'
import type { FastifyBaseLogger } from 'fastify'
import { bannerSvg, graphemes, serverColor, serverInitials, type BannerDesign } from '@slandr/shared'
import { servers, type getDb } from '../db/index.js'
import { getStorage } from './storage.js'
import { deleteImage } from './media.js'
import { instanceName } from './instance.js'

type Db = ReturnType<typeof getDb>

/**
 * The card a public server draws itself (0.9.18): what its page sends as the preview image when it has none of its
 * own. Its icon and name on its colour (the icon's, else the instance's accent), 1200 × 630; with a banner, the banner
 * across the top and the icon and name in a strip of that colour under it. No member count: apps keep a card for days.
 *
 * Made as a PNG when what it's drawn from changes (the name, the icon, its colour, the banner, the instance's name),
 * never per request: `card_key` is a digest of those, and a server whose key no longer matches is drawn again. Text
 * goes through sharp's Pango with the fonts bundled beside the server (`fonts/`: Newsreader, Public Sans) and the
 * machine's emoji and symbol fonts (the image installs Noto Color Emoji and DejaVu Sans), so the card looks the same
 * in every app that shows it.
 *
 * It must stay that way: no server path draws an uploaded font (0.10.0 F6, D13). Fonts are only ever loaded here by
 * path, from `fonts/` and the image's system folders, and named by family in the markup; a theme's fonts are only
 * re-encoded (lib/fontRecode.ts), stored and served, and fontconfig never scans UPLOADS_DIR. Drawing with a theme's
 * font would put a stranger's font file in front of FreeType on the server, which nothing here has been checked for.
 */

export const CARD_WIDTH = 1200
export const CARD_HEIGHT = 630
/** The instance's accent, for a server whose icon has no colour */
const ACCENT = '#7B1B4E'

// ---------------------------------------------------------------- fonts
function fontsDir() {
  if (process.env.FONTS_DIR) return process.env.FONTS_DIR
  const here = path.dirname(fileURLToPath(import.meta.url))
  // `fonts/` beside `dist/` in the image (the server is one bundled file, dist/app.js), beside `src/` from source
  return [path.resolve(here, '../fonts'), path.resolve(here, '../../fonts')].find((d) => existsSync(d)) ?? path.resolve(here, '../fonts')
}
const SYSTEM_FONTS = [
  process.env.CARD_EMOJI_FONT ?? '/usr/share/fonts/truetype/noto/NotoColorEmoji.ttf',
  process.env.CARD_SYMBOL_FONT ?? '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
]
let fontsReady: Promise<void> | null = null
/** libvips adds each font file it's given to the fonts it knows; one tiny drawing per file, once. */
function loadFonts() {
  fontsReady ??= (async () => {
    const files = [...['Newsreader-600.ttf', 'PublicSans-500.ttf'].map((f) => path.join(fontsDir(), f)), ...SYSTEM_FONTS].filter((f) => existsSync(f))
    for (const fontfile of files) await sharp({ text: { text: '.', fontfile, dpi: 72 } }).png().toBuffer().catch(() => undefined)
  })()
  return fontsReady
}

const markup = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
async function text(words: string, font: string, opts: { width?: number; alpha?: number } = {}) {
  const span = `<span foreground="#ffffff"${opts.alpha ? ` alpha="${Math.round(opts.alpha * 100)}%"` : ''}>${markup(words)}</span>`
  const { data, info } = await sharp({ text: { text: span, font, rgba: true, dpi: 72, ...(opts.width && { width: opts.width, wrap: 'word-char' as const }) } }).png().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

/** The name on at most two lines: one at the large size if it fits, else two at the smaller one, cut with "…" past that. */
async function nameText(name: string, big: number, small: number, width: number) {
  const one = await text(name, `Newsreader SemiBold ${big}`)
  if (one.width <= width) return one
  const line = (await text('Hg', `Newsreader SemiBold ${small}`)).height
  const fits = async (s: string) => { const t = await text(s, `Newsreader SemiBold ${small}`, { width }); return t.height <= line * 2.4 ? t : null }
  const whole = await fits(name)
  if (whole) return whole
  const chars = graphemes(name)
  let lo = 1, hi = chars.length - 1, best = await text('…', `Newsreader SemiBold ${small}`, { width })
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const t = await fits(`${chars.slice(0, mid).join('').trimEnd()}…`)
    if (t) { best = t; lo = mid + 1 } else hi = mid - 1
  }
  return best
}

// ---------------------------------------------------------------- what it's drawn from
export interface CardSource {
  name: string
  iconUrl: string | null
  iconColor: string | null
  iconLabel: string | null
  iconStyle: string | null
  bannerUrl: string | null
  /** A banner made in the app (0.9.21), drawn by the same renderer the app uses where there's no uploaded one */
  bannerDesign?: BannerDesign | null
}
/** A banner or icon's first frame: an animated one's still sits beside it, at .webp. */
const still = (url: string | null) => (url ? url.replace(/\.anim\.webp$/, '.webp') : null)
const imageIcon = (s: CardSource) => (s.iconUrl && s.iconStyle !== 'made' ? still(s.iconUrl) : null)

/** The digest of everything the card shows: the card is drawn again once this changes. */
export function cardKey(s: CardSource) {
  const icon = imageIcon(s)
  const made = icon ? null : { label: s.iconLabel || serverInitials(s.name) }
  const design = s.bannerUrl ? null : drawnDesign(s.bannerDesign)
  return createHash('sha256').update(JSON.stringify({ v: 1, name: s.name, icon, made, color: serverColor(s.iconColor), banner: still(s.bannerUrl), on: instanceName(), ...(design && { design }) })).digest('hex').slice(0, 32)
}

async function readMedia(url: string | null): Promise<Buffer | null> {
  const key = url?.startsWith('/media/') ? url.slice('/media/'.length) : null
  if (!key) return null
  try {
    const stream: Readable = await getStorage().get(key)
    const parts: Buffer[] = []
    for await (const part of stream) parts.push(Buffer.isBuffer(part) ? part : Buffer.from(part as Uint8Array))
    return Buffer.concat(parts)
  } catch { return null }
}

/** What of a made banner the card draws (0.9.21): the drawing, never its line of text (the card is a picture; its name is there). */
const drawnDesign = (d: BannerDesign | null | undefined) => (d ? { ...d, text: undefined } : null)

/** A colour lightened (t > 0) towards white or darkened (t < 0) towards black. */
function shade(hex: string, t: number) {
  const n = parseInt(hex.slice(1), 16)
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(t >= 0 ? c + (255 - c) * t : c * (1 + t)))
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('')}`
}

/** The card as a PNG (1200 × 630). */
export async function drawCard(s: CardSource): Promise<Buffer> {
  await loadFonts()
  const color = serverColor(s.iconColor) ?? ACCENT
  const design = s.bannerUrl ? null : drawnDesign(s.bannerDesign)
  // An uploaded banner, or (0.9.21) one made in the app, drawn by @slandr/shared's bannerSvg as the app draws it
  const banner = s.bannerUrl ? await readMedia(still(s.bannerUrl)) : design ? Buffer.from(bannerSvg(design, CARD_WIDTH, 400)) : null
  const iconImage = imageIcon(s) ? await readMedia(imageIcon(s)) : null
  const label = s.iconLabel || serverInitials(s.name)
  const subtitle = `A public server on ${instanceName()}`

  // With a banner: the banner (3 : 1, 1200 × 400) over a strip of the colour; without, the colour across the card.
  const top = banner ? 400 : 0
  const tile = banner ? { x: 92, y: top + 35, size: 160, r: 38, stroke: 3 } : { x: 92, y: 190, size: 250, r: 58, stroke: 4 }
  const textX = tile.x + tile.size + (banner ? 40 : 62)
  const textWidth = CARD_WIDTH - textX - 80
  const background = `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}">
<defs>
<linearGradient id="g" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="${shade(color, -0.28)}"/><stop offset=".55" stop-color="${color}"/><stop offset="1" stop-color="${shade(color, 0.18)}"/></linearGradient>
<radialGradient id="h" cx="1" cy="0" r=".7"><stop offset="0" stop-color="#fff" stop-opacity=".2"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
</defs>
<rect width="100%" height="100%" fill="url(#g)"/>${banner ? '' : '<rect width="100%" height="100%" fill="url(#h)"/>'}
${iconImage ? '' : `<rect x="${tile.x + tile.stroke / 2}" y="${tile.y + tile.stroke / 2}" width="${tile.size - tile.stroke}" height="${tile.size - tile.stroke}" rx="${tile.r}" fill="#fff" fill-opacity=".14" stroke="#fff" stroke-opacity=".45" stroke-width="${tile.stroke}"/>`}
</svg>`
  const layers: OverlayOptions[] = []
  if (banner) {
    layers.push({ input: await sharp(banner).resize(CARD_WIDTH, top, { fit: 'cover' }).png().toBuffer(), left: 0, top: 0 })
  }
  if (iconImage) {
    const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${tile.size}" height="${tile.size}"><rect width="100%" height="100%" rx="${tile.r}" fill="#fff"/></svg>`)
    const icon = await sharp(iconImage).resize(tile.size, tile.size, { fit: 'cover' }).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer()
    layers.push({ input: icon, left: tile.x, top: tile.y })
  } else {
    const size = Math.round(tile.size * (graphemes(label).length > 1 ? 0.46 : 0.56))
    const letters = await text(label, `Newsreader SemiBold ${size}`, { width: tile.size })
    layers.push({ input: letters.data, left: tile.x + Math.round((tile.size - letters.width) / 2), top: tile.y + Math.round((tile.size - letters.height) / 2) })
  }
  const name = await nameText(s.name, banner ? 64 : 92, banner ? 48 : 68, textWidth)
  const sub = await text(subtitle, `Public Sans Medium ${banner ? 26 : 30}`, { width: textWidth, alpha: 0.9 })
  const gap = banner ? 8 : 20
  const blockTop = tile.y + Math.round((tile.size - (name.height + gap + sub.height)) / 2)
  layers.push({ input: name.data, left: textX, top: Math.max(top + 8, blockTop) })
  layers.push({ input: sub.data, left: textX, top: Math.max(top + 8, blockTop) + name.height + gap })
  return sharp(Buffer.from(background)).composite(layers).png({ compressionLevel: 9 }).toBuffer()
}

// ---------------------------------------------------------------- keeping it current
const queue = new Map<string, Promise<void>>()

/**
 * Draw a public server's card again when what it shows has changed, one drawing at a time for each server. A server
 * that isn't public keeps what it has: its page doesn't exist, and going public draws it.
 */
export function refreshCard(db: Db, serverId: string, log?: FastifyBaseLogger) {
  const run = async () => {
    const [s] = await db.select({
      name: servers.name, iconUrl: servers.iconUrl, iconColor: servers.iconColor, iconLabel: servers.iconLabel, iconStyle: servers.iconStyle,
      bannerUrl: servers.bannerUrl, bannerDesign: servers.bannerDesign, public: servers.public, cardUrl: servers.cardUrl, cardKey: servers.cardKey,
    }).from(servers).where(eq(servers.id, serverId)).limit(1)
    if (!s?.public) return
    const key = cardKey(s)
    if (s.cardKey === key && s.cardUrl) return
    const png = await drawCard(s)
    const url = `/media/cards/${serverId}/${randomBytes(16).toString('hex')}.png`
    await getStorage().put(url.slice('/media/'.length), png, 'image/png')
    // Only over the card it read: a newer drawing that landed meanwhile stays
    const [kept] = await db.update(servers).set({ cardUrl: url, cardKey: key })
      .where(and(eq(servers.id, serverId), s.cardUrl ? eq(servers.cardUrl, s.cardUrl) : isNull(servers.cardUrl))).returning({ id: servers.id })
    if (kept) await deleteImage(log ? { log } : null, s.cardUrl)
    else await deleteImage(log ? { log } : null, url)
  }
  const next = (queue.get(serverId) ?? Promise.resolve()).then(run).catch((err) => log?.warn({ err, serverId }, 'could not draw the server’s card'))
  queue.set(serverId, next)
  void next.finally(() => { if (queue.get(serverId) === next) queue.delete(serverId) })
  return next
}

/** At start: every public server whose card is missing or out of date (a new release's drawing, a new domain). */
export async function refreshAllCards(db: Db, log?: FastifyBaseLogger) {
  const rows = await db.select({ id: servers.id }).from(servers).where(eq(servers.public, true))
  for (const r of rows) await refreshCard(db, r.id, log)
}
