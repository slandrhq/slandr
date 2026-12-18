// The signature on the app's update files (0.10.0 K10). Each update file the updater reads (latest.yml on Windows,
// latest-linux.yml on Linux) has a small detached envelope beside it, `<file>.sig`, one line of JSON:
//
//   {"format":"slandr-update-signature/1","file":"latest.yml","signedAt":"2026-12-10T18:04:11.000Z","key":"<id>","signature":"<base64>"}
//
// The signed bytes are the format line, the file's name and the time signed, a blank line, and then the update file's
// bytes exactly as electron-builder wrote them (nothing is re-serialised: the verifier rebuilds the message from the
// bytes it fetched). The file's name stops a Windows file being served as the Linux one; the format line stops a
// signature over anything else being reused. Signing the update file covers the packages because it holds their
// sha512, which electron-updater checks on download. Ed25519 through node:crypto, no dependency.
//
// scripts/upload.mjs signs (with a key from scripts/update-key.mjs); the updater verifies against src/updateKeys.js.
// Plain functions, no Electron, so `node --test` runs them.
import { createHash, createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto'

export const FORMAT = 'slandr-update-signature/1'
/** The largest envelope and update file the verifier reads; anything bigger is refused before it is parsed. */
export const MAX_SIG_BYTES = 1024
export const MAX_YML_BYTES = 64 * 1024
/**
 * How old a signature may be (decided 2026-11-06, K10-D1): This computer warns past `warnDays`, and the
 * updater refuses one older than `limitDays`, so a feed frozen by whoever holds the folder stops being taken. Measured
 * against the computer's clock; `upload.mjs --resign` refreshes the time on a quiet stretch.
 */
export const SIGNATURE_AGE = Object.freeze({ warnDays: 90, limitDays: 120 })
/** The refusals, for the log and the state the pages see. */
export const REASONS = Object.freeze(['unsigned', 'bad-signature', 'wrong-file', 'unknown-key', 'malformed'])

const SIGNED_AT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const SIGNATURE = /^[A-Za-z0-9+/]{86}==$/
const RAW_KEY = /^[A-Za-z0-9_-]{43}$/
const ENVELOPE_KEYS = ['format', 'file', 'signedAt', 'key', 'signature']
const DAY = 24 * 60 * 60 * 1000

const bytes = (value) => (Buffer.isBuffer(value) ? value : value instanceof Uint8Array ? Buffer.from(value) : typeof value === 'string' ? Buffer.from(value, 'utf8') : null)

/** A strict ISO 8601 UTC time that is a real date (no 30 February). */
export function validSignedAt(value) {
  if (typeof value !== 'string' || !SIGNED_AT.test(value)) return false
  const time = Date.parse(value)
  return Number.isFinite(time) && new Date(time).toISOString() === (value.length === 20 ? `${value.slice(0, 19)}.000Z` : value)
}

/** The raw 32-byte Ed25519 public key, from a KeyObject (public or private), the base64url `x` or the bytes. */
function rawKey(key) {
  if (typeof key === 'string') {
    if (!RAW_KEY.test(key)) throw new Error('not a base64url Ed25519 public key')
    return Buffer.from(key, 'base64url')
  }
  if (Buffer.isBuffer(key) || key instanceof Uint8Array) {
    if (key.length !== 32) throw new Error('an Ed25519 public key is 32 bytes')
    return Buffer.from(key)
  }
  const pub = key?.type === 'private' ? createPublicKey(key) : key
  if (pub?.asymmetricKeyType !== 'ed25519') throw new Error('not an Ed25519 key')
  return Buffer.from(pub.export({ format: 'jwk' }).x, 'base64url')
}

/** The base64url raw public key (`x` in updateKeys.js) of a KeyObject. */
export const publicX = (key) => rawKey(key).toString('base64url')

/** A key's id: the first 16 hex characters of the SHA-256 of the raw 32-byte public key. */
export const keyId = (key) => createHash('sha256').update(rawKey(key)).digest('hex').slice(0, 16)

/** The bytes a signature covers. */
export function messageFor({ file, signedAt, yml }) {
  if (typeof file !== 'string' || !FILE_NAME.test(file)) throw new Error(`not an update file's name: ${JSON.stringify(file)}`)
  if (!validSignedAt(signedAt)) throw new Error(`not a time signed: ${JSON.stringify(signedAt)}`)
  const body = bytes(yml)
  if (!body) throw new Error('the update file must be bytes or a string')
  return Buffer.concat([Buffer.from(`${FORMAT}\nfile:${file}\nsignedAt:${signedAt}\n\n`, 'utf8'), body])
}

/** The envelope for `<file>.sig`: one line of JSON and a newline. `privateKey` is an Ed25519 KeyObject. */
export function sign({ file, yml, privateKey, signedAt = new Date().toISOString() }) {
  if (privateKey?.type !== 'private' || privateKey.asymmetricKeyType !== 'ed25519') throw new Error('signing needs an Ed25519 private key')
  const body = bytes(yml)
  if (!body || body.length > MAX_YML_BYTES) throw new Error(`the update file is over ${MAX_YML_BYTES} bytes`)
  const signature = edSign(null, messageFor({ file, signedAt, yml: body }), privateKey).toString('base64')
  return `${JSON.stringify({ format: FORMAT, file, signedAt, key: keyId(privateKey), signature })}\n`
}

const publicKeyOf = (x) => createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' })
const refuse = (reason, detail) => ({ ok: false, reason, detail })

/**
 * Checks `<file>.sig` (`sig`, bytes or a string; missing or empty is `unsigned`) against the update file's bytes
 * (`yml`) and the pinned keys (`keys`, updateKeys.js's entries). `{ ok: true, signedAt, key, role }` or
 * `{ ok: false, reason, detail }`, `reason` one of REASONS.
 */
export function verify({ file, yml, sig, keys }) {
  const envelope = sig == null ? null : bytes(sig)
  if (envelope == null || !envelope.toString('utf8').trim()) return refuse('unsigned', `no ${file}.sig`)
  if (envelope.length > MAX_SIG_BYTES) return refuse('malformed', `${file}.sig is over ${MAX_SIG_BYTES} bytes`)
  const body = bytes(yml)
  if (!body) return refuse('malformed', `no ${file}`)
  if (body.length > MAX_YML_BYTES) return refuse('malformed', `${file} is over ${MAX_YML_BYTES} bytes`)
  let parsed
  try { parsed = JSON.parse(envelope.toString('utf8')) } catch { return refuse('malformed', `${file}.sig isn't JSON`) }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return refuse('malformed', `${file}.sig isn't an envelope`)
  const names = Object.keys(parsed)
  if (names.length !== ENVELOPE_KEYS.length || !ENVELOPE_KEYS.every((k) => typeof parsed[k] === 'string')) return refuse('malformed', `${file}.sig doesn't have exactly ${ENVELOPE_KEYS.join(', ')}`)
  if (parsed.format !== FORMAT) return refuse('malformed', `${file}.sig is ${JSON.stringify(parsed.format).slice(0, 60)}, not ${FORMAT}`)
  if (parsed.file !== file) return refuse('wrong-file', `${file}.sig is for ${JSON.stringify(parsed.file).slice(0, 80)}`)
  if (!validSignedAt(parsed.signedAt)) return refuse('malformed', `${file}.sig's time signed isn't one`)
  if (!SIGNATURE.test(parsed.signature)) return refuse('malformed', `${file}.sig's signature isn't 64 bytes of base64`)
  const pinned = (Array.isArray(keys) ? keys : []).find((k) => k && k.id === parsed.key && RAW_KEY.test(k.x ?? '') && keyId(k.x) === k.id)
  if (!pinned) return refuse('unknown-key', `${file}.sig is signed with key ${JSON.stringify(parsed.key).slice(0, 40)}, which this app doesn't trust`)
  let good
  try { good = edVerify(null, messageFor({ file, signedAt: parsed.signedAt, yml: body }), publicKeyOf(pinned.x), Buffer.from(parsed.signature, 'base64')) } catch { good = false }
  if (!good) return refuse('bad-signature', `${file}.sig doesn't match ${file}`)
  return { ok: true, signedAt: parsed.signedAt, key: pinned.id, role: pinned.role }
}

/** A signature's age in whole days by `now` (negative when signed in the future), and whether it is past each limit. */
export function signatureAge(signedAt, now = Date.now()) {
  const ms = now - Date.parse(signedAt)
  const days = Math.floor(ms / DAY)
  return { days, warn: ms > SIGNATURE_AGE.warnDays * DAY, expired: ms > SIGNATURE_AGE.limitDays * DAY }
}

// Ed25519's curve, for checking that a pinned key is a point on it (RFC 8032 §5.1.3)
const P = 2n ** 255n - 19n
const mod = (a) => ((a % P) + P) % P
const power = (base, exp) => { let r = 1n, b = mod(base), e = exp; while (e > 0n) { if (e & 1n) r = mod(r * b); b = mod(b * b); e >>= 1n } return r }
const D = mod(-121665n * power(121666n, P - 2n))
const SQRT_M1 = power(2n, (P - 1n) / 4n)

/** Whether 32 bytes decode to a point on Ed25519. */
export function onCurve(raw) {
  if (raw.length !== 32) return false
  const sign = raw[31] >> 7
  let y = 0n
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? raw[i] & 0x7f : raw[i])
  if (y >= P) return false
  const u = mod(y * y - 1n), v = mod(D * y * y + 1n)
  let x = mod(u * power(v, 3n) * power(u * power(v, 7n), (P - 5n) / 8n))
  const vx2 = mod(v * x * x)
  if (vx2 !== u) {
    if (vx2 !== mod(-u)) return false
    x = mod(x * SQRT_M1)
  }
  return !(x === 0n && sign === 1)
}

