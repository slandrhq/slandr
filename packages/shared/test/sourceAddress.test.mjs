// A source address an Admin gives for /source (1.0.0; fix round 1, N4): a plain web address and nothing else. The
// cases are the second reader's 32, with what each now gets.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SourceUrlSchema, isSourceAddress } from '../dist/index.js'

test('plain web addresses are taken', () => {
  for (const ok of ['https://example.org', 'HTTPS://EXAMPLE.ORG', 'https://éxample.org', 'https://xn--xample-9ua.org', 'https://127.0.0.1:8080/', 'https://[::1]/',
    'https://example.org#<script>', 'https://example.org/"onmouseover="x', 'https://example.org/%65vil', 'http://localhost', 'https://例子.广告/源', 'https://a',
    'https://git.campus.example/it/plugin', 'https://example.org.', `https://${'a'.repeat(63)}.org`]) assert.equal(isSourceAddress(ok), true, ok)
})

test('refused: credentials before the host, invisible and bidi characters, half a surrogate, a host that isn\'t a name, and the rest', () => {
  for (const bad of ['https://user:pass@evil.example/', 'https://slandr.app@evil.example/', 'https://user@example.org/',
    'https://exa​mple.org', 'https://​example.org', 'https://example.org/‮gpj.exe', 'https://example.org/a⁦b', 'https://example.org/﻿',
    'https://example.org/ ', 'https://example.org/\ud800', 'https://.', 'https://-', 'https://a-.example', 'https://-a.example', 'https://a..b',
    'https://sub_domain.example.org', `https://${'a'.repeat(64)}.org`, `https://${'a.'.repeat(130)}org`,
    'https:evil.example', 'https:\\\\evil.example', 'https://example.org/ x', 'https://example.org/ x', 'https://exa mple.org', 'https://example.org\ttab',
    // (fix round 2, N4: a percent-encoded host prints as one host and goes to another)
    'https://%65vil.example', 'https://github.com%2Eevil.example/x', 'https://%67ithub.com/owner/repo', 'https://github%2Ecom/owner', 'http://example.org:80%2F@x/',
    '', 'javascript://example.org/%0aalert(1)', 'blob:https://example.org/x', 'data:text/html,x', '//example.org', '/x', 'https://127.0.0.1:99999/', 'ftp://example.org'])
    assert.equal(isSourceAddress(bad), false, JSON.stringify(bad))
})

test('an address is kept as the URL reads it, so the host printed is the host linked (fix round 2, N4)', () => {
  for (const [given, kept] of [['https://ＧＩＴ.example.edu/slandr', 'https://git.example.edu/slandr'], ['  https://GITHUB.COM:443/x  ', 'https://github.com/x'],
    ['https://example.org', 'https://example.org/'], ['http://git.campus.lan/slandr', 'http://git.campus.lan/slandr'], ['https://例子.广告/源', 'https://xn--fsqu00a.xn--4rr70v/%E6%BA%90']]) {
    assert.equal(SourceUrlSchema.parse(given), kept, given)
  }
  assert.equal(SourceUrlSchema.safeParse('https://github.com%2Eevil.example/x').success, false)
  // (500 characters as written, more as the URL reads it: refused, as the column's limit is for what's kept)
  assert.equal(SourceUrlSchema.safeParse(`https://例子.广告/${'a'.repeat(480)}`).success, false)
  assert.equal(SourceUrlSchema.safeParse(`https://example.org/${'a'.repeat(480)}`).success, true)
})
