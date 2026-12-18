/**
 * The languages Slandr's own words come in (0.9.20). English is the source: every phrase is written in English in the
 * code, and that English is its own key in the catalogs (packages/shared/locales/<language>/<namespace>.json). The
 * others are machine translations until someone fluent has read them: `beta` until then, `reviewed` after, and the
 * picker marks a Beta one. Each is listed in its own name.
 *
 * `en-XA` is the pseudo-language: English with every translated phrase accented and marked ⟦like this⟧, made from the
 * English catalog by scripts/i18n/pseudo.mjs, never translated by anyone. The browser suites read a page in it to find
 * what was left in English. The picker shows it only in a development build; the API accepts it on any instance.
 */

export interface Language {
  /** BCP 47, as `<html lang>` and Intl take it */
  code: string
  /** In its own language */
  name: string
  /** English's name for it, for logs and the docs */
  english: string
  status: 'reviewed' | 'beta'
}

export const LANGUAGES = [
  { code: 'en', name: 'English', english: 'English', status: 'reviewed' },
  { code: 'es', name: 'Español', english: 'Spanish', status: 'beta' },
  { code: 'pt-BR', name: 'Português (Brasil)', english: 'Portuguese (Brazil)', status: 'beta' }, // i18n-english: each language in its own name, and English's name for logs
  { code: 'fr', name: 'Français', english: 'French', status: 'beta' },
  { code: 'ja', name: '日本語', english: 'Japanese', status: 'beta' },
] as const satisfies readonly Language[]

/** The source language: always offered, never turned off */
export const SOURCE_LANGUAGE = 'en'
/** The pseudo-language (development and the suites) */
export const PSEUDO_LANGUAGE = 'en-XA'

/** The languages people can be offered */
export const LanguageCodes = LANGUAGES.map((l) => l.code) as [(typeof LANGUAGES)[number]['code'], ...(typeof LANGUAGES)[number]['code'][]]
export type LanguageCode = (typeof LANGUAGES)[number]['code']
/** What an account's language may be: an offered one, or the pseudo-language */
export const AccountLanguageCodes = [...LanguageCodes, PSEUDO_LANGUAGE] as [LanguageCode | typeof PSEUDO_LANGUAGE, ...(LanguageCode | typeof PSEUDO_LANGUAGE)[]]
export type AccountLanguage = (typeof AccountLanguageCodes)[number]

/** The catalogs' namespaces: the app's words, Instance admin's and Server settings' (loaded with those pages), this package's, the server's */
export const NAMESPACES = ['app', 'admin', 'shared', 'server'] as const
export type Namespace = (typeof NAMESPACES)[number]

export const isLanguageCode = (code: unknown): code is LanguageCode => typeof code === 'string' && (LanguageCodes as readonly string[]).includes(code)
export const isAccountLanguage = (code: unknown): code is AccountLanguage => code === PSEUDO_LANGUAGE || isLanguageCode(code)
export const languageOf = (code: string): Language | undefined => LANGUAGES.find((l) => l.code === code)

/**
 * The language to format dates and numbers in (Intl) for a UI language: the pseudo-language's is English's. Where the
 * browser speaks the same language with a region (en-GB, es-MX, fr-CA), its region's ways are kept (a 24-hour clock,
 * the day before the month), as before the languages, when every date followed the browser.
 */
export function intlLocale(ui: string, browser?: readonly string[] | string): string {
  const base = ui === PSEUDO_LANGUAGE ? SOURCE_LANGUAGE : ui
  const primary = base.split('-')[0].toLowerCase()
  const list = typeof browser === 'string' ? [browser] : browser ?? []
  for (const b of list) {
    if (typeof b !== 'string' || !b) continue
    if (b.split('-')[0].toLowerCase() !== primary) continue
    // pt-BR's people keep Brazil's ways when the browser says only "pt", or pt-PT's when it says so
    try { return Intl.getCanonicalLocales(b)[0] } catch { /* not a language tag */ }
  }
  return base
}

/** The plural categories a language's catalog must carry for a count (`…_one`, `…_other`): CLDR's, through Intl */
export const pluralCategories = (code: string): string[] =>
  [...new Intl.PluralRules(code === PSEUDO_LANGUAGE ? SOURCE_LANGUAGE : code).resolvedOptions().pluralCategories].sort((a, b) => PLURAL_ORDER.indexOf(a) - PLURAL_ORDER.indexOf(b))
const PLURAL_ORDER = ['zero', 'one', 'two', 'few', 'many', 'other']
