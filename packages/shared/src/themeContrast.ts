import { ACCENT_TOKENS, THEME_CODE_TOKENS, THEME_TEXTURES, fixesAccent, type ThemeFile, type ThemeTextureArea, type ThemeTokenName } from '@slandr/interface'
import { Accents, type Accent } from './schemas/user.js'
import { THEME_BASE_ON_LEAVE, THEME_BASE_TOKENS, baseTokens } from './themeBases.js'
import { DASHBOARD_WORD } from './pageNames.js'
import { inEnglish, type Translate } from './i18n/words.js'
import { bannerColors, mixHex } from './banner.js'
import type { BannerDesign } from '@slandr/interface'

/**
 * The contrast an instance checks when a theme is installed (Instance
 * admin → Themes; 0.9.13 added all but the first). Each pair is measured
 * on the values the page will really have: the file's tokens over its
 * base's own (themeBases.ts).
 *
 *   text       `ink` on `paper`, 4.5 to 1
 *   focus      the keyboard's focus ring, the accent at 90 percent, on `paper` and on `surface`, 3 to 1
 *   on-danger  `on-danger` on `danger`, the words on a destructive button, 4.5 to 1
 *   leave      the words the base draws on `leave` (the call's Leave; a file cannot set them), 4.5 to 1
 *   switch     a segmented switch on its `selected` track: the chosen segment's ring (`accent` on
 *              `selected`, 3 to 1), its words (`accent-ink` on `accent-soft`, 4.5 to 1), and the
 *              other segments' words (`ink` on `selected`, 4.5 to 1)
 *
 * A pair that reads the accent is measured with every accent a reader can
 * end up with. Where the file sets the accent tokens the pair reads, that
 * is the file's own, and falling short REFUSES the theme, as text on the
 * page does. Where it leaves them to the reader (or, fixing all six, lets
 * a reader put their own accent over it), each of the nine built-in
 * accents is measured on the file's colors, and one falling short is a
 * WARNING: the theme installs, and the Admin is told which accents will
 * draw a weak ring or switch for the readers who pick them. A shade the file
 * names for a reader's accent (format 6, `accents`) is laid between the base's
 * accent and the file's tokens, wherever that accent shows; a pair measured
 * with one is the file's own color (the theme's author chose it), refused
 * where the file's own colors are refused and warned of over the backdrop as
 * they are, its words naming the accent.
 *
 *   backdrop   (0.10.0) text over the backdrop, where the file has one: `ink`, `ink-soft`, `muted` and
 *              `accent` (a message's links) on every ground its layers make at one point of the window,
 *              4.5 to 1, sampled point by point over the eight window shapes `reach()` uses (below); in
 *              the chat window every layer, on the other pages the layers behind the whole window. An
 *              area the texture check holds `ink`, `ink-soft` and `muted` in (its own texture) is left
 *              to it. Falling short only WARNS, the file's own colors as well as a reader's accent: the
 *              theme installs and stays wearable. A theme without a backdrop is held the same way on its
 *              plain page (where `ink-soft`, `muted` or links fall short of 4.5 there), with a line only
 *              when one does
 *   texture    (format 5) text over a texture, where the file has one: `ink`, `ink-soft`, `muted`,
 *              `accent-ink`, `ok` and `warn` (and `pin` on the page) on each ground the texture lies on,
 *              4.5 to 1, with the ground at the texture's darkest and at its lightest (below)
 *   code       (format 5) each code color on `panel` (a fenced block) and on `surface` (inline code's
 *              card), 4.5 to 1. A theme that sets a code color is refused when one of the six (its
 *              own, or the base's beside it) falls short. One that sets none but has its own panel or
 *              surface keeps its base's palette where that passes; where it doesn't, the theme installs
 *              with a warning and its code shows in one color, its ink (themeCodeProperties)
 *
 * A check is run when the file sets one of its tokens; what the file
 * leaves alone is the base's own, which passes (the backdrop check also runs
 * for any backdrop: its layers are the file's own).
 *
 * Its words (0.9.20) are in the language of the `t` given (the server passes the
 * Admin's), each line one whole message with its figures and token names as
 * values; a list of accents is joined by `list` (the language's own way; English
 * "a, b and c" without one). Without `t`, English.
 */
export type ThemeContrastId = 'text' | 'focus' | 'on-danger' | 'leave' | 'switch' | 'backdrop' | 'texture' | 'code'
export interface ThemeContrastPair {
  /** What is measured, by token: the first on the second */
  pair: string
  /** The reader's accent this is measured with, or null for the file's own colors */
  accent: Accent | null
  ratio: number
  least: number
  ok: boolean
  /** (0.10.0) Measured with the file's own shade of that accent (format 6): the file's color, held as its own */
  shade?: true
}
export interface ThemeContrast {
  id: ThemeContrastId
  /** False refuses the theme: one of its own pairs falls short */
  ok: boolean
  /** True on a line that only warns (it never refuses): a reader's accent falls short on this theme, or (the backdrop check) text over its backdrop */
  warning: boolean
  text: string
  pairs: ThemeContrastPair[]
}

