import type { ZodIssue } from 'zod'

/**
 * Words in a language (0.9.20): Slandr's schemas' messages, a theme file's refusals among them, are catalog keys with
 * their values named ("A feed hole fits its strip: at most {{max}} px for a strip {{width}} px wide"). A program that
 * shows one fills them in with `issueWords(issue)` (English), or `issueWords(issue, t)` with its own translate function.
 *
 * A translate function as i18next's `t`: what @slandr/shared's functions that return words take too. The server passes
 * `request.t`, or `tFor(language)` for someone else; the app `i18n.t`. Left out, the words are English (`inEnglish`).
 * Inside such a function it is always the parameter named `t`, so the extraction finds its phrases.
 * @since 0.9.20
 */
export type Translate = (key: string, options?: Record<string, unknown>) => string

/**
 * English without i18next, for a caller that gives no translate function (a test, a script, the backup service): the
 * key with its values filled in ({{name}}; {{count, number}} written as English writes a number), and a count of one
 * in its singular (`defaultValue_one`), as i18next does with English's catalog.
 * @since 0.9.20
 */
export const inEnglish: Translate = (key, options = {}) => {
  const one = options.count === 1 && typeof options.defaultValue_one === 'string' ? options.defaultValue_one : key
  return one.replace(/\{\{\s*([\w.]+)\s*(?:,\s*(\w+))?\s*\}\}/g, (all, name: string, format?: string) => {
    const value = options[name]
    if (value === undefined || value === null) return all
    return format === 'number' && typeof value === 'number' ? value.toLocaleString('en') : String(value)
  })
}

/**
 * The values a zod message names (0.9.20): this package's messages are catalog keys ("Keep a page under {{max, number}}
 * characters"), so whoever shows one fills them in: `t(issue.message, issueValues(issue))`. A size refused gives
 * `max` or `min` (the schema's limit), a choice refused the `options` it takes (ids, as a theme file writes them), and
 * a refinement its own `params`.
 * @since 0.9.20
 */
export function issueValues(issue: ZodIssue): Record<string, unknown> {
  const values: Record<string, unknown> = issue.code === 'custom' ? { ...issue.params } : {}
  if (issue.code === 'too_big') values.max = Number(issue.maximum)
  if (issue.code === 'too_small') values.min = Number(issue.minimum)
  if (issue.code === 'invalid_enum_value') values.options = issue.options.join(', ')
  return values
}

/**
 * zod's own messages, for a schema that gives none (0.9.20): each as a phrase with its values named, the English
 * byte for byte as zod writes it, so it reads the same in English and is translated in any other language. A phrase
 * for the catalog (`tk` is the shared package's; written plainly here, this package having no catalog of its own).
 */
/** Marks a phrase for the catalog (as @slandr/shared's tk); LATER says its values are filled in where it's said */
const LATER: Readonly<Record<string, never>> = Object.freeze({})
const tk = (phrase: string, _values?: typeof LATER) => phrase
const ZOD_OWN: [RegExp, string, string[]][] = [
  [/^String must contain at most (\d+) character\(s\)$/, tk('String must contain at most {{max}} character(s)', LATER), ['max']],
  [/^String must contain at least (\d+) character\(s\)$/, tk('String must contain at least {{min}} character(s)', LATER), ['min']],
  [/^String must contain exactly (\d+) character\(s\)$/, tk('String must contain exactly {{length}} character(s)', LATER), ['length']],
  [/^Number must be less than or equal to (\S+)$/, tk('Number must be less than or equal to {{max}}', LATER), ['max']],
  [/^Number must be greater than or equal to (\S+)$/, tk('Number must be greater than or equal to {{min}}', LATER), ['min']],
  [/^Number must be less than (\S+)$/, tk('Number must be less than {{max}}', LATER), ['max']],
  [/^Number must be greater than (\S+)$/, tk('Number must be greater than {{min}}', LATER), ['min']],
  [/^Array must contain at most (\d+) element\(s\)$/, tk('Array must contain at most {{max}} element(s)', LATER), ['max']],
  [/^Array must contain at least (\d+) element\(s\)$/, tk('Array must contain at least {{min}} element(s)', LATER), ['min']],
  [/^Expected (\w+), received (\w+)$/, tk('Expected {{expected}}, received {{received}}', LATER), ['expected', 'received']],
  [/^Invalid enum value\. Expected (.+), received (.+)$/, tk('Invalid enum value. Expected {{options}}, received {{received}}', LATER), ['options', 'received']],
  ...[tk('Required'), tk('Invalid input'), tk('Invalid email'), tk('Invalid url'), tk('Invalid uuid'), tk('Invalid date')].map((m): [RegExp, string, string[]] => [new RegExp(`^${m}$`), m, []]),
]
/**
 * The phrase (and its values) of a message zod wrote itself, or null for a schema's own message
 * @since 0.9.20
 */
export function zodOwnWords(message: string): { key: string; values: Record<string, string> } | null {
  for (const [re, key, names] of ZOD_OWN) {
    const m = message.match(re)
    if (!m) continue
    return { key, values: Object.fromEntries(names.map((n, i) => [n, m[i + 1]])) }
  }
  return null
}

/**
 * A zod issue's words in a language (English without a translate function); zod's own messages too (0.9.20)
 * @since 0.9.20
 */
export const issueWords = (issue: ZodIssue, t: Translate = inEnglish) => {
  const own = t === inEnglish ? null : zodOwnWords(issue.message)
  return own ? t(own.key, own.values) : t(issue.message, issueValues(issue))
}
