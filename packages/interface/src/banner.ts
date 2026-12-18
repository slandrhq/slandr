import { z } from 'zod'
import { tk } from './tk.js'

/**
 * The patterns a banner made in the app can be drawn with (0.9.21).
 * @since 0.9.21
 */
export const BANNER_PATTERNS = ['dots', 'grid', 'waves', 'stripes'] as const

/**
 * The longest line of text a made banner carries (0.9.21), about 40 characters.
 * @since 0.9.21
 */
export const BANNER_TEXT_MAX = 40

// (built from code points, so the source holds no control characters itself)
const UNSEEN = new RegExp(`[${[[0, 0x1f], [0x7f, 0x9f], [0x61c, 0x61c], [0x200e, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069]].map(([a, b]) => `\\u${a.toString(16).padStart(4, '0')}-\\u${b.toString(16).padStart(4, '0')}`).join('')}]`, 'g')
/** A banner's line as one line: breaks become spaces, control and direction-changing characters go. */
const oneLine = (t: string) => t.replace(/[\r\n\t]+/g, ' ').replace(UNSEEN, '').trim()

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, tk('A color like #2f6f5e')).transform((c) => c.toLowerCase())

/**
 * A banner made in the app (0.9.21), on an account, a server profile or a server: a colour, a two-colour gradient at an
 * angle (0° points up, 90° across), or a pattern in two colours (a ground and its lines or dots) at a scale from 1 to
 * 3, with an optional line of text drawn as text over it, centred. Kept as this description, never as a picture; an
 * uploaded banner, where there is one, wins over it. `colors[1]`, where it's left out, is a lighter shade of the first.
 * @since 0.9.21
 */
export const BannerDesignSchema = z.object({
  kind: z.enum(['color', 'gradient', 'pattern']),
  colors: z.array(hex).min(1).max(2),
  angle: z.number().int().min(0).max(359).optional(),
  pattern: z.enum(BANNER_PATTERNS).optional(),
  scale: z.number().min(1).max(3).optional(),
  // One line: line breaks become spaces, and control and direction-changing characters are taken out
  text: z.string().transform(oneLine).pipe(z.string().max(BANNER_TEXT_MAX)).optional().transform((t) => t || undefined),
}).refine((d) => d.kind !== 'pattern' || !!d.pattern, { message: tk('Pick a pattern'), path: ['pattern'] })

/**
 * A banner made in the app (0.9.21), as BannerDesignSchema reads it.
 * @since 0.9.21
 */
export type BannerDesign = z.infer<typeof BannerDesignSchema>
