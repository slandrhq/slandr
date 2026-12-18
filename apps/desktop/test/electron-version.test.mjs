// Electron's floor (0.10.0 DA, S18, T5): the app is built on Electron 44.9.1 or later, the first with the fixes S18
// names; K10's U3 raised it to 44.10.2. Fails if package.json allows, or pnpm-lock.yaml resolves, an older one, so a
// lockfile rewrite or a range widened by hand can't take the app back below it. FLOOR_ROOT points it at another copy
// of the repository (how the failure was shown once, on a scratch copy at ^44.5.1). Plain Node, in ci.yml's desktop step.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const FLOOR = '44.9.1'
const root = process.env.FLOOR_ROOT ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const parts = (v) => String(v).split('.').map((n) => Number.parseInt(n, 10))
const atLeast = (v, floor) => {
  const [a, b] = [parts(v), parts(floor)]
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0)
  return true
}

/** What's wrong with these files' Electron, in words (none: an empty list). */
export function belowFloor(pkgText, lockText, floor = FLOOR) {
  const wrong = []
  const range = JSON.parse(pkgText).devDependencies?.electron
  // The range's own lowest version: ^x.y.z, ~x.y.z or x.y.z; anything else (>=, *, a tag, ||) is refused outright
  const low = /^[\^~]?(\d+\.\d+\.\d+)$/.exec(range ?? '')?.[1]
  if (!low) wrong.push(`package.json's electron is ${JSON.stringify(range)}, not a plain ^, ~ or exact version`)
  else if (!atLeast(low, floor)) wrong.push(`package.json allows Electron ${low}, below ${floor}`)
  // The desktop importer's resolved version, and every electron@ the lockfile has
  const importer = /\n {2}apps\/desktop:\n[\s\S]*?\n {6}electron:\n {8}specifier: ([^\n]+)\n {8}version: ([^\n(]+)/.exec(lockText)
  if (!importer) wrong.push('pnpm-lock.yaml has no electron for apps/desktop')
  else if (!atLeast(importer[2].trim(), floor)) wrong.push(`pnpm-lock.yaml resolves Electron ${importer[2].trim()} for apps/desktop, below ${floor}`)
  for (const [, v] of lockText.matchAll(/\n {2}electron@(\d+\.\d+\.\d+)[^:\n]*:/g)) if (!atLeast(v, floor)) wrong.push(`pnpm-lock.yaml has electron@${v}, below ${floor}`)
  return wrong
}

test(`the app's Electron is ${FLOOR} or later, in package.json and pnpm-lock.yaml`, () => {
  const pkg = readFileSync(path.join(root, 'apps/desktop/package.json'), 'utf8')
  const lock = readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8')
  assert.deepEqual(belowFloor(pkg, lock), [])
})

test('the check itself: an older range, an older resolution and a loose range are each caught', () => {
  const lock = (v) => `lockfileVersion: '9.0'\n\nimporters:\n\n  apps/desktop:\n    devDependencies:\n      electron:\n        specifier: ^${v}\n        version: ${v}\n\npackages:\n\n  electron@${v}:\n    resolution: {}\n`
  const pkg = (range) => JSON.stringify({ devDependencies: { electron: range } })
  assert.deepEqual(belowFloor(pkg('^44.10.2'), lock('44.10.2')), [])
  assert.deepEqual(belowFloor(pkg('^44.9.1'), lock('44.9.1')), [])
  assert.equal(belowFloor(pkg('^44.5.1'), lock('44.10.2')).length, 1)
  assert.equal(belowFloor(pkg('^44.10.2'), lock('44.5.1')).length, 2)
  assert.equal(belowFloor(pkg('>=40'), lock('44.10.2')).length, 1)
  assert.equal(belowFloor(pkg('^45.0.0'), lock('45.0.0')).length, 0)
})
