import { z } from 'zod'
import { FILLED_IN_LATER, tk } from './tk.js'

/**
 * The Theming Interface (0.8.0; format 2 in 0.9.2, format 3 in 0.9.10, format 4 in 0.9.13, format 5 in 0.9.15 and format 6 in 0.10.0, below): a theme is data, values for
 * the app's design tokens (the CSS custom properties in index.css) on top
 * of one of the built-in themes. No style rules, no code, no URLs, so a
 * theme can't target the app's internals, run anything or leak what's on
 * screen. Documented in docs/api/themes.md; the list below is the
 * documented set.
 * @since 0.8.0
 */
export const THEME_FORMAT = 6

// A token's `about` is a phrase for the catalog (0.9.20), translated where it's drawn. A refusal below is a catalog key
// too, its numbers named ({{max}}): whoever shows one fills them in (issueValues in @slandr/shared).
/** @since 0.8.0 */
export const THEME_TOKENS = [
  // Surfaces, back to front
  { name: 'paper', kind: 'color', about: tk('The page behind everything, and the chat') },
  { name: 'sidebar', kind: 'color', about: tk('The channel list and server menu; on a dark base the panels beside the chat too') },
  { name: 'panel', kind: 'color', about: tk('Dialogs, and the panels beside the chat on a light or midnight base') },
  { name: 'surface', kind: 'color', about: tk('Cards, inputs and menus') },
  // Text
  { name: 'ink', kind: 'color', about: tk('Text') },
  { name: 'ink-soft', kind: 'color', about: tk('Quieter text') },
  { name: 'muted', kind: 'color', about: tk('Secondary text: times, hints, labels') },
  // Lines and states
  { name: 'line', kind: 'color', about: tk('Dividers') },
  { name: 'edge', kind: 'color', about: tk('Borders of inputs and buttons') },
  { name: 'faint', kind: 'color', about: tk('The lightest borders and dashed outlines') },
  { name: 'selected', kind: 'color', about: tk('The selected channel or row') },
  { name: 'hover', kind: 'color', about: tk('A row or button under the pointer') },
  { name: 'track', kind: 'color', about: tk('Switch tracks, sliders and placeholders') },
  // The accent, which otherwise comes from the accent picked
  { name: 'accent', kind: 'color', about: tk('The accent: buttons, links, the selected state') },
  { name: 'accent-dark', kind: 'color', about: tk('The accent under the pointer') },
  { name: 'accent-soft', kind: 'color', about: tk('A tint of the accent, behind highlighted rows') },
  { name: 'accent-ink', kind: 'color', about: tk('Text in the accent on light surfaces') },
  { name: 'on-accent', kind: 'color', about: tk('Text on the accent') },
  { name: 'wordmark', kind: 'color', about: tk('The Slandr wordmark') },
  // Meaningful colors
  { name: 'danger', kind: 'color', about: tk('Destructive buttons and errors') },
  { name: 'danger-soft', kind: 'color', about: tk('Behind a warning') },
  { name: 'danger-ink', kind: 'color', about: tk('Warning text') },
  { name: 'danger-line', kind: 'color', about: tk("A warning's border") },
  { name: 'danger-muted', kind: 'color', about: tk('Quieter warning text') },
  { name: 'on-danger', kind: 'color', about: tk('Text on a destructive button') },
  { name: 'leave', kind: 'color', about: tk('Leaving a call') },
  { name: 'pin', kind: 'color', about: tk('The Pinned tag') },
  { name: 'mark', kind: 'color', about: tk('A search match') },
  { name: 'ok', kind: 'color', about: tk('Connected, confirmed') },
  { name: 'warn', kind: 'color', about: tk('A weak connection') },
  // Code colors (format 5): a fenced block's words, as the highlighter sorts them; on `panel` (a block). Inline code stays `ink`.
  { name: 'code-keyword', kind: 'color', about: tk('Code: keywords (if, return, const), and a tag in HTML') },
  { name: 'code-string', kind: 'color', about: tk('Code: strings, and what a diff adds') },
  { name: 'code-number', kind: 'color', about: tk('Code: numbers, true and false, constants, what a diff takes away') },
  { name: 'code-comment', kind: 'color', about: tk('Code: comments') },
  { name: 'code-function', kind: 'color', about: tk('Code: function and class names, properties and keys') },
  { name: 'code-punctuation', kind: 'color', about: tk('Code: brackets, operators and other punctuation') },
  // Type
  { name: 'font-display', kind: 'font', about: tk('Headings and the wordmark: a font-family list') },
  { name: 'font-sans', kind: 'font', about: tk('Everything else: a font-family list') },
] as const

/** @since 0.8.0 */
export type ThemeTokenName = (typeof THEME_TOKENS)[number]['name']
/**
 * The accent's six: a theme that sets them all fixes its accent; a reader may choose their own over it (0.9.8).
 * @since 0.9.8
 */
export const ACCENT_TOKENS = ['accent', 'accent-dark', 'accent-soft', 'accent-ink', 'on-accent', 'wordmark'] as const satisfies readonly ThemeTokenName[]
/**
 * Whether a theme fixes its accent (sets all six), so the reader's choice would have no say
 * @since 0.9.8
 */
export const fixesAccent = (theme: { tokens: Partial<Record<ThemeTokenName, string>> }) => ACCENT_TOKENS.every((t) => !!theme.tokens[t])
/**
 * The nine accents a reader picks from (Appearance → Accent), each drawn on every base by the stylesheet. A theme file
 * may name its own shade of any of them (format 6, `accents`).
 * @since 0.10.0
 */
export const THEME_ACCENTS = ['plum', 'violet', 'iris', 'ocean', 'pine', 'moss', 'ochre', 'amber', 'slate'] as const
/** @since 0.10.0 */
export type ThemeAccentName = (typeof THEME_ACCENTS)[number]
/** @since 0.8.0 */
export const THEME_TOKEN_NAMES = THEME_TOKENS.map((t) => t.name) as ThemeTokenName[]
/** @since 0.8.0 */
export const THEME_BASES = ['light', 'dark', 'midnight'] as const
/** @since 0.8.0 */
export type ThemeBase = (typeof THEME_BASES)[number]
/**
 * The six code colors (format 5), by the name a token and its style take
 * @since 0.9.15
 */
export const THEME_CODE_KINDS = ['keyword', 'string', 'number', 'comment', 'function', 'punctuation'] as const
/** @since 0.9.15 */
export type ThemeCodeKind = (typeof THEME_CODE_KINDS)[number]
/** @since 0.9.15 */
export const THEME_CODE_TOKENS = THEME_CODE_KINDS.map((k) => `code-${k}` as const) satisfies readonly ThemeTokenName[]
/**
 * The tokens that came after format 1, and the format each came with: a
 * file that sets one says that number or a later one, so a Slandr from
 * before the token says the file is newer than it reads, in place of
 * "unknown key". Format 4 (0.9.13): `on-danger`. Format 5 (0.9.15): the six
 * code colors.
 * @since 0.9.13
 */
