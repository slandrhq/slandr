import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { symmetricDecrypt } from 'better-auth/crypto'
import { config } from '../config.js'
import { knownSecret } from './logClean.js'

// Secrets stored in the database (the SMTP password) are encrypted with a
// key derived from BETTER_AUTH_SECRET, so there's no extra env var to keep.
// Changing BETTER_AUTH_SECRET by hand makes them unreadable: they have to be
// entered again. deploy/slandr rotate-secret (0.10.0, S97) keeps the old one in
// BETTER_AUTH_PREVIOUS_SECRETS instead, so they're still read, and written again
// under the new one as the server starts (lib/rootSecret.ts).
// (a key of its own for each purpose: also what the sign-up check signs its challenges with, lib/signUpCheck.ts)
export const derivedKey = (purpose: string, secret: string = config.BETTER_AUTH_SECRET) => Buffer.from(hkdfSync('sha256', secret, 'slandr', purpose, 32))
const key = derivedKey

/** The instance's secret, then each earlier one still listed (BETTER_AUTH_PREVIOUS_SECRETS): what reads and checks try, in order. */
export const rootSecrets = () => [config.BETTER_AUTH_SECRET, ...config.BETTER_AUTH_PREVIOUS_SECRETS]

/**
 * How long after a rotation a signature under an earlier secret is still taken (0.10.0, S97): a job is signed to run
 * within 10 minutes, a helper's request within 5. Sealed values are read under an earlier secret for as long as it's
 * listed (the server's start writes them again); a signature, which lets its holder ask the backup service or the
 * helper to act, only this long, so a leaked secret left listed can't be used to sign.
 */
export const SIGNATURE_GRACE_S = 15 * 60
/** The secrets a signature is checked under now: the current one, and the earlier ones only within the grace after the rotation. */
export const signingSecrets = (now = Date.now()) => {
  const at = config.BETTER_AUTH_ROTATED_AT
  return at !== undefined && now / 1000 >= at - 60 && now / 1000 < at + SIGNATURE_GRACE_S ? rootSecrets() : [config.BETTER_AUTH_SECRET]
}

/** AES-256-GCM, stored as base64 of iv | tag | ciphertext. */
// (every value sealed or opened here is also one lib/logClean.ts takes out of the lines it cleans, 0.10.0)
export function encryptSecret(plain: string, purpose: string) {
  knownSecret(plain)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(purpose), iv)
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
}

function openWith(raw: Buffer, purpose: string, secret: string) {
  try {
    // nosemgrep: javascript.node-crypto.security.gcm-no-tag-length.gcm-no-tag-length (the tag is bytes 12-28; openSecret refuses anything shorter than 28 bytes)
    const decipher = createDecipheriv('aes-256-gcm', key(purpose, secret), raw.subarray(0, 12))
    decipher.setAuthTag(raw.subarray(12, 28))
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

/**
 * The plain text, and whether it was sealed under an earlier secret (one still in BETTER_AUTH_PREVIOUS_SECRETS); null
 * if no secret this instance has opens it (e.g. the secret was changed by hand).
 */
export function openSecret(stored: string | null, purpose: string): { plain: string; earlier: boolean } | null {
  if (!stored) return null
  const raw = Buffer.from(stored, 'base64')
  if (raw.length < 28) return null
  const secrets = rootSecrets()
  for (let i = 0; i < secrets.length; i++) {
    const plain = openWith(raw, purpose, secrets[i])
    if (plain === null) continue
    knownSecret(plain)
    return { plain, earlier: i > 0 }
  }
  return null
}

/** The plain text, or null if it can't be read (e.g. the secret changed). */
export function decryptSecret(stored: string | null, purpose: string): string | null {
  return openSecret(stored, purpose)?.plain ?? null
}

/** Better Auth's own sealing (a bare hex payload under the secret itself), opened under the current secret or an earlier one. */
export async function openSealed(data: string): Promise<{ plain: string; earlier: boolean } | null> {
  const secrets = rootSecrets()
  for (let i = 0; i < secrets.length; i++) {
    try {
      return { plain: await symmetricDecrypt({ key: secrets[i], data }), earlier: i > 0 }
    } catch { /* not this one */ }
  }
  return null
}
