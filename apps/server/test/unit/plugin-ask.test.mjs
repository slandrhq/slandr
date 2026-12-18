// What a plugin can ask (0.9.19; pluginApi/ask.ts): its permission checks are Slandr's own, over a small matrix, and the
// bits on its context are @slandr/shared's.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { InstancePermissions, Permissions, hasInstanceAccess, hasPermission } from '@slandr/shared'
import { pluginAsk } from '../../src/pluginApi/ask.ts'

// The checks read nothing: no database or Redis is touched
const ask = pluginAsk({ db: {}, redis: {} })

test('the permission bits on the context are Slandr’s own', () => {
  assert.equal(ask.permissions.instance, InstancePermissions)
  assert.equal(ask.permissions.server, Permissions)
})

test('access.instance answers as hasInstanceAccess', () => {
  const role = { id: 'r', name: 'Role', position: 1 }
  const accesses = [
    null, undefined,
    { isCreator: true, permissions: 0, role: null, rank: null },
    { isCreator: true, permissions: 0, role: null, rank: null, passwordFirst: true },
    { isCreator: false, permissions: InstancePermissions.VIEW_SERVERS, role, rank: 1 },
    { isCreator: false, permissions: InstancePermissions.VIEW_SERVERS | InstancePermissions.OWN_SERVERS, role, rank: 1, passwordFirst: true },
    { isCreator: false, permissions: InstancePermissions.MODERATE_SERVERS | InstancePermissions.MANAGE_USERS, role, rank: 2 },
    { isCreator: false, permissions: 0, role, rank: 0 },
  ]
  let cases = 0
  for (const access of accesses) {
    for (const permission of Object.values(InstancePermissions)) {
      assert.equal(ask.access.instance(access, permission), hasInstanceAccess(access, permission), `${JSON.stringify(access)} ${permission}`)
      cases++
    }
  }
  assert.ok(cases > 100)
  // And what that means, for the cases a plugin meets most
  assert.equal(ask.access.instance(accesses[3], InstancePermissions.VIEW_SERVERS), false)
  assert.equal(ask.access.instance(accesses[5], InstancePermissions.OWN_SERVERS), true)
})

test('access.can answers as hasPermission less what’s withheld, and seesEveryChannel as Slandr has it', () => {
  const P = Permissions
  const accesses = [
    { isOwner: true, permissions: P.ADMINISTRATOR | P.MANAGE_CHANNELS | P.MANAGE_SERVER, rank: Infinity },
    { isOwner: true, permissions: P.MANAGE_CHANNELS | P.MANAGE_SERVER, rank: Infinity, withheld: P.MANAGE_CHANNELS },
    { isOwner: false, permissions: P.ADMINISTRATOR, rank: 3 },
    { isOwner: false, permissions: P.ADMINISTRATOR, rank: 3, withheld: P.ADMINISTRATOR },
    { isOwner: false, permissions: P.MANAGE_SERVER, rank: 2 },
    { isOwner: false, permissions: P.MANAGE_CHANNELS, rank: 2 },
    { isOwner: false, permissions: P.MANAGE_CHANNELS, rank: 2, withheld: P.MANAGE_CHANNELS },
    { isOwner: false, permissions: P.VIEW_CHANNEL | P.READ_HISTORY, rank: Number.MAX_SAFE_INTEGER, adminView: 'view' },
    { isOwner: false, permissions: 0n, rank: 0 },
  ]
  for (const access of accesses) {
    const bits = access.permissions & ~(access.withheld ?? 0n)
    for (const permission of Object.values(P)) {
      assert.equal(ask.access.can(access, permission), hasPermission(bits, permission), `${access.permissions} less ${access.withheld ?? 0n}: ${permission}`)
    }
    assert.equal(ask.access.seesEveryChannel(access), access.isOwner || !!access.adminView || hasPermission(bits, P.MANAGE_CHANNELS))
  }
  // Manage server alone doesn't see every channel; Manage channels withheld doesn't either
  assert.equal(ask.access.seesEveryChannel(accesses[4]), false)
  assert.equal(ask.access.seesEveryChannel(accesses[6]), false)
})
