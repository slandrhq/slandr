// Ban evasion (0.9.18, part four; lib/evasion.ts): an email address read as one mailbox, a network address as one place,
// and each kept as an HMAC that says nothing and only compares.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeAddress, normalizeEmail, signal } from '../../src/lib/evasion.ts'

test('an email: case, spaces, a +tag, Gmail\'s dots and googlemail.com', () => {
  assert.equal(normalizeEmail('  Ivo.Tan@Example.COM '), 'ivo.tan@example.com')
  assert.equal(normalizeEmail('ivo+slandr@example.com'), 'ivo@example.com')
  assert.equal(normalizeEmail('ivo+a+b@example.com'), 'ivo@example.com')
  assert.equal(normalizeEmail('I.v.o.T+spam@gmail.com'), 'ivot@gmail.com')
  assert.equal(normalizeEmail('ivot@googlemail.com'), 'ivot@gmail.com')
  // Dots matter everywhere but Gmail
  assert.equal(normalizeEmail('i.vo@example.com'), 'i.vo@example.com')
  assert.notEqual(normalizeEmail('i.vo@example.com'), normalizeEmail('ivo@example.com'))
  // A trailing dot on the domain is the same domain
  assert.equal(normalizeEmail('ivo@example.com.'), 'ivo@example.com')
  // An address that starts with + keeps it (there's nothing before the tag)
  assert.equal(normalizeEmail('+ivo@example.com'), '+ivo@example.com')
  // Not addresses
  for (const bad of ['', 'ivo', '@example.com', 'ivo@', null, undefined, '.@gmail.com']) assert.equal(normalizeEmail(bad), null, String(bad))
})

test('a network address: IPv4 as it is, IPv6 by its /64, never the machine itself or a link', () => {
  assert.equal(normalizeAddress('203.0.113.7'), '203.0.113.7')
  assert.equal(normalizeAddress(' 203.0.113.7, 10.0.0.1'), '203.0.113.7')
  assert.equal(normalizeAddress('::ffff:203.0.113.7'), '203.0.113.7')
  assert.equal(normalizeAddress('2001:db8:aa:bb:1:2:3:4'), '2001:db8:aa:bb::/64')
  // The same /64, written another way or another host in it
  assert.equal(normalizeAddress('2001:0db8:00aa:00bb:ffff::1'), '2001:db8:aa:bb::/64')
  assert.equal(normalizeAddress('2001:db8:aa::1'), '2001:db8:aa:0::/64')
  assert.equal(normalizeAddress('[2001:db8:aa:bb::9]'), '2001:db8:aa:bb::/64')
  assert.equal(normalizeAddress('2001:db8:aa:bb::9%eth0'), '2001:db8:aa:bb::/64')
  for (const none of ['127.0.0.1', '127.1.2.3', '::1', '0.0.0.0', '::', '169.254.1.1', 'fe80::1', '', null, 'nonsense', '999.1.1.1']) assert.equal(normalizeAddress(none), null, String(none))
})

test('a signal is an HMAC per kind: the same value twice matches, another kind does not, and nothing raw is in it', () => {
  const a = signal('email', 'ivot@gmail.com')
  assert.equal(a, signal('email', 'ivot@gmail.com'))
  assert.notEqual(a, signal('provider', 'ivot@gmail.com'))
  assert.match(a, /^[A-Za-z0-9_-]{43}$/)
  assert.ok(!a.includes('ivot'))
})
