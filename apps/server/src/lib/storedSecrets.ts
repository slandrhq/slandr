import { and, eq, gt, isNotNull } from 'drizzle-orm'
import { instanceSettings, mailServerProposals, outgoingWebhooks, serverArchives, signInProviders, type getDb } from '../db/index.js'
import { decryptSecret } from './secrets.js'
import { SMTP_SECRET } from './mailer.js'
import { PROVIDER_SECRET } from './signInProviders.js'
import { klipyKeyPurpose } from './klipy.js'
import { twitchSecretPurpose } from './twitch.js'
import { VAPID_SECRET } from './push.js'
import { OUTGOING_SECRET } from './outgoing.js'
import { DISCORD_IMPORT_SECRET } from './archiveImport.js'
import { SIGN_UP_CHECK_SECRET } from './signUpCheck.js'

type Db = ReturnType<typeof getDb>

/**
 * Every secret kept in the database, opened once as the server starts (0.10.0, K1d), so lib/logClean.ts takes each out of
 * the lines it cleans (Health's Recent errors, the host helper's logs, problem reports) before anything here has used it:
 * one saved on another node, or before a restart, is otherwise known only from its first use. Opening is all it does
 * (lib/secrets.ts registers what it opens). Returns how many it read.
 */
let learned = false
/** Whether the stored secrets were read once in this process (0.10.0 K9, fix round 1: a support report needs them). */
export const storedSecretsLearned = () => learned

export async function learnStoredSecrets(db: Db): Promise<number> {
  const [s] = await db.select({
    smtp: instanceSettings.smtpPassword, klipy: instanceSettings.klipyKey, twitch: instanceSettings.twitchClientSecret, vapid: instanceSettings.vapidPrivateKey,
    signUpCheck: instanceSettings.signUpCheckSecret,
  }).from(instanceSettings).where(eq(instanceSettings.id, 1)).limit(1)
  const sealed: [string | null | undefined, string][] = [[s?.smtp, SMTP_SECRET], [s?.klipy, klipyKeyPurpose], [s?.twitch, twitchSecretPurpose], [s?.vapid, VAPID_SECRET],
    [s?.signUpCheck, SIGN_UP_CHECK_SECRET]]
  // (a mail server proposed and waiting for the Creator's answer carries its password too)
  for (const m of await db.select({ secret: mailServerProposals.smtpPassword }).from(mailServerProposals)) sealed.push([m.secret, SMTP_SECRET])
  for (const p of await db.select({ secret: signInProviders.clientSecret }).from(signInProviders)) sealed.push([p.secret, PROVIDER_SECRET])
  for (const h of await db.select({ secret: outgoingWebhooks.secret }).from(outgoingWebhooks)) sealed.push([h.secret, OUTGOING_SECRET])
  // (a Discord import's token lives a day: only the ones still able to run)
  const live = await db.select({ secret: serverArchives.sourceSecret }).from(serverArchives)
    .where(and(isNotNull(serverArchives.sourceSecret), gt(serverArchives.expiresAt, new Date())))
  for (const a of live) sealed.push([a.secret, DISCORD_IMPORT_SECRET])
  let n = 0
  for (const [value, purpose] of sealed) if (value && decryptSecret(value, purpose)) n++
  learned = true
  return n
}
