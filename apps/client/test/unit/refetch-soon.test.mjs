// Refetches after a server's roles or members change (0.10.0, lib/refetchSoon.ts): the first at once, then at most one
// every three seconds, the last change never missed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { REFETCH_EVERY_MS, loadCaughtUp, refetchSoon } from '../../src/lib/refetchSoon.ts'

test('sixty changes in a minute are about twenty refetches, the first at once and the last after the last change', () => {
  let clock = 0
  const timers = []
  const now = () => clock
  const wait = (f, ms) => timers.push({ at: clock + ms, f })
  const runs = []
  const tick = (to) => {
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const next = timers[0]
      if (!next || next.at > to) break
      timers.shift()
      clock = next.at
      next.f()
    }
    clock = to
  }
  for (let i = 0; i < 60; i++) {
    tick(i * 1000)
    refetchSoon('roles:s1', () => runs.push(clock), now, wait)
  }
  tick(70_000)
  assert.equal(runs[0], 0)
  assert.ok(runs.length <= 60_000 / REFETCH_EVERY_MS + 1, `${runs.length} refetches`)
  assert.ok(runs.at(-1) >= 59_000, `the last at ${runs.at(-1)}`)
  for (let i = 1; i < runs.length; i++) assert.ok(runs[i] - runs[i - 1] >= REFETCH_EVERY_MS)
  // Another server isn't held up
  const other = []
  refetchSoon('roles:s2', () => other.push(clock), now, wait)
  assert.deepEqual(other, [70_000])
})

test('a load overtaken by a change loads again, at the new version, so the change isn’t lost', async () => {
  let version = 1
  const loaded = []
  // the people change while the first load is under way (a trailing refetch landing on a slow load)
  await loadCaughtUp(() => version, async (v) => { loaded.push(v); if (v === 1) version = 2 })
  assert.deepEqual(loaded, [1, 2])
  // a load nothing overtakes loads once
  const once = []
  await loadCaughtUp(() => 7, async (v) => { once.push(v) })
  assert.deepEqual(once, [7])
  // and one overtaken every time stops after three
  let moving = 0
  const many = []
  assert.equal(await loadCaughtUp(() => moving, async (v) => { many.push(v); moving++ }), false)
  assert.deepEqual(many, [0, 1, 2])
})

test('overtaken three times, then quiet: it says so, and the next load (the effect’s, once it’s quiet) is at the settled version', async () => {
  let version = 0
  const loaded = []
  const caught = await loadCaughtUp(() => version, async (v) => { loaded.push(v); if (version < 3) version++ })
  assert.deepEqual([caught, loaded], [false, [0, 1, 2]])
  // what was loaded is at 2, the people at 3: still stale, so useMemberList's effect loads once more
  const again = await loadCaughtUp(() => version, async (v) => { loaded.push(v) })
  assert.deepEqual([again, loaded.at(-1)], [true, 3])
})

test('a background refresh refused for asking too often asks once more after its Retry-After (60 s at most), and only once', async () => {
  const { retryRefused, RETRY_MOST_SECONDS } = await import('../../src/lib/refetchSoon.ts')
  const waits = []
  const wait = (f, ms) => waits.push({ f, ms })
  let calls = 0
  const refused = (retryAfter) => Object.assign(new Error('Too many requests'), { status: 429, retryAfter })
  await retryRefused(async () => { calls++; throw refused(17) }, wait)
  assert.deepEqual([calls, waits.map((w) => w.ms)], [1, [17_000]])
  waits[0].f()
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(calls, 2)
  assert.equal(waits.length, 1, 'refused again: no third try')
  // A long Retry-After is held to 60 s; none said: 5 s
  waits.length = 0
  await retryRefused(async () => { throw refused(3600) }, wait)
  await retryRefused(async () => { throw refused(undefined) }, wait)
  assert.deepEqual(waits.map((w) => w.ms), [RETRY_MOST_SECONDS * 1000, 5000])
  // Any other failure is the caller's
  await assert.rejects(retryRefused(async () => { throw Object.assign(new Error('down'), { status: 500 }) }, wait))
  // A refresh that works: once, nothing waits
  waits.length = 0
  let ok = 0
  await retryRefused(async () => { ok++ }, wait)
  assert.deepEqual([ok, waits.length], [1, 0])
})

test('a wait runs the latest asker\'s refresh: a panel closed and opened again while one waits still gets its change (fix round 1)', () => {
  let clock = 0
  const timers = []
  const now = () => clock
  const wait = (f, ms) => timers.push({ at: clock + ms, f })
  const ran = []
  refetchSoon('panel:s9', () => ran.push('first panel, at once'), now, wait)
  clock = 1000
  refetchSoon('panel:s9', () => ran.push('first panel, its wait'), now, wait)
  // closed, and opened again within the three seconds: the new panel asks too
  clock = 1500
  refetchSoon('panel:s9', () => ran.push('the panel opened again'), now, wait)
  clock = 3000
  timers.shift().f()
  assert.deepEqual(ran, ['first panel, at once', 'the panel opened again'])
})
