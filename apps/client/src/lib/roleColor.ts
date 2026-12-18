import { isDark } from './appearance'

type Rgb = [number, number, number]

const luminance = (c: Rgb) => {
  const [r, g, b] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: Rgb, b: Rgb) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }

function toHsl([r, g, b]: Rgb): Rgb {
  const max = Math.max(r, g, b) / 255, min = Math.min(r, g, b) / 255, l = (max + min) / 2, d = max - min
  if (!d) return [0, 0, l]
  const s = d / (1 - Math.abs(2 * l - 1))
  const h = max === r / 255 ? ((g - b) / 255 / d) % 6 : max === g / 255 ? (b - r) / 255 / d + 2 : (r - g) / 255 / d + 4
  return [(h * 60 + 360) % 360, s, l]
}
function fromHsl([h, s, l]: Rgb): Rgb {
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x]
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

/**
 * A role's color on a dark theme (0.9.13): the same hue, a little fuller, raised only as far as it takes to stand
 * 4.5:1 against `ground` (the lightest thing a name is written on). It was mixed 45% toward white, which
 * turned every role gray. A gray role stays gray, and a color that already reads is left as it is.
 */
export function liftOnDark(color: Rgb, ground: Rgb): Rgb {
  if (contrast(color, ground) >= 4.5) return color
  const [h, s, l] = toHsl(color)
  const full = s < 0.08 ? s : Math.min(1, s * 1.25 + 0.05)
  for (let up = Math.max(l, 0.4); up <= 0.96; up += 0.01) {
    const lifted = fromHsl([h, full, up])
    if (contrast(lifted, ground) >= 4.5) return lifted
  }
  return fromHsl([h, full, 0.96])
}

// The ground is the theme's own: its cards, or a row under the pointer, whichever is lighter. Read from the page
// (a theme file sets its own), and kept until the theme changes.
let kept: { key: string; ground: Rgb; made: Map<string, string> } | null = null
function ground() {
  const root = document.documentElement
  const key = `${root.dataset.theme}|${root.style.getPropertyValue('--surface')}|${root.style.getPropertyValue('--hover')}`
  if (kept?.key !== key) {
    const style = getComputedStyle(root)
    const read = (name: string) => style.getPropertyValue(name).trim().split(/\s+/).map(Number) as Rgb
    const surface = read('--surface'), hover = read('--hover')
    const lighter = [surface, hover].filter((c) => c.length === 3 && c.every((v) => Number.isFinite(v))).sort((a, b) => luminance(b) - luminance(a))[0]
    kept = { key, ground: lighter ?? [45, 45, 45], made: new Map() }
  }
  return kept
}

/**
 * A role color that stays readable as text. Role colors are picked for the
 * light theme; on charcoal or black they keep their hue and are raised until
 * they read on the theme's cards.
 */
export function roleTextColor(hex: string | null | undefined) {
  if (!hex) return undefined
  if (!isDark()) return hex
  const { ground: on, made } = ground()
  let out = made.get(hex)
  if (!out) {
    const n = parseInt(hex.slice(1), 16)
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return hex
    const [r, g, b] = liftOnDark([(n >> 16) & 255, (n >> 8) & 255, n & 255], on)
    made.set(hex, (out = `rgb(${r} ${g} ${b})`))
  }
  return out
}
