import { and, count, eq, isNull } from 'drizzle-orm'
import { instanceSettings, user, type InstanceSettings, type getDb } from '../db/index.js'
import { config } from '../config.js'
import { noteInstanceLanguages } from './i18n.js'

type Db = ReturnType<typeof getDb>

/**
 * The instance's name: its domain (CLIENT_URL's host, without "www."), not a
 * setting, so an instance can't present itself as another.
 */
export function instanceName() {
  try {
    return new URL(config.CLIENT_URL).hostname.replace(/^www\./, '')
  } catch {
    return 'localhost'
  }
}

/** The instance's settings row (migration 0003 creates it), named for its domain. */
export async function getInstanceSettings(db: Db): Promise<InstanceSettings> {
  const [row] = await db.select().from(instanceSettings).where(eq(instanceSettings.id, 1)).limit(1)
  // Its languages kept where a request's language is decided without a query (0.9.20, lib/i18n.ts)
  if (row) noteInstanceLanguages(row)
  if (row) return { ...row, name: instanceName() }
  // Only reachable if someone deleted the row by hand. Recreate it as not set
  // up only when there are no accounts either, like the migration does.
  const [{ accounts }] = await db.select({ accounts: count() }).from(user)
  const [created] = await db
    .insert(instanceSettings)
    .values({ id: 1, setupCompletedAt: accounts > 0 ? new Date() : null })
    .onConflictDoNothing()
    .returning()
  // Another request recreated it first.
  if (created) noteInstanceLanguages(created)
  return created ? { ...created, name: instanceName() } : await getInstanceSettings(db)
}

/**
 * Claim first-run setup for one sign-up. A conditional UPDATE, so two people
 * racing through the setup screen can't both become Creator.
 */
export async function claimSetup(db: Db) {
  const [claimed] = await db
    .update(instanceSettings)
    // A new instance starts with the built-in sign-up check on (0.10.0 k4c3, K4-D4): here, not in a migration, because
    // migrations run before setup on every database alike; an instance set up before keeps what it has (Off)
    .set({ name: instanceName(), setupCompletedAt: new Date(), signUpCheck: 'altcha', updatedAt: new Date() })
    .where(and(eq(instanceSettings.id, 1), isNull(instanceSettings.setupCompletedAt)))
    .returning({ id: instanceSettings.id })
  return !!claimed
}

/** The setup sign-up failed (e.g. a bad password), so reopen setup. */
export async function releaseSetup(db: Db) {
  await db
    .update(instanceSettings)
    .set({ setupCompletedAt: null, updatedAt: new Date() })
    .where(eq(instanceSettings.id, 1))
}
