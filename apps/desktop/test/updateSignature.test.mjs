// The signature on the app's update files (0.10.0 K10, src/updateSignature.js): the format, each refusal and its
// reason, the key list's checks and the encrypted key file. Plain Node, with the test keys in fixtures/:
//   node --test apps/desktop/test/updateSignature.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FORMAT, MAX_SIG_BYTES, MAX_YML_BYTES, REASONS, SIGNATURE_AGE, checkKeys, keyId, messageFor, onCurve, publicX, sign, signatureAge, validSignedAt, verify } from '../src/updateSignature.js'
import { keyFileInfo, keysModule, openKey, sealKey, testKeyFile, testKeys } from '../scripts/signing.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixture = JSON.parse(readFileSync(path.join(here, 'fixtures/test-update-keys.json'), 'utf8'))
const keys = testKeys()
const current = openKey(readFileSync(testKeyFile('current'), 'utf8'), fixture.passphrase)
const next = openKey(readFileSync(testKeyFile('next'), 'utf8'), fixture.passphrase)
const yml = fixture.vector.yml
const linuxYml = "version: 0.9.81\nfiles:\n  - url: slandr-test-0.9.81-x86_64.AppImage\n    sha512: AAAA\n    size: 1\npath: slandr-test-0.9.81-x86_64.AppImage\n"
const signedAt = '2026-12-10T18:04:11.000Z'
const good = sign({ file: 'latest.yml', yml, privateKey: current, signedAt })
const envelope = JSON.parse(good)
const resealed = (change) => JSON.stringify({ ...envelope, ...change })

test('the fixed vector: the test key, its message and its signature, so a change to the format shows', () => {
  assert.deepEqual(verify({ file: 'latest.yml', yml, sig: fixture.vector.sig, keys }), { ok: true, signedAt: fixture.vector.signedAt, key: keys[0].id, role: 'current' })
  assert.equal(sign({ file: 'latest.yml', yml, privateKey: current, signedAt: fixture.vector.signedAt }), fixture.vector.sig)
  assert.equal(messageFor({ file: 'latest.yml', signedAt: fixture.vector.signedAt, yml }).toString('utf8'), `slandr-update-signature/1\nfile:latest.yml\nsignedAt:${fixture.vector.signedAt}\n\n${yml}`)
  assert.equal(keyId(current), 'b58bf37a43582787')
})

test('a signed update file verifies, with the key, its role and the time signed; one line under 1 KB', () => {
  assert.deepEqual(verify({ file: 'latest.yml', yml, sig: good, keys }), { ok: true, signedAt, key: keyId(current), role: 'current' })
  assert.deepEqual(verify({ file: 'latest.yml', yml: Buffer.from(yml), sig: Buffer.from(good), keys }).ok, true)
  assert.equal(good.split('\n').length, 2)
  assert.ok(Buffer.byteLength(good) < 300)
  assert.deepEqual(Object.keys(envelope), ['format', 'file', 'signedAt', 'key', 'signature'])
  assert.equal(envelope.format, FORMAT)
})

test('the next key verifies too (rotation); a key id is the SHA-256 of the raw key, 16 hex', () => {
  const sig = sign({ file: 'latest.yml', yml, privateKey: next, signedAt })
  assert.deepEqual(verify({ file: 'latest.yml', yml, sig, keys }), { ok: true, signedAt, key: keyId(next), role: 'next' })
  assert.match(keyId(next), /^[0-9a-f]{16}$/)
  assert.equal(keyId(publicX(next)), keyId(next))
})

test('one flipped byte anywhere in the update file fails: every byte tried', () => {
  const bytes = Buffer.from(yml)
  let refused = 0
  for (let i = 0; i < bytes.length; i++) {
    const changed = Buffer.from(bytes)
    changed[i] ^= 0x01
    const r = verify({ file: 'latest.yml', yml: changed, sig: good, keys })
    if (!r.ok && r.reason === 'bad-signature') refused++
  }
  assert.equal(refused, bytes.length)
})

