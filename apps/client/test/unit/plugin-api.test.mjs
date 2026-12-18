// The Plugin API's browser side (0.9.21, src/pluginApi/): what a plugin's registrations become in Slandr's registries.
// A Server settings section is told the public ServerAccessView (no rank, no lock values; the locked bits), and which
// section opens goes by it; a Home card's plain title is never looked up in Slandr's catalog.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Permissions } from '@slandr/shared'
import { accessView, registerHomeCard, registerServerSettingsSection, registerAdminPage } from '../../src/pluginApi/registrations.ts'
import { extraServerSettingsSections, extraAdminPages } from '../../src/lib/registry.ts'
import { homeCards, cardTitle } from '../../src/components/home/registry.ts'
import { canOpenServerSettings, serverSettingsTarget } from '../../src/lib/serverSettings.ts'

test('a server access as a plugin is told it', () => {
  assert.deepEqual(accessView({ isOwner: false, permissions: '1024', rank: 3 }), { isOwner: false, permissions: '1024', withheld: '0', adminView: null })
  const locked = accessView({ isOwner: true, permissions: '0', rank: null, adminView: 'moderate', locks: { invites: { value: { who: 'nobody' } } } })
  assert.equal(locked.withheld, String(Permissions.CREATE_INVITE))
  assert.equal(locked.adminView, 'moderate')
  assert.equal('rank' in locked || 'locks' in locked, false)
})

test('a plugin’s section: shown by what it’s told, and opened as a module’s was', () => {
  const told = []
  registerServerSettingsSection({ id: 'plugin-unit', label: 'Plugin unit', icon: null, visible: (a) => { told.push(a); return BigInt(a.permissions) === Permissions.MANAGE_CHANNELS }, render: () => null })
  const channels = { isOwner: false, permissions: String(Permissions.MANAGE_CHANNELS), rank: 2 }
  assert.equal(canOpenServerSettings(channels), true)
  assert.deepEqual(told.at(-1), { isOwner: false, permissions: String(Permissions.MANAGE_CHANNELS), withheld: '0', adminView: null })
  assert.equal(canOpenServerSettings({ isOwner: false, permissions: '0', rank: 1 }), false)
  const section = extraServerSettingsSections.find((s) => s.id === 'plugin-unit')
  assert.deepEqual(serverSettingsTarget(undefined, [], extraServerSettingsSections.filter((s) => s.visible(channels)), { desktop: true }), { kind: 'redirect', section: 'plugin-unit' })
  assert.ok(section)
})

test('a plugin’s admin page and Home card join Slandr’s lists; a plain title is shown as it is', () => {
  registerAdminPage({ to: '/admin/plugin-unit', label: 'Plugin unit', permission: null, icon: null, element: null })
  assert.ok(extraAdminPages.some((p) => p.to === '/admin/plugin-unit'))
  registerHomeCard({ id: 'plugin-unit', title: 'Messages', place: 95, reads: 'nothing', shows: 'always', when: 'Always', empty: null, foot: null, Card: () => null })
  const card = homeCards.find((c) => c.id === 'plugin-unit')
  assert.equal(typeof card.title, 'function')
  assert.equal(cardTitle(card), 'Messages')
  assert.throws(() => registerAdminPage({ to: '/elsewhere', label: 'x', permission: null, icon: null, element: null }), /starts with \/admin\//)
})
