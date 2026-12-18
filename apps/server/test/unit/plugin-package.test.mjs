// /source's list of the server's plugins (1.0.0, lib/pluginPackage.ts): what each plugin's own package.json says of its
// version, licence and source, and never a path on the machine. A plugin with no package.json of its own, or one inside
// Slandr's folders, gets nothing; a repository that isn't a web address isn't passed on.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { packageFacts } from '../../src/lib/pluginPackage.ts'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slandr-plugin-package-'))
const plugin = (dir, pkg) => {
  fs.mkdirSync(path.join(root, dir), { recursive: true })
  if (pkg) fs.writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify(pkg))
  fs.writeFileSync(path.join(root, dir, 'index.js'), 'export default { name: "x", api: 1 }\n')
  return path.join(root, dir, 'index.js')
}
test.after(() => fs.rmSync(root, { recursive: true, force: true }))

test('a plugin with its own package.json: version, licence, repository as its https page', async () => {
  const entry = plugin('hold', { name: 'campus-hold', version: '1.2.0', license: 'AGPL-3.0-only', repository: { type: 'git', url: 'git+https://git.example.edu/esports/hold.git' } })
  assert.deepEqual(await packageFacts(entry), { version: '1.2.0', license: 'AGPL-3.0-only', source: 'https://git.example.edu/esports/hold' })
})

test('a repository that is not a web address falls back to the homepage, or nothing', async () => {
  assert.deepEqual(await packageFacts(plugin('a', { name: 'a', repository: 'javascript:alert(1)', homepage: 'https://campus.example/a' })), { source: 'https://campus.example/a' })
  assert.deepEqual(await packageFacts(plugin('b', { name: 'b', repository: 'github:someone/b', homepage: 'data:text/html,x' })), {})
})

test('no package.json of its own, or one of Slandr\'s: nothing, so no path or folder is named', async () => {
  plugin('own', { name: 'slandr', version: '0.10.3', license: 'AGPL-3.0-only' })
  assert.deepEqual(await packageFacts(plugin('own/plugins/x', null)), {})
  assert.deepEqual(await packageFacts(plugin('scoped', { name: '@slandr/server', version: '0.10.3' })), {})
})

test('fields that are too long or not text are left out', async () => {
  assert.deepEqual(await packageFacts(plugin('long', { name: 'long', version: 'v'.repeat(65), license: { type: 'MIT' } })), {})
})

test('a package by name, as Node finds it from the server; a name that isn\'t there gets nothing', async () => {
  const zod = await packageFacts('zod')
  assert.equal(typeof zod.version, 'string')
  assert.equal(zod.license, 'MIT')
  assert.deepEqual(await packageFacts('no-such-plugin-anywhere-0103'), {})
})

test('nothing returned holds a path on this machine', async () => {
  const all = JSON.stringify(await Promise.all(['hold', 'a', 'b', 'long'].map((d) => packageFacts(path.join(root, d, 'index.js')))))
  assert.equal(all.includes(root), false)
  assert.equal(all.includes(os.homedir()), false)
})

test('a path plugin with no package.json of its own, under a folder that has another\'s: nothing from it (fix round 1, B3)', async () => {
  // the second reader's case: a campus website's package.json two folders up, its licence and private repository
  plugin('plugroot', { name: 'campus-website', version: '4.2.0', license: 'UNLICENSED', repository: 'https://git.campus.example/it/internal-website' })
  assert.deepEqual(await packageFacts(plugin('plugroot/site/plugins/hold', null)), {})
  // one above whose main or exports is the plugin's file is its own
  plugin('mained', { name: 'mained', version: '2.0.0', license: 'MIT', main: 'dist/index.js' })
  assert.deepEqual(await packageFacts(plugin('mained/dist', null)), { version: '2.0.0', license: 'MIT' })
  plugin('exported', { name: 'exported', version: '3.0.0', license: 'ISC', exports: { '.': { import: './lib/index.js', require: './lib/index.cjs' }, './extra': './extra.js' } })
  assert.deepEqual(await packageFacts(plugin('exported/lib', null)), { version: '3.0.0', license: 'ISC' })
  // …and one whose exports names another file isn't, nor is the package.json above that (the nearest is the scope)
  plugin('elsewhere', { name: 'elsewhere', version: '5.0.0', license: 'MIT', exports: './main.js' })
  assert.deepEqual(await packageFacts(plugin('elsewhere/plugins/x', null)), {})
})

