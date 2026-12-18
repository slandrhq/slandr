import { eq } from 'drizzle-orm'
import { tk } from '@slandr/shared'
import { servers, user, type getDb } from '../db/index.js'

type Db = ReturnType<typeof getDb>

/**
 * An 18+ server (0.10.0, F4 fix round 3): nobody joins it before they've said they're 18 or older,
 * whatever the way in (its page's Join, an invite, Discord's list, signing up through an invite). Where a join is
 * refused (its page, an invite's page, Discord's list) the app asks the question and tries again on a yes; every join
 * answers 403 `SAY_ADULT` until then. A bot counts as its owner's business, as everywhere.
 */
export const SAY_ADULT = tk('This server is for people 18 and older. Say you’re 18 or older to join.')
export async function adultOnlyRefuses(db: Db, serverId: string, userId: string) {
  const [s] = await db.select({ ageRestricted: servers.ageRestricted }).from(servers).where(eq(servers.id, serverId)).limit(1)
  if (!s?.ageRestricted) return false
  const [u] = await db.select({ adult: user.adult, isBot: user.isBot }).from(user).where(eq(user.id, userId)).limit(1)
  return !(u && (u.adult === true || u.isBot))
}
