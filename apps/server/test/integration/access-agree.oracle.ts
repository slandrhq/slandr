// access-agree's other half (0.10.0, K2 A1): the server's own access code (src/lib/access.ts), run against the same
// database as the API, asked every question the suite compares. For each person and each channel: getChannelAccess
// and what can() says of every bit; and each copy of the rules for lists: visibleChannelsSql, visibleChannelsInSql over
// memberAccesses, channelPermissionsOf and channelPermissionsIn, channelViewers, membersSeeing, and the rooms
// channelAudience tells of a channel (0.10.0 F9a: the server's room only when seenByWholeServer). For someone who hasn't
// said they're 18, an age-restricted channel is asked again as if they had (inside a transaction rolled back), so the
// suite can hold the rest of the answer to the same rules. Starts no sweep, socket or Redis; closes its pool.
//   apps/server/node_modules/.bin/tsx test/integration/access-agree.oracle.ts < question.json   (from apps/server)
// Prints one line, ORACLE <json>; bits as decimal strings.
import { readFileSync } from 'node:fs'
import { and, eq, sql } from 'drizzle-orm'
import { Permissions } from '@slandr/shared'
import { channelModerators, channels, closeDb, getDb, user } from '../../src/db/index.ts'
import {
  can, channelPermissionsIn, channelPermissionsOf, channelViewers, getChannelAccess, getServerAccess, memberAccesses, membersSeeing,
  visibleChannelsInSql, visibleChannelsSql, type ChannelAccess,
} from '../../src/lib/access.ts'
import { seenByWholeServer, viewRestricted } from '../../src/lib/overrides.ts'
import { channelAudience } from '../../src/lib/channelEvents.ts'

const input = JSON.parse(readFileSync(0, 'utf8')) as { serverId: string; people: string[]; channels: string[]; dms: string[]; members: string[] }
const db = getDb()
const BITS = Object.values(Permissions)
const mask = (a: ChannelAccess | null) => (a ? BITS.filter((b) => can(a, b)).reduce((x, b) => x | b, 0n) : null)
const str = (b: bigint | null | undefined) => (b === null || b === undefined ? null : b.toString())

const list = await db.select({ id: channels.id, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced, ageRestricted: channels.ageRestricted, type: channels.type })
  .from(channels).where(eq(channels.serverId, input.serverId))
const aged = list.filter((c) => c.ageRestricted).map((c) => c.id)

class Rollback extends Error {}
/** getChannelAccess as if they'd said they're 18: the answer inside a transaction that is rolled back. */
async function asAdult(userId: string, channelId: string) {
  let got: ChannelAccess | null = null
  await db.transaction(async (tx) => {
    await tx.update(user).set({ adult: true }).where(eq(user.id, userId))
    got = await getChannelAccess(tx as unknown as typeof db, userId, channelId)
    throw new Rollback()
  }).catch((err) => { if (!(err instanceof Rollback)) throw err })
  return got
}

const out: Record<string, unknown> = { people: {}, viewers: {}, seeing: [] }
for (const userId of input.people) {
  const access = await getServerAccess(db, userId, input.serverId)
  const accesses = await memberAccesses(db, userId)
  const visible = access ? (await db.select({ id: channels.id }).from(channels).where(visibleChannelsSql(access, userId, input.serverId))).map((r) => r.id) : []
  const visibleIn = (await db.select({ id: channels.id }).from(channels).where(and(eq(channels.serverId, input.serverId), visibleChannelsInSql(accesses, userId)))).map((r) => r.id)
  const mods = new Set((await db.select({ id: channelModerators.channelId }).from(channelModerators).where(eq(channelModerators.userId, userId))).map((r) => r.id))
  const rows = list.map((c) => ({ ...c, moderator: mods.has(c.id) }))
  const of = access ? await channelPermissionsOf(db, userId, input.serverId, access, rows) : new Map<string, bigint>()
  const inn = await channelPermissionsIn(db, userId, accesses, rows.map((c) => ({ ...c, serverId: input.serverId })))
  // …and as their callers ask them (round 1's read): a list without the categories (lib/held's), and each channel alone,
  // so a lookup that only finds rows because the category happened to be in the list shows
  const noCategories = await channelPermissionsIn(db, userId, accesses, rows.filter((c) => c.type !== 'category').map((c) => ({ ...c, serverId: input.serverId })))
  const alone = async (c: (typeof rows)[number]) => ({
    of: access ? (await channelPermissionsOf(db, userId, input.serverId, access, [c])).get(c.id) : undefined,
    in: (await channelPermissionsIn(db, userId, accesses, [{ ...c, serverId: input.serverId }])).get(c.id),
  })
  const each: Record<string, unknown> = {}
  for (const channelId of [...input.channels, ...input.dms]) {
    const a = await getChannelAccess(db, userId, channelId)
    const adult = !a && aged.includes(channelId) ? await asAdult(userId, channelId) : undefined
    each[channelId] = {
      access: a !== null, bits: str(mask(a)), moderator: a?.moderator ?? null,
      ...(adult !== undefined && { asAdult: adult !== null, asAdultBits: str(mask(adult)) }),
      of: str(of.get(channelId)), in: str(inn.get(channelId)),
      ...await (async () => {
        const c = rows.find((r) => r.id === channelId)
        if (!c) return {}
        const one = await alone(c)
        return { ofAlone: str(one.of), inAlone: str(one.in), ...(c.type !== 'category' && { inNoCategories: str(noCategories.get(channelId)) }) }
      })(),
    }
  }
  ;(out.people as Record<string, unknown>)[userId] = {
    // (what the channel list and search ask server-wide first: View channel, and for search Read history)
    server: access ? { isOwner: access.isOwner, adminView: access.adminView ?? null, permissions: str(access.permissions), withheld: str(access.withheld),
      sees: can(access, Permissions.VIEW_CHANNEL), reads: can(access, Permissions.READ_HISTORY) } : null,
    member: accesses.has(input.serverId), visible, visibleIn, channels: each,
  }
}
for (const channelId of [...input.channels, ...input.dms]) (out.viewers as Record<string, string[]>)[channelId] = await channelViewers(db, channelId)
out.seeing = [...await membersSeeing(db, input.serverId, input.members, input.channels)]
// Whether anyone's View channel is denied in each (channelViewers and the member list ask every member only then)
out.restricted = Object.fromEntries(await Promise.all(list.map(async (c) => [c.id, await viewRestricted(db, c)])))
// …and whether every member sees it (only then is its audience the server's room), and that audience (channelAudience
// reads only the database for a channel's own events)
out.whole = Object.fromEntries(await Promise.all(list.map(async (c) => [c.id, await seenByWholeServer(db, { ...c, serverId: input.serverId })])))
out.audience = Object.fromEntries(await Promise.all(list.map(async (c) => [c.id, await channelAudience({ db } as never, { id: c.id, serverId: input.serverId })])))
out.adults = (await db.execute<{ id: string }>(sql`select id from "user" where id = any(${`{${input.people.join(',')}}`}::text[]) and (adult is true or is_bot)`)).rows.map((r) => r.id)
console.log(`ORACLE ${JSON.stringify(out)}`)
await closeDb()
