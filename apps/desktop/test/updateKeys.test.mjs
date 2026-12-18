// The keys the app trusts for its updates (0.10.0 K10, src/updateKeys.js): either the marked placeholder (until the
// key ceremony, when package.mjs refuses a real build) or two usable keys, and never a test key. Plain Node, in CI:
//   node --test apps/desktop/test/updateKeys.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { UPDATE_KEYS } from '../src/updateKeys.js'
import { checkKeys } from '../src/updateSignature.js'
import { testKeys } from '../scripts/signing.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const app = path.resolve(here, '..')

test('updateKeys.js parses: the placeholder, or two distinct keys (current and next) that are points on the curve', () => {
  const result = checkKeys(UPDATE_KEYS)
  if (result.placeholder) {
    assert.deepEqual(UPDATE_KEYS.map((k) => k.role), ['current', 'next'])
    assert.match(readFileSync(path.join(app, 'src/updateKeys.js'), 'utf8'), /PLACEHOLDER: replace each line/)
  } else assert.deepEqual(result, { ok: true, placeholder: false, problems: [] })
  assert.ok(Object.isFrozen(UPDATE_KEYS) && UPDATE_KEYS.every((k) => Object.isFrozen(k)))
})

test('updateKeys.js never holds a test key', () => {
  const test = testKeys()
  for (const k of UPDATE_KEYS) assert.ok(!test.some((t) => t.id === k.id || t.x === k.x), `${k.role} is a test key`)
})

test('package.mjs refuses a real build with the placeholder or a test key, before it stages anything', () => {
  const result = checkKeys(UPDATE_KEYS)
  // With the placeholder a real build stops at once, nothing staged (with real keys it would go on to build, so it
  // isn't run then)
  if (result.placeholder) {
    const run = spawnSync(process.execPath, [path.join(app, 'scripts/package.mjs'), '--linux', '--out', path.join(app, '../dist/never')], { encoding: 'utf8', cwd: app })
    assert.equal(run.status, 1)
    assert.match(run.stderr, /A release build trusts the update keys in src\/updateKeys\.js, and it still holds the placeholder/)
    assert.doesNotMatch(run.stdout, /staged/)
  }
  const source = readFileSync(path.join(app, 'scripts/package.mjs'), 'utf8')
  assert.ok(source.indexOf('A release build trusts the update keys') < source.indexOf('rmSync(staging'), 'the keys are checked before staging')
  assert.match(source, /it holds a test key from test\/fixtures\//)
})
