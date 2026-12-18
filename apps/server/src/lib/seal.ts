import { createCipheriv, createDecipheriv, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, timingSafeEqual, type KeyObject } from 'node:crypto'

/**
 * The server and the backup service (0.9.18, copies off the machine), each with its copy of this file: apps/backup/src
 * /seal.ts and apps/server/src/lib/seal.ts must stay byte for byte alike.
 *
 * Sealing to an X25519 key: X25519 with a key made for this one message, HKDF-SHA256 over the shared secret, then
 * AES-256-GCM, all node:crypto, the job's id bound in (a sealed value moved to another job doesn't open).
 *  - The server seals a bucket's secret key (and a repository key the Creator already has) to the service's own key
 *    (its public half in backup_settings), so no secret sits in clear in Postgres, its WAL or a database dump: the
 *    private half is only in the service's /state.
 *  - The service seals a new repository's password to a key the server made for that one request and holds only in
 *    memory while it waits, so the password crosses the jobs table sealed, and is shown to the Creator once.
 * A sealed value: "v1." and base64url of the sender's one-time public key (32 bytes), the IV (12), the tag (16) and
 * the ciphertext.
 *
 * The link: both hold deploy/.env's BETTER_AUTH_SECRET (the server's env_file; the service reads deploy/.env), and
 * HKDF it into a key for the link between them. The server signs each job it gives the service, and the service
 * signs the public key it publishes, so someone who can write to the database but hasn't that secret can neither
 * queue work for the service (pointing the copies at a bucket of their own) nor swap in a key of their own for the
 * server to seal the Creator's secret to. Someone who has deploy/.env as well has everything anyway: the database's
 * password and every secret the instance has.
 */

const INFO = Buffer.from('slandr backup seal v1')
// A raw X25519 public key wrapped as SPKI DER (the 12 bytes before the key never change)
const SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

export const rawPublic = (key: KeyObject) => (key.export({ format: 'der', type: 'spki' }) as Buffer).subarray(SPKI_PREFIX.length)
const publicFromRaw = (raw: Buffer) => createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' })
const aad = (context: string) => Buffer.concat([INFO, Buffer.from(`\n${context}`)])

function keyFor(shared: Buffer, senderPublic: Buffer, recipientPublic: Buffer) {
  return Buffer.from(hkdfSync('sha256', shared, Buffer.concat([senderPublic, recipientPublic]), INFO, 32))
}

/** Seal `plain` to the X25519 public key `recipient` (raw, base64), for the job `context`. */
export function seal(recipient: string, plain: string, context: string) {
  const to = Buffer.from(recipient, 'base64')
  if (to.length !== 32) throw new Error('not an X25519 public key')
  const once = generateKeyPairSync('x25519')
  const from = rawPublic(once.publicKey)
  const key = keyFor(diffieHellman({ privateKey: once.privateKey, publicKey: publicFromRaw(to) }), from, to)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad(context))
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return `v1.${Buffer.concat([from, iv, cipher.getAuthTag(), body]).toString('base64url')}`
}

/** Open a value sealed to `privateKey` for the job `context`; throws when it was sealed to another key or job, or changed. */
export function open(privateKey: KeyObject, sealed: string, context: string) {
  if (!sealed.startsWith('v1.')) throw new Error('not a sealed value')
  const all = Buffer.from(sealed.slice(3), 'base64url')
  if (all.length < 32 + 12 + 16) throw new Error('not a sealed value')
  const from = all.subarray(0, 32), iv = all.subarray(32, 44), tag = all.subarray(44, 60), body = all.subarray(60)
  const mine = rawPublic(createPublicKey(privateKey))
  const key = keyFor(diffieHellman({ privateKey, publicKey: publicFromRaw(from) }), from, mine)
  // nosemgrep: javascript.node-crypto.security.gcm-no-tag-length.gcm-no-tag-length (the tag is bytes 44-60, the length checked above)
  const decipher = createDecipheriv('aes-256-gcm', key, iv)
  decipher.setAAD(aad(context))
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
}

/** A new key pair: the private half as PKCS#8 PEM (for /state), the public half raw, base64 (for backup_settings). */
export function newKeyPair() {
  const pair = generateKeyPairSync('x25519')
  return { privatePem: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }) as string, publicRaw: rawPublic(pair.publicKey).toString('base64') }
}

export const privateFromPem = (pem: string) => createPrivateKey(pem)

/** A key pair for one request, held only in memory (the server's: the reply with a new repository's password). */
export function oneTimeKeyPair() {
  const pair = generateKeyPairSync('x25519')
  return { privateKey: pair.privateKey, publicRaw: rawPublic(pair.publicKey).toString('base64') }
}

