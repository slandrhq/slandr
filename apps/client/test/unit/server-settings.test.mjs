// Server settings' sections (0.9.19): what /servers/:id/settings/:section shows, and whether the entry shows at all,
// with a module's sections beside Slandr's (lib/serverSettings.ts, lib/registry.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Permissions } from '@slandr/shared'
import { canOpenServerSettings, serverSettingsTarget, settingsSections } from '../../src/lib/serverSettings.ts'
import { SETTINGS_SECTIONS, registerServerSettingsSection } from '../../src/lib/registry.ts'

const computer = { desktop: true }, phone = { desktop: false }
const extra = [{ id: 'module-section' }]

test('a section of Slandr’s or of a module’s renders', () => {
  assert.deepEqual(serverSettingsTarget('overview', ['overview', 'roles'], extra, computer), { kind: 'render' })
  assert.deepEqual(serverSettingsTarget('module-section', ['overview'], extra, computer), { kind: 'render' })
  assert.deepEqual(serverSettingsTarget('module-section', [], extra, phone), { kind: 'render' })
})

test('a module’s section isn’t sent back to Slandr’s first', () => {
  assert.notEqual(serverSettingsTarget('module-section', ['overview'], extra, computer).kind, 'redirect')
})

test('no section named: a phone shows the menu, a computer goes to the first section', () => {
  assert.deepEqual(serverSettingsTarget(undefined, ['roles'], extra, phone), { kind: 'menu' })
  assert.deepEqual(serverSettingsTarget(undefined, ['roles'], extra, computer), { kind: 'redirect', section: 'roles' })
  assert.deepEqual(serverSettingsTarget(undefined, [], extra, phone), { kind: 'menu' })
})

test('only a module’s sections: its first is where a computer lands, and a section you can’t open leads there', () => {
  assert.deepEqual(serverSettingsTarget(undefined, [], extra, computer), { kind: 'redirect', section: 'module-section' })
  assert.deepEqual(serverSettingsTarget('overview', [], extra, computer), { kind: 'redirect', section: 'module-section' })
  assert.deepEqual(serverSettingsTarget('overview', [], extra, phone), { kind: 'redirect', section: 'module-section' })
})

test('a section you can’t open leads to Slandr’s first', () => {
  assert.deepEqual(serverSettingsTarget('export', ['overview'], extra, computer), { kind: 'redirect', section: 'overview' })
  assert.deepEqual(serverSettingsTarget('nothing-here', ['bans'], [], phone), { kind: 'redirect', section: 'bans' })
})

test('nothing to open: back to the server', () => {
  assert.deepEqual(serverSettingsTarget(undefined, [], [], computer), { kind: 'back' })
  assert.deepEqual(serverSettingsTarget('module-section', [], [], phone), { kind: 'back' })
})

test('the entry shows for Slandr’s sections or a module’s visible one, and not otherwise', () => {
  const plain = { isOwner: false, permissions: '0' }
  const channels = { isOwner: false, permissions: String(Permissions.MANAGE_CHANNELS) }
  assert.equal(canOpenServerSettings(undefined), false)
  assert.equal(settingsSections(channels).length, 0)
  assert.equal(canOpenServerSettings(channels), false)
  registerServerSettingsSection({ id: 'unit-test', label: 'Unit test', icon: null, visible: (a) => BigInt(a.permissions) === Permissions.MANAGE_CHANNELS, render: () => null })
  assert.equal(canOpenServerSettings(channels), true)
  assert.equal(canOpenServerSettings(plain), false)
  assert.equal(canOpenServerSettings({ isOwner: true, permissions: '0' }), true)
})

test('a module’s section can’t take one of Slandr’s ids (it would open Slandr’s page)', () => {
  for (const id of SETTINGS_SECTIONS) {
    assert.throws(() => registerServerSettingsSection({ id, label: id, icon: null, visible: () => true, render: () => null }), /one of Slandr’s own|one of Slandr's own/)
  }
})

test('an instance Admin looking in to moderate reads Roles (0.9.20: to put the owner’s title back to Master); looking in read-only, not', () => {
  const moderate = { isOwner: false, permissions: String(Permissions.KICK_MEMBERS | Permissions.BAN_MEMBERS | Permissions.MANAGE_MESSAGES), rank: null, adminView: 'moderate' }
  assert.ok(settingsSections(moderate).includes('roles'))
  assert.ok(!settingsSections({ isOwner: false, permissions: '0', rank: null, adminView: 'view' }).includes('roles'))
  assert.ok(!settingsSections({ isOwner: false, permissions: String(Permissions.KICK_MEMBERS), rank: 1 }).includes('roles'))
})