export const THEME_TOKEN_FORMATS: Partial<Record<ThemeTokenName, 4 | 5>> = { 'on-danger': 4, ...Object.fromEntries(THEME_CODE_TOKENS.map((t) => [t, 5])) }

// "R G B", each 0–255, as index.css writes them (for Tailwind's opacity modifiers).
/** @since 0.8.0 */
export const ThemeColorSchema = z.string().trim().regex(/^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)( (25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){2}$/, tk('A color is "R G B", each 0 to 255'))
// A font-family list: names, quotes, commas, hyphens. No url(), no parentheses, nothing else.
/** @since 0.8.0 */
export const ThemeFontSchema = z.string().trim().min(1).max(200).regex(/^[\p{L}\p{N} '",-]+$/u, tk('A font is a list of family names'))

const tokenShape = Object.fromEntries(THEME_TOKENS.map((t) => [t.name, (t.kind === 'font' ? ThemeFontSchema : ThemeColorSchema).optional()])) as Record<ThemeTokenName, z.ZodOptional<z.ZodString>>

/**
 * Format 2 (0.9.2) adds what a theme needs to be more than a recolour:
 * corner shapes, a backdrop behind the window, a glow, the display type's
 * size, weight and case, and (in a package an Admin installs) its own
 * fonts. All of it is still values: numbers, colors and names from short
 * lists. The app draws the backdrop and the glow from them; a theme never
 * supplies CSS, an image or an address. A format 1 file is a format 2 file
 * that sets none of this.
 *
 * Format 3 (0.9.10) is the number for what 0.9.8 added to a backdrop and to
 * display type under format 2's name: a layer that moves, a grid turned on
 * its corners, the channel header's solidity, a light placed past the
 * window's edge, display type under 80 percent. A file that uses any of it
 * says 3, so a Slandr older than 0.9.8, which can't draw it, says the file
 * is newer than it reads in place of a range error. A file that says 2 and
 * uses them still loads: 0.9.8 and 0.9.9 read them that way, and themes
 * kept on accounts since then say 2.
 *
 * Format 4 (0.9.13) is the number for what 0.9.13 adds to a theme file:
 * the `on-danger` token, the text on a destructive button, and `depth`,
 * how a theme on a midnight base draws its depth (below). A file that
 * sets either says 4, and one that says 1, 2 or 3 and sets one is refused
 * with that sentence: no released Slandr ever read the token under an older
 * number, so there is nothing to keep loading, and a Slandr before 0.9.13
 * meeting the file says it is newer than it reads. Everything a format 1,
 * 2 or 3 file could say, it still says.
 *
 * Format 5 (0.9.15) adds what the Stationery Set and the Developer Set
 * asked of a theme file: a texture (grey tiles Slandr ships, blended into
 * the ground under them, below), a `lines` layer for the backdrop, a
 * layer drawn behind the chat window only (`where: "chat"`), a grid's
 * `weight`, and code colors: six tokens for a fenced block's words
 * (`code-keyword` … `code-punctuation`) with a weight, italics or an
 * underline each (`code`). A file that uses any of it says 5, refused by
 * name otherwise as format 4's are, and a Slandr before 0.9.15 says it is
 * newer than it reads.
 */
const percent = z.number().min(0).max(100)
/** A point of the window, in percent; a backdrop's light may sit past an edge */
const place = z.number().min(-50).max(150)

/**
 * The four roundings every corner in the app is one of, in px (an avatar's in percent: 50 is a circle, 0 a square).
 * @since 0.9.2
 */
export const ThemeCornersSchema = z.object({
  /** Buttons, inputs, rows and menus (they are 10px by default) */
  control: z.number().min(0).max(24).optional(),
  /** Cards, dialogs and sheets (14px by default) */
  card: z.number().min(0).max(40).optional(),
  /** The fully round buttons and tags: 0 squares them, 999 keeps them round */
  pill: z.number().min(0).max(999).optional(),
  /** People's pictures and (0.9.13) servers' icons, in percent of their size: 50 a circle, 0 a square. Left out, a picture is a circle and a server's icon 32 percent */
  avatar: z.number().min(0).max(50).optional(),
}).strict()

/**
 * How a layer moves (0.9.8): a name from a short list and how long one
 * loop takes, never keyframes. The app draws it by moving, scaling or
 * fading the layer's own sheet, so nothing is repainted; the layer as the
 * file states it is the most it ever shows, and motion only takes away
 * from that. Slow by rule (20 seconds a loop at the least), and still
 * unless the reader's Animated images setting is Always and their Motion
 * setting is Full (0.9.13: Calm and Off stop it).
 *   drift:   toward the middle of the window and back (a linear layer: along its line)
 *   breathe: ebbs, smaller and fainter, and swells back
 *   sway:    side to side
 *   scroll:  a grid only: steadily down, one cell a loop
 * @since 0.9.8
 */
export const THEME_MOTIONS = ['drift', 'breathe', 'sway'] as const
const loop = z.number().min(20).max(600).default(60)
/** @since 0.9.8 */
export const ThemeMotionSchema = z.object({ type: z.enum(THEME_MOTIONS), speed: loop }).strict()
/** @since 0.9.8 */
export const ThemeGridMotionSchema = z.object({ type: z.enum([...THEME_MOTIONS, 'scroll']), speed: loop }).strict()

/**
 * Where a layer is drawn (format 5): left out, behind the whole window as
 * it always was; `chat`, behind the chat window only (a channel, a
 * conversation, a forum or pages), not on Home, in a call or in settings.
 * Such a layer stays still: a backdrop that moves moves its other layers.
 * @since 0.9.15
 */
export const THEME_LAYER_PLACES = ['chat'] as const
const where = z.enum(THEME_LAYER_PLACES).optional()
/** A line's width in px (format 5): a grid's, and a lines layer's, which a band as wide as half its spacing makes stripes */
const weight = (most: number) => z.number().min(0.5).max(most)

/**
 * Tractor-feed holes (format 5), a lines layer's: a strip `width` px wide down each side of the chat window (a
 * channel, a conversation, a forum, and a thread or a page's discussion where it is the whole page), with a round
 * hole `hole` px across its middle (the radius: 4 is a hole 8 px wide) every `spacing` px, and a perforation, a line
 * along each strip's inner edge: `true` or `"dashed"`, `"dotted"`, `"solid"`, or `false` for none. The app draws
 * them from the theme's own colors, the hole in `selected` with a faint ring of `edge` and the perforation in
 * `edge`, never an image. The left strip lies in the room the list leaves before the avatars, so nothing moves;
 * the messages give up the right strip's width. A phone draws them smaller (feedOnPhone); forced colours none.
 * @since 0.9.15
 */
export const ThemeFeedSchema = z.object({
  width: z.number().min(12).max(28).default(22),
  hole: z.number().min(1.5).max(10).default(4),
  spacing: z.number().min(6).max(64).default(24),
  perforation: z.union([z.boolean(), z.enum(['dashed', 'dotted', 'solid'])]).default(true),
}).strict()
  .superRefine((f, ctx) => {
    // The hole and its ring inside the strip, clear of the perforation; the rings never touching
    if (f.hole > f.width / 2 - 2) ctx.addIssue({ code: z.ZodIssueCode.custom, message: tk('A feed hole fits its strip: at most {{max}} px for a strip {{width}} px wide', FILLED_IN_LATER), params: { max: f.width / 2 - 2, width: f.width }, path: ['hole'] })
    if (f.spacing < f.hole * 2 + 4) ctx.addIssue({ code: z.ZodIssueCode.custom, message: tk('Feed holes don\u2019t touch: their spacing is at least {{min}} px for holes of {{hole}}', FILLED_IN_LATER), params: { min: f.hole * 2 + 4, hole: f.hole }, path: ['spacing'] })
  })
/** @since 0.9.15 */
export type ThemeFeed = z.infer<typeof ThemeFeedSchema>
/**
 * The strips on a phone (below 768 px), where the list's own room before the avatars is 16 px, not 36: the width at
 * six elevenths (22 px is 12), the hole and the spacing at three quarters (4 is 3, 24 is 18), each kept inside the
 * rules the schema holds a file to. In px.
 * @since 0.9.15
 */
export function feedOnPhone(f: Pick<ThemeFeed, 'width' | 'hole' | 'spacing'>): { width: number; hole: number; spacing: number } {
  const width = Math.max(8, Math.round((f.width * 6) / 11))
  const hole = Math.max(1, Math.min(Math.round(f.hole * 1.5) / 2, width / 2 - 2))
  return { width, hole, spacing: Math.max(hole * 2 + 4, Math.round(f.spacing * 0.75)) }
}

/**
 * One layer of a backdrop: a wash of one color, drawn by the app.
 * @since 0.9.2
 */
export const ThemeBackdropLayerSchema = z.discriminatedUnion('type', [
  /** Fades from the color to nothing along an angle (degrees; 180 is top to bottom) */
  z.object({ type: z.literal('linear'), color: ThemeColorSchema, strength: percent, angle: z.number().min(0).max(360).default(180), motion: ThemeMotionSchema.optional(), where }).strict(),
  /** A glow of the color around a point (percent across, percent down; outside the window too, from -50 to 150, for a light that rises from below an edge), reaching `size` percent of it */
  z.object({ type: z.literal('radial'), color: ThemeColorSchema, strength: percent, at: z.tuple([place, place]).default([50, 0]), size: z.number().min(10).max(150).default(70), motion: ThemeMotionSchema.optional(), where }).strict(),
  /** Thin lines of the color, `size` px apart, both ways; `angle` turns the whole grid (0 to 90 degrees: 45 stands the squares on their corners); `weight` (format 5) their width, 1 px unless it says */
  z.object({ type: z.literal('grid'), color: ThemeColorSchema, strength: percent, size: z.number().min(8).max(200).default(24), angle: z.number().min(0).max(90).default(0), weight: weight(10).optional(), motion: ThemeGridMotionSchema.optional(), where }).strict(),
  /**
   * Lines one way (format 5), `size` px apart and `weight` px wide (1 unless
   * it says; half the size makes even bands): `angle` 0 runs them across the
   * window, 90 down it. A `margin` is one more line down the chat window,
   * in its own color and strength: a ruled page's margin, drawn in the chat
   * window only. `at` is `"gutter"`, between the messages' avatars and their
   * names and words, wherever the list's layout puts them (its density, the
   * window's width), or px from the chat window's left edge. A `feed` is a
   * strip of tractor-feed holes down each side of the chat window (below).
   * Still, always.
   */
  z.object({
    type: z.literal('lines'), color: ThemeColorSchema, strength: percent, size: z.number().min(4).max(200).default(24), angle: z.number().min(0).max(180).default(0), weight: weight(100).optional(),
    margin: z.object({ color: ThemeColorSchema, strength: percent, at: z.union([z.literal('gutter'), z.number().min(0).max(400)]), weight: weight(8).optional() }).strict().optional(),
    feed: ThemeFeedSchema.optional(),
    where,
  }).strict(),
])
type BackdropLayer = z.infer<typeof ThemeBackdropLayerSchema>
/**
 * How a layer moves, if it does (a lines layer never does)
 * @since 0.9.15
 */
export const layerMotion = (l: BackdropLayer) => ('motion' in l ? l.motion : undefined)

/** @since 0.9.2 */
export const ThemeBackdropSchema = z.object({
  /** Up to three, the first on top */
  layers: z.array(ThemeBackdropLayerSchema).min(1).max(3),
  /** How solid the chat, the channel list and the panels stay over it, in percent (60 to 100; 100 hides the backdrop there) */
  paper: z.number().min(60).max(100).default(100),
  sidebar: z.number().min(60).max(100).default(85),
  panel: z.number().min(60).max(100).default(85),
  /** The bar at the top of a channel or conversation (0.9.8), 0 to 100: 0 leaves the backdrop showing behind it as it does in the chat, 100 covers it */
  header: z.number().min(0).max(100).default(0),
}).strict()
  .superRefine((b, ctx) => b.layers.forEach((l, i) => {
    const at = ['layers', i]
    if ((l.type === 'grid' || l.type === 'lines') && l.weight !== undefined && l.weight >= l.size) ctx.addIssue({ code: z.ZodIssueCode.custom, message: l.type === 'grid' ? tk("A grid's weight is less than its size, or it is one solid color") : tk("A lines layer's weight is less than its size, or it is one solid color"), path: [...at, 'weight'] })
    if (l.where && layerMotion(l)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: tk('A layer for the chat window only stays still: it can\u2019t move'), path: [...at, 'motion'] })
  }))

/**
 * A soft light around main buttons and unread badges; never on text.
 * @since 0.9.2
 */
export const ThemeGlowSchema = z.object({ color: ThemeColorSchema, strength: percent }).strict()

/**
 * How depth is drawn on a midnight base (format 4, 0.9.13): what lies under
 * something else (the list under the page, the page under the bar, the
 * server rail) and what stands over it (a card, a menu, a dialog). On black
 * a shadow is not seen, so Midnight draws it as a glow of the accent:
 * `glow`, which is what a midnight theme gets when it says nothing. A theme
 * whose ground is a colour a shadow can be seen on says `shadow`, and gets
 * a plain shadow, darker than Dark's for a dark ground. A light or dark base
 * always draws a plain shadow, so there the field is refused. One word from
 * a short list, as a backdrop's motion is: the app owns the shadows.
 * @since 0.9.13
 */
export const THEME_DEPTHS = ['glow', 'shadow'] as const

/**
 * How headings are set, on top of the `font-display` token.
 * @since 0.9.2
 */
export const ThemeDisplaySchema = z.object({
  /** Percent of the usual size (down to 50, since a pixel or display face can run large at its nominal size) */
  size: z.number().min(50).max(130).optional(),
  weight: z.number().int().min(300).max(900).optional(),
  case: z.enum(['none', 'upper']).optional(),
  /** Letter spacing in hundredths of an em */
  tracking: z.number().min(-5).max(20).optional(),
}).strict()

/**
 * Texture (format 5): grey tiles Slandr ships (the client's
 * public/textures, made by a script kept with Slandr's own packs) and
 * blends into the ground under them, so paper can have its tooth and a slate
 * its grit. A theme names tiles from this list, never an image of its own.
 * Each is a square `size` px across, grey around the middle (128), where a
 * soft-light or overlay blend changes nothing: lighter than that lightens
 * the ground, darker darkens it. `low` and `high` are its 1st and 99th
 * percentile grey (what textures.py prints), which the install check
 * measures text against. A name ending in `-d` is a tile's dark half
 * (nothing over the middle: it only darkens), for a dark theme.
 * @since 0.9.15
 */
export const THEME_TEXTURES = {
  grain: { size: 256, low: 48, high: 206 },
  'grain-d': { size: 256, low: 48, high: 128 },
  tooth: { size: 256, low: 67, high: 188 },
  'tooth-d': { size: 256, low: 67, high: 128 },
  mottle: { size: 512, low: 77, high: 174 },
  'mottle-d': { size: 512, low: 77, high: 128 },
  haze: { size: 512, low: 128, high: 174 },
  'haze-xl': { size: 1024, low: 128, high: 190 },
  'dust-light': { size: 256, low: 127, high: 211 },
  'dust-dark': { size: 256, low: 53, high: 128 },
  'fiber-across': { size: 512, low: 68, high: 191 },
  'fiber-cross': { size: 512, low: 76, high: 183 },
  smear: { size: 512, low: 128, high: 250 },
  halftone: { size: 252, low: 68, high: 128 },
  punch: { size: 240, low: 80, high: 255 },
} as const satisfies Record<string, { size: number; low: number; high: number }>
/** @since 0.9.15 */
export type ThemeTextureName = keyof typeof THEME_TEXTURES
/** @since 0.9.15 */
export const THEME_TEXTURE_NAMES = Object.keys(THEME_TEXTURES) as [ThemeTextureName, ...ThemeTextureName[]]
/**
 * How a tile meets the ground: soft-light and overlay leave the ground where the tile is the middle grey, multiply only darkens
 * @since 0.9.15
 */
export const THEME_TEXTURE_BLENDS = ['soft-light', 'overlay', 'multiply'] as const
/**
 * Where a texture goes: the chat window, the two columns beside it (the channel or conversation list, and members, a thread or pins), and Home and calls
 * @since 0.9.15
 */
export const THEME_TEXTURE_AREAS = ['chat', 'columns', 'home'] as const
/** @since 0.9.15 */
export type ThemeTextureArea = (typeof THEME_TEXTURE_AREAS)[number]

/**
 * One tile, blended at a strength (percent: how much of the blend shows). `soften` blurs the tile first, by px: on the columns only.
 * @since 0.9.15
 */
export const ThemeTextureLayerSchema = z.object({
  // (a name that isn't one of them; a tile that isn't a name at all keeps zod's own words)
  tile: z.enum(THEME_TEXTURE_NAMES, { errorMap: (issue, ctx) => ({ message: issue.code === 'invalid_enum_value' ? tk("A tile is one of Slandr's own: {{options}}", FILLED_IN_LATER) : ctx.defaultError }) }),
  blend: z.enum(THEME_TEXTURE_BLENDS).default('soft-light'),
  strength: percent,
  soften: z.number().min(0).max(4).optional(),
}).strict()
const textureLayers = z.array(ThemeTextureLayerSchema).min(1).max(2)
/**
 * Up to two tiles an area, the first on top. Drawn still: a texture never
 * moves, under a backdrop that moves too, and the reader's Motion setting
 * changes nothing here. Home and a call stay sharp (a blur there reads as a
 * low-resolution picture), so `soften` is for the columns.
 * @since 0.9.15
 */
export const ThemeTextureSchema = z.object({ chat: textureLayers.optional(), columns: textureLayers.optional(), home: textureLayers.optional() }).strict()
  .refine((t) => !!(t.chat || t.columns || t.home), tk('A texture names at least one place: chat, columns or home'))
  .superRefine((t, ctx) => {
    for (const area of ['chat', 'home'] as const) t[area]?.forEach((l, i) => { if (l.soften) ctx.addIssue({ code: z.ZodIssueCode.custom, message: tk('Soften is for the columns: the chat window, Home and calls keep a texture sharp'), path: [area, i, 'soften'] }) })
  })
/** @since 0.9.15 */
export type ThemeTexture = z.infer<typeof ThemeTextureSchema>

/**
 * Code's type (format 5): beside each code color, a weight, italics or an
 * underline, so a theme in one ink can still tell a keyword from a name.
 * Keyed by the color's kind (`keyword`, not `code-keyword`).
 * @since 0.9.15
 */
export const ThemeCodeStyleSchema = z.object({
  weight: z.number().int().min(300).max(900).multipleOf(100).optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
}).strict()
/** @since 0.9.15 */
export const ThemeCodeSchema = z.object(Object.fromEntries(THEME_CODE_KINDS.map((k) => [k, ThemeCodeStyleSchema.optional()])) as Record<ThemeCodeKind, z.ZodOptional<typeof ThemeCodeStyleSchema>>).strict()
  .refine((c) => Object.values(c).some(Boolean), tk('Code names at least one of keyword, string, number, comment, function or punctuation'))
/** @since 0.9.15 */
export type ThemeCode = z.infer<typeof ThemeCodeSchema>

/**
 * A font carried in a theme package: a WOFF2 file beside theme.json, named
 * here and by a `font-display` or `font-sans` token. Only in a package an
 * Admin installs; a theme file someone loads for themselves has none.
 * @since 0.9.2
 */
export const ThemeFontFileSchema = z.object({
  family: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N} -]+$/u, tk('A family name is letters, numbers, spaces and hyphens')),
  /** Its path in the package: fonts/<name>.woff2 */
  file: z.string().regex(/^fonts\/[a-z0-9][a-z0-9._-]{0,60}\.woff2$/, tk('A font is fonts/<name>.woff2')),
  /** One weight, or a range for a variable font ("400 700") */
  weight: z.union([z.number().int().min(100).max(900), z.string().regex(/^[1-9]00 [1-9]00$/)]).default(400),
  style: z.enum(['normal', 'italic']).default('normal'),
}).strict()

