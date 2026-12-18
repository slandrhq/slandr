// Safety settings kept on (0.9.21): what loosens a kept filter or kept link rules, and what tightens them.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FilterSchema, LinkRulesSchema, filterLooser, linksLooser } from '../dist/index.js'

const filter = (f) => FilterSchema.parse({ name: 'Scams', words: ['free nitro', 'escrow'], ...f })
const links = (l) => LinkRulesSchema.parse(l)
const A = '00000000-0000-4000-8000-00000000000a', B = '00000000-0000-4000-8000-00000000000b'

test('a filter: words added, a stricter answer or more channels tighten it', () => {
  const before = filter({ action: 'hold', scope: 'only', channelIds: [A] })
  assert.equal(filterLooser(before, filter({ words: ['free nitro', 'escrow', 'middleman'], action: 'hold', scope: 'only', channelIds: [A] })), false)
  assert.equal(filterLooser(before, filter({ action: 'refuse', scope: 'only', channelIds: [A] })), false)
  assert.equal(filterLooser(before, filter({ action: 'hold', scope: 'only', channelIds: [A, B] })), false)
  assert.equal(filterLooser(before, filter({ action: 'hold', scope: 'all' })), false)
  assert.equal(filterLooser(before, filter({ words: ['FREE NITRO', 'Escrow'], action: 'hold', scope: 'only', channelIds: [A] })), false, 'capitals aside')
})

test('a filter: a word taken out, an allowed phrase, a milder answer, a role skipped or fewer channels loosen it', () => {
  const before = filter({ action: 'refuse', report: true })
  assert.equal(filterLooser(before, filter({ words: ['escrow'], action: 'refuse', report: true })), true)
  assert.equal(filterLooser(before, filter({ allowed: ['escrow service'], action: 'refuse', report: true })), true)
  assert.equal(filterLooser(before, filter({ loose: false, action: 'refuse', report: true })), true)
  assert.equal(filterLooser(before, filter({ action: 'report', report: true })), true)
  assert.equal(filterLooser(before, filter({ action: 'refuse', report: false })), true)
  assert.equal(filterLooser(before, filter({ action: 'refuse', report: true, exemptRoleIds: [A] })), true)
  assert.equal(filterLooser(before, filter({ action: 'refuse', report: true, scope: 'except', channelIds: [A] })), true)
  assert.equal(filterLooser(filter({ action: 'timeout', timeoutMinutes: 60 }), filter({ action: 'timeout', timeoutMinutes: 10 })), true)
})

test('link rules: switched off, a site let through, a channel taking links again or a milder answer loosen them', () => {
  const before = links({ invites: true, scam: true, sites: 'except', siteList: ['bad.example'], noLinkChannelIds: [A] })
  assert.equal(linksLooser(before, links({ ...before, invites: false })), true)
  assert.equal(linksLooser(before, links({ ...before, scam: false })), true)
  assert.equal(linksLooser(before, links({ ...before, siteList: [] })), true)
  assert.equal(linksLooser(before, links({ ...before, sites: 'any' })), true)
  assert.equal(linksLooser(before, links({ ...before, noLinkChannelIds: [] })), true)
  assert.equal(linksLooser(before, links({ ...before, action: 'report' })), true)
  assert.equal(linksLooser(before, links({ ...before, siteList: ['bad.example', 'worse.example'], noLinkChannelIds: [A, B] })), false)
  assert.equal(linksLooser(links({}), links({ sites: 'only', siteList: ['ok.example'] })), false, 'any site to only some tightens')
  assert.equal(linksLooser(links({ sites: 'only', siteList: ['ok.example'] }), links({ sites: 'only', siteList: ['ok.example', 'more.example'] })), true)
})

test('raid rules: more joins, fewer seconds, a sooner lift, a weaker age gate or no lockdown loosen them', async () => {
  const { RaidRulesSchema, raidLooser } = await import('../dist/index.js')
  const before = RaidRulesSchema.parse({ joins: 10, seconds: 60, autoLockdown: true, liftMinutes: 60, ageGate: 'raid', ageMinutes: 1440 })
  const with_ = (c) => RaidRulesSchema.parse({ ...before, ...c })
  for (const c of [{ joins: 11 }, { seconds: 30 }, { liftMinutes: 30 }, { ageGate: 'never' }, { ageMinutes: 60 }, { autoLockdown: false }]) assert.equal(raidLooser(before, with_(c)), true, JSON.stringify(c))
  for (const c of [{ joins: 5 }, { seconds: 120 }, { liftMinutes: 0 }, { ageGate: 'always' }, { ageMinutes: 10080 }]) assert.equal(raidLooser(before, with_(c)), false, JSON.stringify(c))
  assert.equal(raidLooser(with_({ liftMinutes: 0 }), with_({ liftMinutes: 600 })), true, 'until a moderator lifts it, then a time')
})