/** The placeholder updateKeys.js holds until the key ceremony. */
export const PLACEHOLDER = 'PLACEHOLDER'

/**
 * Whether a list of pinned keys is usable: exactly two, one `current` and one `next`, distinct, each id the id of its
 * key, each key a point on the curve. `{ ok, placeholder, problems }`; the marked placeholder is `placeholder: true`.
 */
export function checkKeys(keys) {
  const problems = []
  if (!Array.isArray(keys)) return { ok: false, placeholder: false, problems: ['not a list'] }
  const placeholder = keys.some((k) => k?.x === PLACEHOLDER || k?.id === PLACEHOLDER)
  if (keys.length !== 2) problems.push(`${keys.length} keys, not two`)
  const roles = keys.map((k) => k?.role).sort().join(',')
  if (roles !== 'current,next') problems.push(`roles ${roles || 'none'}, not current and next`)
  if (!placeholder) {
    for (const k of keys) {
      if (!RAW_KEY.test(k?.x ?? '')) { problems.push(`${k?.role}: x isn't a base64url 32-byte key`); continue }
      if (keyId(k.x) !== k.id) problems.push(`${k.role}: the id isn't this key's (${keyId(k.x)})`)
      if (!onCurve(Buffer.from(k.x, 'base64url'))) problems.push(`${k.role}: not a point on Ed25519`)
    }
    if (new Set(keys.map((k) => k?.id)).size !== keys.length || new Set(keys.map((k) => k?.x)).size !== keys.length) problems.push('the keys aren\'t distinct')
  }
  return { ok: !placeholder && !problems.length, placeholder, problems }
}