/**
 * A theme's own shade of one reader's accent (format 6): one or more of the six accent tokens, colors only. Where that
 * reader's accent would show on the theme, the shade's tokens show in its place: a link, the focus ring, a switch.
 * @since 0.10.0
 */
export const ThemeAccentShadeSchema = z.object(Object.fromEntries(ACCENT_TOKENS.map((t) => [t, ThemeColorSchema.optional()])) as Record<(typeof ACCENT_TOKENS)[number], z.ZodOptional<typeof ThemeColorSchema>>).strict()
  .refine((s) => Object.values(s).some(Boolean), tk('A shade names at least one of accent, accent-dark, accent-soft, accent-ink, on-accent or wordmark'))
/** @since 0.10.0 */
export type ThemeAccentShade = z.infer<typeof ThemeAccentShadeSchema>
/**
 * A theme's shades of readers' accents (format 6), by the accent's name: `"accents": { "violet": { "accent": "188 161 255" } }`.
 * @since 0.10.0
 */
export const ThemeAccentsSchema = z.object(Object.fromEntries(THEME_ACCENTS.map((a) => [a, ThemeAccentShadeSchema.optional()])) as Record<ThemeAccentName, z.ZodOptional<typeof ThemeAccentShadeSchema>>).strict()
  .refine((a) => Object.values(a).some(Boolean), tk('Accents names at least one of the nine accents'))