// ---------------------------------------------------------------- the link

/** The link's key, from deploy/.env's BETTER_AUTH_SECRET. */
export const linkKey = (secret: string) => Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), Buffer.alloc(0), Buffer.from('slandr backup link'), 32))

/** JSON with every object's keys in order, so both sides sign the same bytes whatever jsonb did to the order. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(v)
}

const mac = (key: Buffer, text: string) => createHmac('sha256', key).update(text).digest('base64url')
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
// What a job's signature covers: its id, kind and payload, but not the signature itself or the server's "still
// waiting" mark (written while the job runs)
const jobText = (id: string, kind: string, payload: Record<string, unknown>) => {
  const { sig: _sig, waiting: _waiting, ...signed } = payload
  return `job v1\n${id}\n${kind}\n${canonical(signed)}`
}

/** A job's signature (payload.sig). */
export const signJob = (key: Buffer, id: string, kind: string, payload: Record<string, unknown>) => mac(key, jobText(id, kind, payload))
export const jobSigned = (key: Buffer, id: string, kind: string, payload: Record<string, unknown>) =>
  typeof payload.sig === 'string' && same(payload.sig, signJob(key, id, kind, payload))

/** The service's public keys as published: "<X25519 key>.<signature over it and the SSH key>". */
export const signPublic = (key: Buffer, publicKey: string, sshKey: string | null) => `${publicKey}.${mac(key, `public v1\n${publicKey}\n${sshKey ?? ''}`)}`
/** The X25519 key out of what the service published, or null when its signature isn't the link's. */
export function checkedPublic(key: Buffer, published: string | null, sshKey: string | null) {
  if (!published) return null
  const [publicKey] = published.split('.')
  return publicKey && same(published, signPublic(key, publicKey, sshKey)) ? publicKey : null
}

/**
 * The backup schedule (0.10.0, backup_settings.schedule_sig): the server signs what Instance admin saved (the nightly
 * switch, its time, how many are kept, when it was saved), so the service can tell it from a row someone wrote to the
 * database without deploy/.env. Unsigned, the service keeps at least 3 and the server emails the Creators.
 */
export interface ScheduleSigned { nightly: boolean; timeUtc: string; keep: number; savedAt: Date | null }
const scheduleText = (s: ScheduleSigned) => `schedule v1\n${s.nightly}\n${s.timeUtc}\n${s.keep}\n${s.savedAt ? s.savedAt.getTime() : ''}`
export const signSchedule = (key: Buffer, s: ScheduleSigned) => mac(key, scheduleText(s))
export const scheduleSigned = (key: Buffer, s: ScheduleSigned, sig: string | null) => typeof sig === 'string' && same(sig, signSchedule(key, s))

/**
 * The service's word that a signed schedule is older than the newest one it has gone by (0.10.0, read F8 S2, Codex
 * C-SHOULD 1): put back from before, outside Instance admin, its signature still checking. NOTIFY
 * slandr_backup_settings carries "replayed <its saved at, in ms> <this>", so the server emails the Creators for it, and
 * nobody without the link's key can say so of a row.
 */
export const signReplay = (key: Buffer, savedAtMs: number, sig: string) => mac(key, `schedule replayed v1\n${savedAtMs}\n${sig}`)
export const replaySigned = (key: Buffer, savedAtMs: number, sig: string, told: string) => same(told, signReplay(key, savedAtMs, sig))
/**
 * The server's word to the service, as it saves the schedule, of when that was (NOTIFY instance_jobs, "schedule <saved
 * at, in ms> <this>"): the service's mark of the newest one moves on at once, before anyone could put an older row back
 * in its place.
 */
export const signSaved = (key: Buffer, savedAtMs: number) => mac(key, `schedule saved v1\n${savedAtMs}`)
export const savedSigned = (key: Buffer, savedAtMs: number, told: string) => same(told, signSaved(key, savedAtMs))
/**
 * The backup service's word (or its command line's, a person on the machine) of a schedule it signed itself, the first
 * read's or `slandr-backup schedule`'s (NOTIFY slandr_backup_settings, "ask <saved at, in ms> <this>"; 0.10.0, read F8
 * round 2 S1): the server keeps it as the newest saved, when it's newer than the one it keeps, and says it back as its
 * own word. Put back later it changes nothing: the server keeps only a newer one.
 */
export const signOwnSaved = (key: Buffer, savedAtMs: number) => mac(key, `schedule own v1\n${savedAtMs}`)
export const ownSavedSigned = (key: Buffer, savedAtMs: number, told: string) => same(told, signOwnSaved(key, savedAtMs))
