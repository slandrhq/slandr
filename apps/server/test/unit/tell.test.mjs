// The bus's events about what people do (0.9.19; lib/tell.ts): nothing asked while nobody listens, a payload of
// exactly its own fields, an account's flags read once a minute and forgotten when it changes.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { events, logListenerFailuresWith } from '../../src/lib/events.ts'
import { flagsOf, forgetFlags, tellAccountCreated, tellPageServed, tellTookPart } from '../../src/lib/tell.ts'

// A stand-in database that counts its reads and answers with one row
const fakeDb = (row) => {
  const db = { reads: 0, row }
  db.select = () => ({ from: () => ({ where: () => ({ limit: async () => { db.reads++; return db.row ? [db.row] : [] } }) }) })
  return db
}
const hear = (name) => {
  const got = []
  const listener = (payload) => got.push(payload)
  events.on(name, listener)
  return { got, stop: () => events.off(name, listener) }
}

test('nobody listening: nothing is read and nothing is told', async () => {
  const db = fakeDb({ demoAt: null, isBot: false })
  await tellTookPart('message.posted', db, 'u-quiet', 's1', 'c1')
  await tellAccountCreated(db, { userId: 'u-quiet', via: 'email', invite: null, from: null })
  tellPageServed('front', null, false)
  assert.equal(db.reads, 0)
})

test('a payload has its own fields and nothing else, with the account’s flags', async () => {
  const db = fakeDb({ demoAt: new Date(), isBot: false })
  const h = hear('message.posted')
  try {
    await tellTookPart('message.posted', db, 'u-demo', 's1', 'c1')
    assert.deepEqual(h.got, [{ userId: 'u-demo', serverId: 's1', channelId: 'c1', demo: true, bot: false }])
  } finally { h.stop() }
})

test('a direct message or a group (no server) is never told', async () => {
  const db = fakeDb({ demoAt: null, isBot: false })
  const h = hear('message.posted')
  try {
    await tellTookPart('message.posted', db, 'u-dm', null, 'dm1')
    assert.equal(h.got.length, 0)
    assert.equal(db.reads, 0)
  } finally { h.stop() }
})

test('an invite, and the page it came from, are copied field by field (nothing extra rides along)', async () => {
  const db = fakeDb({ demoAt: null, isBot: true })
  const h = hear('account.created')
  try {
    await tellAccountCreated(db, { userId: 'u-inv', via: 'email', invite: { kind: 'public_join', serverId: 's9', code: 'secret' }, from: { serverId: 's9', cookie: 'secret' } })
    await tellAccountCreated(db, { userId: 'u-front', via: 'provider', invite: null, from: 'front' })
    await tellAccountCreated(db, { userId: 'u-none', via: 'admin', invite: null, from: null })
    assert.deepEqual(h.got, [
      { userId: 'u-inv', via: 'email', invite: { kind: 'public_join', serverId: 's9' }, from: { serverId: 's9' }, demo: false, bot: true },
      { userId: 'u-front', via: 'provider', invite: null, from: 'front', demo: false, bot: true },
      { userId: 'u-none', via: 'admin', invite: null, from: null, demo: false, bot: true },
    ])
  } finally { h.stop() }
})

test('flags are read once a minute, and read again once forgotten', async () => {
  const db = fakeDb({ demoAt: null, isBot: false })
  assert.deepEqual(await flagsOf(db, 'u-flags'), { demo: false, bot: false })
  db.row = { demoAt: new Date(), isBot: false }
  assert.deepEqual(await flagsOf(db, 'u-flags'), { demo: false, bot: false })
  assert.equal(db.reads, 1)
  forgetFlags('u-flags')
  assert.deepEqual(await flagsOf(db, 'u-flags'), { demo: true, bot: false })
  assert.equal(db.reads, 2)
})

test('a listener that throws, or rejects, is logged with the event’s name; the others still hear it, and the caller never sees it', async () => {
  const logged = []
  logListenerFailuresWith((err, event) => logged.push([event, err.message]))
  const db = fakeDb({ demoAt: null, isBot: false })
  const throws = () => { throw new Error('thrown') }
  const rejects = async () => { throw new Error('rejected') }
  events.on('poll.voted', throws); events.on('poll.voted', rejects)
  const h = hear('poll.voted')
  try {
    await tellTookPart('poll.voted', db, 'u-unruly', 's1', 'c1')
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(h.got.length, 1)
    assert.deepEqual(logged.sort(), [['poll.voted', 'rejected'], ['poll.voted', 'thrown']])
    tellPageServed('front', null, false)
  } finally { h.stop(); events.off('poll.voted', throws); events.off('poll.voted', rejects) }
})

test('the bus captures a rejection emitted any other way, so it never goes unhandled', async () => {
  const logged = []
  logListenerFailuresWith((err, event) => logged.push([event, err.message]))
  const rejects = async () => { throw new Error('elsewhere') }
  events.on('plugin:ready', rejects)
  try {
    events.emit('plugin:ready', { name: 'x' })
    await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual(logged, [['plugin:ready', 'elsewhere']])
  } finally { events.off('plugin:ready', rejects) }
})

test('a listener’s failure to read the flags drops the event and never throws', async () => {
  const db = { select: () => { throw new Error('down') } }
  const h = hear('reaction.added')
  try {
    await tellTookPart('reaction.added', db, 'u-down', 's1', 'c1')
    assert.equal(h.got.length, 0)
  } finally { h.stop() }
})
