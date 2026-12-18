import type { ThemeFile } from '@slandr/shared'

/**
 * A theme package's fonts on the page under names of their own (0.9.18, part ten, the second reader): each family a
 * package brings is declared as `t-<package>-<n>` and the theme's font tokens are rewritten to it. A font is only ever
 * found by its theme, so one named like the app's own faces ("Public Sans") or another theme's can't stand in for them
 * anywhere else, on a card or in a preview or in the page itself. A theme with no package of its own is left as it is.
 */
export function fontAliases(theme: ThemeFile | null | undefined): Map<string, string> {
  const out = new Map<string, string>()
  if (!theme?.package || !theme.fonts?.length) return out
  for (const f of theme.fonts) if (!out.has(f.family)) out.set(f.family, `t-${theme.package}-${out.size}`)
  return out
}

/** A font-family list with the package's own families swapped for their names on the page */
export function aliasFamilies(list: string | undefined, aliases: Map<string, string>): string | undefined {
  if (!list || !aliases.size) return list
  return list.split(',').map((part) => {
    const name = part.trim().replace(/^['"]|['"]$/g, '')
    const alias = aliases.get(name)
    return alias ? `'${alias}'` : part.trim()
  }).join(', ')
}

/** The theme as the page wears it: its font tokens and fonts under their names on the page */
export function aliasThemeFonts(theme: ThemeFile): ThemeFile {
  const aliases = fontAliases(theme)
  if (!aliases.size) return theme
  return {
    ...theme,
    tokens: { ...theme.tokens, 'font-display': aliasFamilies(theme.tokens['font-display'], aliases), 'font-sans': aliasFamilies(theme.tokens['font-sans'], aliases) },
    fonts: theme.fonts!.map((f) => ({ ...f, family: aliases.get(f.family)! })),
  }
}

/** The @font-face rules for a package's fonts, under their names on the page, from the checked values */
export function fontFaces(theme: ThemeFile | null | undefined): string {
  if (!theme?.package || !theme.fonts?.length) return ''
  const aliases = fontAliases(theme)
  return theme.fonts.map((f) => `@font-face { font-family: "${aliases.get(f.family)}"; src: url("${import.meta.env.VITE_API_URL ?? ''}/api/themes/${theme.package}/${f.file}") format("woff2"); font-weight: ${f.weight}; font-style: ${f.style}; font-display: swap; }`).join('\n')
}
