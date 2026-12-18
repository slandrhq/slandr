// channelAudience (lib/channelEvents.ts) never answers no rooms (0.10.0, K3 fix 1): `io.to([])` is every connection on the
// instance, so when nobody is left to see a channel (it was deleted as a message arrived, a conversation everyone left)
// its activity must go to a room nobody is in, not to everyone. A database that finds nothing stands in for those.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { channelAudience } from '../../src/lib/channelEvents.ts'

/** A database whose every query finds nothing (drizzle's chain, awaited anywhere along it). */
const empty = () => {
  const chain = new Proxy(function () {}, {
    get: (_, key) => (key === 'then' ? (resolve) => resolve([]) : chain),
    apply: () => chain,
  })
  return chain
}

test('a channel nobody can see (gone, or a conversation everyone left) is told to no room, never to every connection', async () => {
  const fastify = { db: empty() }
  for (const channel of [{ id: '00000000-0000-0000-0000-000000000001', serverId: null }, { id: '00000000-0000-0000-0000-000000000002', serverId: '00000000-0000-0000-0000-0000000000aa' }]) {
    const rooms = await channelAudience(fastify, channel)
    assert.ok(rooms.length > 0, `channelAudience answered no rooms for ${JSON.stringify(channel)}: io.to([]) reaches everyone`)
    assert.ok(rooms.every((r) => !/^server:/.test(r)), `…and no server's room: ${rooms}`)
  }
})
