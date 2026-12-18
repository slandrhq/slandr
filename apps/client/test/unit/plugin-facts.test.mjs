// /source's list of the client plugins built in (1.0.0, client-plugins.mjs's pluginFacts, which vite.config.ts defines
// as __SLANDR_CLIENT_PLUGINS__): each plugin's package name and what its package.json says, and never a path: a plugin
// named by a path with no package.json of its own is listed by its file's or folder's name alone.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { clientPlugins, pluginFacts } from '../../client-plugins.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slandr-plugin-facts-'))
test.after(() => fs.rmSync(root, { recursive: true, force: true }))
const folder = (dir, pkg) => {
  fs.mkdirSync(path.join(root, dir), { recursive: true })
  if (pkg) fs.writeFileSync(path.join(root, dir, 'package.json'), JSON.stringify(pkg))
  return path.join(root, dir)
}

test('a plugin package: its name, version, licence and source', () => {
  const f = folder('pkg', { name: '@campus/hold', version: '2.0.1', license: 'MIT', repository: 'git+https://git.example.edu/hold.git' })
  assert.deepEqual(pluginFacts([{ spec: '@campus/hold', folder: f }]), [{ name: '@campus/hold', version: '2.0.1', license: 'MIT', source: 'https://git.example.edu/hold' }])
})

test('a path with no package of its own (Slandr\'s root above it): the folder\'s or file\'s name, no path', () => {
  folder('repo', { name: 'slandr', version: '0.10.3' })
  const f = folder('repo/plugins/banner-kit/client')
  const facts = pluginFacts([{ spec: '../../plugins/banner-kit/client/index.tsx', folder: f }, { spec: '../../plugins/banner-kit/client/banner.tsx', folder: f }])
  assert.deepEqual(facts, [{ name: 'client' }, { name: 'banner' }])
  assert.equal(JSON.stringify(facts).includes(root), false)
})

test('a homepage when the repository isn\'t a web address; nothing for javascript:', () => {
  const f = folder('home', { name: 'home', repository: 'javascript:alert(1)', homepage: 'https://campus.example/home' })
  const g = folder('bad', { name: 'bad', homepage: 'javascript:alert(1)' })
  assert.deepEqual(pluginFacts([{ spec: 'home', folder: f }, { spec: 'bad', folder: g }]), [{ name: 'home', source: 'https://campus.example/home' }, { name: 'bad' }])
})

test('no plugins: an empty list', () => assert.deepEqual(pluginFacts([]), []))

// Fix round 3 (R3-B2): the server's rules (apps/server/src/lib/pluginPackage.ts; the same layouts in its
// plugin-package.test.mjs). Before, the build took the first package.json above a plugin's folder, of any name, and
// passed its repository on as written: a campus site's name, UNLICENSED and private repository were /source's facts
// for a plugin inside it, and the five addresses below were linked
const file = (rel, body = 'export default {}\n') => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f }
const named = (spec, entry) => ({ spec, import: entry, folder: path.dirname(entry) })
const SITE = { name: 'campus-internal-website', version: '4.2.0', license: 'UNLICENSED', private: true, repository: 'git+https://git.campus.example/it/internal-website.git' }

test('a path plugin under a folder with another\'s package.json: its own name only, nothing from that one', () => {
  folder('nested', SITE)
  const facts = pluginFacts([named('../../x/site/plugins/hold/index.tsx', file('nested/site/plugins/hold/index.tsx'))])
  assert.deepEqual(facts, [{ name: 'hold' }])
  // a one-file plugin beside a repository's own package.json isn't that package (the round 2 rootfile layout)
  folder('rootfile', SITE)
  assert.deepEqual(pluginFacts([named('../../x/slandr-hold.tsx', file('rootfile/slandr-hold.tsx'))]), [{ name: 'slandr-hold' }])
  // …without the file's path given, the file `spec` names in `folder` (what reader B's probe passed)
  assert.deepEqual(pluginFacts([{ spec: '../../x/site/plugins/hold/index.tsx', folder: path.join(root, 'nested/site/plugins/hold') }]), [{ name: 'hold' }])
})

