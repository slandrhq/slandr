// A connection's session watch (socket/index.ts watchSession, 0.10.0 F9a): it reads the session's row at once, after
// joining the session's room, so a sign-out answered between the handshake and the join (which told a room the
// connection wasn't in yet) still closes it (fix round 1, NIT 6); and it never watches a token's connection.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { watchSession } from '../../src/socket/index.ts'

/** A database whose every query finds nothing (drizzle's chain, awaited anywhere along it): the session is gone. */
const empty = () => {
  const chain = new Proxy(function () {}, {
    get: (_, key) => (key === 'then' ? (resolve) => resolve([]) : chain),
    apply: () => chain,
  })
  return chain
}
/** A connection as watchSession reads it. */
const socketOf = (data) => {
  const s = { data, disconnected: false, rooms: [], closed: 0, handlers: {} }
  s.join = (room) => { s.rooms.push(room) }
  s.on = (event, fn) => { s.handlers[event] = fn }
  s.disconnect = () => { s.closed++; s.disconnected = true; s.handlers.disconnect?.() }
  return s
}
const fastify = { db: empty(), log: { error() {} } }

test('a session already gone when the connection is set up closes it at once, after it joined its room', async () => {
  const s = socketOf({ sessionId: 'sess-gone', sessionExpiresAt: Date.now() + 30 * 86_400_000 })
  watchSession(fastify, s)
  assert.deepEqual(s.rooms, ['session:sess-gone'])
  await new Promise((r) => setTimeout(r, 50))
  assert.equal(s.closed, 1, 'closed at once, not at the session\'s old time 30 days on')
})

test('a bot\'s or a demo account\'s token connection (no session time) isn\'t watched', async () => {
  const s = socketOf({ sessionId: 'token:abc' })
  watchSession(fastify, s)
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual([s.rooms, s.closed], [[], 0])
})
