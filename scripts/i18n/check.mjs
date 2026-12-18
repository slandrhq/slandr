// The catalogs' checks (0.9.20), run in CI on every catalog and by every translator before handing a language back.
//   node scripts/i18n/check.mjs              every language in packages/shared/locales
//   node scripts/i18n/check.mjs es fr        only these
//   node scripts/i18n/check.mjs --status     also each language's completeness, namespace by namespace
// Errors fail it (exit 1); warnings are for a look, and are printed with them:
//   1. every placeholder ({{x}}, {{x, number}}), tag (<1>, </1>, <strong>) and $t() of the English is in the translation,
//      the same set, nothing added (error)
//   2. a count's plural forms are exactly the language's (CLDR's, by Intl.PluralRules: ja other; es, fr, pt-BR one,
//      many, other) (error)
//   3. nothing left in English by mistake: a translation identical to its English is an error unless the phrase is on
//      the allowlist below (names, "OK", numbers alone); one with three or more English little words is a warning
//   4. length: past 1.6 times the English (2 times under 12 characters) is a warning; the browser runs are the real test
//   5. house style: no em dash anywhere (error); French's narrow no-break space before : ; ! ? (warning); no half-width
//      punctuation inside Japanese (warning)
//   6. the glossary (packages/shared/locales/glossary.json, GLOSSARY.md): where the English has a name kept as it is
//      (Slandr, Discord, Midnight), the translation has it too; once the user has approved a language's words, where the
//      English has a term, the translation has one of that word's forms (warning)
//   7. completeness: a reviewed language must have every phrase (error); a Beta one may fall back to English (reported)
//   and the pseudo-language's catalogs must be in step with the English (pseudo.mjs) (error).
//   8. the code names its translate functions t, so the extraction finds their phrases (error)
//   9. every phrase is read from a namespace that has it: extracted where it's written, read through whatever its t is
//      bound to (the app's admin, app, shared; the server's server, shared; the shared package's shared) (error;
//      namespaces.mjs)
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { LOCALES, catalogsOf, languagesWithCatalogs, lib, pluralOf, root } from './shared.mjs'
import { englishOf, formsFor, glossaryFor, isOrdinal, ordinalCategories, phraseProblems, pluralProblem, readGlossary } from './rules.mjs'
import { codeProblems } from './codeRules.mjs'
import { namespaceProblems } from './namespaces.mjs'

const args = process.argv.slice(2)
const status = args.includes('--status')
const only = args.filter((a) => !a.startsWith('--'))
const errors = [], warnings = []
const err = (lang, ns, key, what) => errors.push(`${lang}/${ns}: ${what}${key ? `  “${key}”` : ''}`)
const warn = (lang, ns, key, what) => warnings.push(`${lang}/${ns}: ${what}${key ? `  “${key}”` : ''}`)

const english = catalogsOf('en')
if (!Object.keys(english).length) console.log('No English catalogs yet (pnpm i18n makes them).')

// The English itself: a count's forms are English's (one, other; an ordinal's, English's ordinal ones)
for (const [ns, catalog] of Object.entries(english)) {
  const forms = new Map()
  for (const key of Object.keys(catalog)) { const [base, cat] = pluralOf(key); if (cat) forms.set(base, [...(forms.get(base) ?? []), cat]) }
  for (const [base, cats] of forms) {
    const want = isOrdinal(base) ? ordinalCategories('en').join() : 'one,other'
    if (cats.sort().join() !== want) err('en', ns, base, `a count’s English forms are ${cats.join(', ')}, not ${want.replace(/,([^,]*)$/, ' and $1').replace(/,/g, ', ')}`)
  }
  for (const [key, value] of Object.entries(catalog)) if (/—/.test(String(value))) err('en', ns, key, 'an em dash (house style: a colon, a comma or two sentences)')
}

// The pseudo-language, in step
if (existsSync(path.join(LOCALES, lib.PSEUDO_LANGUAGE))) {
  const run = spawnSync(process.execPath, [path.join(root, 'scripts/i18n/pseudo.mjs'), '--check'], { encoding: 'utf8' })
  if (run.status !== 0) for (const line of (run.stderr || run.stdout).trim().split('\n')) errors.push(`${lib.PSEUDO_LANGUAGE}: ${line}`)
}

const glossary = readGlossary(LOCALES)
const englishFor = (ns, key) => englishOf(english[ns] ?? {}, key)

