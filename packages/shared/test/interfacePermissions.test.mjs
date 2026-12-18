// The permission bits and their checks (0.9.21): the Interface Definitions' (MIT, @slandr/interface), re-exported by
// @slandr/shared as the very same objects, so Slandr's code and a plugin compare the same values.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as shared from '../dist/index.js'
import * as iface from '../../interface/dist/index.js'

const MOVED = ['Permissions', 'hasPermission', 'toBits', 'InstancePermissions', 'ALL_INSTANCE_PERMISSIONS', 'INSTANCE_ADMIN_PERMISSIONS', 'hasInstancePermission', 'hasInstanceAccess']

test('shared re-exports each one as the interface\'s own object', () => {
  for (const name of MOVED) {
    assert.ok(name in iface, `@slandr/interface exports ${name}`)
    assert.equal(shared[name], iface[name], `${name} is the same object in both`)
  }
})

test('the bits are frozen, and the checks answer as before', () => {
  assert.ok(Object.isFrozen(iface.Permissions) && Object.isFrozen(iface.InstancePermissions))
  const P = iface.Permissions, I = iface.InstancePermissions
  assert.equal(iface.hasPermission(P.SEND_MESSAGES, P.SEND_MESSAGES), true)
  assert.equal(iface.hasPermission(String(P.ADMINISTRATOR), P.BAN_MEMBERS), true)
  assert.equal(iface.hasPermission(0, P.VIEW_CHANNEL), false)
  const admin = { isCreator: false, permissions: I.VIEW_SERVERS | I.OWN_SERVERS, role: null, rank: 1 }
  assert.equal(iface.hasInstanceAccess(admin, I.VIEW_SERVERS), true)
  assert.equal(iface.hasInstanceAccess({ ...admin, passwordFirst: true }, I.VIEW_SERVERS), false)
  assert.equal(iface.hasInstanceAccess({ ...admin, passwordFirst: true }, I.OWN_SERVERS), true)
  assert.equal(iface.hasInstanceAccess({ isCreator: true, permissions: 0, role: null, rank: null }, I.MANAGE_STORAGE), true)
  assert.equal(iface.hasInstanceAccess(null, I.VIEW_SERVERS), false)
})

test('what stayed in shared still reads the same bits', () => {
  assert.equal(shared.DEFAULT_ADMIN_PERMISSIONS & iface.InstancePermissions.REMOVE_ADMINS, 0)
  assert.equal(shared.ALL_PERMISSIONS, Object.values(iface.Permissions).reduce((a, b) => a | b, 0n))
  assert.equal(shared.PERMISSION_INFO.length, Object.keys(iface.Permissions).length)
  assert.equal(shared.INSTANCE_PERMISSION_INFO.length, Object.keys(iface.InstancePermissions).length)
})