/** @since 0.8.0 */
export const ThemeFileSchema = z.object({
  slandrTheme: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(THEME_FORMAT)]),
  name: z.string().trim().min(1, tk('Give the theme a name')).max(64),
  // The built-in theme it starts from; what the tokens don't set comes from it
  base: z.enum(THEME_BASES),
  tokens: z.object(tokenShape).strict().default({}),
  // Who made it, for the Appearance page (optional)
  author: z.string().trim().max(64).optional(),
  // Format 2
  corners: ThemeCornersSchema.optional(),
  backdrop: ThemeBackdropSchema.optional(),
  glow: ThemeGlowSchema.optional(),
  display: ThemeDisplaySchema.optional(),
  fonts: z.array(ThemeFontFileSchema).max(6).optional(),
  // Format 4
  depth: z.enum(THEME_DEPTHS).optional(),
  // Format 5
  texture: ThemeTextureSchema.optional(),
  code: ThemeCodeSchema.optional(),
  // Format 6
  /** @since 0.10.0 */
  accents: ThemeAccentsSchema.optional(),
  // Set by the instance, never by a file: the installed package this theme came from (where its fonts are)
  package: z.string().uuid().optional(),
}).strict()
  .refine((t) => Object.keys(t.tokens).length > 0 || !!(t.corners || t.backdrop || t.glow || t.display || t.depth || t.texture || t.code), tk('Set at least one token'))
  .refine((t) => t.slandrTheme >= 2 || !(t.corners || t.backdrop || t.glow || t.display || t.fonts), tk('Corners, a backdrop, a glow, display type and fonts need "slandrTheme": 2 or later'))
  .refine((t) => !t.depth || t.slandrTheme >= 4, { message: tk('Depth needs "slandrTheme": 4'), path: ['depth'] })
  .refine((t) => !t.depth || t.base === 'midnight', { message: tk('Depth is for a midnight base: a light or dark one always draws a plain shadow'), path: ['depth'] })
  // A token a later format brought, in a file that says an older one: refused by name, as corners are in a format 1 file.
  .superRefine((t, ctx) => {
    for (const [name, format] of Object.entries(THEME_TOKEN_FORMATS) as [ThemeTokenName, number][]) {
      if (t.tokens[name] !== undefined && t.slandrTheme < format) ctx.addIssue({ code: z.ZodIssueCode.custom, message: tk('The {{token}} token needs "slandrTheme": {{format}}', FILLED_IN_LATER), params: { token: name, format }, path: ['tokens', name] })
    }
    // Format 5's, the same way
    if (t.slandrTheme >= 5) return
    if (t.texture) ctx.addIssue({ code: z.ZodIssueCode.custom, message: tk('Texture needs "slandrTheme": 5'), path: ['texture'] })
    if (t.code) ctx.addIssue({ code: z.ZodIssueCode.custom, message: tk('Code\u2019s weight, italics and underline need "slandrTheme": 5'), path: ['code'] })
    t.backdrop?.layers.forEach((l, i) => {
      const said = formatFiveIn(l)
      if (said) ctx.addIssue({ code: z.ZodIssueCode.custom, message: said, path: ['backdrop', 'layers', i] })
    })
  })
  // Format 6's shades: in a file that says 6, and never for a token the theme sets itself, where no reader's accent
  // shows (unless the theme fixes all six: then every shade is for "Use my accent")
  .superRefine((t, ctx) => {
    if (!t.accents) return
    if (t.slandrTheme < 6) { ctx.addIssue({ code: z.ZodIssueCode.custom, message: tk('Shades of readers’ accents need "slandrTheme": 6'), path: ['accents'] }); return }
    if (fixesAccent(t)) return
    for (const [accent, shade] of Object.entries(t.accents)) {
      for (const token of Object.keys(shade ?? {}) as ThemeTokenName[]) {
        if (t.tokens[token]) ctx.addIssue({ code: z.ZodIssueCode.custom, message: tk('The theme sets {{token}} itself, so a reader’s {{accent}} never shows there: take it out of the shade, or out of the tokens', FILLED_IN_LATER), params: { token, accent }, path: ['accents', accent, token] })
      }
    }
  })

