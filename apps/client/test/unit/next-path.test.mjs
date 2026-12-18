// Where signing in goes next (0.10.0, S55): ?next= only when it's a path on this site, read after decoding as a browser
// reads it. A backslash, a tab or a newline turned a path into another site's address.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { nextPath, signInFrom } from '../../src/lib/nextPath.ts'

test('another site, however it is written, goes Home', () => {
  for (const search of [
    '?next=/\\example.org', '?next=%2F%5Cexample.org', '?next=/%09/example.org', '?next=/%0A/example.org', '?next=/%0D/example.org',
    '?next=//example.org', '?next=https://example.org', '?next=/%5C%5Cexample.org', '?next=%5C%5Cexample.org', '?next=/%20/example.org',
    '?next=javascript:alert(1)', '?next=', '', '?next=%00/x',
  ]) assert.equal(nextPath(search), '/', search)
})

test('a path on this site is kept', () => {
  assert.equal(nextPath('?next=/servers/abc?x=1'), '/servers/abc?x=1')
  assert.equal(nextPath('?next=%2Fservers%2Fabc%3Fx%3D1'), '/servers/abc?x=1')
  assert.equal(nextPath('?next=/i/CODE'), '/i/CODE')
  assert.equal(nextPath('?next=/settings/security#sec-2fa'), '/settings/security#sec-2fa')
})

// (0.10.1) The sign-in page's address is built from the address the browser shows, ?… and #… with it, and reads back as
// that address once signed in
test('the sign-in page comes back to the page you were on, with its ?… and #…', () => {
  for (const [at, back] of [
    [{ pathname: '/channels/s1/c2', search: '', hash: '' }, '/channels/s1/c2'],
    [{ pathname: '/channels/s1/c2', search: '?message=m3', hash: '' }, '/channels/s1/c2?message=m3'],
    [{ pathname: '/channels/s1/c2', search: '?thread=t4&pins=1', hash: '' }, '/channels/s1/c2?thread=t4&pins=1'],
    [{ pathname: '/settings/security', search: '', hash: '#sec-2fa' }, '/settings/security#sec-2fa'],
  ]) {
    const to = signInFrom(at)
    assert.ok(to.startsWith('/login?next='), to)
    assert.equal(nextPath(new URL(to, 'https://chat.example.com').search), back)
  }
})

// (0.10.1) What the browser shows can't turn signInFrom into a way off the site: another site comes back as Home, and a
// raw backslash in ?… or #… as the same page with %5C
test('an address that tries to carry another site through the sign-in page goes Home, or stays the same page', () => {
  for (const [at, back] of [
    [{ pathname: '//evil.example', search: '', hash: '' }, '/'],
    [{ pathname: '//evil.example/x', search: '?a=1', hash: '#b' }, '/'],
    [{ pathname: '/\\evil.example', search: '', hash: '' }, '/'],
    [{ pathname: '/\tevil', search: '', hash: '' }, '/'],
    [{ pathname: 'https://evil.example/x', search: '', hash: '' }, '/'],
    [{ pathname: '/x', search: '', hash: '#\\\\evil' }, '/x#%5C%5Cevil'],
    [{ pathname: '/x', search: '?q=C:\\Users', hash: '' }, '/x?q=C:%5CUsers'],
    [{ pathname: '/x', search: '?a=%0a', hash: '' }, '/x?a=%0a'],
    [{ pathname: '/x', search: '?next=//evil.example', hash: '' }, '/x?next=//evil.example'],
  ]) {
    assert.equal(nextPath(new URL(signInFrom(at), 'https://chat.example.com').search), back, JSON.stringify(at))
  }
})
