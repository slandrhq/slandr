// The catalogs' rules for one translated phrase (0.9.20): check.mjs runs them over every catalog, and the translating
// script (translate.mjs) over each phrase a translator hands back, before it writes anything. The numbers are
// check.mjs's.
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { lib, pluralOf } from './shared.mjs'

// Phrases that read the same in every language: names, and what isn't words
export const SAME_EVERYWHERE = new Set(['Slandr', 'Candr', 'Candr Pay', 'GIF', 'GIFs', 'OK', 'URL', 'Discord', 'GitHub', 'Google', 'Klipy', 'LiveKit', 'Stripe', 'WebRTC', 'SMTP', 'DNS', 'OpenID Connect', '@everyone', '@here', 'Email', 'Admin', 'Beta'])
const STOP_WORDS = /\b(the|and|your|you|with|this|that|isn’t|can’t|don’t|from|which)\b/gi
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * The glossary (packages/shared/locales/glossary.json): Slandr's own terms, each with one fixed word per language once
 * the user has approved that language's list. `null` while there's no file.
 */
export function readGlossary(locales) {
  const file = path.join(locales, 'glossary.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
}

/** A term's English, as a pattern: its forms, whole words, by case when the term is a name (Creator, User) */
const termPattern = (term) => new RegExp(`(?<![\\w@])(?:${[...term.en].sort((a, b) => b.length - a.length).map(escape).join('|')})(?![\\w])`, term.case ? '' : 'i')

/** What rule 6 reads for a language: the names kept as they are, always; the translated terms once approved */
export function glossaryFor(glossary, lang) {
  if (!glossary?.terms) return []
  const approved = glossary.languages?.[lang]?.status === 'approved'
  const out = []
  for (const term of glossary.terms) {
    if (term.check === false) continue
    if (term.kind === 'keep' || term.kind === 'name') out.push({ term: term.term, pattern: termPattern(term), forms: [term.term], exact: true })
    else if (approved && term[lang]?.forms?.length) out.push({ term: term.term, pattern: termPattern(term), forms: term[lang].forms, exact: false })
  }
  return out
}

/** A phrase identical to its English is allowed: a name, no words, or one the glossary lists for that language */
export function sameAllowed(english, lang, glossary) {
  if (SAME_EVERYWHERE.has(english)) return true
  if (!/[A-Za-z]{2,}/.test(english.replace(/\{\{[^}]*\}\}|<[^>]*>/g, ''))) return true
  if (glossary?.terms?.some((t) => (t.kind === 'keep' || t.kind === 'name') && t.term === english)) return true
  return Boolean(lang && glossary?.sameAsEnglish?.[lang]?.includes(english))
}

/**
 * Rules 1, 3, 4, 5 and 6 for one phrase: `value` is the translation of the catalog key `key`, whose English is
 * `source` (a form English hasn't got, such as many, is read against English's other). Errors stop a phrase; warnings
 * are for a look.
 */
export function phraseProblems({ lang, key, value, source, glossaryTerms = [], glossary = null }) {
  const errors = [], warnings = []
  const [, cat] = pluralOf(key)
  // 1. placeholders and tags (in a count, {{count}} may be left out of a form that names its number in words)
  const want = lib.keptParts(source), have = lib.keptParts(value)
  const optionalCount = (parts) => (cat ? parts.filter((p) => !/^\{\{count\b/.test(p)) : parts)
  if (optionalCount(want).join('\0') !== optionalCount(have).join('\0')) errors.push(`placeholders or tags differ: the English has ${want.join(' ') || 'none'}, this has ${have.join(' ') || 'none'}`)
  // 3. left in English
  if (value === source && !sameAllowed(source, lang, glossary)) errors.push('the same as the English')
  else if ((value.match(STOP_WORDS) ?? []).length >= 3 && lang !== 'en') warnings.push('reads as English in places')
  // 4. length
  const length = (s) => s.replace(/\{\{[^}]*\}\}|<[^>]*>/g, 'x').length
  if (length(value) > length(source) * (length(source) < 12 ? 2 : 1.6)) warnings.push(`long: ${length(value)} characters for the English’s ${length(source)}`)
  // 5. house style
  if (value.includes('—')) errors.push('an em dash (house style: a colon, a comma or two sentences)')
  if (lang === 'fr' && /[^\u202F\u00A0\s][;:!?](\s|$)/.test(value.replace(/https?:\/\/\S+|\{\{[^}]*\}\}/g, ''))) warnings.push('French puts a narrow no-break space (U+202F) before : ; ! ?')
  if (lang === 'ja' && /[぀-ヿ一-鿿][,.!?:;()]|[,.!?:;()][぀-ヿ一-鿿]/.test(value)) warnings.push('half-width punctuation beside Japanese (、。！？：（）)')
  // 6. glossary: a name kept as it is, a term in its approved word
  for (const g of glossaryTerms) {
    if (!g.pattern.test(source)) continue
    const found = g.exact ? g.forms.some((f) => value.includes(f)) : g.forms.some((f) => value.toLowerCase().includes(String(f).toLowerCase()))
    if (!found) warnings.push(g.exact ? `“${g.term}” stays as it is (the glossary)` : `the glossary’s word for “${g.term}” isn’t here (${g.forms.join(', ')})`)
  }
  return { errors, warnings }
}

// An ordinal count (t(key, { count, ordinal: true }): "2nd in line") has its own categories, Intl.PluralRules' ordinal
// ones (English one, two, few, other: 1st, 2nd, 3rd, 4th); i18next-cli writes its forms as key_ordinal_<category>
export const ordinalCategories = (code) => [...new Intl.PluralRules(code === lib.PSEUDO_LANGUAGE ? 'en' : code, { type: 'ordinal' }).resolvedOptions().pluralCategories].sort()
export const isOrdinal = (base) => base.endsWith('_ordinal')
/** The forms a language's catalog carries for a count's key base */
export const formsFor = (lang, base) => (isOrdinal(base) ? ordinalCategories(lang) : lib.pluralCategories(lang))

/** Rule 2 for one count: the forms a translation has against the language's */
export function pluralProblem(lang, base, cats) {
  const forms = formsFor(lang, base)
  const extra = cats.filter((c) => !forms.includes(c)), missing = forms.filter((c) => !cats.includes(c))
  if (!extra.length && !missing.length) return null
  return `plural forms: ${lang} has ${forms.join(', ')}${missing.length ? `; missing ${missing.join(', ')}` : ''}${extra.length ? `; not ${lang}’s: ${extra.join(', ')}` : ''}`
}

/** A key's English: its own, or for a form English hasn't got (many, few…) English's "other" */
export function englishOf(catalog, key) {
  if (key in catalog) return String(catalog[key])
  const [base, cat] = pluralOf(key)
  if (cat) return String(catalog[`${base}_other`] ?? base)
  return null
}
