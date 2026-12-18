/**
 * Slandr's languages (0.9.20): the list, choosing one, the pseudo-language, and `tk`.
 *
 * Every phrase people read is written in English and wrapped where it is drawn: `t('Cancel')` in a component
 * (react-i18next), `i18n.t(…)` outside one, `req.t(…)` and `const t = tFor(language); t(…)` on the server (always a
 * function named t: the extraction finds nothing else, scripts/i18n/check.mjs). The English text is the
 * key (no key or namespace separators), so the code keeps its English and an edit to a sentence makes a new key.
 * `tk('…')` only marks a phrase for the catalog where it is written (a list at module level, a constant in this
 * package): it returns its English unchanged, and the place that draws it translates it there with `t(value)`.
 */
export * from './languages.js'
export * from './negotiate.js'
export * from './pseudo.js'
export * from './words.js'

/**
 * tk's second argument for a phrase whose values are filled in where it's drawn: a zod message's {{max}} (issueValues),
 * a permission's {{server}}. It tells the reader so, and the lint, which checks a phrase's values against an object
 * written beside it, leaves them to the place that draws it.
 */
export const FILLED_IN_LATER: Readonly<Record<string, never>> = Object.freeze({})

/** Marks a phrase for the catalog (scripts/i18n extracts it) without translating it: it is translated where drawn. */
export const tk = <T extends string>(text: T, _values?: typeof FILLED_IN_LATER): T => text