/** What of format 5 a backdrop layer uses, as its refusal, or null */
function formatFiveIn(l: BackdropLayer): string | null {
  if (l.type === 'lines') return l.feed ? tk('A lines layer with feed holes needs "slandrTheme": 5') : tk('A lines layer needs "slandrTheme": 5')
  if (l.where) return tk('A layer for the chat window only (where) needs "slandrTheme": 5')
  if (l.type === 'grid' && l.weight !== undefined) return tk('A grid\u2019s weight needs "slandrTheme": 5')
  return null
}

/** @since 0.8.0 */
export type ThemeFile = z.infer<typeof ThemeFileSchema>
/** @since 0.9.2 */
export type ThemeBackdrop = z.infer<typeof ThemeBackdropSchema>

/**
 * The least format a theme can say for what it sets, up to 5 (it can't say 6: use themeFormatOf): 5 for a texture, a
 * lines layer, a layer for the chat only, a grid's weight or code colors
 * and their type, 4 for a token
 * format 4 brought (`on-danger`) or a depth, 3 for anything format 3 names, 2
 * for the rest of format 2, else 1. What "Save the current look as a file"
 * writes, so a saved file loads on the oldest Slandr that can draw it.
 * @since 0.9.10
 * @deprecated 0.10.0: it can't say format 6 (shades of readers' accents); use themeFormatOf, which says every format
 */
