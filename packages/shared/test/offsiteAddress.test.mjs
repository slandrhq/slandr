// Where a backup's copy off the machine may go (0.9.18): every class of address refused, private ones only behind the
// switch, Slandr's own services never, names judged before they're resolved and the address a name resolves to judged
// again (with the backup service's own networks), and a bucket's address https only.
//   pnpm --filter @slandr/shared test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyIP, judgeHost, judgeResolved, parseBucketAddress, parseIP, parseIPv6, providerName, OffsiteSchema } from '../dist/index.js'

const kind = (s) => classifyIP(parseIP(s)).kind

test('IPv4: loopback, link-local and the metadata address, multicast, reserved and example ranges are never sent to', () => {
  for (const a of ['127.0.0.1', '127.255.255.254', '169.254.169.254', '169.254.0.1', '100.100.100.200', '0.0.0.0', '0.1.2.3', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255', '192.0.2.10', '198.51.100.1', '203.0.113.9', '192.0.0.192']) {
    assert.equal(kind(a), 'never', a)
  }
})

test('IPv4: the private ranges (and CGNAT, Tailscale\'s) need the switch; the rest is public', () => {
  for (const a of ['10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.254', '192.168.0.43', '100.64.0.1', '100.127.1.1', '198.18.0.1']) assert.equal(kind(a), 'private', a)
  for (const a of ['172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1', '8.8.8.8', '1.1.1.1', '192.169.0.1', '11.0.0.1']) assert.equal(kind(a), 'public', a)
})

test('IPv6: loopback, unspecified, link-local, multicast, AWS\'s metadata address never; ULA private; mapped and NAT64 judged by the IPv4 inside', () => {
  for (const a of ['::1', '::', 'fe80::1', 'febf::1', 'ff02::1', 'fd00:ec2::254', '2001:db8::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254', '64:ff9b::a9fe:a9fe', '2002:7f00:0001::1', '::127.0.0.1', '2001:0:4136:e378::1']) {
    assert.equal(kind(a), 'never', a)
  }
  for (const a of ['fc00::1', 'fd12:3456::1', '::ffff:10.0.0.1', '::ffff:192.168.1.1', 'fec0::1', '::ffff:0:10.0.0.1']) assert.equal(kind(a), 'private', a)
  // SIIT-translated (::ffff:0:a.b.c.d) judged by the IPv4 inside; local-use NAT64 refused
  for (const a of ['::ffff:0:127.0.0.1', '::ffff:0:169.254.169.254', '64:ff9b:1::7f00:1', '64:ff9b:1:abcd::1']) assert.equal(kind(a), 'never', a)
  for (const a of ['2606:4700::1111', '2a01:4f8::1', '::ffff:8.8.8.8']) assert.equal(kind(a), 'public', a)
  assert.deepEqual(parseIPv6('::ffff:1.2.3.4'), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff, 1, 2, 3, 4])
  assert.equal(parseIPv6('1::2::3'), null)
  assert.equal(parseIPv6('fe80::1%eth0'), null)
  assert.equal(parseIPv6('1:2:3:4:5:6:7:8:9'), null)
})

test('forms some resolvers read as one number or as octal are no addresses and no names', () => {
  for (const h of ['2130706433', '0x7f.0.0.1', '017.0.0.1', '127.1', '127.0.0.01']) assert.equal(judgeHost(h, true).ok, false, h)
})

test('names: Slandr\'s own services, localhost and *.internal never; a name with no dot or under a home suffix needs the switch', () => {
  for (const h of ['postgres', 'redis', 'server', 'web', 'backup', 'livekit', 'caddy', 'cloudflared', 'claude-bot', 'localhost', 'foo.localhost', 'host.docker.internal', 'metadata.google.internal', 'POSTGRES', 'redis.']) {
    const j = judgeHost(h, true)
    assert.equal(j.ok, false, h)
    assert.match(j.message, /never sent to/)
  }
  for (const h of ['nas', 'nas.local', 'nas.home.arpa', 'box.lan', 'slandr-postgres-1']) {
    assert.equal(judgeHost(h, false).ok, false, h)
    assert.match(judgeHost(h, false).message, /This address is on my own network/)
    assert.equal(judgeHost(h, true).ok, true, h)
  }
  assert.equal(judgeHost('s3.us-west-004.backblazeb2.com', false).ok, true)
  for (const h of ['-bad.example', 'bad-.example', 'a b.example', 'x'.repeat(64) + '.example', 'ex_ample.com', '']) assert.equal(judgeHost(h, true).ok, false, JSON.stringify(h))
})

