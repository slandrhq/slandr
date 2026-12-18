// The versions the packaged app ships (0.10.0 K10): Electron at or past the release with the eMudhra fix
// (GHSA-jr5w-w6x2-84p9, 44.9.1), and electron-updater at one exact version. scripts/package.mjs installs the runtime
// dependencies in a staging folder with plain npm and no lockfile, so a range there is whatever it resolves to on the
// release day; the updater's checks lean on its internals, so it is pinned, and package.mjs refuses a staged copy
// that differs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(here, '..')
const pkg = JSON.parse(readFileSync(path.join(app, 'package.json'), 'utf8'))
const lock = readFileSync(path.resolve(app, '../../pnpm-lock.yaml'), 'utf8')
const require = createRequire(path.join(app, 'package.json'))

const EXACT = /^\d+\.\d+\.\d+$/
const parts = (v) => v.split('.').map(Number)
const atLeast = (v, floor) => {
  const [a, b] = [parts(v), parts(floor)]
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  return true
}
/** The desktop importer's entry for a package in pnpm-lock.yaml: its specifier and the version it resolved to. */
function locked(name) {
  const importer = lock.slice(lock.indexOf('\n  apps/desktop:\n'), lock.indexOf('\n  apps/', lock.indexOf('\n  apps/desktop:\n') + 1))
  const m = importer.match(new RegExp(`\\n {6}${name.replace(/[.-]/g, '\\$&')}:\\n {8}specifier: (\\S+)\\n {8}version: ([^\\s(]+)`))
  assert.ok(m, `pnpm-lock.yaml has no ${name} for apps/desktop`)
  return { specifier: m[1], version: m[2] }
}

test('Electron: the floor package.mjs installs is 44.9.1 or later (GHSA-jr5w-w6x2-84p9)', () => {
  const floor = pkg.devDependencies.electron.replace(/^\^/, '')
  assert.match(floor, EXACT, `package.mjs installs electron@${floor}: not one version`)
  assert.ok(atLeast(floor, '44.9.1'), `electron ${floor} is older than 44.9.1`)
  assert.equal(floor.split('.')[0], '44', 'a new Electron major is its own change (the README\'s checks first)')
  const l = locked('electron')
  assert.equal(l.specifier, pkg.devDependencies.electron)
  assert.equal(l.version, floor, 'the workspace runs the Electron that ships')
  assert.equal(require('electron/package.json').version, floor, 'installed: pnpm install')
})

test('electron-updater: one exact version, the same in the lockfile, the workspace and what package.mjs stages', () => {
  const pin = pkg.dependencies['electron-updater']
  assert.match(pin, EXACT, `electron-updater is "${pin}": a range, which the staging install resolves on the day`)
  assert.deepEqual(locked('electron-updater'), { specifier: pin, version: pin })
  assert.equal(require('electron-updater/package.json').version, pin)
})

test('package.mjs refuses a staged electron-updater or Electron other than the pinned ones', () => {
  const src = readFileSync(path.join(app, 'scripts/package.mjs'), 'utf8')
  assert.match(src, /stagedVersion\('electron-updater'\) !== pkg\.dependencies\['electron-updater'\]/)
  assert.match(src, /stagedVersion\('electron'\) !== electronVersion\.replace\(/)
  // both checks sit between the staging installs and electron-builder
  const installs = src.lastIndexOf("run('npm'"), builds = src.indexOf('run(builder')
  assert.ok(installs < src.indexOf("stagedVersion('electron-updater')") && src.indexOf("stagedVersion('electron')") < builds)
})

test('package.mjs refuses a staged usocket other than the stand-in, or node-gyp, and accepts usocket absent', () => {
  const src = readFileSync(path.join(app, 'scripts/package.mjs'), 'utf8')
  assert.match(src, /overrides: \{ usocket: 'file:\.\/stubs\/usocket', 'electron-updater': \{ semver: '7\.8\.6' \} \}/)
  assert.match(src, /existsSync\(path\.join\(staging, 'node_modules', 'usocket'\)\) \? stagedVersion\('usocket'\) : null/)
  assert.match(src, /stagedUsocket !== null && stagedUsocket !== '0\.0\.0-left-out'/)
  assert.match(src, /existsSync\(path\.join\(staging, 'node_modules', 'node-gyp'\)\)/)
  const installs = src.lastIndexOf("run('npm'"), builds = src.indexOf('run(builder')
  assert.ok(installs < src.indexOf('const stagedUsocket') && src.indexOf('stagedUsocket !== null') < builds)
})
