// What LiveKit is told someone may do in a server's call (lib/voice.ts grantsFor, 0.10.0, S14): with no access to the
// call at all (a ban, a kick, a channel gone private), nothing to send and nothing to hear, while they're taken out.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Permissions } from '@slandr/shared'
import { grantsFor, rightsOf } from '../../src/lib/voice.ts'

const free = { muted: false, deafened: false, videoOff: false, screenOff: false, screenSoundOff: false }
const held = { camera: true, screen: true }
const access = (permissions) => ({ isOwner: false, permissions, rank: 1 })

test('no access: nothing to hear, nothing to send', () => {
  const g = grantsFor(rightsOf(null), free, held)
  assert.equal(g.canSubscribe, false)
  assert.equal(g.canPublish, false)
  assert.deepEqual(g.canPublishSources, [])
})

test('access without Speak or Video: listening only', () => {
  const g = grantsFor(rightsOf(access(Permissions.VIEW_CHANNEL | Permissions.CONNECT_VOICE)), free, held)
  assert.equal(g.canSubscribe, true)
  assert.equal(g.canPublish, false)
})

test('deafened by a moderator: nothing to hear, as before', () => {
  const g = grantsFor(rightsOf(access(Permissions.VIEW_CHANNEL | Permissions.CONNECT_VOICE | Permissions.SPEAK)), { ...free, deafened: true }, held)
  assert.equal(g.canSubscribe, false)
})
