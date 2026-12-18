// What a per-address limit counts (lib/rateLimit.ts addressKey): IPv4 as it is, IPv6 by its /64, and a request whose
// connection closed before its hooks ran (no address left) under one key instead of a 500 (0.9.19's release run).
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addressKey } from '../../src/lib/rateLimit.ts'

test('an IPv4 address is counted as it is, a mapped one without its prefix', () => {
  assert.equal(addressKey('203.0.113.7'), '203.0.113.7')
  assert.equal(addressKey('::ffff:203.0.113.7'), '203.0.113.7')
})

test('an IPv6 address is counted by its /64', () => {
  assert.equal(addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), addressKey('2001:db8:1:2::1'))
  assert.notEqual(addressKey('2001:db8:1:2::1'), addressKey('2001:db8:1:3::1'))
})

test('no address (the connection already closed) is a key, not a throw', () => {
  assert.equal(addressKey(undefined), 'unknown')
  assert.equal(addressKey(''), 'unknown')
})
