// 0.10.0 E2-2 (S12): the lines the instance writes in an encrypted conversation when someone's device joins it or they
// start their encryption over. They say they're the instance's word; an app a release behind shows them as a change it
// doesn't know (compat.test.mjs). 1.0.0 (batch 100-no-e2ee): no safety numbers to compare, so they no longer ask for it,
// and the 0.9.2 lines read as history.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { eventText } from '../../src/lib/groups.ts'

const mara = { id: 'u2', name: 'Mara' }
test('a device added: you, someone, or by name, as the instance\'s word', () => {
  assert.equal(eventText({ kind: 'e2ee-device-added' }, mara, 'u2', new Map()), 'This instance says you added a device.')
  assert.equal(eventText({ kind: 'e2ee-device-added' }, null, 'u1', new Map()), 'This instance says someone added a device.')
  assert.equal(eventText({ kind: 'e2ee-device-added' }, mara, 'u1', new Map()), 'This instance says Mara added a device.')
})
test('started over: you, someone, or by name', () => {
  assert.equal(eventText({ kind: 'e2ee-started-over' }, mara, 'u2', new Map()), 'This instance says you started your encryption over.')
  assert.equal(eventText({ kind: 'e2ee-started-over' }, null, 'u1', new Map()), 'This instance says someone started their encryption over.')
  assert.equal(eventText({ kind: 'e2ee-started-over' }, mara, 'u1', new Map()), 'This instance says Mara started their encryption over.')
})
test('1.0.0: the 0.9.2 lines read as history, and a request to encrypt never starts', () => {
  assert.equal(eventText({ kind: 'encrypted' }, mara, 'u1', new Map()), 'Mara turned on encryption. Messages sent here with it on were encrypted on the devices in this conversation.')
  assert.equal(eventText({ kind: 'encrypted' }, mara, 'u2', new Map()), 'You turned on encryption. Messages sent here with it on were encrypted on the devices in this conversation.')
  assert.equal(eventText({ kind: 'encryption-waiting' }, null, 'u1', new Map()), 'Someone asked to encrypt this conversation. This version of Slandr doesn’t encrypt, so messages go as before.')
  assert.equal(eventText({ kind: 'encryption-waiting' }, mara, 'u1', new Map()), 'Mara asked to encrypt this conversation. This version of Slandr doesn’t encrypt, so messages go as before.')
  assert.equal(eventText({ kind: 'e2ee-restarted' }, mara, 'u1', new Map()), 'This instance says Mara restarted this conversation’s encryption.')
  for (const kind of ['encrypted', 'encryption-waiting', 'e2ee-device-added', 'e2ee-started-over', 'e2ee-restarted']) {
    assert.doesNotMatch(eventText({ kind }, mara, 'u1', new Map()), /safety number|From here on|It starts when/)
  }
})
