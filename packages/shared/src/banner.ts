import type { BannerDesign } from '@slandr/interface'

/**
 * Banners made in the app (0.9.21): one renderer for the client and the server. `bannerSvg` draws a BannerDesign as SVG
 * text: the client shows it as a background (a data URL, cached per design), and the share card a public server draws
 * itself (lib/serverCard.ts) composes the same drawing into its picture, so the two can't differ. A banner's line of text
 * is never drawn here: it's real text over the banner, where it's shown (and never in a picture).
 */

const HEX = /^#[0-9a-f]{6}$/i
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
/** One colour mixed towards another, `t` of the way (0 to 1). */
export function mixHex(a: string, b: string, t: number) {
  const [x, y] = [channels(a), channels(b)]
  return `#${x.map((c, i) => Math.round(c + (y[i] - c) * t).toString(16).padStart(2, '0')).join('')}`
}
const safe = (c: string | undefined, fallback: string) => (c && HEX.test(c) ? c.toLowerCase() : fallback)

/** A design's two colours: the second, where it's left out, a lighter shade of the first (the pattern's or gradient's own default). */
export function bannerColors(d: BannerDesign): [string, string] {
  const a = safe(d.colors[0], '#7b1b4e')
  return [a, safe(d.colors[1], mixHex(a, '#ffffff', d.kind === 'gradient' ? 0.4 : 0.28))]
}

/** A pattern's tile, in pixels: 18 at scale 1, 34 at 3. */
export const bannerTile = (scale = 2) => Math.round(10 + 8 * Math.min(3, Math.max(1, scale)))

/**
 * The design as an SVG document. Given a width and height it's drawn at that size (the server's card); without, it fills
 * whatever box it's the background of, a pattern tiling in pixels from the top left at any size. `id` keeps two
 * drawings in one page from sharing a gradient or pattern.
 */
export function bannerSvg(d: BannerDesign, width?: number, height?: number, id = 'b'): string {
  const [a, b] = bannerColors(d)
  const size = width && height ? `width="${width}" height="${height}"` : 'width="100%" height="100%"'
  let body: string
  if (d.kind === 'gradient') {
    const t = ((d.angle ?? 135) * Math.PI) / 180
    const [x1, y1, x2, y2] = [0.5 - Math.sin(t) / 2, 0.5 + Math.cos(t) / 2, 0.5 + Math.sin(t) / 2, 0.5 - Math.cos(t) / 2].map((n) => n.toFixed(3))
    body = `<defs><linearGradient id="${id}g" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#${id}g)"/>`
  } else if (d.kind === 'pattern') {
    const u = bannerTile(d.scale)
    const f = (n: number) => +n.toFixed(2)
    const line = f(Math.max(1.6, u * 0.09))
    const tile = d.pattern === 'grid' ? `<path d="M0 .75H${u}M.75 0V${u}" stroke="${b}" stroke-width="1.5" fill="none"/>`
      : d.pattern === 'waves' ? `<path d="M0 ${f(u * 0.5)} Q ${f(u * 0.25)} ${f(u * 0.18)} ${f(u * 0.5)} ${f(u * 0.5)} T ${u} ${f(u * 0.5)}" stroke="${b}" stroke-width="${line}" fill="none"/>`
      : d.pattern === 'stripes' ? `<path d="M${f(-u * 0.25)} ${f(u * 0.25)}L${f(u * 0.25)} ${f(-u * 0.25)}M0 ${u}L${u} 0M${f(u * 0.75)} ${f(u * 1.25)}L${f(u * 1.25)} ${f(u * 0.75)}" stroke="${b}" stroke-width="${f(u * 0.22)}"/>`
      : `<circle cx="${f(u / 2)}" cy="${f(u / 2)}" r="${f(u * 0.17)}" fill="${b}"/>`
    body = `<defs><pattern id="${id}p" width="${u}" height="${u}" patternUnits="userSpaceOnUse">${tile}</pattern></defs><rect width="100%" height="100%" fill="${a}"/><rect width="100%" height="100%" fill="url(#${id}p)"/>`
  } else {
    body = `<rect width="100%" height="100%" fill="${a}"/>`
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" ${size}>${body}</svg>`
}

/** The design as a CSS background: a data URL of its drawing. */
export const bannerBackground = (d: BannerDesign) => `url("data:image/svg+xml,${encodeURIComponent(bannerSvg(d))}")`

/** A banner colour chosen before 0.9.21 (`bannerColor`), read as a made banner of that colour where there's no design. */
export function designOf(design: BannerDesign | null | undefined, color: string | null | undefined): BannerDesign | null {
  if (design) return design
  return color && HEX.test(color) ? { kind: 'color', colors: [color.toLowerCase()] } : null
}
