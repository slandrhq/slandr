// A call's line in a conversation (0.9.20): lib/groups' callWords gives the line's second part with the call's time in
// it as whole messages (`subAt`), and its English is what the line drew before, when the time was put beside the
// clause ("You called Mara" + " at 8:40 PM", or "8:40 PM, " + "ended when encryption was turned on").
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { callWords } = await import('../../src/lib/groups.ts')

const ME = 'me', MARA = 'mara', THEO = 'theo'
const people = new Map([[ME, { name: 'Me' }], [MARA, { name: 'Mara' }], [THEO, { name: 'Theo' }]])
const AT = '8:40 PM'
const call = (over) => ({ kind: 'call', call: { video: false, startedAt: '2026-10-27T20:40:00Z', endedAt: '2026-10-27T20:52:00Z', rung: [], joined: [], ...over } })
// How the line drew it before 0.9.20 (components/chat/DmCall's CallLineRow, from callWords' `sub`)
const before = (sub) => (sub ? (sub.startsWith('ended') ? `${AT}, ${sub}` : `${sub} at ${AT}`) : AT)

const cases = [
  ['a DM, your call', call({ rung: [MARA], joined: [MARA] }), { id: ME, name: 'Me' }, 'Mara', 'You called Mara at 8:40 PM'],
  ['a DM, their call', call({ rung: [ME], joined: [ME] }), { id: MARA, name: 'Mara' }, 'Mara', 'Mara called you at 8:40 PM'],
  ['a DM, someone no longer known', call({ rung: [ME], joined: [ME] }), null, 'Mara', 'Someone called you at 8:40 PM'],
  ['a group, your call', call({ rung: [MARA, THEO], joined: [MARA] }), { id: ME, name: 'Me' }, undefined, 'You called at 8:40 PM'],
  ['a group, Theo’s call', call({ rung: [ME, MARA], joined: [ME, MARA] }), { id: THEO, name: 'Theo' }, undefined, 'Theo called at 8:40 PM'],
  ['a group, someone no longer known', call({ rung: [ME], joined: [ME] }), null, undefined, 'Someone called at 8:40 PM'],
  ['ended when encryption was turned on', call({ rung: [MARA], joined: [MARA], reason: 'encrypted' }), { id: ME, name: 'Me' }, 'Mara', '8:40 PM, ended when encryption was turned on'],
  ['ended by encryption before anyone came', call({ rung: [MARA], joined: [], reason: 'unencrypted' }), { id: ME, name: 'Me' }, 'Mara', '8:40 PM, ended when encryption was turned off'],
  ['missed by you while others talked, then ended by encryption: the time alone', call({ rung: [ME, MARA], joined: [MARA], reason: 'encrypted' }), { id: THEO, name: 'Theo' }, undefined, '8:40 PM'],
  ['nobody answered your call', call({ rung: [MARA], joined: [] }), { id: ME, name: 'Me' }, 'Mara', '8:40 PM'],
  ['still running', call({ endedAt: null, rung: [MARA] }), { id: ME, name: 'Me' }, 'Mara', '8:40 PM'],
]

for (const [name, event, actor, other, said] of cases) {
  test(`the call's line: ${name}`, () => {
    const words = callWords(event, actor, ME, people, other)
    assert.equal(words.subAt(AT), said)
    assert.equal(words.subAt(AT), before(words.sub))
  })
}
