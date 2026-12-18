// The owner's title (0.9.20): what a server calls its Master, its rules, and the instance ranks it can't pass for.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { INSTANCE_RANK_WORDS, INSTANCE_STAFF_WORDS, OWNER_TITLE_MAX, OwnerTitleSchema, ownerTitleImitates } from '../dist/index.js'

const parse = (title) => OwnerTitleSchema.safeParse({ title })

test('a title is trimmed; empty or null is the default (null)', () => {
  assert.equal(parse('  President  ').data.title, 'President')
  assert.equal(parse('').data.title, null)
  assert.equal(parse('   ').data.title, null)
  assert.equal(parse(null).data.title, null)
})

test('a role name’s rules: its length, one line, nothing invisible, not @everyone', () => {
  assert.equal(parse('x'.repeat(OWNER_TITLE_MAX)).success, true)
  assert.equal(parse('x'.repeat(OWNER_TITLE_MAX + 1)).success, false)
  assert.equal(parse('Head\nCook').success, false)
  assert.equal(parse('Pre​sident').success, false)
  assert.equal(parse('@Everyone').success, false)
  assert.equal(OwnerTitleSchema.safeParse({}).success, false)
})

test('the built-in ranks, read as a badge name is read: whole, case, spacing and full-width folded', () => {
  const ranks = [...INSTANCE_RANK_WORDS]
  for (const title of ['Creator', 'admin', 'A d m i n', 'ＡＤＭＩＮ', 'Host.', 'USER']) assert.ok(ownerTitleImitates(title, ranks), title)
  for (const title of ['President', 'Captain', 'Hostess', 'Administrator', 'Chief']) assert.equal(ownerTitleImitates(title, ranks), null, title)
})

test('Creator and Admin are refused even as one word of a title; Host and User only whole', () => {
  const ranks = [...INSTANCE_RANK_WORDS], staff = [...INSTANCE_STAFF_WORDS]
  assert.equal(ownerTitleImitates('Server Admin', ranks, staff), 'Admin')
  assert.equal(ownerTitleImitates('Co-Creator', ranks, staff), 'Creator')
  assert.equal(ownerTitleImitates('Head Host', ranks, staff), null)
  assert.equal(ownerTitleImitates('Power User', ranks, staff), null)
})

test('other words for the ranks (a language’s, an instance role’s name) count the same', () => {
  assert.equal(ownerTitleImitates('Administrateur', ['Administrateur']), 'Administrateur')
  assert.equal(ownerTitleImitates('staff', ['Staff']), 'Staff')
  assert.equal(ownerTitleImitates('Staff Captain', ['Staff']), null)
})

test('invisible characters are refused, and can\'t split a rank either (the second read\'s probe)', () => {
  for (const title of ['Server Ad\u034Fmin', 'Co-Crea\u034Ftor', 'Admin\u3164', '\u3164', 'Pres\u00ADident', 'Cap\uFE0Ftain', '\uFFA0', 'A\u115Fdmin', 'Ad\u1160min']) {
    assert.equal(parse(title).success, false, JSON.stringify(title))
  }
  const ranks = [...INSTANCE_RANK_WORDS], staff = [...INSTANCE_STAFF_WORDS]
  for (const [title, rank] of [['Server Ad\u034Fmin', 'Admin'], ['Co-Crea\u034Ftor', 'Creator'], ['Admin\u3164', 'Admin']]) assert.equal(ownerTitleImitates(title, ranks, staff), rank, JSON.stringify(title))
  // an emoji's own presentation selector is part of the emoji, not hidden
  assert.equal(parse('Captain \u2693\uFE0F').success, true)
})

test('lookalikes of a rank: Cyrillic and Greek letters, accents, digit and symbol swaps, glued, numbered and plural forms', () => {
  const ranks = [...INSTANCE_RANK_WORDS], staff = [...INSTANCE_STAFF_WORDS]
  for (const [title, rank] of [
    ['\u0410dmin', 'Admin'], ['\u0391dmin', 'Admin'], ['\u0421reator', 'Creator'], ['\u0425ost'.replace('\u0425', 'H'), 'Host'], ['\u041D\u043Est', 'Host'],
    ['\u00C0dmin', 'Admin'], ['Cr\u00E8ator', 'Creator'], ['U\u0301ser', 'User'],
    ['Adm1n', 'Admin'], ['4dmin', 'Admin'], ['@dmin', 'Admin'], ['Cr3at0r', 'Creator'], ['H0st', 'Host'], ['Hos7', 'Host'], ['U5er', 'User'],
    ['SuperAdmin', 'Admin'], ['InstanceAdmin', 'Admin'], ['AdminTeam', 'Admin'], ['Admin2', 'Admin'], ['Admins', 'Admin'], ['Hosts', 'Host'], ['Users', 'User'], ['Admin!', 'Admin'],
  ]) assert.equal(ownerTitleImitates(title, ranks, staff), rank, title)
})

test('real longer words that hold a rank\'s letters pass', () => {
  const ranks = [...INSTANCE_RANK_WORDS], staff = [...INSTANCE_STAFF_WORDS]
  for (const title of ['Administrator', 'Hostess', 'Userbase', 'Ghost', 'Head Host', 'Power User', 'Club President', 'Captain \u2693\uFE0F']) {
    assert.equal(ownerTitleImitates(title, ranks, staff), null, title)
  }
})