test('one flipped byte in the signature, the time signed or the file name fails', () => {
  const raw = Buffer.from(envelope.signature, 'base64')
  for (let i = 0; i < raw.length; i++) {
    const changed = Buffer.from(raw)
    changed[i] ^= 0x80
    assert.equal(verify({ file: 'latest.yml', yml, sig: resealed({ signature: changed.toString('base64') }), keys }).reason, 'bad-signature', `signature byte ${i}`)
  }
  assert.equal(verify({ file: 'latest.yml', yml, sig: resealed({ signedAt: '2026-12-10T18:04:12.000Z' }), keys }).reason, 'bad-signature')
  assert.equal(verify({ file: 'latest.yml', yml, sig: resealed({ signedAt: '2027-12-10T18:04:11.000Z' }), keys }).reason, 'bad-signature')
  assert.equal(verify({ file: 'latest.yml', yml, sig: resealed({ signedAt: '2026-12-10T18:04:11Z' }), keys }).reason, 'bad-signature')
  assert.equal(verify({ file: 'latest.yml', yml, sig: resealed({ file: 'latest.ym1' }), keys }).reason, 'wrong-file')
})

test('the Linux envelope on the Windows file, or the reverse, fails as the wrong file', () => {
  const linuxSig = sign({ file: 'latest-linux.yml', yml: linuxYml, privateKey: current, signedAt })
  assert.equal(verify({ file: 'latest.yml', yml: linuxYml, sig: linuxSig, keys }).reason, 'wrong-file')
  assert.equal(verify({ file: 'latest-linux.yml', yml, sig: good, keys }).reason, 'wrong-file')
  // And an envelope that claims the right name over the other file's signature
  assert.equal(verify({ file: 'latest.yml', yml: linuxYml, sig: JSON.stringify({ ...JSON.parse(linuxSig), file: 'latest.yml' }), keys }).reason, 'bad-signature')
  assert.equal(verify({ file: 'latest-linux.yml', yml: linuxYml, sig: linuxSig, keys }).ok, true)
})

test('a key the app doesn\'t pin fails, as does a pinned entry whose id isn\'t its key\'s', () => {
  const { privateKey: stranger } = generateKeyPairSync('ed25519')
  assert.equal(verify({ file: 'latest.yml', yml, sig: sign({ file: 'latest.yml', yml, privateKey: stranger, signedAt }), keys }).reason, 'unknown-key')
  // The stranger's id claimed for a pinned key: the signature is the stranger's, so it can't verify
  assert.equal(verify({ file: 'latest.yml', yml, sig: resealed({ key: keyId(stranger) }), keys }).reason, 'unknown-key')
  // A list that pins the stranger's id with the test key's x (a bad paste) trusts nothing under that id
  assert.equal(verify({ file: 'latest.yml', yml, sig: sign({ file: 'latest.yml', yml, privateKey: stranger, signedAt }), keys: [{ role: 'current', id: keyId(stranger), x: keys[0].x }] }).reason, 'unknown-key')
  assert.equal(verify({ file: 'latest.yml', yml, sig: good, keys: [] }).reason, 'unknown-key')
  assert.equal(verify({ file: 'latest.yml', yml, sig: good, keys: undefined }).reason, 'unknown-key')
  // Another key pinned under the signer's id: the id matches, the key doesn't
  assert.equal(verify({ file: 'latest.yml', yml, sig: good, keys: [{ role: 'current', id: keys[0].id, x: keys[1].x }] }).reason, 'unknown-key')
})

test('a CRLF copy of the update file fails (a copy step that converts line endings)', () => {
  assert.equal(verify({ file: 'latest.yml', yml: yml.replace(/\n/g, '\r\n'), sig: good, keys }).reason, 'bad-signature')
  assert.equal(verify({ file: 'latest.yml', yml: yml.trimEnd(), sig: good, keys }).reason, 'bad-signature')
  assert.equal(verify({ file: 'latest.yml', yml: `\ufeff${yml}`, sig: good, keys }).reason, 'bad-signature')
})

test('no signature, an empty one or one of spaces is unsigned', () => {
  for (const sig of [undefined, null, '', '   \n', Buffer.alloc(0)]) assert.equal(verify({ file: 'latest.yml', yml, sig, keys }).reason, 'unsigned')
})

