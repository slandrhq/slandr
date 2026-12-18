import { eq } from 'drizzle-orm'
import type { EmailVerificationMode } from '@slandr/shared'
import { servers, user, type getDb, type InstanceSettings } from '../db/index.js'
import { getInstanceSettings } from './instance.js'
import { tk } from '@slandr/shared'

type Db = ReturnType<typeof getDb>

export const VERIFY_TO_POST = tk('Confirm your email to post here.')
export const VERIFY_TO_CREATE = tk('Confirm your email to create a server.')

/** The verification setting that counts right now: always 'off' while email is. */
export function verificationMode(s: InstanceSettings): EmailVerificationMode {
  return s.emailEnabled ? (s.emailVerification as EmailVerificationMode) : 'off'
}

/**
 * Whether this account must confirm its email before posting in this
 * server (6.4): at 'everywhere' in every server, at 'servers' only in
 * servers that switched it on. Everyone, Admins and the Creator included.
 */
export async function mustVerifyToPost(db: Db, userId: string, serverId: string | null) {
  const mode = verificationMode(await getInstanceSettings(db))
  if (mode === 'off') return false
  // A direct message: only when it's required everywhere.
  if (!serverId) {
    if (mode !== 'everywhere') return false
    const [row] = await db.select({ verified: user.emailVerified }).from(user).where(eq(user.id, userId)).limit(1)
    return !row?.verified
  }
  const [row] = await db
    .select({ verified: user.emailVerified, serverRequires: servers.requireVerifiedEmail })
    .from(user)
    .innerJoin(servers, eq(servers.id, serverId))
    .where(eq(user.id, userId))
    .limit(1)
  if (!row || row.verified) return false
  return mode === 'everywhere' || row.serverRequires
}

/** At 'everywhere', creating a server needs a confirmed email too. */
export async function mustVerifyToCreate(db: Db, userId: string) {
  if (verificationMode(await getInstanceSettings(db)) !== 'everywhere') return false
  const [row] = await db.select({ verified: user.emailVerified }).from(user).where(eq(user.id, userId)).limit(1)
  return !row?.verified
}
