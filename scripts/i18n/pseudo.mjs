// The pseudo-language's catalogs (0.9.20, en-XA): every English phrase accented, marked ⟦…⟧ and made longer
// (packages/shared/src/i18n/pseudo.ts), its placeholders and tags kept exactly. Made from the English catalogs on every
// extract (pnpm i18n), never edited by hand; check.mjs fails when they're out of step with the English.
//   node scripts/i18n/pseudo.mjs            write packages/shared/locales/en-XA/*.json
//   node scripts/i18n/pseudo.mjs --check    only say whether they're current (exit 1 if not)
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { LOCALES, catalogsOf, lib, written } from './shared.mjs'

const check = process.argv.includes('--check')
const out = path.join(LOCALES, lib.PSEUDO_LANGUAGE)
const english = catalogsOf('en')
let stale = 0, broken = 0

if (!check) mkdirSync(out, { recursive: true })
for (const [ns, catalog] of Object.entries(english)) {
  const pseudo = {}
  for (const [key, value] of Object.entries(catalog)) {
    const made = lib.pseudo(String(value))
    // The generator is also a check that the English's placeholders parse: whatever it kept must be exactly what was there
    if (lib.keptParts(made).join('\0') !== lib.keptParts(String(value)).join('\0')) { console.error(`${ns}: a placeholder or tag didn’t survive in “${key}”`); broken++ }
    pseudo[key] = made
  }
  const file = path.join(out, `${ns}.json`)
  const text = written(pseudo)
  if (check) { if (!existsSync(file) || readFileSync(file, 'utf8') !== text) { console.error(`${path.relative(LOCALES, file)} is out of step with the English: run pnpm i18n`); stale++ } }
  else writeFileSync(file, text)
}
// A namespace the English no longer has
if (existsSync(out)) for (const f of readdirSync(out)) {
  if (f.endsWith('.json') && !(f.slice(0, -5) in english)) {
    if (check) { console.error(`${lib.PSEUDO_LANGUAGE}/${f} has no English catalog: run pnpm i18n`); stale++ }
    else rmSync(path.join(out, f))
  }
}
if (!check) console.log(`· ${lib.PSEUDO_LANGUAGE}: ${Object.values(english).reduce((n, c) => n + Object.keys(c).length, 0)} phrases in ${Object.keys(english).length} namespaces`)
process.exit(stale || broken ? 1 : 0)
