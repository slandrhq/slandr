import { THEME_CODE_TOKENS, THEME_TOKEN_FORMATS, themeFormatOf, type ThemeBase, type ThemeFile, type ThemeTokenName } from '@slandr/interface'
import { THEME_BASE_TOKENS } from './themeBases.js'

export interface ThemeLook {
  /** The built-in theme on screen, or the one a theme file starts from */
  base: ThemeBase
  /** What the file is called when no theme file is on */
  name: string
  /** Every token as the page has it now */
  tokens: ThemeFile['tokens']
  /** The theme file in use, if one is what's on screen (not one kept for later) */
  theme: ThemeFile | null
}

/**
 * The look on screen as a theme file, for Appearance's "Save the current
 * look as a file": every token, and whatever of format 2 the theme in use
 * sets (corners, a backdrop, a glow, display type, from 0.9.13 its depth, from 0.9.15 its texture and code's type and from
 * 0.10.0 its shades of readers' accents), so a theme saved back
 * is the theme that was on. Fonts can't come along: a file someone loads
 * for themselves carries none, and a package's id is the instance's to
 * set. It says the least format that carries it (0.9.10), so it loads on
 * the oldest Slandr that can draw it. A token a later format brought
 * (`on-danger`, format 4; the code colors, format 5) is left out when it is only what the base gives
 * by itself: the look is the same without it, and the file keeps the
 * number an older Slandr reads (0.9.13). `fontsLeft` names the families the file's font tokens still ask for
 * that came with a package, so the page can say so.
 */
export function lookAsThemeFile(look: ThemeLook): { file: ThemeFile; fontsLeft: string[] } {
  const on = look.theme
  const tokens = { ...look.tokens }
  const same = (a: string | undefined, b: string | undefined) => !!a && !!b && a.trim().split(/\s+/).join(' ') === b
  for (const name of Object.keys(THEME_TOKEN_FORMATS) as ThemeTokenName[]) {
    if (name !== 'font-display' && name !== 'font-sans' && same(tokens[name], THEME_BASE_TOKENS[look.base][name])) delete tokens[name]
  }
  // Code colors the theme on doesn't set are its base's, or its ink where those don't read on it (themeCodeProperties):
  // the theme draws them again by itself, so they stay out (0.9.15)
  if (on && !THEME_CODE_TOKENS.some((t) => on.tokens[t])) for (const t of THEME_CODE_TOKENS) delete tokens[t]
  const file: ThemeFile = { slandrTheme: 1, name: on?.name ?? look.name, base: look.base, tokens }
  if (on?.author) file.author = on.author
  if (on?.corners) file.corners = on.corners
  if (on?.backdrop) file.backdrop = on.backdrop
  if (on?.glow) file.glow = on.glow
  if (on?.display) file.display = on.display
  if (on?.depth) file.depth = on.depth
  if (on?.texture) file.texture = on.texture
  if (on?.code) file.code = on.code
  if (on?.accents) file.accents = on.accents
  file.slandrTheme = themeFormatOf(file)
  const asked = `${look.tokens['font-display'] ?? ''},${look.tokens['font-sans'] ?? ''}`.split(',').map((f) => f.trim().replace(/^['"]|['"]$/g, '').toLowerCase())
  const fontsLeft = [...new Set((on?.package ? on.fonts ?? [] : []).map((f) => f.family))].filter((family) => asked.includes(family.toLowerCase()))
  return { file, fontsLeft }
}
