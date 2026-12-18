// The marker (0.10.0 P1): every build writes /client.json, { version, plugins }, for the desktop app. `plugins` is a
// boolean (true when SLANDR_CLIENT_PLUGINS named at least one), there are no names and no count, and a plain build
// says false. The build writes what clientMarker gives (vite.config.ts), with this package's version.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { clientMarker, clientPlugins } from '../../client-plugins.mjs'

const version = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version

test('a plain build says plugins: false, with its version and nothing else', () => {
  const m = clientMarker(clientPlugins('', ''), version)
  assert.deepEqual(m, { version, plugins: false })
  assert.deepEqual(Object.keys(JSON.parse(JSON.stringify(m))), ['version', 'plugins'])
})

test('a build with plugins says true, and never which or how many', () => {
  const named = clientPlugins('./test/plugin/index.tsx', '')
  assert.equal(named.length, 1)
  const one = clientMarker(named, version)
  const two = clientMarker([...named, ...named], version)
  assert.deepEqual(one, { version, plugins: true })
  assert.deepEqual(two, one)
  const text = JSON.stringify(one)
  assert.equal(typeof one.plugins, 'boolean')
  assert.ok(!/test|plugin\/|index\.tsx/.test(text.replace('"plugins"', '')), text)
})

test('the build and the dev server write the marker as /client.json, and the service worker leaves it out', () => {
  const config = readFileSync(new URL('../../vite.config.ts', import.meta.url), 'utf8')
  assert.match(config, /fileName: 'client\.json', source: body\(\)/)
  assert.match(config, /JSON\.stringify\(clientMarker\(plugins, version\)\)/)
  assert.match(config, /f !== 'client\.json'/)
  assert.match(config, /slandrClientMarker\(\),/)
})
