import { baseTokens, fixesAccent, themeAccentProperties, type Accent, type ThemeFile } from '@slandr/shared'

/** Relative luminance (WCAG 2) of an "R G B" value: which of two colours is the lighter */
const luminance = (value: string) => {
  const [r, g, b] = value.trim().split(/\s+/).map((n) => { const v = Number(n) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * Whether the theme on draws your accent itself in a shade of its own (format 6, 0.10.0), and which way: "lighter" or
 * "darker" than Slandr draws that accent on the theme's base. Null when it doesn't: no shade of your accent, a shade
 * that names only other tokens (accent-ink, wordmark…), or a shade of a token the theme keeps for itself (its own
 * accent, without Use my accent). Appearance's line under the accents says it; your swatch keeps the colour you chose.
 */
export function accentShade(theme: ThemeFile | null, accent: Accent, accentOverTheme: boolean): 'lighter' | 'darker' | null {
  if (!theme) return null
  const shade = themeAccentProperties(theme, accent, { readerAccent: accentOverTheme && fixesAccent(theme) })['--accent']
  if (!shade) return null
  const [drawn, slandrs] = [luminance(shade), luminance(baseTokens(theme.base, accent).accent)]
  return drawn > slandrs ? 'lighter' : drawn < slandrs ? 'darker' : null
}