test('a path plugin that is its package\'s main, exports or folder index: that package\'s facts', () => {
  folder('rootidx', SITE)
  assert.deepEqual(pluginFacts([named('../../x/index.tsx', file('rootidx/index.tsx'))]), [{ name: 'campus-internal-website', version: '4.2.0', license: 'UNLICENSED', source: 'https://git.campus.example/it/internal-website' }])
  folder('mained', { name: 'mained', version: '2.0.0', license: 'MIT', main: 'dist/index.js' })
  assert.deepEqual(pluginFacts([named('../../x/dist/index.js', file('mained/dist/index.js'))]), [{ name: 'mained', version: '2.0.0', license: 'MIT' }])
  folder('exported', { name: 'exported', version: '3.0.0', license: 'ISC', exports: { '.': { import: './lib/hold.tsx' }, './extra': './extra.js' } })
  assert.deepEqual(pluginFacts([named('../../x/lib/hold.tsx', file('exported/lib/hold.tsx'))]), [{ name: 'exported', version: '3.0.0', license: 'ISC' }])
  // one whose exports names another file isn't, nor is the package.json above that
  folder('elsewhere', { name: 'elsewhere', version: '5.0.0', license: 'MIT', exports: './main.js' })
  assert.deepEqual(pluginFacts([named('../../x/plugins/x/index.tsx', file('elsewhere/plugins/x/index.tsx'))]), [{ name: 'x' }])
})

test('a package by name: only its own folder\'s package.json, with that name', () => {
  const f = folder('wrongname', { name: 'something-else', version: '1.0.0', license: 'MIT' })
  assert.deepEqual(pluginFacts([{ spec: '@campus/hold', folder: f }]), [{ name: '@campus/hold' }])
})

test('a repository address passes the server\'s rule (isSourceAddress) and is given as the URL reads it', () => {
  const pkg = (name, repository) => ({ spec: name, folder: folder(`addr-${name}`, { name, repository }) })
  const facts = pluginFacts([
    pkg('pct', 'https://github.com%2Eevil.example/x'), pkg('userinfo', 'https://slandr.app@evil.example/x'), pkg('bidi', 'https://example.org/‮gpj.exe'),
    pkg('zw', 'https://git​hub.com/x'), pkg('ctl', 'https://example.org/\u0007x'), pkg('wide', 'https://ＧＩＴ.example.edu/x'), pkg('idn', 'https://例え.jp/x'),
  ])
  assert.deepEqual(facts, [{ name: 'pct' }, { name: 'userinfo' }, { name: 'bidi' }, { name: 'zw' }, { name: 'ctl' }, { name: 'wide', source: 'https://git.example.edu/x' }, { name: 'idn', source: 'https://xn--r8jz45g.jp/x' }])
})

// Fix round 4: the server's packageFacts now reads these as this does (apps/server/test/unit/plugin-package.test.mjs)
test('a file behind a link is read where it leads; TypeScript endings and a main that names a folder count', () => {
  const own = { name: 'hold', version: '1.0.0', license: 'MIT', repository: 'https://git.example.org/hold' }
  const facts = { name: 'hold', version: '1.0.0', license: 'MIT', source: 'https://git.example.org/hold' }
  const owned = folder('r4/owned', own); file('r4/owned/index.js')
  const site = folder('r4/site', { name: 'campus-website', version: '4.2.0', license: 'UNLICENSED' })
  fs.symlinkSync(path.join(owned, 'index.js'), path.join(site, 'hold.js'))
  assert.deepEqual(pluginFacts(clientPlugins(path.join(site, 'hold.js'))), [facts])
  file('r4/loose/plugin.js')
  const into = folder('r4/named', { ...own, main: 'plugin.js' })
  fs.symlinkSync(path.join(root, 'r4/loose/plugin.js'), path.join(into, 'plugin.js'))
  assert.deepEqual(pluginFacts(clientPlugins(path.join(into, 'plugin.js'))), [{ name: 'plugin' }])
  const lib = folder('r4/main-folder', { ...own, main: 'lib' }); file('r4/main-folder/lib/index.mjs')
  assert.deepEqual(pluginFacts([named(path.join(lib, 'lib/index.mjs'), path.join(lib, 'lib/index.mjs'))]), [facts])
})
