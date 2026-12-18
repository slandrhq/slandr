// The machine's own addresses (0.10.0, D12): deploy/.env's HOST_ADDRESSES joins the networks a copy off the machine is
// never sent to, whatever "This address is on my own network" says; a NAS elsewhere on the LAN still may be. And the
// schedule's signature: a row the server didn't sign keeps at least 3, a signed 1 or 2 is obeyed.
//   pnpm --filter @slandr/backup test
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const dir = mkdtempSync(path.join(tmpdir(), 'slandr-own-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const envFile = path.join(dir, '.env')
process.env.ENV_FILE = envFile
process.env.STATE_DIR = dir
// The settings from ENV_FILE alone: one in the environment (a lane's, a developer's) is read when the file has none (read F8 N1)
for (const k of ['BETTER_AUTH_SECRET', 'BETTER_AUTH_PREVIOUS_SECRETS', 'BETTER_AUTH_ROTATED_AT', 'HOST_ADDRESSES']) delete process.env[k]
const { resolveChecked, hostAddresses, envSetting, links, signedByServer } = await import('../src/offsite.ts')
const { judgeSchedule, UNSIGNED_KEEP_MIN } = await import('../src/schedule.ts')
const { linkKey, signJob, signSchedule } = await import('../src/seal.ts')

const refused = async (host, onMyNetwork) => {
  try { await resolveChecked(host, onMyNetwork); return null } catch (err) { return `${err.reason}: ${err.message}` }
}
const OWN = (host) => `address: ${host} is on the backup service’s own network (this machine and Slandr’s other services), which copies are never sent to.`

test('HOST_ADDRESSES as written: spaces or commas, IPv4 and IPv6 (brackets or not), each its own /32 or /128; words that aren\'t addresses left out', () => {
  assert.deepEqual(hostAddresses('192.168.1.10, 203.0.113.7  [2001:db8::10] not-an-address'),
    [[[192, 168, 1, 10], 32], [[203, 0, 113, 7], 32], [[0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x10], 128]])
  assert.deepEqual(hostAddresses(undefined), [])
  assert.deepEqual(hostAddresses(''), [])
})

test('without HOST_ADDRESSES (a template, or before the first start): the LAN address goes with the switch on, as before', async () => {
  writeFileSync(envFile, 'BETTER_AUTH_SECRET=s\n')
  assert.equal(await refused('192.168.1.10', true), null)
})

test('the machine\'s LAN and public addresses in HOST_ADDRESSES: refused with the switch on and off, IPv4-mapped too; a NAS beside it still goes', async () => {
  writeFileSync(envFile, 'BETTER_AUTH_SECRET=s\nHOST_ADDRESSES=192.168.1.10 8.8.4.4 2606:4700:4700::1111\n')
  assert.equal(await refused('192.168.1.10', true), OWN('192.168.1.10'))
  assert.equal(await refused('8.8.4.4', false), OWN('8.8.4.4'))
  assert.equal(await refused('8.8.4.4', true), OWN('8.8.4.4'))
  assert.equal(await refused('::ffff:192.168.1.10', true), OWN('::ffff:192.168.1.10'))
  assert.equal(await refused('[2606:4700:4700::1111]', true), OWN('2606:4700:4700::1111'))
  // Another machine on the same LAN, and another public address: as before
  assert.equal(await refused('192.168.1.11', true), null)
  assert.equal(await refused('8.8.8.8', false), null)
})

test('…read from deploy/.env at each check (an update rewrites it), the last line winning; the environment\'s when there\'s no deploy/.env', async () => {
  writeFileSync(envFile, 'HOST_ADDRESSES=192.168.1.10\nHOST_ADDRESSES="192.168.1.23"\n')
  assert.equal(await envSetting('HOST_ADDRESSES'), '192.168.1.23')
  assert.equal(await refused('192.168.1.23', true), OWN('192.168.1.23'))
  assert.equal(await refused('192.168.1.10', true), null)
  rmSync(envFile)
  process.env.HOST_ADDRESSES = '10.1.2.3'
  assert.equal(await refused('10.1.2.3', true), OWN('10.1.2.3'))
  delete process.env.HOST_ADDRESSES
})

test('the schedule: signed by the server, its number obeyed (1 or 2 too); unsigned, written by someone else, or signed for other values: at least 3', () => {
  const key = linkKey('the server\'s secret')
  const savedAt = new Date('2026-11-06T12:00:00.123Z')
  const row = (o = {}) => ({ nightly: true, timeUtc: '03:15', keep: 1, lastScheduledOn: null, savedAt, sig: null, ...o })
  const sig = signSchedule(key, { nightly: true, timeUtc: '03:15', keep: 1, savedAt })
  assert.deepEqual(judgeSchedule(row({ sig }), key), { signed: true, keep: 1 })
  assert.deepEqual(judgeSchedule(row(), key), { signed: false, keep: UNSIGNED_KEEP_MIN })
  assert.deepEqual(judgeSchedule(row({ sig: signSchedule(linkKey('another secret'), { nightly: true, timeUtc: '03:15', keep: 1, savedAt }) }), key), { signed: false, keep: 3 })
  // The signature moved onto other values (keep 14 signed, keep 1 written beside it), or another time saved
  assert.deepEqual(judgeSchedule(row({ sig: signSchedule(key, { nightly: true, timeUtc: '03:15', keep: 14, savedAt }) }), key), { signed: false, keep: 3 })
  assert.deepEqual(judgeSchedule(row({ sig, savedAt: new Date('2026-11-06T12:00:01.123Z') }), key), { signed: false, keep: 3 })
  assert.deepEqual(judgeSchedule(row({ sig, nightly: false }), key), { signed: false, keep: 3 })
  // Without the secret to check with: not taken as signed
  assert.deepEqual(judgeSchedule(row({ sig }), null), { signed: false, keep: 3 })
  // An unsigned number of 3 or more is kept as it is (only told)
  assert.deepEqual(judgeSchedule(row({ keep: 20 }), key), { signed: false, keep: 20 })
})

test('a rotated root secret (0.10.0, S97): jobs and the schedule signed under an earlier one still count in the 15 minutes after the rotation while deploy/.env lists it, and not after, not with no time written, nor once it\'s gone', async () => {
  const old = 'the-old-root-secret-before-a-rotation-000'
  const now = 'the-new-root-secret-after-a-rotation-1111'
  const savedAt = new Date('2026-11-06T12:00:00.123Z')
  const signable = { nightly: true, timeUtc: '03:15', keep: 1, savedAt }
  const row = { nightly: true, timeUtc: '03:15', keep: 1, lastScheduledOn: null, savedAt, sig: signSchedule(linkKey(old), signable) }
  const payload = { from: 'page' }
  const job = { id: '00000000-0000-4000-8000-000000000001', kind: 'backup-now', payload: { ...payload, sig: signJob(linkKey(old), '00000000-0000-4000-8000-000000000001', 'backup-now', payload) } }
  const rotatedAt = Math.floor(Date.now() / 1000) - 60
  writeFileSync(envFile, `BETTER_AUTH_SECRET=${now}\nBETTER_AUTH_PREVIOUS_SECRETS="${old} , ${now}"\nBETTER_AUTH_ROTATED_AT=${rotatedAt}\n`)
  const keys = await links()
  assert.equal(keys.length, 2)
  assert.deepEqual(keys[0], linkKey(now))
  assert.deepEqual(judgeSchedule(row, keys), { signed: true, keep: 1 })
  assert.deepEqual(await signedByServer(job), { key: true, ok: true })
  // 15 minutes after the rotation, a signature under the earlier secret no longer counts, though it's still listed
  assert.equal((await links(Date.now() + 15 * 60_000)).length, 1)
  writeFileSync(envFile, `BETTER_AUTH_SECRET=${now}\nBETTER_AUTH_PREVIOUS_SECRETS="${old}"\nBETTER_AUTH_ROTATED_AT=${rotatedAt - 15 * 60}\n`)
  assert.deepEqual(judgeSchedule(row, await links()), { signed: false, keep: 3 })
  assert.deepEqual(await signedByServer(job), { key: true, ok: false })
  // …nor with no time written (a rotation made by hand): only the current secret's signatures
  writeFileSync(envFile, `BETTER_AUTH_SECRET=${now}\nBETTER_AUTH_PREVIOUS_SECRETS="${old}"\n`)
  assert.deepEqual(await signedByServer(job), { key: true, ok: false })
  writeFileSync(envFile, `BETTER_AUTH_SECRET=${now}\nBETTER_AUTH_PREVIOUS_SECRETS=\n`)
  assert.deepEqual(judgeSchedule(row, await links()), { signed: false, keep: 3 })
  assert.deepEqual(await signedByServer(job), { key: true, ok: false })
  writeFileSync(envFile, '')
  assert.deepEqual(await links(), [])
})

test('a signed schedule older than the newest one gone by is a row put back (read F8 S2): counted as unsigned; newer moves the mark on', async () => {
  const { judgeAge } = await import('../src/schedule.ts')
  const t1 = new Date('2026-11-01T10:00:00Z'), t2 = new Date('2026-11-05T10:00:00Z')
  assert.deepEqual(judgeAge(t1, undefined), { replayed: false, newest: t1.getTime() })
  assert.deepEqual(judgeAge(t2, t1.getTime()), { replayed: false, newest: t2.getTime() })
  assert.deepEqual(judgeAge(t2, t2.getTime()), { replayed: false, newest: t2.getTime() })
  assert.deepEqual(judgeAge(t1, t2.getTime()), { replayed: true, newest: t2.getTime() })
  // The row an update to 0.10.0 took as it was (no saved-at) put back after a save on the page
  assert.deepEqual(judgeAge(null, t2.getTime()), { replayed: true, newest: t2.getTime() })
  assert.deepEqual(judgeAge(null, undefined), { replayed: false, newest: 0 })
  // A mark that isn't a number (an edited file): as none
  assert.deepEqual(judgeAge(t1, Number.NaN), { replayed: false, newest: t1.getTime() })
})

test('a signed row lowering what\'s kept or turning the nightly backup off waits for the server\'s word for its saved-at (read F8 round 2 S1); a raise doesn\'t', async () => {
  const { holdBack, hearWord, wordFor, WORD_FRESH_MS } = await import('../src/schedule.ts')
  const had = { nightly: true, timeUtc: '03:15', keep: 14 }
  // Lowered, or off: what it had, until the word comes
  assert.deepEqual(holdBack({ nightly: true, timeUtc: '03:15', keep: 1 }, had), { nightly: true, timeUtc: '03:15', keep: 14, held: true })
  assert.deepEqual(holdBack({ nightly: false, timeUtc: '04:00', keep: 14 }, had), { nightly: true, timeUtc: '03:15', keep: 14, held: true })
  // The old keep-1 row put back where the service had gone by it already: still at least 3 until the word comes
  assert.deepEqual(holdBack({ nightly: true, timeUtc: '03:15', keep: 1 }, { nightly: true, timeUtc: '03:15', keep: 1 }), { nightly: true, timeUtc: '03:15', keep: UNSIGNED_KEEP_MIN, held: true })
  // A raise, a move, nightly on: as the row says
  assert.deepEqual(holdBack({ nightly: true, timeUtc: '05:00', keep: 30 }, had), { nightly: true, timeUtc: '05:00', keep: 30, held: false })
  assert.deepEqual(holdBack({ nightly: true, timeUtc: '05:00', keep: 5 }, { nightly: false, timeUtc: '03:15', keep: 5 }), { nightly: true, timeUtc: '05:00', keep: 5, held: false })
  // Nothing had before: at least 3, the nightly switch as the row says
  assert.deepEqual(holdBack({ nightly: false, timeUtc: '03:15', keep: 2 }, undefined), { nightly: false, timeUtc: '03:15', keep: 3, held: true })
  // The word: a newer saved-at replaces the one heard, the same one is heard afresh, an older one changes nothing
  assert.deepEqual(hearWord(null, 100, 5), { savedAt: 100, at: 5 })
  assert.deepEqual(hearWord({ savedAt: 100, at: 5 }, 200, 9), { savedAt: 200, at: 9 })
  assert.deepEqual(hearWord({ savedAt: 200, at: 9 }, 200, 70), { savedAt: 200, at: 70 })
  assert.deepEqual(hearWord({ savedAt: 200, at: 70 }, 100, 80), { savedAt: 200, at: 70 })
  // For this row's saved-at, and recent; another saved-at, none heard since listening, or ten minutes old: not
  assert.equal(wordFor(200, { savedAt: 200, at: 1000 }, 1000 + WORD_FRESH_MS - 1), true)
  assert.equal(wordFor(200, { savedAt: 200, at: 1000 }, 1000 + WORD_FRESH_MS), false)
  assert.equal(wordFor(100, { savedAt: 200, at: 1000 }, 1001), false)
  assert.equal(wordFor(200, null, 1001), false)
})
