// The backup service's way out to a bucket (0.9.18, copies off the machine): restic reaches it only through the gate,
// an HTTPS CONNECT proxy that lets it reach the bucket's own host (or <bucket>.<host>) and nothing else, and a refusal
// stops restic at once (it would otherwise retry for minutes). Here "restic" is a stand-in that asks the gate for
// another host, or for plain HTTP, and then waits.
//   pnpm --filter @slandr/backup test
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const dir = mkdtempSync(path.join(tmpdir(), 'slandr-gate-'))
const fake = path.join(dir, 'restic')
// Asks the proxy in HTTPS_PROXY for its last argument (CONNECT, or a plain GET when it starts http://), then waits a minute
writeFileSync(fake, `#!/usr/bin/env node
const net = require('node:net')
const proxy = new URL(process.env.HTTPS_PROXY)
// (its environment is only what restic is given: the target comes as its last argument)
const target = process.argv[process.argv.length - 1]
const s = net.connect(Number(proxy.port), proxy.hostname, () => {
  s.write(target.startsWith('http://') ? 'GET ' + target + ' HTTP/1.1\\r\\nHost: x\\r\\n\\r\\n' : 'CONNECT ' + target + ' HTTP/1.1\\r\\nHost: ' + target + '\\r\\n\\r\\n')
})
s.on('data', (d) => process.stderr.write('proxy said: ' + String(d).split('\\r\\n')[0] + '\\n'))
s.on('error', () => {})
setTimeout(() => process.exit(0), 60000)
`)
chmodSync(fake, 0o755)
after(() => rmSync(dir, { recursive: true, force: true }))
process.env.RESTIC_BIN = fake
process.env.STATE_DIR = dir
const { restic, OffsiteError } = await import('../src/offsite.ts')

const bucket = { kind: 's3', endpoint: 'https://s3.example.com', bucket: 'kestrel-backups', prefix: 'slandr', keyId: 'k', secret: 's', keepDays: 30, onMyNetwork: false, password: 'p', noDelete: false }
const run = async (target) => {
  const started = Date.now()
  const r = await restic(bucket, ['snapshots', target], { timeoutMs: 30_000 })
  return { ...r, ms: Date.now() - started }
}

test('a CONNECT to a host other than the bucket\'s: refused, and restic stopped at once', async () => {
  const r = await run('evil.example.org:443')
  assert.ok(r.stopped instanceof OffsiteError)
  assert.equal(r.stopped.reason, 'address')
  assert.match(r.stopped.message, /tried to reach evil\.example\.org:443 instead of the bucket’s address/)
  assert.equal(r.timedOut, false)
  assert.ok(r.ms < 10_000, `took ${r.ms} ms`)
})

test('…the bucket\'s host on another port: refused', async () => {
  const r = await run('s3.example.com:8443')
  assert.equal(r.stopped?.reason, 'address')
})

test('…plain HTTP through the gate (a credentials chain trying a metadata service): refused, restic stopped', async () => {
  const r = await run('http://169.254.169.254/latest/meta-data/')
  assert.equal(r.stopped?.reason, 'address')
  assert.match(r.stopped.message, /plain HTTP/)
  assert.ok(r.ms < 10_000)
})

test('the bucket\'s own host, and <bucket>.<host>, are let through to be judged (here: names that don\'t resolve)', async () => {
  for (const target of ['s3.example.com:443', 'kestrel-backups.s3.example.com:443']) {
    const r = await run(target)
    assert.doesNotMatch(r.stopped?.message ?? '', /instead of the bucket’s address/, target)
  }
})
