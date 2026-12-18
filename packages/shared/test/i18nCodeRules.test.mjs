// scripts/i18n/check.mjs's rule 8 (0.9.20): a translate function is always named t, so the extraction finds its phrases.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { codeProblems } from '../../../scripts/i18n/codeRules.mjs'

const bad = (line) => codeProblems(line).length > 0

test('a translate function kept under another name is refused', () => {
  assert.ok(bad('const say = i18n.t.bind(i18n)'))
  assert.ok(bad('const say = request.t'))
  assert.ok(bad('const tr = tFor(language)'))
  assert.ok(bad('const { t: tr } = useTranslation()'))
  assert.ok(bad("return tFor(user.language)('Hello')"))
})

test('the ways that are fine pass', () => {
  assert.ok(!bad('const t = i18n.t.bind(i18n)'))
  assert.ok(!bad('const t = request.t'))
  assert.ok(!bad('const t = tFor(language)'))
  assert.ok(!bad('const { t } = useTranslation(\'admin\')'))
  // a request's t called is a phrase, not the function kept (the false positive of the owner's title's second read)
  assert.ok(!bad("const message = request.t('Send a title, or null for the default.')"))
  assert.ok(!bad("const message = req.t ('Something')"))
})

// Rule 9 (namespaces.mjs): a phrase read from a namespace that hasn't got it falls back to English in every language
test('a phrase is read from a namespace that has it', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync } = await import('node:fs')
  const path = await import('node:path')
  const { fileURLToPath } = await import('node:url')
  const { namespaceProblems } = await import('../../../scripts/i18n/namespaces.mjs')
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
  // a tree of its own beside the test (copies, never links), with the repository's package.json for TypeScript
  const root = mkdtempSync(path.join(repo, 'node_modules/.cache-ns-'))
  try {
    copyFileSync(path.join(repo, 'package.json'), path.join(root, 'package.json'))
    mkdirSync(path.join(root, 'node_modules'), { recursive: true })
    const ts = path.join(root, 'node_modules/typescript')
    mkdirSync(ts)
    writeFileSync(path.join(ts, 'package.json'), JSON.stringify({ name: 'typescript', main: path.join(repo, 'node_modules/typescript/lib/typescript.js') }))
    const write = (rel, text) => { mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); writeFileSync(path.join(root, rel), text) }
    write('apps/client/src/Page.tsx', "export function Page() {\n  const { t } = useTranslation('admin')\n  return <p>{t('Members')}{t('Only the app has this')}</p>\n}\n")
    write('apps/client/src/Card.tsx', "export function Card() {\n  const { t } = useTranslation()\n  return <p>{t('Only admin has this')}</p>\n}\n")
    write('apps/server/src/route.ts', "export const say = (request) => [request.t('Not found'), request.t('Only the app has this')]\n")
    const catalogs = { app: { 'Only the app has this': 'Only the app has this' }, admin: { Members: 'Members', 'Only admin has this': 'Only admin has this' }, shared: {}, server: { 'Not found': 'Not found' } }
    const found = namespaceProblems(root, ['apps/client/src/Page.tsx', 'apps/client/src/Card.tsx', 'apps/server/src/route.ts'].map((f) => path.join(root, f)), catalogs)
    assert.deepEqual(found.map((p) => [p.where, p.ns, p.key]), [
      ['apps/client/src/Card.tsx:3', 'app', 'Only admin has this'],
      ['apps/server/src/route.ts:1', 'server', 'Only the app has this'],
    ])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