test('a one-file plugin beside a repository\'s own package.json: nothing from it unless it is that folder\'s index or named by it (fix round 2)', async () => {
  // reader B's rootfile case: a campus website's package.json in the same folder as slandr-hold.mjs (before: its
  // version, UNLICENSED and private repository were shown as the plugin's)
  const dir = path.join(root, 'rootfile')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'campus-website', version: '4.2.0', license: 'UNLICENSED', repository: 'https://git.campus.example/it/internal-website' }))
  fs.writeFileSync(path.join(dir, 'slandr-hold.mjs'), 'export default { name: "x", api: 1 }\n')
  assert.deepEqual(await packageFacts(path.join(dir, 'slandr-hold.mjs')), {})
  // the folder's index, or a file its main names, is its package's
  fs.writeFileSync(path.join(dir, 'index.mjs'), 'export default { name: "x", api: 1 }\n')
  assert.deepEqual(await packageFacts(path.join(dir, 'index.mjs')), { version: '4.2.0', license: 'UNLICENSED', source: 'https://git.campus.example/it/internal-website' })
  const named = path.join(root, 'rootnamed')
  fs.mkdirSync(named, { recursive: true })
  fs.writeFileSync(path.join(named, 'package.json'), JSON.stringify({ name: 'hold', version: '1.0.0', license: 'MIT', main: 'slandr-hold.mjs' }))
  fs.writeFileSync(path.join(named, 'slandr-hold.mjs'), 'export default { name: "x", api: 1 }\n')
  assert.deepEqual(await packageFacts(path.join(named, 'slandr-hold.mjs')), { version: '1.0.0', license: 'MIT' })
})

test('a repository address is passed on as the URL reads it, and one with a percent-encoded host is not (fix round 2, N4)', async () => {
  assert.deepEqual(await packageFacts(plugin('wide', { name: 'wide', repository: 'https://ＧＩＴ.example.edu/x' })), { source: 'https://git.example.edu/x' })
  assert.deepEqual(await packageFacts(plugin('pct', { name: 'pct', repository: 'https://github.com%2Eevil.example/x', homepage: 'https://%67ithub.com/x' })), {})
})

// Fix round 3 (R3-B2): the client build's pluginFacts (apps/client/client-plugins.mjs) takes the same rules; these are
// the addresses its plugin-facts.test.mjs gives it
test('the addresses the client build\'s test gives: a user name, a bidi or zero-width character, a control character refused; a wide or IDN host as the URL reads it', async () => {
  const facts = async (name, repository) => packageFacts(plugin(`addr-${name}`, { name, repository }))
  assert.deepEqual(await facts('userinfo', 'https://slandr.app@evil.example/x'), {})
  assert.deepEqual(await facts('bidi', 'https://example.org/‮gpj.exe'), {})
  assert.deepEqual(await facts('zw', 'https://git​hub.com/x'), {})
  assert.deepEqual(await facts('ctl', 'https://example.org/\u0007x'), {})
  assert.deepEqual(await facts('idn', 'https://例え.jp/x'), { source: 'https://xn--r8jz45g.jp/x' })
})

// Fix round 4 (reader B's plugin-facts-r4, 5 of 20 layouts apart): the server reads the endings Node 24 loads, TypeScript's
// too, and a link where it leads, as the client's build does (apps/client/test/unit/plugin-facts.test.mjs has the same)
test('a path plugin in TypeScript, a main that names a folder, or a file behind a link: what the client build gives it (fix round 4)', async () => {
  const own = { name: 'hold', version: '1.0.0', license: 'MIT', repository: 'https://git.example.org/hold' }
  const facts = { version: '1.0.0', license: 'MIT', source: 'https://git.example.org/hold' }
  const make = (dir, pkg, files) => {
    const d = path.join(root, 'r4', dir)
    fs.mkdirSync(d, { recursive: true })
    if (pkg) fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify(pkg))
    for (const f of files) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), 'export default { name: "x", api: 1 }\n') }
    return d
  }
  // before: {} for each of these three
  assert.deepEqual(await packageFacts(path.join(make('ts', own, ['index.ts']), 'index.ts')), facts)
  assert.deepEqual(await packageFacts(path.join(make('main-ts', { ...own, main: 'plugin' }, ['plugin.ts']), 'plugin.ts')), facts)
  assert.deepEqual(await packageFacts(path.join(make('main-folder', { ...own, main: 'lib' }, ['lib/index.mjs']), 'lib', 'index.mjs')), facts)
  // a site's file linking to an owned folder's index.js: that folder's (before: {}, from the site's folder)
  const owned = make('owned', own, ['index.js'])
  const site = make('site', { name: 'campus-website', version: '4.2.0', license: 'UNLICENSED' }, [])
  fs.symlinkSync(path.join(owned, 'index.js'), path.join(site, 'hold.js'))
  assert.deepEqual(await packageFacts(path.join(site, 'hold.js')), facts)
  // a file linked into a folder whose main names it, from a folder with no package: nothing (before: that folder's)
  const loose = make('loose', null, ['plugin.js'])
  const named = make('named', { ...own, main: 'plugin.js' }, [])
  fs.symlinkSync(path.join(loose, 'plugin.js'), path.join(named, 'plugin.js'))
  assert.deepEqual(await packageFacts(path.join(named, 'plugin.js')), {})
})
