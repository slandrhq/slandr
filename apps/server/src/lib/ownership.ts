import { count, eq } from 'drizzle-orm'
import { inEnglish, serverLimit, type Translate } from '@slandr/shared'
import { servers, user, type getDb } from '../db/index.js'
import { getInstanceSettings } from './instance.js'
import { getInstanceAccess } from './instanceAccess.js'
import { entitlement } from './entitlements.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/**
 * How many servers someone may own (null: no limit) and how many they do.
 * With `lock`, their user row is locked until the transaction ends, so two
 * requests at once can't both take the last free slot.
 */
export async function serverAllowance(db: Db | Tx, userId: string, { lock = false } = {}) {
  const query = db.select({ slots: user.serverSlots }).from(user).where(eq(user.id, userId))
  if (lock) await query.for('update')
  const access = await getInstanceAccess(db, userId)
  const { defaultServerSlots } = await getInstanceSettings(db as Db)
  // Their own number, the instance default, or a module's grant (lib/entitlements.ts).
  const { value: slots } = await entitlement(db, 'account.serverSlots', { userId })
  const [{ owned }] = await db.select({ owned: count() }).from(servers).where(eq(servers.ownerId, userId))
  const limit = access ? serverLimit(access, slots, defaultServerSlots) : 0
  // Their rank's name, for the transfer dialog and your own Profile.
  const role = access?.isCreator ? 'Creator' : access?.role?.name ?? 'User'
  return { role, limit, owned, free: limit === null || owned < limit }
}

/** Why someone can't own another server, in words for them. */
export function noSlotMessage(limit: number | null, owned: number, t: Translate = inEnglish) {
  if (limit === 0) return t("Your role can't own servers. Ask an Admin if you'd like to host one.")
  return t("You're using all {{limit}} of your server slots ({{owned}} owned).", { limit, owned })
}