const languages = (only.length ? only : languagesWithCatalogs()).filter((l) => l !== 'en' && l !== lib.PSEUDO_LANGUAGE)
const report = []
for (const lang of languages) {
  const info = lib.languageOf(lang)
  if (!info) { err(lang, '-', '', 'not a language Slandr lists (packages/shared/src/i18n/languages.ts)'); continue }
  const catalogs = catalogsOf(lang)
  const glossaryTerms = glossaryFor(glossary, lang)
  for (const [ns, englishCatalog] of Object.entries(english)) {
    const catalog = catalogs[ns] ?? {}
    // 7. completeness, counted by English phrase (a count is one phrase, whatever its forms)
    const phrases = new Set(Object.keys(englishCatalog).map((k) => pluralOf(k)[0]))
    let done = 0
    for (const base of phrases) {
      const plural = `${base}_other` in englishCatalog
      if (plural ? formsFor(lang, base).every((c) => catalog[`${base}_${c}`]) : catalog[base]) done++
    }
    report.push({ lang, ns, done, total: phrases.size, status: info.status })
    if (info.status === 'reviewed' && done < phrases.size) err(lang, ns, '', `${phrases.size - done} of ${phrases.size} phrases not translated, in a reviewed language`)
  }
  for (const [ns, catalog] of Object.entries(catalogs)) {
    if (!(ns in english)) { err(lang, ns, '', 'a namespace English hasn’t got'); continue }
    const bases = new Map()
    for (const [key, raw] of Object.entries(catalog)) {
      const value = String(raw ?? '')
      if (!value) continue
      const [base, cat] = pluralOf(key)
      const source = englishFor(ns, key)
      if (source === null) { warn(lang, ns, key, 'a phrase English no longer has (pnpm i18n removes it from English; take it out here)'); continue }
      if (cat && `${base}_other` in (english[ns] ?? {})) bases.set(base, [...(bases.get(base) ?? []), cat])
      // 1, 3, 4, 5, 6 (rules.mjs)
      const found = phraseProblems({ lang, key, value, source, glossaryTerms, glossary })
      for (const e of found.errors) err(lang, ns, key, e)
      for (const w of found.warnings) warn(lang, ns, key, w)
    }
    // 2. plural forms
    for (const [base, cats] of bases) {
      const problem = pluralProblem(lang, base, cats)
      if (problem) err(lang, ns, base, problem)
    }
  }
}

if (status) {
  console.log('\nLanguage   Namespace  Translated')
  for (const r of report) console.log(`${r.lang.padEnd(10)} ${r.ns.padEnd(10)} ${String(r.done).padStart(5)} of ${String(r.total).padEnd(5)} ${r.total ? Math.floor((100 * r.done) / r.total) : 100}%${r.status === 'beta' ? '  Beta' : ''}`)
}
// 8. the code calls its phrases the way the extraction finds them (i18next.config.ts: t('…'), x.t('…'), tk('…')): a
//    translate function called straight off tFor()/htmlFor(), or kept under another name, would leave its phrases out
//    of the catalog without a word (error; codeRules.mjs, line by line)
const CODE = ['apps/server/src', 'apps/client/src', 'packages/shared/src', 'packages/interface/src']
const codeFiles = (dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? (d.name === 'node_modules' ? [] : codeFiles(path.join(dir, d.name))) : /\.(ts|tsx)$/.test(d.name) ? [path.join(dir, d.name)] : [])) : [])
for (const file of CODE.flatMap((d) => codeFiles(path.join(root, d)))) {
  const lines = readFileSync(file, 'utf8').split('\n')
  lines.forEach((line, i) => {
    const where = `${path.relative(root, file)}:${i + 1}`
    for (const problem of codeProblems(line)) errors.push(`code: ${where}: ${problem}`)
  })
}

// 9. each phrase read from a namespace that has it (namespaces.mjs)
if (Object.keys(english).length) {
  for (const p of namespaceProblems(root, CODE.flatMap((d) => codeFiles(path.join(root, d))), english)) {
    errors.push(`code: ${p.where}: “${p.key}” is read from ${p.ns} (${p.why}) but extracted into ${p.found.join(', ') || 'no namespace'}: write it where it's read, or read it from there`)
  }
}

for (const w of warnings) console.log(`warning  ${w}`)
for (const e of errors) console.log(`error    ${e}`)
console.log(`\n${Object.values(english).reduce((n, c) => n + Object.keys(c).length, 0)} English phrases; ${languages.length} other language${languages.length === 1 ? '' : 's'} checked: ${errors.length} error${errors.length === 1 ? '' : 's'}, ${warnings.length} warning${warnings.length === 1 ? '' : 's'}.`)
process.exit(errors.length ? 1 : 0)
