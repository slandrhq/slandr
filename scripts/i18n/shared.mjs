// What the i18n scripts share: the shared package's language code (built: `pnpm --filter shared build`), and the catalogs.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
// (I18N_LOCALES: a copy of the catalogs elsewhere, for the translating script's tests)
export const LOCALES = process.env.I18N_LOCALES ? path.resolve(process.env.I18N_LOCALES) : path.join(root, 'packages/shared/locales')

const built = path.join(root, 'packages/shared/dist/i18n/index.js')
if (!existsSync(built)) {
  console.error('The shared package isn’t built: pnpm --filter shared build')
  process.exit(2)
}
export const lib = await import(built)

/** The namespace files a language has: { app: {…}, shared: {…} } */
export function catalogsOf(language, locales = LOCALES) {
  const dir = path.join(locales, language)
  if (!existsSync(dir)) return {}
  const out = {}
  for (const f of readdirSync(dir).sort()) if (f.endsWith('.json')) out[f.slice(0, -5)] = JSON.parse(readFileSync(path.join(dir, f), 'utf8'))
  return out
}

/** The folders beside the languages' that aren't one: the review pages, and the translating script's work in progress */
export const NOT_LANGUAGES = new Set(['review'])
/** The languages with a folder of catalogs */
export const languagesWithCatalogs = (locales = LOCALES) => (existsSync(locales) ? readdirSync(locales, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.') && !NOT_LANGUAGES.has(d.name)).map((d) => d.name).sort() : [])

/** A catalog as i18next-cli writes it: sorted keys, two spaces, a newline at the end */
export const written = (catalog) => `${JSON.stringify(Object.fromEntries(Object.keys(catalog).sort().map((k) => [k, catalog[k]])), null, 2)}\n`

const SUFFIXES = ['zero', 'one', 'two', 'few', 'many', 'other']
/** A key's base and plural category ("{{count}} files_one" → ["{{count}} files", "one"]), or the key and null */
export function pluralOf(key) {
  const m = key.match(/^(.*)_(zero|one|two|few|many|other)$/)
  return m && SUFFIXES.includes(m[2]) ? [m[1], m[2]] : [key, null]
}
