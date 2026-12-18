// A thread follows you once you reply (0103-first-hour S1): lib/threadFollow's followAfterReply, which
// stores/messageStore's applyThread uses on every thread:updated, turns a held "Not following" into following when the
// update is your own reply and the server lists you among its followers. Someone else's reply never changes it (an
// Unfollow click's PUT may be in flight), and a broadcast never turns following off.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { followAfterReply } = await import('../../src/lib/threadFollow.ts')

const ME = 'me', DANA = 'dana', ELLEN = 'ellen'
const OFF = { following: false, why: null }

test('your own reply, listed: Not following becomes took part', () => {
  assert.deepEqual(followAfterReply(OFF, ME, [DANA, ME], ME), { following: true, why: 'took part' })
})
test('your own reply keeps a held reason', () => {
  assert.deepEqual(followAfterReply({ following: false, why: 'chose' }, ME, [ME], ME), { following: true, why: 'chose' })
})
test('unfollowed by hand, then replied: the server leaves you out, you stay unfollowed', () => {
  assert.equal(followAfterReply(OFF, ME, [DANA], ME), OFF)
})
test('someone else\'s replies listing you change nothing (an Unfollow click wins)', () => {
  let held = OFF
  for (let i = 0; i < 20; i++) held = followAfterReply(held, i % 2 ? ELLEN : DANA, [DANA, ME, ELLEN], ME)
  assert.equal(held, OFF)
})
test('a broadcast never turns following off', () => {
  const on = { following: true, why: 'chose' }
  assert.equal(followAfterReply(on, ME, [DANA], ME), on)
  assert.equal(followAfterReply(on, ELLEN, [ELLEN], ME), on)
})
test('nothing held (the thread never opened here): nothing made up', () => {
  assert.equal(followAfterReply(undefined, ME, [ME], ME), undefined)
})
test('signed out, or a reply with no author: nothing changes', () => {
  assert.equal(followAfterReply(OFF, ME, [ME], undefined), OFF)
  assert.equal(followAfterReply(OFF, null, [ME], ME), OFF)
})