test('literal addresses through judgeHost: never whatever the switch says; private only with it; brackets read', () => {
  assert.equal(judgeHost('169.254.169.254', true).ok, false)
  assert.match(judgeHost('169.254.169.254', true).message, /metadata service/)
  assert.equal(judgeHost('[::1]', true).ok, false)
  assert.equal(judgeHost('10.1.2.3', false).ok, false)
  assert.equal(judgeHost('10.1.2.3', true).ok, true)
  assert.equal(judgeHost('[fd00::5]', true).ok, true)
  assert.equal(judgeHost('93.184.215.14', false).ok, true)
})

test('a name\'s resolved address judged again: rebinding to loopback or metadata refused, private behind the switch, the service\'s own networks never', () => {
  const own = [[parseIP('172.18.0.0'), 16], [parseIP('172.17.0.0'), 16]]
  assert.match(judgeResolved('evil.example', parseIP('127.0.0.1'), '127.0.0.1', true, own), /this machine itself/)
  assert.match(judgeResolved('evil.example', parseIP('169.254.169.254'), '169.254.169.254', true, own), /metadata/)
  assert.match(judgeResolved('nas.example', parseIP('192.168.0.43'), '192.168.0.43', false, own), /is at 192\.168\.0\.43, a private address/)
  assert.equal(judgeResolved('nas.example', parseIP('192.168.0.43'), '192.168.0.43', true, own), null)
  assert.match(judgeResolved('sneaky.example', parseIP('172.18.0.5'), '172.18.0.5', true, own), /own network/)
  assert.match(judgeResolved('sneaky.example', parseIP('::ffff:172.18.0.5'), '::ffff:172.18.0.5', true, own), /own network/)
  assert.equal(judgeResolved('s3.example', parseIP('93.184.215.14'), '93.184.215.14', false, own), null)
})

test('a bucket\'s address: https only, no key in it, no path', () => {
  assert.deepEqual(parseBucketAddress('https://s3.us-west-004.backblazeb2.com'), { ok: true, origin: 'https://s3.us-west-004.backblazeb2.com', host: 's3.us-west-004.backblazeb2.com', port: 443 })
  assert.deepEqual(parseBucketAddress('https://[fd00::5]:9443/'), { ok: true, origin: 'https://[fd00::5]:9443', host: 'fd00::5', port: 9443 })
  assert.match(parseBucketAddress('http://s3.example.com').message, /https/)
  assert.match(parseBucketAddress('https://key:secret@s3.example.com').message, /key out/)
  assert.match(parseBucketAddress('https://s3.example.com/bucket').message, /without a path/)
  assert.equal(parseBucketAddress('s3.example.com').ok, false)
  assert.deepEqual(parseBucketAddress('https://s3.example.com./'), { ok: true, origin: 'https://s3.example.com', host: 's3.example.com', port: 443 })
  assert.equal(parseBucketAddress('ftp://s3.example.com').ok, false)
})

test('the provider\'s name for the page', () => {
  assert.equal(providerName('s3.us-west-004.backblazeb2.com'), 'Backblaze B2')
  assert.equal(providerName('abc.r2.cloudflarestorage.com'), 'Cloudflare R2')
  assert.equal(providerName('minio.example.org'), 'minio.example.org')
})

test('the form: a bucket\'s name and folder, an SSH user, path and fingerprint', () => {
  const s3 = { kind: 's3', endpoint: 'https://s3.example.com', bucket: 'kestrel-backups', prefix: 'slandr/', keyId: 'AKIA1', secret: 's', keepDays: 30, onMyNetwork: false }
  assert.equal(OffsiteSchema.parse(s3).prefix, 'slandr')
  assert.equal(OffsiteSchema.safeParse({ ...s3, bucket: 'Kestrel' }).success, false)
  assert.equal(OffsiteSchema.safeParse({ ...s3, prefix: 'a/../b' }).success, false)
  assert.equal(OffsiteSchema.safeParse({ ...s3, prefix: 'a b' }).success, false)
  assert.equal(OffsiteSchema.safeParse({ ...s3, keepDays: 0 }).success, false)
  const fp = `SHA256:${'A'.repeat(43)}`
  const ssh = { kind: 'sftp', host: 'nas.home.arpa', port: 22, user: 'slandr', path: '/volume1/slandr-backups', hostKey: fp, keepDays: 30, onMyNetwork: true }
  assert.equal(OffsiteSchema.safeParse(ssh).success, true)
  assert.equal(OffsiteSchema.safeParse({ ...ssh, path: 'backups' }).success, true)
  assert.equal(OffsiteSchema.safeParse({ ...ssh, path: '-oProxyCommand=x' }).success, false)
  assert.equal(OffsiteSchema.safeParse({ ...ssh, user: '-oProxyCommand' }).success, false)
  assert.equal(OffsiteSchema.safeParse({ ...ssh, hostKey: 'SHA256:short' }).success, false)
})
