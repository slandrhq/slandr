import { symmetricEncrypt } from 'better-auth/crypto'
import { and, eq, isNotNull, sql } from 'drizzle-orm'
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core'
import { config } from '../config.js'
import { account, backupSettings, instanceSettings, mailServerProposals, outgoingWebhooks, serverArchives, signInProviders, twoFactor, type getDb } from '../db/index.js'
import { encryptSecret, openSealed, openSecret, signingSecrets } from './secrets.js'
import { SMTP_SECRET } from './mailer.js'
import { PROVIDER_SECRET } from './signInProviders.js'
import { klipyKeyPurpose } from './klipy.js'
import { twitchSecretPurpose } from './twitch.js'
import { VAPID_SECRET } from './push.js'
import { OUTGOING_SECRET } from './outgoing.js'
import { DISCORD_IMPORT_SECRET } from './archiveImport.js'
import { SIGN_UP_CHECK_SECRET } from './signUpCheck.js'
import { linkKey, scheduleSigned, signSchedule } from './seal.js'

type Db = ReturnType<typeof getDb>

/**
 * Rotating the root secret (0.10.0, S97). Everything Slandr keeps sealed or signed comes from BETTER_AUTH_SECRET; with
 * the earlier ones listed in BETTER_AUTH_PREVIOUS_SECRETS (deploy/slandr rotate-secret writes it), what's read tries the
 * current secret and then each earlier one, what's written uses the current one, and, as the server starts (before it
 * listens), one pass writes again under the current secret everything it read under an earlier one:
 *  - the stored secrets lib/storedSecrets.ts lists (the mail password and a proposed one, sign-in providers' client
 *    secrets, Klipy's key, Twitch's secret, the push key, the sign-up check's provider secret, outgoing webhooks' signing secrets, Discord imports' tokens);
 *  - what Better Auth seals with the secret: each two-step sign-in's authenticator secret and backup codes, and the
 *    tokens sign-in providers hand over (account.access_token, refresh_token, and id_token, lib/idTokens.ts);
 *  - the backup schedule's signature (backup_settings.schedule_sig).
 * Each write is made only if the value is still the one read, so two servers starting at once (or a person saving a
 * setting meanwhile) can't undo each other; the pass also holds a lock for its length. A signature under an earlier
 * secret (jobs for the backup service, the host helper's requests, the backup service's published key, which it signs
 * again every half minute, and the schedule) counts only in the 15 minutes after the rotation (lib/secrets.ts's
 * signingSecrets), so a leaked secret left listed can't sign; a device's known-device pass and ban-evasion signals are
 * checked under each for as long as it's listed. Sessions
 * are Better Auth's, signed with the current secret alone (Better Auth 1.7.7 checks a cookie against one), so a
 * rotation signs everyone out once.
 */

const RESEAL_LOCK = 0x51a9d97

/** Better Auth's sealing as it writes it (lib/auth.ts gives it the current secret, as a string: a bare hex payload). */
const sealCurrent = (plain: string) => symmetricEncrypt({ key: config.BETTER_AUTH_SECRET, data: plain })

// A value Better Auth sealed: hex, and an even number of digits (a provider's token kept as it came is neither, or a JWT)
const SEALED_HEX = /^(?:[0-9a-f]{2})+$/i

type Column = { table: PgTable; id: PgColumn; value: PgColumn; open: (v: string) => Promise<{ plain: string; earlier: boolean } | null>; seal: (plain: string) => Promise<string> | string; where?: ReturnType<typeof and> }

const aes = (purpose: string) => ({
  open: async (v: string) => openSecret(v, purpose),
  seal: (plain: string) => encryptSecret(plain, purpose),
})
const betterAuth = {
  open: async (v: string) => (SEALED_HEX.test(v) ? openSealed(v) : null),
  seal: sealCurrent,
}