export function themeFormatNeeded(theme: Pick<ThemeFile, 'tokens' | 'corners' | 'backdrop' | 'glow' | 'display' | 'fonts' | 'depth' | 'texture' | 'code'>): 1 | 2 | 3 | 4 | 5 {
  const b = theme.backdrop
  const tokens = (Object.entries(THEME_TOKEN_FORMATS) as [ThemeTokenName, number][]).filter(([name]) => theme.tokens[name] !== undefined).map(([, format]) => format)
  if (theme.texture || theme.code || tokens.includes(5) || b?.layers.some((l) => formatFiveIn(l))) return 5
  if (tokens.length || theme.depth) return 4
  if (b && (b.header > 0 || b.layers.some((l) => layerMotion(l) || (l.type === 'grid' && l.angle !== 0) || (l.type === 'radial' && l.at.some((p) => p < 0 || p > 100))))) return 3
  if (theme.display?.size !== undefined && theme.display.size < 80) return 3
  return theme.corners || b || theme.glow || theme.display || theme.fonts ? 2 : 1
}
/**
 * The least format a theme can say for what it sets: 6 for shades of readers' accents, else what format 5 and earlier
 * name (a texture, a lines layer, code's type: 5; `on-danger` or a depth: 4; and so on down to 1). What "Save the current
 * look as a file" writes, so a saved file loads on the oldest Slandr that can draw it.
 * @since 0.10.0
 */
export function themeFormatOf(theme: Omit<Partial<ThemeFile>, 'slandrTheme'>): ThemeFile['slandrTheme'] {
  if (theme.accents) return 6
  return themeFormatNeeded({ ...theme, tokens: theme.tokens ?? {} })
}
/**
 * The format a file says, when it's one newer than this copy of Slandr reads (so the refusal can say that, not "wrong shape").
 * @since 0.9.10
 */
export function newerThemeFormat(raw: unknown): number | null {
  const says = (raw as { slandrTheme?: unknown } | null)?.slandrTheme
  return typeof says === 'number' && Number.isInteger(says) && says > THEME_FORMAT ? says : null
}

// A theme file is small: a few kilobytes of values.
/** @since 0.8.0 */
export const THEME_FILE_MAX_BYTES = 16 * 1024
/**
 * A theme package (0.9.2): a zip of theme.json and its fonts, installed by an Admin.
 * @since 0.9.2
 */
export const THEME_PACKAGE_MAX_BYTES = 2 * 1024 * 1024
/** @since 0.9.2 */
export const THEME_FONT_MAX_BYTES = 600 * 1024

/**
 * The CSS a backdrop's layers stand for, built by the app from the values
 * (so a theme never supplies CSS itself). For `background-image`. `which`
 * (format 5): every layer (a drawing of the theme, the chat window's picture),
 * the layers drawn behind the whole window (`page`), or those for the chat
 * window only (`chat`); none at all is `none`.
 * @since 0.9.2
 */
export function backdropCss(backdrop: ThemeBackdrop, which: 'all' | 'page' | 'chat' = 'all'): string {
  const layers = backdrop.layers.filter((l) => which === 'all' || (which === 'chat') === (l.where === 'chat'))
  if (!layers.length) return 'none'
  return layers.map((l) => {
    const c = (alpha: number) => `rgb(${l.color} / ${Math.round(alpha * 10) / 1000})`
    if (l.type === 'linear') return `linear-gradient(${l.angle}deg, ${c(l.strength)}, ${c(0)})`
    if (l.type === 'radial') return `radial-gradient(circle at ${l.at[0]}% ${l.at[1]}%, ${c(l.strength)}, ${c(0)} ${l.size}%)`
    if (l.type === 'lines') return linesCss(l)
    return gridCss(l, c(l.strength))
  }).join(', ')
}
type LinesLayer = Extract<ThemeBackdrop['layers'][number], { type: 'lines' }>
/** A lines layer (format 5): one set of lines, from the window's top edge for lines across it (from its left for lines down it). */
function linesCss(l: LinesLayer): string {
  const w = l.weight ?? 1
  return `repeating-linear-gradient(${180 - l.angle}deg, rgb(${l.color} / ${Math.round(l.strength * 10) / 1000}) 0 ${w}px, transparent ${w}px ${l.size}px)`
}
/**
 * The margins of a backdrop's lines layers (format 5) set at a number, for the chat window's own background: one line
 * down it each, `at` px from its left edge. A margin at the gutter is drawn by the page where it knows the gutter
 * (index.css, from `--message-gutter`), so it comes as a color and a width instead (themeProperties).
 * @since 0.9.15
 */
export function backdropMarginCss(backdrop: ThemeBackdrop): string | null {
  const lines = backdrop.layers.flatMap((l) => (l.type === 'lines' && l.margin && l.margin.at !== 'gutter' ? [{ ...l.margin, at: l.margin.at }] : []))
  if (!lines.length) return null
  return lines.map((m) => {
    const w = m.weight ?? 1
    return `linear-gradient(90deg, transparent 0 ${m.at}px, rgb(${m.color} / ${Math.round(m.strength * 10) / 1000}) ${m.at}px ${m.at + w}px, transparent ${m.at + w}px)`
  }).join(', ')
}
type GridLayer = Extract<ThemeBackdrop['layers'][number], { type: 'grid' }>
/**
 * How far a grid's motion carries it, in cells across and down. The pattern
 * repeats one cell along each of its two directions, which a turned grid's
 * lines no longer share with the window's; a scroll travels the step of the
 * pattern nearest to straight down (a cell for an upright grid, a cell's
 * diagonal for one on its corners), so a loop ends on the picture it began with.
 */
function gridTravel(l: GridLayer): [number, number] {
  const turn = (l.angle * Math.PI) / 180, sin = Math.sin(turn), cos = Math.cos(turn)
  return l.motion?.type === 'scroll' ? (l.angle < 22.5 ? [-sin, cos] : l.angle <= 67.5 ? [cos - sin, sin + cos] : [cos, sin])
    : l.motion?.type === 'drift' ? [0.5, 0.5] : l.motion?.type === 'sway' ? [0.5, 0] : [0, 0]
}
/**
 * The cell as drawn. A grid that scrolls straight down or across has its
 * cell nudged (under a pixel) so the travel is a whole number of pixels: a
 * 64 px cell on its corners travels 90.51 px, and a sheet can only be put
 * on whole pixels, which showed as a half-pixel shift each time the loop
 * began again. Any other grid is drawn exactly as written.
 */
