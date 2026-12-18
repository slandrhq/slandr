// Permissions (0.9.11): the nine bits of Discord parity, and the rule that
// carries a permission set from before them (migration 0084 in SQL, and
// upgradePermissions for an archive made by an older Slandr).
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALL_PERMISSIONS, CHANNEL_PERMISSIONS, DEFAULT_PERMISSIONS, MODERATOR_PERMISSIONS, PERMISSION_INFO, Permissions as P, canBePicked, upgradePermissions } from '../dist/index.js'

test('every bit is described once, and all of them make ALL_PERMISSIONS', () => {
  const keys = PERMISSION_INFO.map((i) => i.key)
  assert.deepEqual([...keys].sort(), Object.keys(P).sort())
  assert.equal(new Set(keys).size, keys.length)
  assert.equal(ALL_PERMISSIONS, (1n << 35n) - 1n)
})

test('a role from before 0.9.11 keeps what it could do', () => {
  assert.equal(upgradePermissions(P.KICK_MEMBERS), P.KICK_MEMBERS | P.TIMEOUT_MEMBERS)
  assert.equal(upgradePermissions(P.SEND_MESSAGES), P.SEND_MESSAGES | P.ADD_REACTIONS | P.SEND_IN_THREADS)
  assert.equal(upgradePermissions(P.MANAGE_MESSAGES), P.MANAGE_MESSAGES | P.MANAGE_THREADS)
  assert.equal(upgradePermissions(P.SPEAK), P.SPEAK | P.USE_SOUNDBOARD | P.REQUEST_TO_SPEAK)
  assert.equal(upgradePermissions(P.MANAGE_CHANNELS), P.MANAGE_CHANNELS | P.CREATE_EVENTS | P.MANAGE_EVENTS)
  // Running a stage is muting and moving people: both, not either
  assert.equal(upgradePermissions(P.MUTE_MEMBERS), P.MUTE_MEMBERS)
  assert.equal(upgradePermissions(P.MUTE_MEMBERS | P.MOVE_MEMBERS), P.MUTE_MEMBERS | P.MOVE_MEMBERS | P.MANAGE_STAGE)
  assert.equal(upgradePermissions(P.VIEW_CHANNEL | P.READ_HISTORY), P.VIEW_CHANNEL | P.READ_HISTORY)
})

test('an override takes only what its kind of channel can carry', () => {
  const said = P.SEND_MESSAGES | P.SPEAK | P.MANAGE_MESSAGES
  assert.equal(upgradePermissions(said, 'text'), said | P.ADD_REACTIONS | P.SEND_IN_THREADS | P.MANAGE_THREADS)
  assert.equal(upgradePermissions(said, 'voice'), said | P.USE_SOUNDBOARD)
  assert.equal(upgradePermissions(said, 'pages'), said | P.ADD_REACTIONS)
  assert.equal(upgradePermissions(said, 'forum'), said | P.ADD_REACTIONS | P.SEND_IN_THREADS | P.MANAGE_THREADS)
  assert.equal(upgradePermissions(said, 'stage'), said | P.ADD_REACTIONS | P.REQUEST_TO_SPEAK)
  // A category passes its overrides on to every kind of channel in it
  assert.equal(upgradePermissions(said, 'category'), said | P.ADD_REACTIONS | P.SEND_IN_THREADS | P.MANAGE_THREADS | P.USE_SOUNDBOARD | P.REQUEST_TO_SPEAK)
  for (const kind of Object.keys(CHANNEL_PERMISSIONS)) assert.equal(upgradePermissions(0n, kind), 0n)
})

test('the defaults: everyone reacts and replies in threads; moderators time out and manage threads', () => {
  for (const bit of [P.ADD_REACTIONS, P.SEND_IN_THREADS, P.REQUEST_TO_SPEAK, P.USE_SOUNDBOARD]) assert.ok(DEFAULT_PERMISSIONS & bit)
  for (const bit of [P.TIMEOUT_MEMBERS, P.MANAGE_THREADS, P.MANAGE_STAGE]) assert.ok(MODERATOR_PERMISSIONS & bit)
  // The defaults are what the rule gives the sets from before
  assert.equal(upgradePermissions(DEFAULT_PERMISSIONS), DEFAULT_PERMISSIONS)
  assert.equal(upgradePermissions(MODERATOR_PERMISSIONS), MODERATOR_PERMISSIONS)
})

test('a role people pick holds nothing that is over other people', () => {
  assert.ok(canBePicked(DEFAULT_PERMISSIONS))
  for (const bit of [P.TIMEOUT_MEMBERS, P.MANAGE_THREADS, P.MANAGE_STAGE, P.MANAGE_EVENTS]) assert.equal(canBePicked(DEFAULT_PERMISSIONS | bit), false)
  for (const bit of [P.ADD_REACTIONS, P.SEND_IN_THREADS, P.REQUEST_TO_SPEAK, P.USE_SOUNDBOARD, P.CREATE_EVENTS]) assert.ok(canBePicked(bit))
})
