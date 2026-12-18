// The catalogs (0.9.20): every wrapped phrase extracted into packages/shared/locales/en/<namespace>.json by i18next-cli,
// area by area (i18next.config.ts), then the pseudo-language made from them (pseudo.mjs).
//   pnpm i18n                         extract, then make en-XA
//   pnpm i18n --ci --dry-run          CI: fails when a catalog would change (a phrase wrapped but not extracted), or
//                                     when one phrase is given two defaults (a count's singular said two ways)
//   pnpm i18n --lint                  also lint the directories moved so far (scripts/i18n/moved.json) for text left in JSX
// Run from anywhere: it works from the repository's root.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const args = process.argv.slice(2)
const lint = args.includes('--lint')
const passed = args.filter((a) => a !== '--lint')
const dryRun = passed.includes('--dry-run')
const cli = path.join(root, 'node_modules/.bin/i18next-cli')

let failed = false
const ci = passed.includes('--ci')
for (const area of ['app', 'shared', 'server']) {
  console.log(`\n· ${area}`)
  // (its words read as well as shown: one English phrase given two defaults, a count's singular said two ways, fails
  // under --ci, where a phrase would otherwise take whichever default was seen first)
  const run = spawnSync(cli, ['extract', '--quiet', ...passed], { cwd: root, encoding: 'utf8', env: { ...process.env, I18N_AREA: area }, maxBuffer: 64 * 1024 * 1024 })
  process.stdout.write(run.stdout ?? '')
  process.stderr.write(run.stderr ?? '')
  if (run.status !== 0) failed = true
  if (ci && /has conflicting default values/.test(`${run.stdout}${run.stderr}`)) {
    console.error('❌ One phrase with two defaults (above): give one of them a context of its own (`context: \'…\'`).')
    failed = true
  }
}
if (lint) {
  const { moved } = JSON.parse(readFileSync(path.join(root, 'scripts/i18n/moved.json'), 'utf8'))
  if (!moved.length) console.log('\n· lint: nothing moved yet (scripts/i18n/moved.json)')
  else {
    console.log(`\n· lint: ${moved.join(', ')}`)
    const run = spawnSync(cli, ['lint'], { cwd: root, stdio: 'inherit', env: { ...process.env, I18N_AREA: 'lint' } })
    if (run.status !== 0) failed = true
  }
}
if (!dryRun && !failed) {
  const run = spawnSync(process.execPath, [path.join(root, 'scripts/i18n/pseudo.mjs')], { cwd: root, stdio: 'inherit' })
  if (run.status !== 0) failed = true
}
process.exit(failed ? 1 : 0)