/** Every column holding something sealed with the secret, and how it's opened and sealed again. */
const COLUMNS = (): Column[] => [
  { table: instanceSettings, id: instanceSettings.id, value: instanceSettings.smtpPassword, ...aes(SMTP_SECRET) },
  { table: instanceSettings, id: instanceSettings.id, value: instanceSettings.klipyKey, ...aes(klipyKeyPurpose) },
  { table: instanceSettings, id: instanceSettings.id, value: instanceSettings.twitchClientSecret, ...aes(twitchSecretPurpose) },
  { table: instanceSettings, id: instanceSettings.id, value: instanceSettings.vapidPrivateKey, ...aes(VAPID_SECRET) },
  { table: instanceSettings, id: instanceSettings.id, value: instanceSettings.signUpCheckSecret, ...aes(SIGN_UP_CHECK_SECRET) },
  { table: mailServerProposals, id: mailServerProposals.slot, value: mailServerProposals.smtpPassword, ...aes(SMTP_SECRET) },
  { table: signInProviders, id: signInProviders.id, value: signInProviders.clientSecret, ...aes(PROVIDER_SECRET) },
  { table: outgoingWebhooks, id: outgoingWebhooks.id, value: outgoingWebhooks.secret, ...aes(OUTGOING_SECRET) },
  { table: serverArchives, id: serverArchives.id, value: serverArchives.sourceSecret, ...aes(DISCORD_IMPORT_SECRET) },
  { table: twoFactor, id: twoFactor.id, value: twoFactor.secret, ...betterAuth },
  { table: twoFactor, id: twoFactor.id, value: twoFactor.backupCodes, ...betterAuth },
  { table: account, id: account.id, value: account.accessToken, ...betterAuth },
  { table: account, id: account.id, value: account.refreshToken, ...betterAuth },
  { table: account, id: account.id, value: account.idToken, ...betterAuth },
]

export interface Resealed {
  /** Values written again under the current secret */
  resealed: number
  /** Values still under an earlier secret (read under one, not yet written again: a write that failed, or `write` off) */
  earlier: number
}

async function walk(db: Db, write: boolean): Promise<Resealed> {
  const out: Resealed = { resealed: 0, earlier: 0 }
  for (const c of COLUMNS()) {
    const rows = await db.select({ id: c.id, value: c.value }).from(c.table).where(isNotNull(c.value)) as { id: string | number; value: string }[]
    for (const row of rows) {
      const opened = await c.open(row.value)
      if (!opened?.earlier) continue
      if (!write) { out.earlier++; continue }
      const sealed = await c.seal(opened.plain)
      // Only if it's still the one read: a save meanwhile wrote one of its own, under the current secret
      const done = await db.execute(sql`update ${c.table} set ${sql.identifier(c.value.name)} = ${sealed} where ${c.id} = ${row.id} and ${c.value} = ${row.value}`)
      if (done.rowCount) out.resealed++
    }
  }
  // The backup schedule's signature (0.10.0, slice 4): signed again under the current link key when it's an earlier one's
  const [b] = await db.select().from(backupSettings).where(eq(backupSettings.id, 1)).limit(1)
  if (b?.scheduleSig) {
    const signable = { nightly: b.nightly, timeUtc: b.timeUtc, keep: b.keep, savedAt: b.scheduleSavedAt }
    // (only in the grace after the rotation: a signature under a secret left listed is never made good later)
    const [current, ...earlier] = signingSecrets().map(linkKey)
    if (!scheduleSigned(current, signable, b.scheduleSig) && earlier.some((k) => scheduleSigned(k, signable, b.scheduleSig))) {
      if (!write) out.earlier++
      else {
        const done = await db.update(backupSettings).set({ scheduleSig: signSchedule(current, signable) })
          .where(and(eq(backupSettings.id, 1), eq(backupSettings.scheduleSig, b.scheduleSig), eq(backupSettings.keep, b.keep),
            eq(backupSettings.nightly, b.nightly), eq(backupSettings.timeUtc, b.timeUtc))).returning({ id: backupSettings.id })
        if (done.length) out.resealed++
      }
    }
  }
  return out
}

/**
 * As the server starts, with earlier secrets listed: everything read under one is written again under the current
 * secret. Nothing to do (no database work) when none is listed. Returns how many it wrote, and how many are left.
 */
export async function resealUnderCurrent(db: Db): Promise<Resealed> {
  if (!config.BETTER_AUTH_PREVIOUS_SECRETS.length) return { resealed: 0, earlier: 0 }
  return db.transaction(async (tx) => {
    // One server at a time (two starting together would each write the same values again)
    await tx.execute(sql`select pg_advisory_xact_lock(${RESEAL_LOCK})`)
    return walk(tx as unknown as Db, true)
  })
}

/** How many values are still under an earlier secret (Health's line, and rotate-secret's wait): 0 with none listed. */
export async function stillUnderEarlier(db: Db): Promise<number> {
  if (!config.BETTER_AUTH_PREVIOUS_SECRETS.length) return 0
  return (await walk(db, false)).earlier
}
