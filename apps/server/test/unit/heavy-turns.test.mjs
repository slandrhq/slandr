// 0.10.0 (S9): whose turn it is at a heavy filter reading. Two at once in all, one to a server, four in flight for a
// server, sixty-four waiting in all, twenty seconds' wait, and past any of those a refusal.
import test, { mock } from 'node:test'
import assert from 'node:assert/strict'
import { HEAVY_AT_ONCE, HEAVY_EACH_SERVER, HEAVY_WAITING_MOST, HEAVY_WAIT_MS, ReadingsBusy, heavyTurn } from '../../src/lib/heavyTurns.ts'

const settle = () => new Promise((go) => setImmediate(go))
const turn = (serverId) => {
  const t = { state: 'waiting', end: null }
  heavyTurn(serverId).then((end) => { t.state = 'reading'; t.end = end }, (err) => { t.state = err instanceof ReadingsBusy ? 'refused' : `broke: ${err}` })
  return t
}
const take = async (...servers) => { const all = servers.map(turn); await settle(); return all }
const states = (list) => list.map((t) => t.state)
// Every test leaves nothing behind: what's reading ends, and what that lets start ends too
const finish = async (list) => { for (let left = list.length * 2 + 2; left; left--) { for (const t of list) if (t.end) { t.end(); t.end = null; t.state = 'done' } await settle() } }

test('the limits are what the notes and the changelog say', () => {
  assert.deepEqual([HEAVY_AT_ONCE, HEAVY_EACH_SERVER, HEAVY_WAITING_MOST, HEAVY_WAIT_MS], [2, 4, 64, 20_000])
})

test('two at once in all: a third waits, and starts when one ends', async () => {
  const [a, b, c] = await take('a', 'b', 'c')
  assert.deepEqual(states([a, b, c]), ['reading', 'reading', 'waiting'])
  a.end(); a.end = null
  await settle()
  assert.equal(c.state, 'reading')
  await finish([a, b, c])
})

test('one at a time in a server, with a turn free', async () => {
  const [a, again] = await take('a', 'a')
  assert.deepEqual(states([a, again]), ['reading', 'waiting'])
  a.end(); a.end = null
  await settle()
  assert.equal(again.state, 'reading')
  await finish([a, again])
})

test('a server\'s backlog is its own: a turn skips it for the next server that can read', async () => {
  const [a, c, a2, b] = await take('a', 'c', 'a', 'b')
  assert.deepEqual(states([a, c, a2, b]), ['reading', 'reading', 'waiting', 'waiting'])
  c.end(); c.end = null
  await settle()
  assert.deepEqual(states([a2, b]), ['waiting', 'reading'])
  await finish([a, c, a2, b])
})

test('four in flight for a server: the fifth is refused at once, and a place freed is free', async () => {
  const list = await take('a', 'a', 'a', 'a', 'a')
  assert.deepEqual(states(list), ['reading', 'waiting', 'waiting', 'waiting', 'refused'])
  list[0].end(); list[0].end = null
  await settle()
  const [next] = await take('a')
  assert.equal(next.state, 'waiting')
  await finish([...list, next])
})

test('sixty-four waiting in all: the next is refused, in any server', async () => {
  const running = await take('one', 'two')
  const queue = await take(...Array.from({ length: HEAVY_WAITING_MOST }, (_, i) => `queued-${i}`))
  assert.ok(queue.every((t) => t.state === 'waiting'))
  const [over] = await take('not-yet-seen')
  assert.equal(over.state, 'refused')
  await finish([...running, ...queue])
})

test('a wait ends after twenty seconds, refused, and its place is free again', async () => {
  const running = await take('one', 'two')
  mock.timers.enable({ apis: ['setTimeout'] })
  const [late] = await take('late')
  assert.equal(late.state, 'waiting')
  mock.timers.tick(HEAVY_WAIT_MS - 1)
  await settle()
  assert.equal(late.state, 'waiting')
  mock.timers.tick(1)
  await settle()
  assert.equal(late.state, 'refused')
  mock.timers.reset()
  await finish(running)
  const fresh = await take('late', 'late', 'late', 'late')
  assert.deepEqual(states(fresh), ['reading', 'waiting', 'waiting', 'waiting'])
  await finish(fresh)
})

test('nothing stays counted: turns taken and ended over and over leave every place free', async () => {
  for (let i = 0; i < 50; i++) await finish(await take('a', 'a', 'b', 'c'))
  const list = await take('a', 'b')
  assert.deepEqual(states(list), ['reading', 'reading'])
  await finish(list)
})