function gridCell(l: GridLayer): number {
  if (l.motion?.type !== 'scroll') return l.size
  const [across, down] = gridTravel(l)
  const far = Math.hypot(across, down) * l.size
  return Math.abs(across) < 1e-9 || Math.abs(down) < 1e-9 ? round((Math.round(far) / far) * l.size, 4) : l.size
}
/**
 * A grid's two sets of lines, a quarter turn apart. Its weight is under its
 * size (the schema), and drawn under its cell too: a cell nudged smaller
 * keeps the gap the file wrote, up to a pixel, so lines never close into
 * one solid color.
 */
function gridCss(l: GridLayer, line: string): string {
  const cell = gridCell(l)
  const w = Math.min(l.weight ?? 1, round(cell - Math.min(l.size - (l.weight ?? 1), 1), 4))
  return `repeating-linear-gradient(${l.angle}deg, ${line} 0 ${w}px, transparent ${w}px ${cell}px), repeating-linear-gradient(${l.angle + 90}deg, ${line} 0 ${w}px, transparent ${w}px ${cell}px)`
}

/**
 * A backdrop with a layer that moves is drawn on sheets of its own behind
 * the app, one a layer, each larger than the window so its edges never
 * show while it moves. This gives every layer's picture in its sheet's
 * terms, the same picture `backdropCss` draws at rest, and what its motion
 * needs, as custom properties `--backdrop-1` (the top layer) to `-3`.
 * `cqw`/`cqh` are the window: the sheets' parent is a size container.
 */
const SHEET = 20 // percent of the window a sheet reaches past each edge
const SPREAD = 1 + (2 * SHEET) / 100
const round = (n: number, places = 3) => Math.round(n * 10 ** places) / 10 ** places
/** A point of the window, in percent, as a point of the sheet */
const onSheet = (percent: number) => round((SHEET + percent) / SPREAD)
/** @since 0.9.8 */
export function backdropSheets(backdrop: ThemeBackdrop): Record<string, string> {
  const out: Record<string, string> = {}
  // Only the layers behind the whole window: a layer for the chat window stays still on the chat's own picture
  backdrop.layers.filter((l) => !l.where).forEach((l, i) => {
    const at = `--backdrop-${i + 1}`
    const c = (alpha: number) => `rgb(${l.color} / ${Math.round(alpha * 10) / 1000})`
    const motion = layerMotion(l)
    const half = (motion?.speed ?? 60) / 2
    // How far it travels, each way: a share of the window for a wash (in the sheet's own percent), cells for a grid.
    let x = '0px', y = '0px', low = 1
    if (l.type === 'lines') {
      // Never moves: a still sheet, the window's own size, so its lines fall where the picture at rest has them
      out[at] = linesCss(l)
      out[`${at}-origin`] = '50% 50%'
      out[`${at}-inset`] = '0px'
    } else if (l.type === 'grid') {
      out[at] = gridCss(l, c(l.strength))
      out[`${at}-origin`] = '50% 50%'
      const cells = gridTravel(l), cell = gridCell(l)
      x = `${round(cells[0] * cell, 2) + 0}px`
      y = `${round(cells[1] * cell, 2) + 0}px`
      // Past each edge by its travel at least, and by whole steps along the lines' directions, so the
      // pattern on the sheet lines up with the still one.
      const turn = (l.angle * Math.PI) / 180, along = Math.abs(Math.sin(turn)) + Math.abs(Math.cos(turn))
      const steps = Math.ceil(Math.max(1, Math.hypot(cells[0], cells[1])) * along - 1e-9)
      out[`${at}-inset`] = `-${round((steps * cell) / along, 2)}px`
    } else {
      out[`${at}-inset`] = `-${SHEET}%`
      let toward: [number, number]
      if (l.type === 'radial') {
        const [px, py] = l.at
        // The reach `backdropCss` leaves to the browser (a share of the way to the window's farthest corner), spelled out.
        const far = `hypot(${Math.max(Math.abs(px), Math.abs(100 - px))}cqw, ${Math.max(Math.abs(py), Math.abs(100 - py))}cqh)`
        out[at] = `radial-gradient(circle calc(${far} * ${round(l.size / 100)}) at ${onSheet(px)}% ${onSheet(py)}%, ${c(l.strength)}, ${c(0)})`
        out[`${at}-origin`] = `${onSheet(px)}% ${onSheet(py)}%`
        const away = Math.hypot(50 - px, 50 - py)
        toward = away < 1 ? [Math.SQRT1_2, Math.SQRT1_2] : [(50 - px) / away, (50 - py) / away]
        low = 0.9
      } else {
        // The window's own stretch of the line, on a sheet that runs past it both ways.
        out[at] = `linear-gradient(${l.angle}deg, ${c(l.strength)} ${round(100 * SHEET / (100 * SPREAD), 4)}%, ${c(0)} ${round(100 - 100 * SHEET / (100 * SPREAD), 4)}%)`
        out[`${at}-origin`] = '50% 50%'
        const turn = (l.angle * Math.PI) / 180
        toward = [Math.sin(turn), -Math.cos(turn)]
      }
      if (l.motion?.type === 'drift') { x = `${round((toward[0] * 5) / SPREAD)}%`; y = `${round((toward[1] * 5) / SPREAD)}%` }
      else if (l.motion?.type === 'sway') x = `${round(3 / SPREAD)}%`
    }
    out[`${at}-x`] = x
    out[`${at}-y`] = y
    out[`${at}-low`] = String(low)
    // Keyframes the app owns (index.css); a loop is there and back, so each way takes half of it.
    out[`${at}-move`] = !motion ? 'none'
      : motion.type === 'scroll' ? `theme-drift ${motion.speed}s linear infinite`
      : motion.type === 'sway' ? `theme-sway ${half}s ease-in-out -${half / 2}s infinite alternate`
      : `theme-${motion.type} ${half}s ease-in-out infinite alternate`
  })
  return out
}

/**
 * Everything a theme sets, as CSS custom properties on the page's root:
 * the one place the client, and the script that runs before the page
 * draws, turn a theme into what's on screen. Nothing from the file reaches
 * the page except through here, and every value was checked by the schema.
 * @since 0.9.2
 */