type Rgb = [number, number, number]
const rgb = (value: string) => value.trim().split(/\s+/).map(Number) as Rgb
/** Relative luminance (WCAG 2). */
const luminance = (c: Rgb) => {
  const [r, g, b] = c.map((n) => { const v = n / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratioOf = (a: Rgb, b: Rgb) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
/** One color laid over another at a strength from 0 to 1, as the page mixes them. */
const over = (top: Rgb, ground: Rgb, strength: number) => top.map((n, i) => n * strength + ground[i] * (1 - strength)) as Rgb
/** The contrast of two "R G B" values. */
export const themeContrastRatio = (a: string, b: string) => ratioOf(rgb(a), rgb(b))
/** The focus ring's strength: `--focus` is the accent at 90 percent over whatever it is drawn on. */
export const FOCUS_RING_STRENGTH = 0.9

type ColorToken = Exclude<ThemeTokenName, 'font-display' | 'font-sans'>
type Look = Record<ColorToken, string>
interface Pair { pair: string; reads: ColorToken[]; least: number; ratio: (look: Look) => number }
const isAccentToken = (name: string) => (ACCENT_TOKENS as readonly string[]).includes(name)

/**
 * One pair on every look a reader can end up with. The file's own colors
 * come back with `accent: null`; a look that takes a reader's accent comes
 * back under that accent's name.
 */
function measure(theme: ThemeFile, p: Pair): ThemeContrastPair[] {
  const set = Object.fromEntries(Object.entries(theme.tokens).filter(([name, value]) => value && name !== 'font-display' && name !== 'font-sans')) as Partial<Look>
  const fromAccent = p.reads.filter(isAccentToken)
  const out: ThemeContrastPair[] = []
  const seen = new Set<string>()
  const add = (accent: Accent | null, look: Look, shade = false) => {
    const key = `${shade ? `shade ${accent}` : accent ? 'reader' : 'own'}|${p.reads.map((t) => look[t]).join('|')}`
    if (seen.has(key)) return
    seen.add(key)
    const ratio = p.ratio(look)
    out.push({ pair: p.pair, accent, ratio, least: p.least, ok: ratio >= p.least, ...(shade && { shade: true as const }) })
  }
  // The file's own shade of a reader's accent (format 6), and whether this pair reads it: a token it names that what's
  // laid over it doesn't set
  const shadeOf = (accent: Accent) => (theme.accents?.[accent] ?? {}) as Partial<Look>
  const shaded = (accent: Accent, over: Partial<Look>) => fromAccent.some((t) => !!shadeOf(accent)[t] && !over[t])
  // The file's own: it sets every accent token this pair reads (or the pair reads none), so no reader's pick changes it.
  const own = fromAccent.every((t) => set[t])
  for (const accent of Accents) add(own ? null : accent, { ...baseTokens(theme.base, accent), ...shadeOf(accent), ...set }, !own && shaded(accent, set))
  // One half of accent-ink on accent-soft set and the other left to the accents, short with every one of them (0.9.18,
  // 5d): that is the file's own color, not a reader's pick, and it is refused as the file's own; one short with some
  // accents only still warns about those
  if (!own && halfAccentPair(theme, p) && out.length && out.every((r) => !r.ok)) for (const r of out) r.accent = null
  // "Use my accent with <the theme>": a theme that fixes its accent can be worn without its six.
  if (fromAccent.length && fixesAccent(theme)) {
    const without = Object.fromEntries(Object.entries(set).filter(([name]) => !isAccentToken(name))) as Partial<Look>
    for (const accent of Accents) add(accent, { ...baseTokens(theme.base, accent), ...shadeOf(accent), ...without }, shaded(accent, without))
  }
  return out
}

/** A pair reading accent-ink and accent-soft whose file sets one of the two and not the other */
const halfAccentPair = (theme: ThemeFile, p: Pair) => p.reads.includes('accent-ink') && p.reads.includes('accent-soft') && !!theme.tokens['accent-ink'] !== !!theme.tokens['accent-soft']
/** Whether a file sets one of these tokens, or names it in a shade of a reader's accent (format 6): what runs a check */
const setsAny = (theme: ThemeFile, names: ThemeTokenName[]) => names.some((name) => !!theme.tokens[name] || Object.values(theme.accents ?? {}).some((shade) => !!(shade as Partial<Record<ThemeTokenName, string>> | undefined)?.[name]))
/** The file's own pairs: its colors, and its shades of readers' accents; and the readers' (an accent as the base draws it) */
const ownPair = (p: ThemeContrastPair) => !p.accent || !!p.shade

const shown = (ratio: number) => (Math.floor(ratio * 100) / 100).toFixed(2)
/** The text check's figure, one decimal as it always was; two where one would round a failing ratio up to its least ("contrast 4.5; 4.5 is the least"). */
const oneDecimal = (p: ThemeContrastPair) => (Number(p.ratio.toFixed(1)) >= p.least ? shown(p.ratio) : p.ratio.toFixed(1))
/** The pair furthest under its least. */
const worst = (pairs: ThemeContrastPair[]) => [...pairs].sort((a, b) => a.ratio / a.least - b.ratio / b.least)[0]
/** English's list: "pine", "pine and ochre", "pine, moss and ochre" */
const englishList = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`)
/** "the pine accent", "the pine and ochre accents", "the pine, moss and ochre accents", "every built-in accent" (accents by their ids). */
function accentsNamed(short: ThemeContrastPair[], t: Translate, list: (items: string[]) => string): { names: string; many: boolean; all: boolean } {
  const accents = Accents.filter((a) => short.some((p) => p.accent === a))
  if (accents.length === Accents.length) return { names: t('every built-in accent'), many: true, all: true }
  const names = accents.length === 1 ? t('the {{accent}} accent', { accent: accents[0] }) : t('the {{accents}} accents', { accents: list([...accents]) })
  return { names, many: accents.length > 1, all: false }
}

/**
 * Text over a texture (format 5), measured as the Stationery Set's
 * texcheck.mjs measures it. The ground is each surface the texture lies on:
 * the page under the chat window and under Home and calls, and the two
 * columns (the channel list's, and the panels' at the right, which are the
 * list's own color on a dark base). Each tile is taken at its 1st and at its
 * 99th percentile grey through its blend at its strength, the area's tiles
 * stacked as drawn (the last first), so the ground is measured at the
 * texture's darkest and at its lightest. On a dark theme a tile that lightens
 * moves the ground toward the text, and gets only what this allows; on a
 * light one, a tile that darkens.
 *
 * The backdrop under it is taken every way it can lie at one point: each
 * layer (and a lines layer's margin, in the chat window) there at its full
 * strength or not at all, so a dark layer stacked over a light one can't
 * hide the light one where they don't overlap (64 ways at most). A column
 * over a backdrop is see-through: its tiles are in its own background
 * (index.css, .texture-column), blended over its color at its solidity in a
 * group of their own, and that group is laid on the page under it, the
 * page's own texture included. So a column's ground is that, as the browser
 * composites it. (A column without tiles is its color mixed with a page this
 * measures already: nothing new to look at.)
 */
// (in a pair's name: what's measured, by token, in English; the words people read come from `where` below)
const TEXTURE_PLACE: Record<ThemeTextureArea, string> = { chat: 'in the chat window', columns: 'on the columns', home: `on the ${DASHBOARD_WORD} and in calls` } // i18n-english: a pair's name
const TEXTURE_TEXT = ['ink', 'ink-soft', 'muted', 'accent-ink', 'ok', 'warn'] as const
const softLightOf = (b: number, s: number) => { const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b); return s <= 0.5 ? b - (1 - 2 * s) * b * (1 - b) : b + (2 * s - 1) * (d - b) }
const overlayOf = (b: number, s: number) => (b <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s))
const blendOf = (blend: string, b: number, s: number) => (blend === 'overlay' ? overlayOf(b, s) : blend === 'multiply' ? b * s : softLightOf(b, s))
/** A tile at one grey: its blend, and its strength from 0 to 1 */
interface Tile { grey: number; blend: string; strength: number }
/** A tile's grey over one ground, through its blend at its strength, in whole steps as a page draws it (a sheet over the page). */
const blendTile = (ground: Rgb, t: Tile) => ground.map((g) => {
  const b = g / 255, s = t.grey / 255
  return Math.round(255 * (b * (1 - t.strength) + blendOf(t.blend, b, s) * t.strength))
}) as Rgb
const laid = (top: Rgb, ground: Rgb, strength: number) => top.map((n, i) => Math.round(n * strength + ground[i] * (1 - strength))) as Rgb
/** Tiles laid on a ground as drawn, the last first */
const textured = (ground: Rgb, tiles: Tile[]) => tiles.reduceRight((under, t) => blendTile(under, t), ground)
/**
 * A column's ground: its tiles in its background over its color at its
 * solidity (background-blend-mode, the last first: a group whose own
 * backdrop is the column's color, so where that color is see-through the
 * tile's grey shows through raw), then the group over the page under it.
 * A tile is baked at its strength as its alpha, in whole steps of 255.
 */
const columnGround = (color: Rgb, solid: number, tiles: Tile[], under: Rgb) => color.map((n, i) => {
  let c = n / 255, a = solid
  for (const t of [...tiles].reverse()) {
    const s = t.grey / 255, as = Math.round(255 * t.strength) / 255
    const mixed = (1 - a) * s + a * blendOf(t.blend, c, s)
    const ao = as + a * (1 - as)
    c = (as * mixed + a * (1 - as) * c) / ao
    a = ao
  }
  return Math.round(255 * (a * c + (1 - a) * (under[i] / 255)))
}) as Rgb
/** Windows a radial layer is measured in: a phone, a portrait display, a tablet, a square one, laptops, wide and ultrawide */
const WINDOWS = [[390, 844], [1080, 1920], [768, 1024], [1000, 1000], [1440, 900], [1920, 1080], [2560, 1080], [3440, 1440]] as const
type Layer = NonNullable<ThemeFile['backdrop']>['layers'][number]
/**
 * The strongest a layer gets inside the window, in percent. A wash, a grid
 * or lines reach their full strength there; a radial whose center lies
 * outside the window (a light rising from below an edge) fades over the way
 * in, to nothing at its size (a share of the way to the window's farthest
 * corner), so it is taken at the window's nearest point, in the shape of
 * window that brings it furthest in. One that moves is taken 5 points nearer
 * the middle, past the most any motion carries it.
 */
function reach(l: Layer): number {
  if (l.type !== 'radial') return l.strength
  const moves = !!l.motion
  return l.strength * Math.max(...WINDOWS.map(([w, h]) => {
    const [x, y] = l.at.map((p) => (moves ? p + Math.sign(50 - p) * Math.min(5, Math.abs(50 - p)) : p))
    const cx = (x / 100) * w, cy = (y / 100) * h
    const far = Math.max(...[[0, 0], [w, 0], [0, h], [w, h]].map(([a, b]) => Math.hypot(a - cx, b - cy)))
    const near = Math.hypot(Math.max(0, -cx, cx - w), Math.max(0, -cy, cy - h))
    return Math.max(0, 1 - near / ((l.size / 100) * far))
  }))
}
/** Every way some of these can lie at one point, each at full strength or not at all, in their order (the empty way too) */
const everyWay = <T>(xs: T[]): T[][] => xs.reduce<T[][]>((all, x) => all.flatMap((way) => [way, [...way, x]]), [[]])
/** A ground with these over it each way they can lie (the last drawn first), no two alike */
const ways = (paper: Rgb, shows: { color: string; strength: number }[]) => [...new Map(everyWay(shows).map((way) => {
  const g = way.reduceRight((under, x) => laid(rgb(x.color), under, x.strength / 100), paper)
  return [g.join(' '), g] as const
})).values()]

/** A channel's step, 0 to 255, as light (luminance's terms), for the many grounds a backdrop makes */
const LINEAR = Array.from({ length: 256 }, (_, n) => { const v = n / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
/** Points a window is sampled at, each way: every 32nd of it, its edges included */
const SAMPLES = 33
/**
 * A wash's strength over a window `w` by `h` px, as a function of a point
 * there, in percent, as the page draws it (backdropCss); for one that moves,
 * the most its motion brings to that point (backdropSheets, index.css: a
 * drift carries it 5 percent of the window toward the middle, or along its
 * line; a sway 3 each way; a breathe only ebbs). Null for a grid or lines:
 * thin lines at their full strength wherever one passes, so a point is taken
 * on one and off.
 */
function strengthIn(l: Layer, w: number, h: number): ((x: number, y: number) => number) | null {
  if (l.type === 'grid' || l.type === 'lines') return null
  const motion = l.motion?.type
  if (l.type === 'radial') {
    const cx = (l.at[0] / 100) * w, cy = (l.at[1] / 100) * h
    const reaches = (l.size / 100) * Math.max(...[[0, 0], [w, 0], [0, h], [w, h]].map(([a, b]) => Math.hypot(a - cx, b - cy)))
    // Its center's way when it moves: a segment, the point taken at its nearest
    const ay = cy
    let ax = cx, bx = cx, by = cy
    if (motion === 'drift') {
      const away = Math.hypot(50 - l.at[0], 50 - l.at[1])
      const [tx, ty] = away < 1 ? [Math.SQRT1_2, Math.SQRT1_2] : [(50 - l.at[0]) / away, (50 - l.at[1]) / away]
      bx = cx + tx * 0.05 * w; by = cy + ty * 0.05 * h
    } else if (motion === 'sway') { ax = cx - 0.03 * w; bx = cx + 0.03 * w }
    const dx = bx - ax, dy = by - ay, run = dx * dx + dy * dy
    return (x, y) => {
      const k = run ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / run)) : 0
      return l.strength * Math.max(0, 1 - Math.hypot(x - (ax + k * dx), y - (ay + k * dy)) / reaches)
    }
  }
  // A linear: full at the start of its line through the window, nothing at its end (CSS's gradient line)
  const turn = (l.angle * Math.PI) / 180, sin = Math.sin(turn), cos = Math.cos(turn)
  const run = Math.abs(w * sin) + Math.abs(h * cos)
  const moved = motion === 'drift' ? (0.05 * w * sin * sin + 0.05 * h * cos * cos) / run : motion === 'sway' ? (0.03 * w * Math.abs(sin)) / run : 0
  return (x, y) => l.strength * (1 - Math.max(0, Math.min(1, ((x - w / 2) * sin - (y - h / 2) * cos) / run + 0.5 - moved)))
}
/**
 * Every ground a backdrop's layers make at one point of the window, the
 * page's own color under them, as luminances (all contrast reads of one):
 * each window shape `reach()` uses, sampled point by point, every layer at
 * its strength there (a lines layer's line there or not; a grid's two sets of
 * lines each there or not, so where they cross it is laid twice, as the
 * browser draws it), each laid in whole steps as `laid()` lays it, the last
 * first; then, in the chat
 * window, each margin there or not. So two washes that can't both be strong
 * at one point (two corners apart) aren't added together, and two that can
 * (one center) are. The page's own color with nothing over it is one of them.
 * No two alike.
 */
function backdropGrounds(paper: Rgb, drawn: Layer[], margins: { color: string; strength: number }[]): number[] {
  const layers = drawn.flatMap((l): Layer[] => (l.type === 'grid' ? [l, l] : [l]))
  const seen = new Set<number>(), out: number[] = []
  const colors = layers.map((l) => rgb(l.color)), marks = margins.map((m) => ({ color: rgb(m.color), strength: m.strength / 100 }))
  const put = (r: number, g: number, b: number) => {
    const key = (r << 16) | (g << 8) | b
    if (!seen.has(key)) { seen.add(key); out.push(0.2126 * LINEAR[r] + 0.7152 * LINEAR[g] + 0.0722 * LINEAR[b]) }
  }
  /** One way of the layers at a point, then each way of the margins over it */
  const lay = (strengths: number[]) => {
    let r = paper[0], g = paper[1], b = paper[2]
    for (let i = layers.length - 1; i >= 0; i--) {
      const s = strengths[i] / 100, c = colors[i]
      r = Math.round(c[0] * s + r * (1 - s)); g = Math.round(c[1] * s + g * (1 - s)); b = Math.round(c[2] * s + b * (1 - s))
    }
    for (let way = 0; way < 1 << marks.length; way++) {
      let mr = r, mg = g, mb = b
      for (let i = marks.length - 1; i >= 0; i--) {
        if (!(way & (1 << i))) continue
        const { color: c, strength: s } = marks[i]
        mr = Math.round(c[0] * s + mr * (1 - s)); mg = Math.round(c[1] * s + mg * (1 - s)); mb = Math.round(c[2] * s + mb * (1 - s))
      }
      put(mr, mg, mb)
    }
  }
  put(paper[0], paper[1], paper[2])
  const lines = layers.map((l, i) => (l.type === 'grid' || l.type === 'lines' ? i : -1)).filter((i) => i >= 0)
  const still = lines.length === layers.length
  const strengths = layers.map((l) => l.strength)
  // The washes' strengths at a point, to a twentieth of a percent (under a quarter of a step of 255): a point that
  // brings no new ones brings no new ground
  const done = new Set<number>()
  for (const [w, h] of still ? [[1, 1] as const] : WINDOWS) {
    const at = layers.map((l) => strengthIn(l, w, h))
    const n = still ? 1 : SAMPLES
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const x = (w * i) / (SAMPLES - 1), y = (h * j) / (SAMPLES - 1)
        let key = 0
        for (let k = 0; k < layers.length; k++) {
          const f = at[k]
          if (!f) continue
          const step = Math.round(f(x, y) * 20)
          strengths[k] = step / 20
          key = key * 2001 + step
        }
        if (done.has(key)) continue
        done.add(key)
        // Each line there or not
        for (let way = 0; way < 1 << lines.length; way++) {
          for (let bit = 0; bit < lines.length; bit++) strengths[lines[bit]] = way & (1 << bit) ? layers[lines[bit]].strength : 0
          lay(strengths)
        }
      }
    }
  }
  return out
}

export function themeContrast(theme: ThemeFile, t: Translate = inEnglish, list: (items: string[]) => string = englishList): ThemeContrast[] {
  const sets = (...names: ThemeTokenName[]) => setsAny(theme, names)
  const out: ThemeContrast[] = []
  /**
   * A check's lines. Refused, when a pair of the file's own colors falls
   * short. A warning, when a reader's accent falls short on them (beside a
   * refusal, or in place of "passed": one line a check unless it refuses).
   * Else passed.
   */
  const check = (id: ThemeContrastId, pairs: Pair[], passed: string, refused: (first: ThemeContrastPair) => string, warned?: (first: ThemeContrastPair, who: ReturnType<typeof accentsNamed>) => string) => {
    const all = pairs.flatMap((p) => measure(theme, p))
    const own = all.filter(ownPair), readers = all.filter((p) => !ownPair(p))
    const refusing = own.filter((p) => !p.ok), warning = readers.filter((p) => !p.ok)
    if (refusing.length) out.push({ id, ok: false, warning: false, text: shadeSaid(worst(refusing), refused), pairs: own })
    else if (!warning.length || !warned) out.push({ id, ok: true, warning: false, text: passed, pairs: all })
    if (warning.length && warned) out.push({ id, ok: true, warning: true, text: warned(worst(warning), accentsNamed(warning, t, list)), pairs: refusing.length ? readers : all })
  }
  /** A refusal's words, and for a pair in the file's shade of an accent, which accent's shade it is (format 6) */
  const shadeSaid = (first: ThemeContrastPair, refused: (first: ThemeContrastPair) => string) => (first.shade && first.accent
    ? `${refused(first)} ${t('That is the theme’s own shade of {{accent}} (accents.{{accent}}), which readers who pick {{accent}} see.', { accent: first.accent })}`
    : refused(first))
  // Who a reader's accent reaches, and what they'll see (a warning's second sentence, whole each way): with a theme that
  // sets its own whole accent, only those who also turn on "Use my accent" over it (0.9.18, 5d: the words said everyone
  // who picked the accent)
  type Sees = 'ring' | 'switch' | 'words'
  const theySee = (who: { many: boolean; all: boolean }, sees: Sees): string => {
    const fixed = fixesAccent(theme)
    const pick = (ring: string, weakSwitch: string, words: string) => (sees === 'ring' ? ring : sees === 'switch' ? weakSwitch : words)
    if (who.all && fixed) return pick(t('Anyone who uses their own accent over the theme’s will see a faint ring.'), t('Anyone who uses their own accent over the theme’s will see a weak switch.'), t('Anyone who uses their own accent over the theme’s will see faint accent words there.'))
    if (who.all) return pick(t('Everyone will see a faint ring.'), t('Everyone will see a weak switch.'), t('Everyone will see faint accent words there.'))
    if (who.many && fixed) return pick(t('People who pick them and use it over the theme’s own accent will see a faint ring.'), t('People who pick them and use it over the theme’s own accent will see a weak switch.'), t('People who pick them and use it over the theme’s own accent will see faint accent words there.'))
    if (who.many) return pick(t('People who pick them will see a faint ring.'), t('People who pick them will see a weak switch.'), t('People who pick them will see faint accent words there.'))
    if (fixed) return pick(t('People who pick it and use it over the theme’s own accent will see a faint ring.'), t('People who pick it and use it over the theme’s own accent will see a weak switch.'), t('People who pick it and use it over the theme’s own accent will see faint accent words there.'))
    return pick(t('People who pick it will see a faint ring.'), t('People who pick it will see a weak switch.'), t('People who pick it will see faint accent words there.'))
  }

  if (sets('ink', 'paper')) {
    check('text', [{ pair: 'ink on paper', reads: ['ink', 'paper'], least: 4.5, ratio: (l) => themeContrastRatio(l.ink, l.paper) }],
      t('Text passes contrast on the page'), (first) => t('Text is hard to read on the page (contrast {{ratio}}; 4.5 is the least).', { ratio: oneDecimal(first) }))
  }
  if (sets('accent', 'paper', 'surface')) {
    const ring = (ground: 'paper' | 'surface'): Pair => ({ pair: `the focus ring on ${ground}`, reads: ['accent', ground], least: 3, ratio: (l) => ratioOf(over(rgb(l.accent), rgb(l[ground]), FOCUS_RING_STRENGTH), rgb(l[ground])) })
    const onPage = (p: ThemeContrastPair) => p.pair.endsWith('paper')
    check('focus', [ring('paper'), ring('surface')], t('The keyboard’s focus ring shows on the page and on cards'),
      (first) => (onPage(first)
        ? t('The keyboard’s focus ring is hard to see on the page (the accent on paper: contrast {{ratio}}; 3 is the least).', { ratio: shown(first.ratio) })
        : t('The keyboard’s focus ring is hard to see on cards (the accent on surface: contrast {{ratio}}; 3 is the least).', { ratio: shown(first.ratio) })),
      (first, who) => `${onPage(first)
        ? t('With {{accents}}, the keyboard’s focus ring is weak on this theme’s page ({{accent}} on paper: contrast {{ratio}}; 3 is the least).', { accents: who.names, accent: first.accent, ratio: shown(first.ratio) })
        : t('With {{accents}}, the keyboard’s focus ring is weak on this theme’s cards ({{accent}} on surface: contrast {{ratio}}; 3 is the least).', { accents: who.names, accent: first.accent, ratio: shown(first.ratio) })} ${theySee(who, 'ring')}`)
  }
  if (sets('on-danger', 'danger')) {
    check('on-danger', [{ pair: 'on-danger on danger', reads: ['on-danger', 'danger'], least: 4.5, ratio: (l) => themeContrastRatio(l['on-danger'], l.danger) }],
      t('The words on a destructive button pass contrast'),
      (first) => {
        const hard = t('The words on a destructive button are hard to read (on-danger on danger: contrast {{ratio}}; 4.5 is the least).', { ratio: shown(first.ratio) })
        return theme.tokens['on-danger'] ? hard : `${hard} ${t('Its on-danger is the {{base}} base’s own: set one that this danger carries, in a file that says format 4.', { base: theme.base })}`
      })
  }
  if (sets('leave')) {
    const words = THEME_BASE_ON_LEAVE[theme.base]
    check('leave', [{ pair: 'the base’s words on leave', reads: ['leave'], least: 4.5, ratio: (l) => themeContrastRatio(words, l.leave) }],
      t('The words on Leave, in a call, pass contrast'),
      (first) => (theme.base === 'midnight'
        ? t('The words on Leave, in a call, are hard to read (the {{base}} base’s near-black words on leave: contrast {{ratio}}; 4.5 is the least). A file can’t set those words: pick a leave that carries them.', { base: theme.base, ratio: shown(first.ratio) })
        : t('The words on Leave, in a call, are hard to read (the {{base}} base’s white words on leave: contrast {{ratio}}; 4.5 is the least). A file can’t set those words: pick a leave that carries them.', { base: theme.base, ratio: shown(first.ratio) })))
  }
  if (sets('accent', 'accent-soft', 'accent-ink', 'selected', 'ink')) {
    // Each pair's own words, the pair and its least in them
    const refusedSwitch = (p: ThemeContrastPair) => {
      const ratio = shown(p.ratio)
      return p.pair === 'accent on selected' ? t('A switch’s chosen option is hard to tell from the others (accent on selected: contrast {{ratio}}; 3 is the least).', { ratio })
        : p.pair === 'ink on selected' ? t('The words of a switch’s other options are hard to read (ink on selected: contrast {{ratio}}; 4.5 is the least).', { ratio })
          : t('The words of a switch’s chosen option are hard to read (accent-ink on accent-soft: contrast {{ratio}}; 4.5 is the least).', { ratio })
    }
    const warnedSwitch = (p: ThemeContrastPair, accents: string) => {
      const values = { accents, accent: p.accent, ratio: shown(p.ratio) }
      return p.pair === 'accent on selected' ? t('With {{accents}}, a switch’s chosen option is hard to tell from the others on this theme ({{accent}}’s accent on selected: contrast {{ratio}}; 3 is the least).', values)
        : p.pair === 'ink on selected' ? t('With {{accents}}, the words of a switch’s other options are hard to read on this theme ({{accent}}’s ink on selected: contrast {{ratio}}; 4.5 is the least).', values)
          : t('With {{accents}}, the words of a switch’s chosen option are hard to read on this theme ({{accent}}’s accent-ink on accent-soft: contrast {{ratio}}; 4.5 is the least).', values)
    }
    check('switch', [
      { pair: 'accent on selected', reads: ['accent', 'selected'], least: 3, ratio: (l) => themeContrastRatio(l.accent, l.selected) },
      { pair: 'accent-ink on accent-soft', reads: ['accent-ink', 'accent-soft'], least: 4.5, ratio: (l) => themeContrastRatio(l['accent-ink'], l['accent-soft']) },
      { pair: 'ink on selected', reads: ['ink', 'selected'], least: 4.5, ratio: (l) => themeContrastRatio(l.ink, l.selected) },
    ], t('A switch shows which option is on, and its words pass contrast'),
      (first) => {
        const hard = refusedSwitch(first)
        if (first.pair !== 'accent-ink on accent-soft' || !!theme.tokens['accent-ink'] === !!theme.tokens['accent-soft']) return hard
        const [set, unset] = theme.tokens['accent-ink'] ? ['accent-ink', 'accent-soft'] : ['accent-soft', 'accent-ink']
        return `${hard} ${t('The file sets {{set}} and not {{unset}}, so it meets every accent’s own: set the two together.', { set, unset })}`
      },
      (first, who) => `${warnedSwitch(first, who.names)} ${theySee(who, 'switch')}`)
  }
  backdropCheck(theme, t, list, out, theySee)
  const texture = theme.texture
  if (texture) {
    // Each pair is one text color where one area's texture moves its ground one way, so the refusal can name the tiles
    const about = new Map<string, { area: ThemeTextureArea; light: boolean; text: string }>()
    const backdrop = theme.backdrop
    const layers = (backdrop?.layers ?? []).map((l) => ({ ...l, strength: reach(l) }))
    const margins = layers.flatMap((l) => (l.type === 'lines' && l.margin ? [l.margin] : []))
    const tilesOf = (area: ThemeTextureArea, light: boolean): Tile[] => (texture[area] ?? []).map((tile) => ({ grey: light ? THEME_TEXTURES[tile.tile].high : THEME_TEXTURES[tile.tile].low, blend: tile.blend, strength: tile.strength / 100 }))
    const dark = theme.base === 'dark'
    // A column's color and how solid it is: the channel list's, and the panels' (the list's own on a dark base)
    const columns = (l: Look): [Rgb, number][] => [
      [rgb(l.sidebar), backdrop ? backdrop.sidebar / 100 : 1],
      [rgb(dark ? l.sidebar : l.panel), backdrop ? (dark ? backdrop.sidebar : backdrop.panel) / 100 : 1],
    ]
    const seeThrough = !!backdrop && (backdrop.sidebar < 100 || (!dark && backdrop.panel < 100))
    /**
     * An area's grounds, its texture at its darkest or its lightest; `bare`, with no tile anywhere: what the backdrop
     * does on its own. Under a see-through column, the page of each place it stands beside: a chat window's (every
     * layer, the chat's texture), Home's and a call's (the whole window's layers, their texture), and any other page.
     */
    const known = new Map<string, Rgb[]>()
    const grounds = (area: ThemeTextureArea, light: boolean, bare: boolean, l: Look): Rgb[] => {
      const key = `${area}|${light}|${bare}|${l.paper}|${l.sidebar}|${l.panel}`
      let out = known.get(key)
      if (out) return out
      const paper = rgb(l.paper), whole = layers.filter((x) => !x.where)
      const tiles = (where: ThemeTextureArea) => (bare ? [] : tilesOf(where, light))
      // A margin is drawn over the texture, on the chat window's own sheet
      if (area === 'chat') out = ways(paper, layers).flatMap((g) => ways(textured(g, tiles('chat')), margins))
      else if (area === 'home') out = ways(paper, whole).map((g) => textured(g, tiles('home')))
      else {
        const unders = !seeThrough ? [paper] : [
          ...ways(paper, layers).map((g) => textured(g, tiles('chat'))),
          ...ways(paper, whole).map((g) => textured(g, tiles('home'))),
          ...ways(paper, whole),
        ]
        out = columns(l).flatMap(([color, solid]) => unders.map((u) => columnGround(color, solid, tiles('columns'), u)))
      }
      known.set(key, out)
      return out
    }
    const pairs: Pair[] = []
    for (const area of (['chat', 'columns', 'home'] as const).filter((a) => texture[a])) {
      const ground: ColorToken[] = area === 'columns' ? ['sidebar', 'panel', 'paper'] : ['paper']
      for (const light of [false, true]) {
        for (const text of [...TEXTURE_TEXT, ...(area === 'columns' ? [] : ['pin'] as const)]) {
          const pair = `${text} over the texture ${TEXTURE_PLACE[area]}, at its ${light ? 'lightest' : 'darkest'}`
          about.set(pair, { area, light, text })
          pairs.push({ pair, reads: [text, ...ground], least: 4.5, ratio: (l) => Math.min(...grounds(area, light, false, l).map((g) => ratioOf(rgb(l[text]), g))) })
        }
      }
    }
    // The file's own colors over its base's, as a pair of its own colors is measured
    const set = Object.fromEntries(Object.entries(theme.tokens).filter(([name, value]) => value && name !== 'font-display' && name !== 'font-sans'))
    const own = { ...baseTokens(theme.base, Accents[0]), ...set } as Look
    /**
     * The tiles that move an area's ground the way that fell short: "the haze-xl tile", "the tooth and grain tiles".
     * On a column, its own tiles over its color as it is drawn, and the page's seen through it.
     */
    const culprits = (area: ThemeTextureArea, light: boolean) => {
      const moves = (before: Rgb, after: Rgb) => (light ? luminance(after) > luminance(before) : luminance(after) < luminance(before))
      const one = (where: ThemeTextureArea) => (texture[where] ?? []).filter((_, i) => {
        const tile = tilesOf(where, light)[i], paper = rgb(own.paper)
        if (where !== 'columns') return moves(paper, blendTile(paper, tile))
        return columns(own).some(([color, solid]) => moves(columnGround(color, solid, [], paper), columnGround(color, solid, [tile], paper)))
      }).map((layer) => layer.tile)
      const names = [...new Set(area === 'columns' ? [...one('columns'), ...(seeThrough ? [...one('chat'), ...one('home')] : [])] : one(area))]
      // (one tile or none says "lightens", more "lighten": the messages below)
      return names.length === 0 ? { words: t('its texture'), many: false } : names.length === 1 ? { words: t('the {{tile}} tile', { tile: names[0] }), many: false }
        : { words: t('the {{tiles}} tiles', { tiles: list(names) }), many: true }
    }
    /** Where a texture lies, in words */
    const where = (area: ThemeTextureArea) => (area === 'chat' ? t('in the chat window') : area === 'columns' ? t('on the columns') : t('on the {{page}} and in calls', { page: t(DASHBOARD_WORD) }))
    const said = (p: ThemeContrastPair) => {
      const { area, light, text } = about.get(p.pair)!
      // (in the file's shade of an accent, its color: format 6)
      const color = (p.shade && p.accent && (theme.accents?.[p.accent] as Partial<Look> | undefined)?.[text as ColorToken]) || own[text as ColorToken]
      const short = (gs: Rgb[]) => Math.min(...gs.map((g) => ratioOf(rgb(color), g))) < p.least
      // Falling short on the colors alone, or with the backdrop and no tile at all: not what a tile does
      const plain = short(area === 'columns' ? columns(own).map(([color]) => color) : [rgb(own.paper)])
      const bare = !plain && short(grounds(area, light, true, own))
      return { area, plain, bare, light, tiles: culprits(area, light), text: text === 'accent-ink' ? t('text in the accent') : text === 'pin' ? t('the Pinned tag') : t('{{token}} text', { token: text }) }
    }
    check('texture', pairs, t('Text passes contrast over the theme’s texture'),
      (first) => {
        const s = said(first)
        const values = { where: where(s.area), text: s.text, ratio: shown(first.ratio), tiles: s.tiles.words }
        const columns = s.area === 'columns'
        if (s.plain) {
          return columns ? t('Text is hard to read {{where}}: {{text}} falls to contrast {{ratio}} over the texture (4.5 is the least), and is short of it on the columns’ own color already. Pick colors that carry it.', values)
            : t('Text is hard to read {{where}}: {{text}} falls to contrast {{ratio}} over the texture (4.5 is the least), and is short of it on the page’s own color already. Pick colors that carry it.', values)
        }
        if (s.bare) {
          if (columns) {
            return s.light ? t('Text is hard to read over the texture {{where}}: the backdrop under it lightens it until {{text}} falls to contrast {{ratio}} (4.5 is the least). Lower the strength of its layers there, or make the columns more solid.', values)
              : t('Text is hard to read over the texture {{where}}: the backdrop under it darkens it until {{text}} falls to contrast {{ratio}} (4.5 is the least). Lower the strength of its layers there, or make the columns more solid.', values)
          }
          return s.light ? t('Text is hard to read over the texture {{where}}: the backdrop under it lightens it until {{text}} falls to contrast {{ratio}} (4.5 is the least). Lower the strength of its layers there.', values)
            : t('Text is hard to read over the texture {{where}}: the backdrop under it darkens it until {{text}} falls to contrast {{ratio}} (4.5 is the least). Lower the strength of its layers there.', values)
        }
        if (columns && seeThrough) {
          if (s.tiles.many) {
            return s.light ? t('Text is hard to read over the texture {{where}}: {{tiles}} lighten it until {{text}} falls to contrast {{ratio}} (4.5 is the least). Lower its strength, or make the columns solid (a tile shows its own grey through a see-through column).', values)
              : t('Text is hard to read over the texture {{where}}: {{tiles}} darken it until {{text}} falls to contrast {{ratio}} (4.5 is the least). Lower its strength, or make the columns solid (a tile shows its own grey through a see-through column).', values)
          }
          return s.light ? t('Text is hard to read over the texture {{where}}: {{tiles}} lightens it until {{text}} falls to contrast {{ratio}} (4.5 is the least). Lower its strength, or make the columns solid (a tile shows its own grey through a see-through column).', values)
            : t('Text is hard to read over the texture {{where}}: {{tiles}} darkens it until {{text}} falls to contrast {{ratio}} (4.5 is the least). Lower its strength, or make the columns solid (a tile shows its own grey through a see-through column).', values)
        }
        if (s.tiles.many) {
          return s.light ? t('Text is hard to read over the texture {{where}}: {{tiles}} lighten it until {{text}} falls to contrast {{ratio}} (4.5 is the least). Lower its strength, or use a tile that only darkens.', values)
            : t('Text is hard to read over the texture {{where}}: {{tiles}} darken it until {{text}} falls to contrast {{ratio}} (4.5 is the least). Lower its strength, or use a tile that only lightens.', values)
        }
        return s.light ? t('Text is hard to read over the texture {{where}}: {{tiles}} lightens it until {{text}} falls to contrast {{ratio}} (4.5 is the least). Lower its strength, or use a tile that only darkens.', values)
          : t('Text is hard to read over the texture {{where}}: {{tiles}} darkens it until {{text}} falls to contrast {{ratio}} (4.5 is the least). Lower its strength, or use a tile that only lightens.', values)
      },
      (first, who) => `${t('With {{accents}}, text in the accent is hard to read over the texture {{where}} ({{accent}}: contrast {{ratio}}; 4.5 is the least).', { accents: who.names, where: where(said(first).area), accent: first.accent, ratio: shown(first.ratio) })} ${theySee(who, 'words')}`)
  }
  const code = codeContrast(theme)
  if (code) {
    const first = worst(code.pairs.filter((p) => !p.ok))
    const block = !!first && first.pair.endsWith('panel')
    const which = first && first.pair.split(' on ')[0]
    if (!first) out.push({ id: 'code', ok: true, warning: false, text: code.own ? t('Code colors pass contrast in a code block and inline') : t('The {{base}} base’s code colors pass contrast on this theme’s blocks', { base: theme.base }), pairs: code.pairs })
    else {
      const values = { pair: first.pair, ratio: shown(first.ratio), base: theme.base, token: which }
      if (code.own) {
        const hard = block ? t('Code is hard to read in a code block ({{pair}}: contrast {{ratio}}; 4.5 is the least).', values) : t('Code is hard to read in inline code ({{pair}}: contrast {{ratio}}; 4.5 is the least).', values)
        const own = theme.tokens[which as ThemeTokenName] ? null : block ? t('Its {{token}} is the {{base}} base’s own: set one that this panel carries.', values) : t('Its {{token}} is the {{base}} base’s own: set one that this surface carries.', values)
        out.push({ id: 'code', ok: false, warning: false, pairs: code.pairs, text: own ? `${hard} ${own}` : hard })
      } else out.push({ id: 'code', ok: true, warning: true, pairs: code.pairs,
        text: block ? t('Code shows in one color on this theme: the {{base}} base’s code colors are hard to read in a code block ({{pair}}: contrast {{ratio}}; 4.5 is the least). Set the six code colors, in a file that says format 5, to color it.', values)
          : t('Code shows in one color on this theme: the {{base}} base’s code colors are hard to read in inline code ({{pair}}: contrast {{ratio}}; 4.5 is the least). Set the six code colors, in a file that says format 5, to color it.', values) })
    }
  }
  return out
}

// (in a pair's name, in English; the words people read are below)
const BACKDROP_PLACE = { chat: 'in the chat window', page: 'on the other pages', window: 'behind the whole window', plain: 'on the page' } as const // i18n-english: a pair's name
type BackdropPlace = keyof typeof BACKDROP_PLACE
const BACKDROP_TEXT = ['ink', 'ink-soft', 'muted', 'accent'] as const
/**
 * Text over the backdrop (0.10.0): `ink`, `ink-soft`, `muted` and `accent`
 * (the color a message's links are drawn in) on every ground the layers make
 * at one point (backdropGrounds), 4.5 to 1. In the chat window every layer and
 * each margin; on the other pages (the dashboard, a call, settings) the layers
 * behind the whole window; one place when no layer is the chat's own and
 * there is no margin. Where the file's texture lies, the texture check holds
 * the three inks already (and refuses), so they aren't measured there twice,
 * unless a grid lies there (its crossings, two lines over each other, are
 * outside that check's model); the accent is, since that check holds
 * `accent-ink`. Without a backdrop the
 * ground is the page's own color, and a line is said only when something
 * falls short there (`ink` on it is the text check's, and refuses).
 *
 * Only ever a warning: the file's own colors falling short here install, as a
 * reader's accent does, so a theme worn today is worn after this check came.
 */
function backdropCheck(theme: ThemeFile, t: Translate, list: (items: string[]) => string, out: ThemeContrast[], theySee: (who: { many: boolean; all: boolean }, sees: 'words') => string) {
  const sets = (...names: ThemeTokenName[]) => setsAny(theme, names)
  const backdrop = theme.backdrop
  if (!backdrop && !sets('paper', 'ink-soft', 'muted', 'accent')) return
  const layers = backdrop?.layers ?? []
  const margins = layers.flatMap((l) => (l.type === 'lines' && l.margin ? [l.margin] : []))
  const whole = layers.filter((l) => !l.where)
  const texture = theme.texture
  const one = !layers.some((l) => l.where) && !margins.length
  const places = (text: (typeof BACKDROP_TEXT)[number]): BackdropPlace[] => {
    if (!backdrop) return text === 'ink' ? [] : ['plain']
    // (a grid crosses itself, which the texture check's model doesn't lay: the inks stay here under a texture where one
    // lies, or a faint texture would take a grid's crossings out of the check)
    const held = text !== 'accent'
    const chat = !(held && texture?.chat && !layers.some((l) => l.type === 'grid')), page = !(held && texture?.home && !whole.some((l) => l.type === 'grid'))
    if (one) return chat && page ? ['window'] : chat ? ['chat'] : page ? ['page'] : []
    return [...(chat ? ['chat' as const] : []), ...(page ? ['page' as const] : [])]
  }
  const known = new Map<string, number[]>()
  /** The grounds' luminances, for a page color: contrast reads no more of a ground than that */
  const grounds = (place: BackdropPlace, paper: string) => {
    const key = `${place}|${paper}`
    let found = known.get(key)
    if (!found) {
      const on = rgb(paper)
      found = place === 'plain' ? [luminance(on)] : place === 'chat' ? backdropGrounds(on, layers, margins) : backdropGrounds(on, whole, [])
      known.set(key, found)
    }
    return found
  }
  const about = new Map<string, { place: BackdropPlace; text: (typeof BACKDROP_TEXT)[number] }>()
  const pairs: Pair[] = []
  for (const text of BACKDROP_TEXT) {
    for (const place of places(text)) {
      const pair = `${text} over the backdrop ${BACKDROP_PLACE[place]}`
      about.set(pair, { place, text })
      pairs.push({ pair, reads: [text, 'paper'], least: 4.5, ratio: (l) => {
        const ink = luminance(rgb(l[text]))
        let least = Infinity
        for (const g of grounds(place, l.paper)) least = Math.min(least, (Math.max(ink, g) + 0.05) / (Math.min(ink, g) + 0.05))
        return least
      } })
    }
  }
  const all = pairs.flatMap((p) => measure(theme, p))
  const own = all.filter(ownPair), readers = all.filter((p) => !ownPair(p))
  const ownShort = own.filter((p) => !p.ok), readerShort = readers.filter((p) => !p.ok)
  /** Short on the page's own color already, with no layer over it: no strength fixes that */
  const plainly = (p: ThemeContrastPair) => {
    const text = about.get(p.pair)!.text, base = baseTokens(theme.base, p.accent ?? Accents[0])
    // (a reader's pair is the accent's, theirs: the file leaves it to them, or they put theirs over it; in the file's
    // shade of it, where it names one)
    const color = p.accent ? (p.shade && theme.accents?.[p.accent]?.accent) || base.accent : (theme.tokens[text] || base[text])
    return themeContrastRatio(color, theme.tokens.paper || base.paper) < p.least
  }
  const where = (place: BackdropPlace) => (place === 'chat' ? t('in the chat window') : t('on the {{page}}, in calls and in settings', { page: t(DASHBOARD_WORD) }))
  if (ownShort.length) {
    const first = worst(ownShort), { place, text } = about.get(first.pair)!
    const values = { text: first.shade && first.accent ? t('its shade of {{accent}}', { accent: first.accent }) : text === 'accent' ? t('text in the accent') : t('{{token}} text', { token: text }), ratio: shown(first.ratio) }
    const said = place === 'plain' || plainly(first) ? t('Some text is hard to read on the page itself: {{text}} has contrast {{ratio}} on paper (4.5 is the least). Pick colors that carry it.', values)
      : place === 'window' ? t('Text may be hard to read over this theme’s backdrop: {{text}} falls to contrast {{ratio}} where its layers are strongest (4.5 is the least). Lower their strength, or move the text colors further from them.', values)
        : t('Text may be hard to read over this theme’s backdrop {{where}}: {{text}} falls to contrast {{ratio}} where its layers are strongest (4.5 is the least). Lower their strength there, or move the text colors further from them.', { text: values.text, ratio: values.ratio, where: where(place) })
    out.push({ id: 'backdrop', ok: true, warning: true, text: said, pairs: own })
  }
  if (readerShort.length) {
    const first = worst(readerShort), { place } = about.get(first.pair)!
    const who = accentsNamed(readerShort, t, list)
    const values = { accents: who.names, accent: first.accent, ratio: shown(first.ratio) }
    const said = place === 'plain' || plainly(first) ? t('With {{accents}}, links are hard to read on this theme’s page ({{accent}} on paper: contrast {{ratio}}; 4.5 is the least).', values)
      : place === 'window' ? t('With {{accents}}, links are hard to read over this theme’s backdrop ({{accent}}: contrast {{ratio}}; 4.5 is the least).', values)
        : t('With {{accents}}, links are hard to read over this theme’s backdrop {{where}} ({{accent}}: contrast {{ratio}}; 4.5 is the least).', { accents: values.accents, accent: values.accent, ratio: values.ratio, where: where(place) })
    out.push({ id: 'backdrop', ok: true, warning: true, text: `${said} ${theySee(who, 'words')}`, pairs: ownShort.length ? readers : all })
  }
  if (!ownShort.length && !readerShort.length && backdrop) out.push({ id: 'backdrop', ok: true, warning: false, text: t('Text passes contrast over the theme’s backdrop'), pairs: all })
}

/**
 * Each code color on the two grounds code sits on, as the page will have
 * them: the file's tokens over its base's. Null when there is nothing to
 * check (the theme sets no code color, no panel and no surface: the base's
 * own palette, which passes). `own` is whether the theme sets a code color.
 */
function codeContrast(theme: ThemeFile): { own: boolean; pairs: ThemeContrastPair[] } | null {
  const own = THEME_CODE_TOKENS.some((t) => !!theme.tokens[t])
  if (!own && !theme.tokens.panel && !theme.tokens.surface) return null
  // Code reads no accent token, so the base's own colors are enough (and keep the accents' table out of the page's first load)
  const look = { ...THEME_BASE_TOKENS[theme.base], ...Object.fromEntries(Object.entries(theme.tokens).filter(([, v]) => !!v)) } as Look
  const pairs = THEME_CODE_TOKENS.flatMap((t) => (['panel', 'surface'] as const).map((ground) => {
    const ratio = themeContrastRatio(look[t], look[ground])
    return { pair: `${t} on ${ground}`, accent: null, ratio, least: 4.5, ok: ratio >= 4.5 }
  }))
  return { own, pairs }
}

/**
 * What a theme adds to themeProperties for its code: nothing when it sets a
 * code color (the install check held those to 4.5 to 1) or its base's
 * palette passes on its panel and surface; else the six code colors as its
 * ink, so code is one readable color rather than six faint ones (the install
 * check's warning says so). The client lays this over themeProperties.
 */
export function themeCodeProperties(theme: ThemeFile): Record<string, string> {
  const code = codeContrast(theme)
  if (!code || code.own || code.pairs.every((p) => p.ok)) return {}
  const ink = theme.tokens.ink ?? THEME_BASE_TOKENS[theme.base].ink!
  return Object.fromEntries(THEME_CODE_TOKENS.map((t) => [`--${t}`, ink]))
}

/**
 * What a theme adds to themeProperties for a reader's accent (0.10.0, format 6): its own shade of that accent, the
 * tokens it names, wherever the reader's accent shows on it: each token the theme leaves to the reader, and with
 * `readerAccent` ("Use my accent" over a theme that fixes all six) every one. Nothing for an accent it names no shade
 * of, or for a theme without shades. The client lays this over themeProperties, with the same `readerAccent`.
 */
export function themeAccentProperties(theme: ThemeFile, accent: Accent | null | undefined, { readerAccent = false } = {}): Record<string, string> {
  const shade = accent ? theme.accents?.[accent] : undefined
  if (!shade) return {}
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(shade)) if (value && (readerAccent || !theme.tokens[name as ThemeTokenName])) out[`--${name}`] = value
  return out
}

/**
 * What sits over a banner made in the app (0.9.21): the close button and a line of text. The close button is read
 * against the colour the eye takes the banner for (a gradient's middle, a pattern's ground with a share of its lines):
 * `strong` asks for its darker backing (white on 62 percent black, with a faint ring) where white on today's 30 percent
 * wouldn't reach 3 to 1, and `ratio` is its contrast as it'll be drawn. The line of text is read against every colour it
 * can lie over (a gradient's two ends, a pattern's ground and its lines), since a long line spans the banner: `ink` is
 * white or near black, whichever is better against the worst of them; where even that is under 4.5 to 1 (the bar for
 * text of its size: the line is often under 24 px, where 3 to 1 is too little), `band` is the
 * translucent backing it's drawn on (dark under white ink, light under dark), and `textRatio` is the worst contrast
 * the line gets as drawn.
 */
export function bannerScrim(d: BannerDesign): { ink: string; strong: boolean; ratio: number; band: string | null; textRatio: number } {
  const [a, b] = bannerColors(d)
  const seen = d.kind === 'gradient' ? mixHex(a, b, 0.5) : d.kind === 'pattern' ? mixHex(a, b, 0.18) : a
  const asRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb
  const ground = asRgb(seen), white: Rgb = [255, 255, 255], black: Rgb = [0, 0, 0], dark: Rgb = [20, 20, 24]
  const usual = ratioOf(white, over(black, ground, 0.3))
  const strong = usual < 3
  const under = (d.kind === 'color' ? [a] : [a, b]).map(asRgb)
  const worst = (ink: Rgb, on: Rgb[]) => Math.min(...on.map((c) => ratioOf(ink, c)))
  const lightInk = worst(white, under) >= worst(dark, under)
  const inkRgb = lightInk ? white : dark
  let textRatio = worst(inkRgb, under), band: string | null = null
  if (textRatio < 4.5) {
    band = lightInk ? 'rgba(0, 0, 0, 0.55)' : 'rgba(255, 255, 255, 0.72)'
    textRatio = worst(inkRgb, under.map((c) => (lightInk ? over(black, c, 0.55) : over(white, c, 0.72))))
  }
  return { ink: lightInk ? '#ffffff' : '#141418', strong, ratio: strong ? ratioOf(white, over(black, ground, 0.62)) : usual, band, textRatio }
}