test('the caps: an envelope over 1 KB and an update file over 64 KB are refused before parsing', () => {
  assert.equal(verify({ file: 'latest.yml', yml, sig: good.trimEnd() + ' '.repeat(MAX_SIG_BYTES), keys }).reason, 'malformed')
  assert.equal(verify({ file: 'latest.yml', yml, sig: good.trimEnd() + ' '.repeat(MAX_SIG_BYTES - Buffer.byteLength(good.trimEnd())), keys }).ok, true)
  const big = yml + '#'.repeat(MAX_YML_BYTES - Buffer.byteLength(yml) + 1)
  assert.equal(verify({ file: 'latest.yml', yml: big, sig: good, keys }).reason, 'malformed')
  assert.throws(() => sign({ file: 'latest.yml', yml: big, privateKey: current, signedAt }), /over 65536/)
  const most = yml + '#'.repeat(MAX_YML_BYTES - Buffer.byteLength(yml))
  assert.equal(verify({ file: 'latest.yml', yml: most, sig: sign({ file: 'latest.yml', yml: most, privateKey: current, signedAt }), keys }).ok, true)
})

test('malformed envelopes: not JSON, not an object, a field more or less, another format, a bad time, a short signature', () => {
  const cases = [
    'not json', '[1,2]', 'null', '"text"', '{}',
    resealed({ extra: 'x' }),
    JSON.stringify({ format: FORMAT, file: 'latest.yml', signedAt, key: envelope.key }),
    resealed({ signedAt: 12 }),
    resealed({ format: 'slandr-update-signature/2' }),
    resealed({ format: 'minisign' }),
    resealed({ signedAt: '2026-02-30T00:00:00.000Z' }),
    resealed({ signedAt: '2026-12-10T18:04:11.000+00:00' }),
    resealed({ signedAt: '2026-12-10 18:04:11Z' }),
    resealed({ signedAt: '2026-12-10T18:04:11.0Z' }),
    resealed({ signedAt: '2026-12-10T25:04:11.000Z' }),
    resealed({ signature: envelope.signature.slice(4) }),
    resealed({ signature: `${envelope.signature.slice(0, -2)}AA` }),
  ]
  for (const sig of cases) assert.equal(verify({ file: 'latest.yml', yml, sig, keys }).reason, 'malformed', sig)
})

test('every refusal is one of the reasons', () => {
  assert.deepEqual([...REASONS].sort(), ['bad-signature', 'malformed', 'unknown-key', 'unsigned', 'wrong-file'])
})

test('times signed: strict ISO 8601 UTC, real dates; the signer won\'t sign a bad time or a file name with a newline', () => {
  assert.equal(validSignedAt('2026-12-10T18:04:11Z'), true)
  assert.equal(validSignedAt('2028-02-29T00:00:00.000Z'), true)
  assert.equal(validSignedAt('2027-02-29T00:00:00.000Z'), false)
  assert.throws(() => sign({ file: 'latest.yml\nsignedAt:x', yml, privateKey: current, signedAt }), /name/)
  assert.throws(() => sign({ file: 'latest.yml', yml, privateKey: current, signedAt: 'yesterday' }), /time/)
  assert.throws(() => sign({ file: 'latest.yml', yml, privateKey: generateKeyPairSync('ed448').privateKey, signedAt }), /Ed25519/)
})

test('a signature\'s age: a warning past 90 days, refused past 120 (K10-D1), and never for one signed in the future', () => {
  const at = Date.parse(signedAt), day = 86400000
  assert.deepEqual(signatureAge(signedAt, at + 89 * day), { days: 89, warn: false, expired: false })
  assert.deepEqual(signatureAge(signedAt, at + 90 * day + 1), { days: 90, warn: true, expired: false })
  assert.deepEqual(signatureAge(signedAt, at + 120 * day), { days: 120, warn: true, expired: false })
  assert.deepEqual(signatureAge(signedAt, at + 120 * day + 1), { days: 120, warn: true, expired: true })
  assert.equal(signatureAge(signedAt, at - 400 * day).expired, false)
  assert.deepEqual(SIGNATURE_AGE, { warnDays: 90, limitDays: 120 })
})