export function themeProperties(theme: ThemeFile, { readerAccent = false } = {}): Record<string, string> {
  const out: Record<string, string> = {}
  // The reader's accent over the theme's (0.9.8): the six accent tokens are left out, so the base theme's rules
  // for the accent they picked apply, and the glow takes that accent too.
  const skip = new Set<string>(readerAccent ? ACCENT_TOKENS : [])
  for (const [name, value] of Object.entries(theme.tokens)) if (value && !skip.has(name)) out[`--${name}`] = value
  const c = theme.corners
  if (c?.control !== undefined) out['--corner-control'] = `${c.control}px`
  if (c?.card !== undefined) out['--corner-card'] = `${c.card}px`
  if (c?.pill !== undefined) out['--corner-pill'] = `${c.pill}px`
  if (c?.avatar !== undefined) out['--corner-avatar'] = `${c.avatar}%`
  if (theme.backdrop) {
    const b = theme.backdrop, moves = b.layers.some((l) => layerMotion(l))
    out['--backdrop'] = backdropCss(b, 'page')
    out['--paper-solid'] = String(b.paper / 100)
    out['--sidebar-solid'] = String(b.sidebar / 100)
    out['--panel-solid'] = String(b.panel / 100)
    if (b.header > 0) out['--header-solid'] = String(b.header / 100)
    // A layer that moves: every layer goes on a sheet (`--backdrop` stays, as the picture at rest).
    if (moves) Object.assign(out, backdropSheets(b))
    // Layers for the chat window only (format 5): the page's picture where a chat window is open, every layer in the
    // file's order (only its own still ones where the rest move on sheets), and a lines layer's margin down the chat
    if (b.layers.some((l) => l.where)) out['--backdrop-chat'] = backdropCss(b, moves ? 'chat' : 'all')
    const margin = backdropMarginCss(b)
    if (margin) out['--backdrop-margin'] = margin
    // A margin at the message gutter: its color and width, which the page lays on the gutter it measures (the first
    // layer's, should two say "gutter": they'd be one line)
    const gutter = b.layers.flatMap((l) => (l.type === 'lines' && l.margin?.at === 'gutter' ? [l.margin] : []))[0]
    if (gutter) {
      out['--margin-gutter-color'] = `rgb(${gutter.color} / ${Math.round(gutter.strength * 10) / 1000})`
      out['--margin-gutter-weight'] = `${gutter.weight ?? 1}px`
    }
    // Feed holes down the chat window's sides (the first lines layer's, should two have them): the strip, the hole and
    // the spacing, a phone's too, and the perforation as a dash and the length it repeats in (none: no dash). The
    // colors are the theme's own tokens, which index.css reads where it draws them.
    const feed = b.layers.flatMap((l) => (l.type === 'lines' && l.feed ? [l.feed] : []))[0]
    if (feed) {
      const phone = feedOnPhone(feed), line = feed.perforation === true ? 'dashed' : feed.perforation
      out['--feed-width'] = `${feed.width}px`
      out['--feed-hole'] = `${feed.hole}px`
      out['--feed-spacing'] = `${feed.spacing}px`
      out['--feed-width-phone'] = `${phone.width}px`
      out['--feed-hole-phone'] = `${phone.hole}px`
      out['--feed-spacing-phone'] = `${phone.spacing}px`
      const [dash, period] = line === 'dashed' ? [3, 6] : line === 'dotted' ? [1, 2] : line === 'solid' ? [1, 1] : [0, 1]
      out['--feed-dash'] = `${dash}px`
      out['--feed-period'] = `${period}px`
    }
  }
  // Texture (format 5) on the open grounds, the chat window and Home and calls: each tile, its size, blend and strength,
  // the first on top (`a`). The client bakes the columns' tiles itself (lib/appearance.ts), from the file's values.
  for (const area of ['chat', 'home'] as const) {
    theme.texture?.[area]?.forEach((l, i) => {
      const at = `--texture-${area}-${'ab'[i]}`
      out[at] = `url("/textures/${l.tile}.png")`
      out[`${at}-size`] = `${THEME_TEXTURES[l.tile].size}px`
      out[`${at}-blend`] = l.blend
      out[`${at}-strength`] = String(l.strength / 100)
    })
  }
  // Code's type (format 5): the colors are tokens (above); index.css reads these beside them
  for (const [kind, style] of Object.entries(theme.code ?? {}) as [ThemeCodeKind, ThemeCode[ThemeCodeKind]][]) {
    if (style?.weight !== undefined) out[`--code-${kind}-weight`] = String(style.weight)
    if (style?.italic !== undefined) out[`--code-${kind}-style`] = style.italic ? 'italic' : 'normal'
    if (style?.underline !== undefined) out[`--code-${kind}-line`] = style.underline ? 'underline' : 'none'
  }
  if (theme.glow && theme.glow.strength > 0) out['--theme-glow'] = `0 0 ${Math.round(4 + theme.glow.strength / 5)}px rgb(${readerAccent ? 'var(--accent)' : theme.glow.color} / ${Math.round(theme.glow.strength * 0.8) / 100})`
  const d = theme.display
  if (d?.size !== undefined) out['--display-size'] = String(d.size / 100)
  if (d?.weight !== undefined) out['--display-weight'] = String(d.weight)
  if (d?.case !== undefined) out['--display-case'] = d.case === 'upper' ? 'uppercase' : 'none'
  if (d?.tracking !== undefined) out['--display-tracking'] = `${d.tracking / 100}em`
  // Depth (format 4): a marker the page turns into html[data-depth-shadow], whose rules (index.css) give a midnight
  // base the plain shadows; the shadows themselves are the app's, never the file's
  if (theme.depth === 'shadow' && theme.base === 'midnight') out['--depth-shadow'] = '1'
  return out
}
/**
 * Every property themeProperties can set, so a page can clear the last theme's.
 * @since 0.9.2
 */
export const THEME_PROPERTIES = [
  ...THEME_TOKENS.map((t) => `--${t.name}`),
  '--corner-control', '--corner-card', '--corner-pill', '--corner-avatar', '--backdrop', '--paper-solid', '--sidebar-solid', '--panel-solid', '--header-solid',
  ...[1, 2, 3].flatMap((n) => ['', '-inset', '-origin', '-x', '-y', '-low', '-move'].map((part) => `--backdrop-${n}${part}`)),
  '--theme-glow', '--display-size', '--display-weight', '--display-case', '--display-tracking', '--depth-shadow',
  '--backdrop-chat', '--backdrop-margin', '--margin-gutter-color', '--margin-gutter-weight',
  ...['width', 'hole', 'spacing'].flatMap((part) => [`--feed-${part}`, `--feed-${part}-phone`]), '--feed-dash', '--feed-period',
  ...['chat', 'home'].flatMap((area) => ['a', 'b'].flatMap((n) => ['', '-size', '-blend', '-strength'].map((part) => `--texture-${area}-${n}${part}`))),
  ...THEME_CODE_KINDS.flatMap((kind) => ['-weight', '-style', '-line'].map((part) => `--code-${kind}${part}`)),
]
