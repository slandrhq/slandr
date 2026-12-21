// The turns channels being deleted take at being emptied (lib/turns.ts): one piece at once, the owners going round.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Turns } from '../../src/lib/turns.ts'

const tick = () => new Promise((go) => setImmediate(go))
// Each job asks for its next piece once the last has ended, as a deletion does
function floor() {
  const turns = new Turns(), ran = []
  let now = 0, most = 0
  const job = async (owner, thing, pieces) => {
    for (let i = 0; i < pieces; i++) await turns.take(owner, thing, async () => { most = Math.max(most, ++now); ran.push(`${owner}/${thing}`); await tick(); now-- })
  }
  return { turns, ran, job, most: () => most }
}

test('one piece at once, and each owner one a round, however many things it has', async () => {
  const f = floor()
  await Promise.all([f.job('ada', 'a1', 3), f.job('ada', 'a2', 3), f.job('ada', 'a3', 3), f.job('bea', 'b', 3)])
  assert.equal(f.most(), 1)
  // (ada's first starts at once; from then on they alternate until bea is done, and ada's things go round)
  assert.deepEqual(f.ran.slice(0, 7), ['ada/a1', 'ada/a2', 'bea/b', 'ada/a3', 'bea/b', 'ada/a1', 'bea/b'])
  assert.equal(f.ran.length, 12)
  assert.equal(f.turns.waiting, 0)
})

test('a short one beside forty long ones waits for one piece of each at most', async () => {
  const f = floor()
  const long = Array.from({ length: 40 }, (_, i) => f.job(`o${i}`, 'big', 50))
  for (let i = 0; i < 100; i++) await tick()
  const before = f.ran.length
  await f.job('sam', 'small', 1)
  assert.ok(f.ran.indexOf('sam/small') - before <= 41, `it waited ${f.ran.indexOf('sam/small') - before} pieces`)
  await Promise.all(long)
})

test('a piece that fails gives the turn back, and says so', async () => {
  const f = floor()
  const failed = f.turns.take('ada', 'a', async () => { throw new Error('no') })
  const next = f.turns.take('bea', 'b', async () => 'went')
  await assert.rejects(failed, /no/)
  assert.equal(await next, 'went')
  assert.equal(f.turns.waiting, 0)
})