test('the key list: two distinct keys, current and next, ids their keys\', points on the curve; the placeholder is marked', () => {
  assert.deepEqual(checkKeys(keys), { ok: true, placeholder: false, problems: [] })
  const placeholder = checkKeys([{ role: 'current', id: 'PLACEHOLDER', x: 'PLACEHOLDER' }, { role: 'next', id: 'PLACEHOLDER', x: 'PLACEHOLDER' }])
  assert.equal(placeholder.ok, false)
  assert.equal(placeholder.placeholder, true)
  assert.equal(checkKeys([keys[0]]).ok, false)
  assert.equal(checkKeys([...keys, keys[1]]).ok, false)
  assert.equal(checkKeys([keys[0], { ...keys[0], role: 'next' }]).ok, false)
  assert.equal(checkKeys([keys[0], { ...keys[1], role: 'current' }]).ok, false)
  assert.match(checkKeys([keys[0], { ...keys[1], id: keys[0].id }]).problems.join(), /isn't this key's/)
  const offCurve = Buffer.alloc(32); offCurve[0] = 2
  assert.equal(onCurve(offCurve), false)
  assert.match(checkKeys([keys[0], { role: 'next', id: keyId(offCurve), x: offCurve.toString('base64url') }]).problems.join(), /not a point/)
  assert.equal(checkKeys([keys[0], { role: 'next', id: 'x', x: 'short' }]).ok, false)
  assert.equal(checkKeys('nope').ok, false)
  for (let i = 0; i < 50; i++) assert.equal(onCurve(Buffer.from(publicX(generateKeyPairSync('ed25519').publicKey), 'base64url')), true)
})

test('a test build\'s updateKeys.js holds the test keys and passes the checks', async () => {
  const text = keysModule(keys, 'test')
  const loaded = (await import(`data:text/javascript,${encodeURIComponent(text)}`)).UPDATE_KEYS
  assert.deepEqual(loaded, keys)
  assert.equal(checkKeys(loaded).ok, true)
})

test('the key file: opens with its passphrase only; a changed field or a wrong passphrase fails; a PEM isn\'t one', () => {
  const { privateKey } = generateKeyPairSync('ed25519')
  const text = sealKey(privateKey, { name: 'current', passphrase: 'correct horse battery' })
  assert.equal(keyId(openKey(text, 'correct horse battery')), keyId(privateKey))
  assert.doesNotMatch(text, /PRIVATE KEY/)
  assert.deepEqual({ id: keyFileInfo(text).id, x: keyFileInfo(text).x }, { id: keyId(privateKey), x: publicX(privateKey) })
  assert.throws(() => openKey(text, 'correct horse battery '), /passphrase doesn't open/)
  assert.throws(() => openKey(text, ''), /passphrase doesn't open/)
  const file = JSON.parse(text)
  // The public half swapped for another key's: bound to the sealed part, so it doesn't open
  assert.throws(() => openKey(JSON.stringify({ ...file, x: keys[0].x, id: keys[0].id }), 'correct horse battery'), /passphrase doesn't open/)
  assert.throws(() => openKey(JSON.stringify({ ...file, kdf: { ...file.kdf, N: 2 ** 30 } }), 'correct horse battery'), /damaged/)
  // The tag cut short (GCM would check only the bytes it's given; 0.10.0 K6, Semgrep's gcm-no-tag-length): 4 bytes and 15
  for (const bytes of [4, 15]) {
    const tag = Buffer.from(file.tag, 'base64').subarray(0, bytes).toString('base64')
    assert.throws(() => openKey(JSON.stringify({ ...file, tag }), 'correct horse battery'), /passphrase doesn't open/)
  }
  assert.throws(() => openKey(privateKey.export({ format: 'pem', type: 'pkcs8' }), ''), /not an update key/)
  assert.throws(() => openKey(privateKey.export({ format: 'pem', type: 'pkcs8', cipher: 'aes-256-cbc', passphrase: 'x' }), 'x'), /not an update key/)
  assert.equal(keyFileInfo(readFileSync(testKeyFile('current'), 'utf8')).id, keys[0].id)
})
