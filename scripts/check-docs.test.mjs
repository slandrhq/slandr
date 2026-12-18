// scripts/check-docs.mjs's cases (0.10.2), on made-up trees written to a temporary folder, and once on the repository's
// own when its site is built.
//   node --test scripts/check-docs.test.mjs docs/.vitepress/slug.test.mjs
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { check, findPage, headingIds, headingText, proseLines, DIST } from './check-docs.mjs'

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'check-docs-'))
after(() => fs.rmSync(temp, { recursive: true, force: true }))

// A built page: VitePress's own ids, its inline script and an outside one, and a heading for each id given
const SCRIPT = ';(() => { document.documentElement.classList.toggle("dark", true) })()'
const sha = (s) => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`
const CSP = `default-src 'self'; script-src 'self' ${sha(SCRIPT)}; style-src 'self' 'unsafe-inline'`
const headers = (csp = CSP) => `# Written at each build\n/*\n  X-Content-Type-Options: nosniff\n  Content-Security-Policy: ${csp}\n\n/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n`
const html = (ids, links = []) => `<!DOCTYPE html>\n<html><head><script id="check-dark-mode">${SCRIPT}</script><script type="module" src="/assets/app.js"></script></head><body><div id="app"><div id="VPContent">\n${ids.map((id) => `<h2 id="${id}" tabindex="-1">${id} <a class="header-anchor" href="#${id}"></a></h2>`).join('\n')}\n${links.map((l) => `<p><a href="${l}">x</a></p>`).join('\n')}\n</div></div><div id="local-search"></div></body></html>\n`

const tree = () => ({
  'package.json': JSON.stringify({ name: 'slandr', version: '1.2.3' }),
  'docs/README.md': '# The docs\n\nNot a page.\n',
  'docs/index.md': '# Slandr\n\nThe docs.\n\n## Using Slandr\n\n- [Storage](admins/storage.md) — where files go.\n- [Self-hosting](self-hosting/index.md) — the guide.\n\n## What changed\n\n- [1.2.3](releases/1.2.3.md)\n',
  'docs/admins/storage.md': '# Storage\n\n## Whose storage it is\n\nSee [the guide](../self-hosting/index.md#changing-better_auth_secret) and `{{max}}`.\n\n```\n{{ in a fence }}\n```\n\n[The plugin](../../packages/plugin/README.md#writing-a-plugin) and [contributing](../../CONTRIBUTING.md).\n',
  'docs/self-hosting/index.md': '# Setting up\n\n## Changing BETTER_AUTH_SECRET\n\nText.\n',
  'docs/releases/1.2.3.md': '# 1.2.3\n\n## Fixed\n\n## Fixed\n',
  [`${DIST}/index.html`]: html(['using-slandr', 'what-changed']),
  [`${DIST}/admins/storage.html`]: html(['storage', 'whose-storage-it-is'], ['./../self-hosting/#changing-better_auth_secret', '/#what-changed', '#whose-storage-it-is']),
  [`${DIST}/self-hosting/index.html`]: html(['setting-up', 'changing-better_auth_secret']),
  [`${DIST}/releases/1.2.3.html`]: html(['_123', 'fixed', 'fixed-1']),
  [`${DIST}/404.html`]: html([]),
  [`${DIST}/_headers`]: headers(),
  'docs/public/_redirects': '# a comment\n/releases   /#what-changed   302\n\n/old-storage /admins/storage#whose-storage-it-is\n',
  [`${DIST}/_redirects`]: '# a comment\n/releases   /#what-changed   302\n\n/old-storage /admins/storage#whose-storage-it-is\n',
  'packages/plugin/README.md': '# The plugin\n\n## Writing a `plugin`\n',
  'CONTRIBUTING.md': '# Contributing\n',
  'PATCH_NOTES.md': 'Read [Storage](https://docs.slandr.dev/admins/storage#whose-storage-it-is).\n',
  'apps/client/src/Update.tsx': 'export const notes = (version) => `https://docs.slandr.dev/releases/${version}`\n',
  'apps/client/src/Storage.tsx': 'const a = 1\nconst b = <a href="https://docs.slandr.dev/admins/storage#whose-storage-it-is">See</a>\n',
  'apps/desktop/electron-builder.yml': '# https://docs.slandr.dev/self-hosting/\n',
  'deploy/templates/meta.json': '{ "docs": "https://docs.slandr.dev/self-hosting" }\n',
  // never read: tests, fixtures, secrets, backups, the folders .private-paths lists, node_modules, lockfiles, en-XA
  'apps/client/test/unit/x.test.mjs': '"https://docs.slandr.dev/nope"\n',
  'apps/server/src/fixtures/x.ts': '"https://docs.slandr.dev/nope"\n',
  'deploy/.env': 'DOCS=https://docs.slandr.dev/nope\n',
  'deploy/backups/x.txt': 'https://docs.slandr.dev/nope\n',
  '.private-paths': '# a checkout\'s own folders\nnotes/ unchecked\ndrawings/\nPLANS.md\n',
  'PLANS.md': 'https://docs.slandr.dev/nope\n',
  'notes/x.md': 'https://docs.slandr.dev/nope and slandr.dev/docs/x\n',
  'drawings/README.md': 'https://docs.slandr.dev/nope\n',
  'node_modules/x/README.md': 'https://docs.slandr.dev/nope\n',
  'apps/meter/node_modules/x/index.js': '"https://docs.slandr.dev/nope"\n',
  'pnpm-lock.yaml': '# https://docs.slandr.dev/nope\n',
  'packages/shared/locales/en-XA/admin.json': '{ "x": "https://docs.slandr.dev/nope" }\n',
})

let n = 0
const run = (edit = {}) => {
  const root = path.join(temp, `t${n++}`)
  // the built site last, as a build writes it after its sources (case 0 fails a source newer than the build)
  const entries = Object.entries({ ...tree(), ...edit }).sort(([a], [b]) => a.startsWith(DIST) - b.startsWith(DIST))
  for (const [f, text] of entries) {
    if (text === null) continue
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true })
    fs.writeFileSync(path.join(root, f), text)
  }
  return check(root)
}
const problems = (edit) => run(edit).problems.join('\n')
const swap = (file, from, to) => { const t = tree()[file]; assert.ok(t.includes(from), `${file} holds ${from}`); return { [file]: t.replace(from, to) } }

