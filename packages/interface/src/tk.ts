/**
 * Marks a phrase for the catalogs (0.9.20) without translating it: the Theming Interface's words people read (a token's
 * description, a theme file's refusals) are translated where they're drawn, `t(value)`. @slandr/shared's own `tk` and
 * `FILLED_IN_LATER`, here because this package comes first (shared builds on it).
 */

/**
 * tk's second argument for a phrase whose values ({{max}}) are filled in where it's drawn (issueValues, in @slandr/shared)
 * @since 0.9.20
 */
export const FILLED_IN_LATER: Readonly<Record<string, never>> = Object.freeze({})

/** @since 0.9.20 */
export const tk = <T extends string>(text: T, _values?: typeof FILLED_IN_LATER): T => text
