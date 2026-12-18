// Rotating the root secret (0.10.0, S97): with the earlier one in BETTER_AUTH_PREVIOUS_SECRETS, everything sealed or
// signed under it is still read (stored secrets, Better Auth's sealing of two-step sign-in, ban-evasion signals, the
// backup service's signatures), and everything new is written under the current one; with it gone, none of it is. And
// the logs' cleaning takes each earlier secret out on its own.
//   pnpm --filter @slandr/server test:unit
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import { symmetricEncrypt } from 'better-auth/crypto'

const OLD = 'old-root-secret-for-unit-tests-only-0000000000'
const NEW = 'new-root-secret-for-unit-tests-only-1111111111'
const GONE = 'another-secret-nobody-lists-here-2222222222222'
// Only read (config.ts), never connected to; this file runs in a process of its own
process.env.DATABASE_URL ??= 'postgresql://unit:unit@localhost:5432/unit'
process.env.BETTER_AUTH_SECRET = NEW
process.env.BETTER_AUTH_PREVIOUS_SECRETS = ` ${OLD} ,${NEW},${OLD}`
// Rotated a minute ago: signatures under the earlier secret are still taken (for 15 minutes)
const ROTATED = Math.floor(Date.now() / 1000) - 60
process.env.BETTER_AUTH_ROTATED_AT = String(ROTATED)
const { config } = await import('../../src/config.ts')
const { decryptSecret, encryptSecret, openSecret, openSealed, rootSecrets, signingSecrets } = await import('../../src/lib/secrets.ts')
const { signal, signalForms } = await import('../../src/lib/evasion.ts')
const { cleanLine } = await import('../../src/lib/logClean.ts')
const { problemsOf } = await import('../../src/lib/hostHealth.ts')
const { linkKey, signPublic, signSchedule } = await import('../../src/lib/seal.ts')
const { servicePublicKey, scheduleIsSigned } = await import('../../src/lib/backups.ts')

/** lib/secrets.ts's sealing, under a secret of our choosing (as an instance with that secret wrote it). */
function sealUnder(secret, plain, purpose) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(hkdfSync('sha256', secret, 'slandr', purpose, 32)), iv)
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
}

test('BETTER_AUTH_PREVIOUS_SECRETS: each earlier secret once, trimmed, never the current one; the current one first', () => {
  assert.deepEqual(config.BETTER_AUTH_PREVIOUS_SECRETS, [OLD])
  assert.deepEqual(rootSecrets(), [NEW, OLD])
})

test('a stored secret sealed under the earlier secret is read, and said to be (the start writes it again); one under a secret not listed is not', () => {
  const old = sealUnder(OLD, 'smtp-password-123', 'smtp')
  assert.equal(decryptSecret(old, 'smtp'), 'smtp-password-123')
  assert.deepEqual(openSecret(old, 'smtp'), { plain: 'smtp-password-123', earlier: true })
  assert.equal(decryptSecret(sealUnder(GONE, 'smtp-password-123', 'smtp'), 'smtp'), null)
  // Under another purpose's key: not read
  assert.equal(decryptSecret(old, 'sign-in-provider'), null)
  // Written now: under the current secret
  const fresh = encryptSecret('smtp-password-456', 'smtp')
  assert.deepEqual(openSecret(fresh, 'smtp'), { plain: 'smtp-password-456', earlier: false })
})

test('Better Auth\'s sealing (two-step sign-in\'s secret, providers\' tokens) under the earlier secret is opened; under one not listed, not', async () => {
  const totp = 'JBSWY3DPEHPK3PXP'
  assert.deepEqual(await openSealed(await symmetricEncrypt({ key: OLD, data: totp })), { plain: totp, earlier: true })
  assert.deepEqual(await openSealed(await symmetricEncrypt({ key: NEW, data: totp })), { plain: totp, earlier: false })
  assert.equal(await openSealed(await symmetricEncrypt({ key: GONE, data: totp })), null)
})

test('a ban-evasion signal kept under the earlier secret still matches: its forms are the current one\'s first, then the earlier one\'s', () => {
  const underOld = createHmac('sha256', Buffer.from(hkdfSync('sha256', OLD, 'slandr', 'ban-signals', 32))).update('email:ivo@example.com').digest('base64url')
  const forms = signalForms('email', 'ivo@example.com')
  assert.equal(forms.length, 2)
  assert.equal(forms[0], signal('email', 'ivo@example.com'))
  assert.equal(forms[1], underOld)
  assert.notEqual(signal('email', 'ivo@example.com'), underOld)
})

test('the backup service\'s published key and the schedule, signed under the earlier secret\'s link key, still check; under one not listed, not', () => {
  const pub = 'cHVibGljLWtleS1mb3ItdW5pdC10ZXN0cy0wMDAwMDA='
  const settings = (o) => ({ servicePublicKey: null, serviceSshKey: null, nightly: true, timeUtc: '03:15', keep: 7, scheduleSavedAt: new Date('2026-11-06T12:00:00Z'), scheduleSig: null, ...o })
  assert.equal(servicePublicKey(settings({ servicePublicKey: signPublic(linkKey(OLD), pub, null) })), pub)
  assert.equal(servicePublicKey(settings({ servicePublicKey: signPublic(linkKey(NEW), pub, null) })), pub)
  assert.equal(servicePublicKey(settings({ servicePublicKey: signPublic(linkKey(GONE), pub, null) })), null)
  const signable = { nightly: true, timeUtc: '03:15', keep: 7, savedAt: new Date('2026-11-06T12:00:00Z') }
  assert.equal(scheduleIsSigned(settings({ scheduleSig: signSchedule(linkKey(OLD), signable) })), true)
  assert.equal(scheduleIsSigned(settings({ scheduleSig: signSchedule(linkKey(GONE), signable) })), false)
})

test('signatures under the earlier secret are taken only in the 15 minutes after the rotation; sealed values for as long as it\'s listed', () => {
  assert.equal(config.BETTER_AUTH_ROTATED_AT, ROTATED)
  assert.deepEqual(signingSecrets(), [NEW, OLD])
  assert.deepEqual(signingSecrets((ROTATED + 15 * 60) * 1000), [NEW])
  assert.deepEqual(signingSecrets((ROTATED - 3600) * 1000), [NEW])
  // (a value sealed under it is still read then: the start writes it again, and a database writer gains nothing by it)
  assert.deepEqual(rootSecrets(), [NEW, OLD])
})

test('the logs\' cleaning takes each earlier secret out on its own, not only the whole list', () => {
  assert.equal(cleanLine(`failed with ${OLD} in it`), 'failed with ‹secret› in it')
  assert.equal(cleanLine(`and ${NEW}`), 'and ‹secret›')
})

test('Health: values still under an earlier secret are a problem with their count; none, no problem', () => {
  const view = { helper: 'missing', answeredAt: null, services: [], certificate: null, memory: { machine: null, server: { used: 1, limit: null } } }
  assert.deepEqual(problemsOf(view, [], new Set(), 3), [{ kind: 'earlier-secret', count: 3 }])
  assert.deepEqual(problemsOf(view, [], new Set(), 0), [])
})