test('a tree whose links all land passes, and says what it read', () => {
  const { problems: p, counts } = run()
  assert.deepEqual(p, [])
  assert.equal(counts.appLinks, 5) // PATCH_NOTES, Update, Storage, electron-builder.yml, meta.json: none of the ten left out
  assert.equal(counts.appFiles, 5)
  assert.equal(counts.pages, 4) // README isn't a page
  assert.equal(counts.builtPages, 5)
  assert.equal(counts.outside, 2)
  assert.ok(counts.anchors >= 9, `anchors ${counts.anchors}`)
  assert.equal(counts.inlineScripts, 5) // one in each of the five pages; the module script has a src
  assert.equal(counts.redirects, 2)
})

test('the site not built fails', () => {
  assert.match(problems({ [`${DIST}/index.html`]: null, [`${DIST}/admins/storage.html`]: null, [`${DIST}/self-hosting/index.html`]: null, [`${DIST}/releases/1.2.3.html`]: null, [`${DIST}/404.html`]: null, [`${DIST}/_headers`]: null, [`${DIST}/_redirects`]: null }), /not built \(pnpm docs:build first\)/)
})

test('1. an app link to a heading that was renamed fails, naming the file and line', () => {
  const p = problems({ [`${DIST}/admins/storage.html`]: html(['storage', 'whose-files-these-are'], ['/#what-changed']) })
  assert.match(p, /^apps\/client\/src\/Storage\.tsx:2: docs\.slandr\.dev\/admins\/storage#whose-storage-it-is: docs\/admins\/storage\.md has no #whose-storage-it-is$/m)
  assert.match(p, /^PATCH_NOTES\.md:1: .*has no #whose-storage-it-is/m)
})

test('1. ${version} is the root version: a version with no release page fails', () => {
  assert.match(problems({ 'package.json': JSON.stringify({ version: '1.2.4' }) }), /^apps\/client\/src\/Update\.tsx:1: docs\.slandr\.dev\/releases\/1\.2\.4 is no page/m)
})

test('1. any other template fails as unknown', () => {
  assert.match(problems({ 'apps/client/src/Lang.tsx': 'const u = `https://docs.slandr.dev/x/${lang}`\n' }), /^apps\/client\/src\/Lang\.tsx:1: docs\.slandr\.dev\/x\/\$\{lang\} has an unknown template \$\{lang\}/m)
})

test('1. a page that isn\'t there fails; a folder, a trailing slash and the home page are found', () => {
  assert.match(problems({ 'packages/shared/src/x.ts': '// see docs.slandr.dev/admins/nope.\n' }), /^packages\/shared\/src\/x\.ts:1: docs\.slandr\.dev\/admins\/nope is no page/m)
  assert.equal(problems({ 'apps/server/src/x.ts': '"https://docs.slandr.dev/" "https://docs.slandr.dev" "https://docs.slandr.dev/self-hosting/" "https://docs.slandr.dev/releases/1.2.3#fixed-1"\n' }), '')
  assert.equal(findPage({ 'a.html': {}, 'b/index.html': {} }, '/a'), 'a.html')
  assert.equal(findPage({ 'a.html': {}, 'b/index.html': {} }, '/b'), 'b/index.html')
  assert.equal(findPage({ 'a.html': {}, 'b/index.html': {} }, '/b/'), 'b/index.html')
  assert.equal(findPage({ 'a.html': {} }, '/a/'), null)
})

test('1. a link written another way is read too: no scheme, any case, in a catalog, or built from pieces', () => {
  assert.match(problems({ 'apps/client/src/a.ts': 'const u = "//docs.slandr.dev/nope"\n' }), /^apps\/client\/src\/a\.ts:1: docs\.slandr\.dev\/nope is no page/m)
  assert.match(problems({ 'apps/client/src/a.ts': 'const u = "HTTPS://Docs.Slandr.Dev/nope"\n' }), /^apps\/client\/src\/a\.ts:1: .*\/nope is no page/m)
  assert.match(problems({ 'packages/shared/locales/fr/admin.json': '{\n  "x": "Voir https://docs.slandr.dev/admins/storage#a-qui"\n}\n' }), /^packages\/shared\/locales\/fr\/admin\.json:2: .*has no #a-qui/m)
  assert.equal(problems({ 'packages/shared/locales/en-XA/admin.json': '{ "x": "https://docs.slandr.dev/nope" }\n' }), '')
  // a page named from pieces fails rather than passing unread
  assert.match(problems({ 'apps/client/src/a.ts': "const u = 'https://docs.slandr.dev/admins/' + page\n" }), /a\.ts:1: docs\.slandr\.dev\/admins\/ \+ page: a docs link finished by something this check can't read/)
})

test('1. slandr.dev/docs is the old address, wherever it\'s read; the words "docs.slandr.dev" alone aren\'t a link', () => {
  assert.match(problems({ 'deploy/templates/coolify.yml': '# documentation: https://slandr.dev/docs/self-hosting\n' }), /^deploy\/templates\/coolify\.yml:1: slandr\.dev\/docs is the old address: use docs\.slandr\.dev/m)
  assert.match(problems({ 'apps/desktop/src/main.js': '\n\nopen("https://slandr.dev/docs")\n' }), /^apps\/desktop\/src\/main\.js:3: slandr\.dev\/docs is the old address/m)
  assert.equal(problems({ 'CHANGELOG.md': 'docs.slandr.dev is built from docs/; docs.slandr.dev\'s pages.\n' }), '')
})

test('1. a docs link in a constant is read again at each use that finishes it (round 1, B1)', () => {
  const g = "const GUIDE = 'https://docs.slandr.dev/admins/storage'\n"
  // the app's own spelling (Backups.tsx): a template that adds an anchor the page doesn't have
  assert.match(problems({ 'apps/client/src/G.tsx': `${g}\nconst why = \`\${GUIDE}#keys-that-cant-delete\`\n` }), /^apps\/client\/src\/G\.tsx:3: docs\.slandr\.dev\/admins\/storage#keys-that-cant-delete: docs\/admins\/storage\.md has no #keys-that-cant-delete$/m)
  assert.match(problems({ 'apps/client/src/G.tsx': `${g}<a href={\`\${ GUIDE }#nope\`}>x</a>\n` }), /G\.tsx:2: .*has no #nope/)
  assert.match(problems({ 'apps/client/src/G.tsx': `${g}const u = GUIDE + '#nope'\n` }), /G\.tsx:2: .*has no #nope/)
  assert.match(problems({ 'apps/client/src/G.tsx': `${g}const u = new URL('#nope', GUIDE)\n` }), /G\.tsx:2: .*has no #nope/)
  assert.match(problems({ 'apps/client/src/G.tsx': "const u = new URL('/admins/nope', 'https://docs.slandr.dev')\n" }), /G\.tsx:1: docs\.slandr\.dev\/admins\/nope is no page/)
  assert.match(problems({ 'apps/client/src/G.tsx': "const GUIDE: string = 'https://docs.slandr.dev/admins/nope'\n" }), /G\.tsx:1: docs\.slandr\.dev\/admins\/nope is no page/)
  // a page named by another constant of the file is filled in; a use the check can't read fails
  assert.match(problems({ 'apps/client/src/G.tsx': "const PAGE = 'admins/nope'\nconst u = `https://docs.slandr.dev/${PAGE}`\n" }), /G\.tsx:2: docs\.slandr\.dev\/admins\/nope is no page/)
  assert.match(problems({ 'apps/client/src/G.tsx': `${g}const u = \`\${GUIDE}\${hash}\`\n` }), /G\.tsx:2: .*has an unknown template \$\{hash\}/)
  assert.match(problems({ 'apps/client/src/G.tsx': `${g}const u = GUIDE + hash\n` }), /G\.tsx:2: GUIDE \+ hash: a docs link finished by something this check can't read/)
  assert.match(problems({ 'apps/client/src/G.tsx': `${g}const u = new URL(where, GUIDE)\n` }), /G\.tsx:2: new URL\(where, \.\.\.\): a docs link this check can't read/)
  // uses that land pass, and the constant alone is read once
  const ok = run({ 'apps/client/src/G.tsx': `${g}const a = \`\${GUIDE}#whose-storage-it-is\`, b = GUIDE + '#whose-storage-it-is', c = new URL('#whose-storage-it-is', GUIDE), d = <a href={GUIDE}>x</a>\n` })
  assert.deepEqual(ok.problems, [])
  assert.equal(ok.counts.appLinks, 5 + 4)
})

const CANT = /a docs link finished by something this check can't read \(write a docs link as a string, or as a constant of the file used as `\$\{NAME\}\.\.\.`, NAME \+ '\.\.\.', NAME \+ OTHER or new URL\('\.\.\.', NAME\): scripts\/check-docs\.mjs's header\)/
const GUIDE = "const GUIDE = 'https://docs.slandr.dev/admins/storage'\n"

test('1. a docs link finished by an expression fails; a string or a constant joined after it is read (round 2, S1)', () => {
  const a = (src) => problems({ 'apps/client/src/a.ts': src })
  assert.match(a("const u = 'https://docs.slandr.dev/admins/storage#' + id\n"), /^apps\/client\/src\/a\.ts:1: docs\.slandr\.dev\/admins\/storage# \+ id: a docs link finished/m)
  assert.match(a(`${GUIDE}const u = GUIDE + '#' + id\n`), /a\.ts:2: GUIDE \+ # \+ id: a docs link finished/)
  assert.match(a(`${GUIDE}const u = \`\${GUIDE}#\` + id\n`), /a\.ts:2: docs\.slandr\.dev\/admins\/storage# \+ id: a docs link finished/)
  // a helper that takes the path: what's read is the home page, then + p
  assert.match(a("const docs = (p) => 'https://docs.slandr.dev/' + p\nconst u = docs('admins/nope')\n"), /a\.ts:1: docs\.slandr\.dev\/ \+ p: a docs link finished/)
  assert.match(a(`${GUIDE}const u = GUIDE + docs(x)\n`), /a\.ts:2: GUIDE \+ docs\(x\): a docs link finished/)
  assert.match(a(`${GUIDE}const u = GUIDE + hash\n`), CANT)
  // strings joined to a literal are read with it, and one ending in # is an anchor nobody can read
  assert.match(a("const u = 'https://docs.slandr.dev/admins/storage' + '#nope'\n"), /a\.ts:1: docs\.slandr\.dev\/admins\/storage#nope: docs\/admins\/storage\.md has no #nope/)
  assert.match(a("const H = '#nope'\nconst u = 'https://docs.slandr.dev/admins/' + 'storage' + H\n"), /a\.ts:2: docs\.slandr\.dev\/admins\/storage#nope: .*has no #nope/)
  assert.match(a("const u = 'https://docs.slandr.dev/admins/storage#'\n"), /a\.ts:1: docs\.slandr\.dev\/admins\/storage# ends in #: an anchor this check can't read/)
  assert.equal(a(`const u = 'https://docs.slandr.dev/admins/storage' + '#whose-storage-it-is', v = 'https://docs.slandr.dev/admins/' + "storage"\n${GUIDE}const w = \`\${GUIDE}\` + '#whose-storage-it-is'\n`), '')
})

test('1. a docs link where this check can\'t follow it fails: exported, in an object, a name defined twice, .concat (round 2, S2)', () => {
  const a = (src, file = 'apps/client/src/lib/docs.ts') => problems({ [file]: src })
  assert.match(a("export const DOCS_BASE = 'https://docs.slandr.dev'\n"), /^apps\/client\/src\/lib\/docs\.ts:1: DOCS_BASE is exported and holds a docs link: keep a docs link in the file that uses it, or export a function that returns the whole link/m)
  assert.match(a(`\n${GUIDE}export { GUIDE as default }\n`), /docs\.ts:3: GUIDE is exported: keep a docs link in the file that uses it/)
  assert.match(a(`${GUIDE}export default GUIDE\n`), /docs\.ts:2: GUIDE is exported/)
  assert.match(a("export default 'https://docs.slandr.dev/admins/storage'\n"), /docs\.ts:1: a docs link is exported/)
  assert.match(a("module.exports.guide = 'https://docs.slandr.dev/admins/storage'\n", 'apps/server/src/docs.cjs'), /docs\.cjs:1: a docs link is exported/)
  assert.match(a('package docs\n\nconst Guide = "https://docs.slandr.dev/admins/storage"\n', 'apps/meter/docs.go'), /docs\.go:3: Guide is exported and holds a docs link/)
  assert.match(a("const LINKS = {\n  storage: 'https://docs.slandr.dev/admins/storage',\n}\nconst u = LINKS.storage + '#nope'\n"), /docs\.ts:2: a docs link is the property storage of an object, which this check doesn't follow to where it's used: keep the link in a constant of the file and use the constant \(\{ storage: GUIDE \}\)/)
  assert.match(a("t('See {{url}}', { url: 'https://docs.slandr.dev/admins/storage' })\n"), /docs\.ts:1: a docs link is the property url of an object/)
  assert.match(a(`${GUIDE}const u = GUIDE.concat('#nope')\n`), /docs\.ts:2: GUIDE\.concat\(\.\.\.\): a docs link finished by something this check can't read/)
  assert.match(a(`${GUIDE}const u = GUIDE.toString() + '#nope'\n`), /docs\.ts:2: GUIDE\.toString\(\.\.\.\): a docs link finished/)
  // another name for the constant is read as it
  assert.match(a(`${GUIDE}const LINK = GUIDE\nconst u = LINK + '#nope'\n`), /docs\.ts:3: docs\.slandr\.dev\/admins\/storage#nope: .*has no #nope/)
  assert.match(a(`function f() {\n  ${GUIDE}  return \`\${GUIDE}#whose-storage-it-is\`\n  var GUIDE = 'https://example.com/x'\n}\n`), /docs\.ts:4: GUIDE is defined again here with another value, one of them a docs link \(line 2\): this check reads a constant by its name in the block it's in, so give each its own/)
  // a function that returns the whole link may be exported; a name defined twice with one value, or no docs link, passes
  assert.equal(a(`${GUIDE}export const guide = () => GUIDE\nexport const storageGuide = (id) => GUIDE + '#whose-storage-it-is'\nfunction f() { ${GUIDE} }\nconst X = 'a'\nfunction g() { const X = 'b' }\nexport const SITE = 'https://slandr.dev'\n`), '')
  assert.equal(a('const docsURL = "https://docs.slandr.dev/admins/storage"\n', 'apps/meter/docs.go'), '')
  // JSON's keys aren't an object of the code
  assert.equal(a('{ "docs": "https://docs.slandr.dev/admins/storage" }\n', 'deploy/templates/x.json'), '')
})

test('1. a string joined to a docs constant adds only what a link holds: a sentence or a line end passes (round 2, S3)', () => {
  const a = (src) => problems({ 'apps/server/scripts/x.mjs': src })
  assert.equal(a(`${GUIDE}console.log('See ' + GUIDE + '\\n')\nconst s = 'Open ' + GUIDE + ' now', t = GUIDE + " — that's the guide"\nconst w = GUIDE + '#whose-storage-it-is, then go'\n`), '')
  assert.match(a(`${GUIDE}const s = GUIDE + '#nope now'\n`), /x\.mjs:2: docs\.slandr\.dev\/admins\/storage#nope: .*has no #nope/)
  // a string that isn't all link ends the link: what's joined after it isn't read
  assert.equal(a(`${GUIDE}const s = GUIDE + ' now ' + later\n`), '')
})

test('1. a catalog\'s {{name}} is a template too: {{version}} is filled, any other is unknown (round 2, N1)', () => {
  const c = (s) => problems({ 'packages/shared/locales/en/x.json': `{ "x": "${s}" }\n` })
  assert.equal(c('What changed: https://docs.slandr.dev/releases/{{version}} and https://docs.slandr.dev/releases/{{ version }}#fixed-1'), '')
  assert.match(c('See https://docs.slandr.dev/{{page}}'), /x\.json:1: docs\.slandr\.dev\/\{\{page\}\} has an unknown template \{\{page\}\}/)
  assert.match(c('See https://docs.slandr.dev/admins/storage#{{id}}'), /x\.json:1: .*storage#\{\{id\}\} has an unknown template \{\{id\}\}/)
  assert.match(problems({ 'package.json': JSON.stringify({ version: '1.2.4' }), 'packages/shared/locales/en/x.json': '{ "x": "https://docs.slandr.dev/releases/{{version}}" }\n' }), /x\.json:1: docs\.slandr\.dev\/releases\/1\.2\.4 is no page: write docs\/releases\/1\.2\.4\.md/)
})

test('1. a + in a comment isn\'t read as a join; a link in a comment still is (round 2, N2)', () => {
  const a = (src, file = 'apps/client/src/a.ts') => problems({ [file]: src })
  assert.equal(a(`${GUIDE}// a link is GUIDE + the id of a heading\n/* or GUIDE + another */\n/**\n * GUIDE + a third\n */\nconst x = 1 // GUIDE + a fourth\n`), '')
  assert.equal(a("# a link is 'https://docs.slandr.dev/admins/storage' + an id\n", 'deploy/x.yml'), '')
  assert.match(a(`${GUIDE}const u = GUIDE + hash // a comment after it\n`), /a\.ts:2: GUIDE \+ hash: a docs link finished/)
  assert.match(a(`${GUIDE}// see \${GUIDE}#nope\n`), /a\.ts:2: .*storage#nope: .*has no #nope/)
})

test('1. a shell script\'s variable holding a docs link is read at each use (round 2, N3)', () => {
  const sh = (src) => problems({ 'deploy/x.sh': `#!/bin/sh\n${src}` })
  assert.match(sh('DOCS=https://docs.slandr.dev/admins/storage\necho "see ${DOCS}#nope"\n'), /^deploy\/x\.sh:3: docs\.slandr\.dev\/admins\/storage#nope: docs\/admins\/storage\.md has no #nope$/m)
  assert.match(sh('readonly DOCS="https://docs.slandr.dev/admins/storage"\necho "see $DOCS#nope"\n'), /x\.sh:3: .*storage#nope: .*has no #nope/)
  assert.match(problems({ 'deploy/x': '#!/usr/bin/env bash\nDOCS=\'https://docs.slandr.dev/admins\'\necho "$DOCS/nope"\n' }), /^deploy\/x:3: docs\.slandr\.dev\/admins\/nope is no page/m)
  assert.equal(sh('DOCS=https://docs.slandr.dev/admins/storage\necho "see ${DOCS}#whose-storage-it-is, or $DOCS"\n'), '')
})

const B = 'https://docs.slandr.dev/admins/storage'
test('1. outside code a link ends where its characters do: a sentence after a quoted one isn\'t a join (round 3, S1)', () => {
  assert.equal(problems({
    'apps/server/a.md': `The guide is at "${B}". Then (once it runs) sign in.\nOr \`${B}\`. See (below) for the rest.\n`,
    'CHANGELOG.md': `- The steps are at \`${B}#whose-storage-it-is\`. Each (one a page) says what to type.\n`,
    'TODO.md': `- Install: \`${B}\`. Compose (v2 on Docker 29) is needed.\n`,
    'deploy/a.yml': `description: 'See "${B}". Then (x) y' + more\n`,
    'apps/server/a.html': `<p>See "${B}". Then (later) more.</p>\n`,
    'apps/q.py': `u = '${B}' + page\n`,
  }), '')
  // the link itself is still read there, and in code a join after it still is
  assert.match(problems({ 'apps/server/a.md': 'At "https://docs.slandr.dev/nope". Then (go).\n' }), /a\.md:1: docs\.slandr\.dev\/nope is no page/)
  assert.match(problems({ 'apps/q.py': `u = '${B}#' + anchor\n` }), /q\.py:1: .*storage# ends in #/)
  assert.match(problems({ 'apps/client/src/a.ts': `const u = '${B}'.concat('#nope')\n` }), /a\.ts:1: docs\.slandr\.dev\/admins\/storage\.concat\(\.\.\.\): a docs link finished/)
  assert.match(problems({ 'apps/client/src/a.ts': `const u = '${B}' + id\n` }), /a\.ts:1: .*storage \+ id: a docs link finished/)
  // in code, a quote in a template's text doesn't close the link's string
  assert.equal(problems({ 'apps/server/scripts/a.mjs': `console.log(\`Read "${B}". Then (once it runs) sign in.\`)\n` }), '')
  assert.match(problems({ 'apps/server/scripts/a.mjs': 'console.log(`Read "https://docs.slandr.dev/nope". Then (go)`)\n' }), /a\.mjs:1: .*nope is no page/)
})

test('1. a docs constant is read where its name is it: its block, not where a parameter or variable hides it (round 3, S2)', () => {
  const a = (src, file = 'apps/client/src/a.tsx') => problems({ [file]: src })
  // a local in one function, the same name another way in another
  assert.equal(a(`function guide() { const url = '${B}'; return url }\nfunction isLocal(url: string) { return url.startsWith('/') }\n`), '')
  assert.equal(a(`function Help() { const href = '${B}'; return <a href={href}>x</a> }\nfunction Link({ href }: { href: string }) { return <a href={href.trim()}>y</a> }\n`), '')
  assert.equal(a(`function Help() { const link = '${B}'; return <a href={link}>x</a> }\nfunction Row({ link, id }) { return <a href={link + id}>y</a> }\n`), '')
  assert.equal(a(`function a() { const url = '${B}'; return url }\nfunction b() { const url = 'https://docs.slandr.dev/self-hosting'; return url }\n`), '')
  // a file's own constant, hidden by a parameter, an arrow's, a method's, a variable, a loop's or catch's
  const M = `const url = '${B}'\n`
  assert.equal(a(`${M}const f = (url: string) => url.trim()\nconst g = url => url + id\nclass A { isLocal(url) { return url.startsWith('/') } }\nfunction h() { let url = location.href; return url + '?x' }\nfor (const url of urls) { go(url + id) }\ntry { x() } catch (url) { log(url.message) }\n`), '')
  // where the name is the constant, a use it can't read still fails, naming the constant's line
  assert.match(a(`${M}function R({ id }) { return <a href={url + id}>x</a> }\n`), /a\.tsx:2: url \+ id: a docs link finished by something this check can't read \(.*\); url is the docs constant at line 1$/m)
  assert.match(a(`function f() { return GUIDE + '#nope' }\n${GUIDE}`), /a\.tsx:1: .*storage#nope: .*has no #nope/)
  assert.match(a(`function f() { const url = '${B}'; const g = (url) => url + id; return url + '#nope' }\n`), /a\.tsx:1: .*storage#nope: .*has no #nope/)
  assert.match(a(`class A {\n  m() { const url = '${B}'; return url.concat('#x') }\n  other(url) { return url.trim() }\n}\n`), /a\.tsx:2: url\.concat\(\.\.\.\): .*; url is the docs constant at line 2$/m)
  assert.match(a(`function f() {\n  const re = /[}{]+/g, s = '}' // }\n  const url = '${B}'\n  return <p>Don't, it's <a href={url + id}>x</a></p>\n}\n`), /a\.tsx:4: url \+ id: a docs link finished/)
  assert.match(a(`${M}for (const url of urls) { url.trim() }\nconst u = url + '#nope'\n`), /a\.tsx:3: .*storage#nope/)
  assert.match(a('package main\nfunc a(id string) string { const docsURL = "https://docs.slandr.dev/admins/storage"; return docsURL + id }\nfunc b(docsURL string) bool { return docsURL + "x" == "" }\n', 'apps/meter/a.go'), /^apps\/meter\/a\.go:2: docsURL \+ id: a docs link finished[^\n]*line 2$/)
})

test('1. a docs link that\'s an object\'s property says how to write it: a constant, used as { url: GUIDE } (round 3, N1)', () => {
  const a = (src) => problems({ 'apps/client/src/a.tsx': src })
  assert.match(a(`const x = t('Read the guide at {{url}}', { url: '${B}' })\n`), /a\.tsx:1: a docs link is the property url of an object, which this check doesn't follow to where it's used: keep the link in a constant of the file and use the constant \(\{ url: GUIDE \}\)/)
  assert.match(a(`const help = [{ label: 'Documentation', url: '${B}' }]\n`), /\(\{ url: GUIDE \}\)/)
  assert.equal(a(`${GUIDE}const x = t('Read the guide at {{url}}', { url: GUIDE })\n`), '')
})

test('1. a key: value in a string\'s or a template\'s text isn\'t an object\'s property (round 3, N3)', () => {
  const a = (src) => problems({ 'apps/server/scripts/a.mjs': src })
  assert.equal(a(`console.log(\`Usage: node a.mjs\nDocs: "${B}"\n\`)\nconst s = '{ docs: "${B}" }'\n`), '')
  assert.match(a(`const s = \`\${ go({ url: '${B}' }) }\`\n`), /a\.mjs:1: a docs link is the property url of an object/)
})

test('1. a shell default, NAME="${OTHER:-$NAME}", reads as NAME, not as a second value (round 3, N4)', () => {
  const sh = (src) => problems({ 'deploy/x.sh': `#!/bin/sh\n${src}` })
  assert.equal(sh(`DOCS=${B}\nDOCS="\${DOCS_URL:-$DOCS}"\necho "$DOCS"\n`), '')
  assert.match(sh(`DOCS=${B}\nDOCS="\${DOCS_URL:-\${DOCS}}"\necho "$DOCS#nope"\n`), /^deploy\/x\.sh:4: .*storage#nope: .*has no #nope$/m)
  assert.match(sh(`DOCS=${B}\nDOCS=https://example.com/x\n`), /x\.sh:3: DOCS is defined again here with another value, one of them a docs link \(line 2\)/)
})

test('1. a Go const ( ... ) block\'s lines are constants too (round 3, N5)', () => {
  const go = (src) => problems({ 'apps/meter/a.go': `package main\n${src}` })
  assert.match(go(`const (\n\tdocsURL = "${B}"\n\tother   = 1\n)\nfunc a() string { return docsURL + "#nope" }\n`), /a\.go:6: .*storage#nope: .*has no #nope/)
  assert.match(go(`const (\n\tDocsURL string = "${B}"\n)\n`), /a\.go:3: DocsURL is exported and holds a docs link/)
  assert.equal(go(`var (\n\tdocsURL = "${B}"\n)\nfunc a() string { return docsURL + "#whose-storage-it-is" }\n`), '')
})

test('1. a workflow\'s ${{ ... }} and a printf\'s %s are unknown templates, named whole, with the convention (round 3, N6)', () => {
  assert.match(problems({ '.github/workflows/a.yml': 'run: echo "Notes: https://docs.slandr.dev/releases/${{ github.ref_name }}"\n' }), /a\.yml:1: docs\.slandr\.dev\/releases\/\$\{\{ github\.ref_name \}\} has an unknown template \$\{\{ github\.ref_name \}\}: this check fills only \$\{version\}, a catalog's \{\{version\}\} and \$\{NAME\} for a string constant of the file, and any other is added to it on purpose \(write a docs link as a string/)
  assert.match(problems({ 'apps/meter/a.go': 'package main\nfunc f(v string) string { return fmt.Sprintf("https://docs.slandr.dev/releases/%s", v) }\n' }), /a\.go:2: docs\.slandr\.dev\/releases\/%s has an unknown template %s: this check fills only/)
  // a percent-encoded character isn't one
  assert.match(problems({ 'apps/client/src/a.ts': "const u = 'https://docs.slandr.dev/admins/storage%2Fx'\n" }), /a\.ts:1: docs\.slandr\.dev\/admins\/storage%2Fx is no page/)
})

test('1. every text file is read but the ones left out on purpose (round 1, S1)', () => {
  for (const file of ['apps/client/index.html', 'apps/client/public/x.html', 'apps/client/sw/x.ts', 'docker/nginx/updating.html', 'apps/server/scripts/x.mjs',
    'apps/desktop/linux/x.desktop', 'apps/desktop/installer/x.nsh', 'apps/desktop/README.md', 'packages/plugin/x.md', '.github/ISSUE_TEMPLATE/config.yml',
    'apps/meter/x.go', 'scripts/x.mjs', 'Dockerfile', 'interface/x.json']) {
    assert.match(problems({ [file]: '\nhttps://docs.slandr.dev/admins/nope\n' }), new RegExp(`^${file.replace(/[.]/g, '\\.')}:2: docs\\.slandr\\.dev/admins/nope is no page`, 'm'), file)
  }
  // a JSON escape is read as JSON reads it (N6)
  assert.match(problems({ 'packages/shared/locales/fr/admin.json': '{\n  "x": "https:\\/\\/docs.slandr.dev\\/admins\\/nope"\n}\n' }), /^packages\/shared\/locales\/fr\/admin\.json:2: docs\.slandr\.dev\/admins\/nope is no page/m)
  // a list of addresses (;, or ,) ends the link
  assert.equal(problems({ '.tools.json': '{ "x": "https://docs.slandr.dev;https://example.com,https://docs.slandr.dev/admins/storage" }\n' }), '')
})

test('1. a release page that isn\'t written says which file to write (round 1, N3)', () => {
  assert.match(problems({ 'package.json': JSON.stringify({ version: '1.2.4' }) }), /Update\.tsx:1: docs\.slandr\.dev\/releases\/1\.2\.4 is no page: write docs\/releases\/1\.2\.4\.md/)
})

test('0. a file under docs/ newer than the build fails (round 1, N7)', () => {
  const root = path.join(temp, `t${n++}`)
  for (const [f, text] of Object.entries(tree())) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), text) }
  const old = new Date(Date.now() - 60_000)
  for (const f of Object.keys(tree()).filter((f) => f.startsWith(DIST))) fs.utimesSync(path.join(root, f), old, old)
  assert.match(check(root).problems.join('\n'), /^docs\/[^:]+:1: changed after the site was built, so this check would read the old pages: pnpm docs:build again$/m)
  assert.equal(problems({}), '')
})

test('2. a link between pages to an id the page lacks fails, naming the source page and line', () => {
  const p = problems({ [`${DIST}/self-hosting/index.html`]: html(['setting-up', 'changing-the-secret']) })
  assert.match(p, /^docs\/admins\/storage\.md:5: \.\/\.\.\/self-hosting\/#changing-better_auth_secret: docs\/self-hosting\/index\.md has no #changing-better_auth_secret$/m)
})

test('2. an anchor in the page itself, and a link to no page, fail', () => {
  assert.match(problems({ [`${DIST}/index.html`]: html(['using-slandr', 'what-changed'], ['#nope']) }), /^docs\/\.vitepress\/dist\/index\.html:\d+: #nope: docs\/index\.md has no #nope/m)
  assert.match(problems({ [`${DIST}/index.html`]: html(['using-slandr', 'what-changed'], ['/admins/gone#x']) }), /index\.html:\d+: \/admins\/gone#x is no page/)
  // a link to a page the build didn't make fails without an anchor too, and written with the site's address (round 1, S2)
  assert.match(problems({ [`${DIST}/index.html`]: html(['using-slandr', 'what-changed'], ['https://docs.slandr.dev/admins/nope']) }), /index\.html:\d+: https:\/\/docs\.slandr\.dev\/admins\/nope is no page or file of the site/)
  assert.match(problems({ [`${DIST}/index.html`]: html(['using-slandr', 'what-changed'], ['/admins/nope']) }), /index\.html:\d+: \/admins\/nope is no page or file/)
  assert.match(problems({ [`${DIST}/index.html`]: html(['using-slandr', 'what-changed'], ['https://docs.slandr.dev/admins/storage#nope']) }), /has no #nope/)
  // a nav link is in every page, and said once
  const nav = problems({ [`${DIST}/index.html`]: html(['using-slandr', 'what-changed'], ['/apix/']), [`${DIST}/404.html`]: html([], ['/apix/']) })
  assert.equal(nav.split('\n').filter((l) => l.includes('/apix/')).length, 1)
  assert.match(nav, /\/apix\/ is no page or file of the site .*\(and in 1 more built pages: the nav and sidebar are in each/)
  // a page, a folder's page and a file the build copied are found
  assert.equal(problems({ [`${DIST}/og.png`]: 'png', [`${DIST}/index.html`]: html(['using-slandr', 'what-changed'], ['/admins/storage', 'https://docs.slandr.dev/self-hosting/', '/og.png', 'https://example.com/x', 'mailto:a@example.com']) }), '')
  // percent-encoded ids are read as the heading made them
  assert.equal(problems({ [`${DIST}/index.html`]: html(['using-slandr', 'what-changed', 'caf%C3%A9'], ['#caf%C3%A9']) }), '')
})

test('3. a link out of docs/ to a file that isn\'t there, or a heading that file doesn\'t have, fails', () => {
  assert.match(problems(swap('docs/admins/storage.md', '../../packages/plugin/README.md#writing-a-plugin', '../../packages/nope/README.md')), /^docs\/admins\/storage\.md:11: \.\.\/\.\.\/packages\/nope\/README\.md: there's no packages\/nope\/README\.md in the repository/m)
  assert.match(problems(swap('docs/admins/storage.md', '#writing-a-plugin', '#writing-plugins')), /^docs\/admins\/storage\.md:11: .*: no heading in packages\/plugin\/README\.md makes #writing-plugins/m)
  assert.match(problems(swap('docs/admins/storage.md', '../../CONTRIBUTING.md', '../../../outside.md')), /leaves the repository/)
  assert.match(problems(swap('docs/admins/storage.md', '../../CONTRIBUTING.md', '../../notes/x.md')), /\.\.\/\.\.\/notes\/x\.md is in notes\/, which the docs can't link/)
  assert.match(problems(swap('docs/admins/storage.md', '../../CONTRIBUTING.md', '../../drawings/')), /is in drawings\/, which the docs can't link/)
  // A file .private-paths lists (no / after it) is that file, not a folder of its name
  assert.match(problems(swap('docs/admins/storage.md', '../../CONTRIBUTING.md', '../../PLANS.md')), /\.\.\/\.\.\/PLANS\.md is in PLANS\.md, which the docs can't link/)
})

test('4. a page that isn\'t in index.md\'s lists fails; README isn\'t a page', () => {
  assert.match(problems({ 'docs/admins/new.md': '# New\n' }), /^docs\/admins\/new\.md:1: isn't in docs\/index\.md's lists/m)
  // a link in index.md's opening paragraph isn't the sidebar
  assert.match(problems({ 'docs/admins/new.md': '# New\n', 'docs/index.md': tree()['docs/index.md'].replace('The docs.', 'The docs. - [New](admins/new.md)') }), /docs\/admins\/new\.md:1: isn't in docs\/index\.md's lists/)
})

test('5. "{{" in prose fails; in inline code and fences it doesn\'t', () => {
  assert.match(problems(swap('docs/self-hosting/index.md', 'Text.', 'Text {{ x }}.')), /^docs\/self-hosting\/index\.md:5: "\{\{" outside code/m)
  assert.equal(problems(swap('docs/self-hosting/index.md', 'Text.', 'Text ``{{ x }}`` and\n\n~~~~\n{{ y }}\n~~~~\n')), '')
  assert.deepEqual(proseLines('a `{{x}}` b\n```js\n{{\n```\nc {{').map((l) => l.text.includes('{{')), [false, true])
})

test('6. one id twice in a page, or a heading making one of VitePress\'s ids, fails', () => {
  assert.match(problems({ [`${DIST}/self-hosting/index.html`]: html(['setting-up', 'changing-better_auth_secret', 'setting-up']) }), /^docs\/self-hosting\/index\.md:1: the id "setting-up" is in docs\/\.vitepress\/dist\/self-hosting\/index\.html 2 times/m)
  const app = problems({ 'docs/releases/1.2.3.md': '# 1.2.3\n\n## App\n', [`${DIST}/releases/1.2.3.html`]: html(['_123', 'app']) })
  assert.match(app, /^docs\/releases\/1\.2\.3\.md:3: the id "app" is in .* 2 times/m)
  assert.match(problems({ 'docs/releases/1.2.3.md': '# 1.2.3\n\n## Local search\n', [`${DIST}/releases/1.2.3.html`]: html(['_123', 'local-search']) }), /releases\/1\.2\.3\.md:3: the id "local-search" is in/)
  assert.match(problems({ 'docs/releases/1.2.3.md': '# 1.2.3\n\n## Localsearch input\n', [`${DIST}/releases/1.2.3.html`]: html(['_123', 'localsearch-input']) }), /releases\/1\.2\.3\.md:3: the heading's id "localsearch-input" is one VitePress uses itself/)
})

test('7. an inline script the CSP doesn\'t allow fails, naming the page, the line and the script', () => {
  const page = html(['setting-up', 'changing-better_auth_secret']).replace('</body>', '<script>window.x = 1</script>\n</body>')
  const p = problems({ [`${DIST}/self-hosting/index.html`]: page })
  assert.match(p, new RegExp(`^docs/\\.vitepress/dist/self-hosting/index\\.html:\\d+: an inline <script> whose hash ${sha('window.x = 1').replace(/[+/]/g, '\\$&')} isn't in _headers' script-src`, 'm'))
  assert.equal(p.split('\n').length, 1) // the allowed one passes
  // one byte changed is another hash
  assert.match(problems({ [`${DIST}/index.html`]: html(['using-slandr', 'what-changed']).replace(SCRIPT, `${SCRIPT} `) }), /^docs\/\.vitepress\/dist\/index\.html:2: an inline <script id="check-dark-mode"> whose hash/m)
  // a hash in another directive, or for another path, allows nothing
  assert.match(problems({ [`${DIST}/_headers`]: headers(`default-src 'self' ${sha(SCRIPT)}; script-src 'self'`) }), /index\.html:2: an inline <script id="check-dark-mode">/)
  assert.match(problems({ [`${DIST}/_headers`]: `/assets/*\n  Content-Security-Policy: script-src 'self' ${sha(SCRIPT)}\n` }), /^docs\/\.vitepress\/dist\/_headers: no Content-Security-Policy for \/\*/m)
})

test('7. _headers missing or its CSP too long fails; inline handlers and javascript: links fail', () => {
  assert.match(problems({ [`${DIST}/_headers`]: null }), /^docs\/\.vitepress\/dist\/_headers: missing/m)
  assert.match(problems({ [`${DIST}/_headers`]: headers(`${CSP}; img-src 'self' ${'x'.repeat(2000)}`) }), /^docs\/\.vitepress\/dist\/_headers:4: the Content-Security-Policy's line is \d+ characters, over the 2,000/m)
  // the line is counted whole, its indent and name too, as Cloudflare counts it (round 1, N2): 2,000 passes, 2,001 fails
  const line = (n) => { const head = `  Content-Security-Policy: ${CSP}; img-src 'self' `; return headers(`${CSP}; img-src 'self' ${'x'.repeat(n - head.length)}`) }
  assert.equal(problems({ [`${DIST}/_headers`]: line(2000) }), '')
  assert.match(problems({ [`${DIST}/_headers`]: line(2001) }), /_headers:4: the Content-Security-Policy's line is 2001 characters/)
  assert.match(problems({ [`${DIST}/index.html`]: html(['using-slandr', 'what-changed']).replace('<body>', '<body>\n<button onclick="go()">x</button>') }), /^docs\/\.vitepress\/dist\/index\.html:3: an inline event handler \(onclick=\)/m)
  assert.match(problems({ [`${DIST}/index.html`]: html(['using-slandr', 'what-changed']).replace('<body>', '<body>\n<a href="javascript:go()">x</a>') }), /^docs\/\.vitepress\/dist\/index\.html:3: a javascript: link/m)
  // the words in a code block are escaped, so they're no handler
  assert.equal(problems({ [`${DIST}/index.html`]: html(['using-slandr', 'what-changed']).replace('<body>', '<body><pre><code>&lt;button onclick=&quot;go()&quot;&gt; href=&quot;javascript:x&quot;</code></pre>') }), '')
})

test('8. a redirect to no page or anchor, from a page, or not portable, fails, naming the line', () => {
  const r = (lines) => problems({ 'docs/public/_redirects': lines, [`${DIST}/_redirects`]: lines })
  assert.match(r('/old /admins/gone 301\n'), /^docs\/public\/_redirects:1: \/admins\/gone is no page/m)
  assert.match(r('\n/old /admins/storage#gone\n'), /^docs\/public\/_redirects:2: \/admins\/storage#gone: docs\/admins\/storage\.md has no #gone/m)
  assert.match(r('/old https://docs.slandr.dev/#nope\n'), /_redirects:1: https:\/\/docs\.slandr\.dev\/#nope: docs\/index\.md has no #nope/)
  assert.match(r('/admins/storage /self-hosting/ 302\n'), /^docs\/public\/_redirects:1: \/admins\/storage is a page \(admins\/storage\.html\)/m)
  assert.match(r('/old /admins/storage 200\n'), /_redirects:1: "\/old \/admins\/storage 200" isn't "from to \[301\|302\|303\|307\|308\]"/)
  assert.match(r('/old /admins/storage 302!\n'), /_redirects:1: .* isn't "from to/)
  assert.match(r('/old\n'), /_redirects:1: "\/old" isn't "from to/)
  assert.match(r('/old/* /admins/:splat 301\n'), /_redirects:1: .*a placeholder or splat/)
  assert.match(r('old /admins/storage\n'), /_redirects:1: old isn't a path on the site/)
  assert.match(problems({ [`${DIST}/_redirects`]: null }), /^docs\/\.vitepress\/dist\/_redirects: missing/m)
  // a redirect off the site isn't followed, and a page's trailing-slash twin isn't the page
  assert.equal(r('/chat https://slandr.app/ 302\n/admins/storage/ /admins/storage 301\n'), '')
})

test('headings read as markdown-it-anchor and GitHub read them', () => {
  assert.equal(headingText('Writing a `plugin` with [links](x.md) and ![a picture](p.png)'), 'Writing a plugin with links and ')
  assert.equal(headingText('**Bold** and _em_ but BETTER_AUTH_SECRET'), 'Bold and em but BETTER_AUTH_SECRET')
  assert.deepEqual([...headingIds('# A\n\n## Fixed\n\n```\n## Not a heading\n```\n\n## Fixed\n\n## Fixed\n\n### What\'s kept\n').entries()], [['a', 1], ['fixed', 3], ['fixed-1', 9], ['fixed-2', 11], ['whats-kept', 13]])
})

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
test('the repository itself passes', { skip: !fs.existsSync(path.join(repo, DIST)) && `${DIST} isn't built (pnpm docs:build)` }, () => {
  const { problems: p, counts } = check(repo)
  assert.deepEqual(p, [])
  assert.ok(counts.appLinks >= 9 && counts.pages >= 117, JSON.stringify(counts))
})
