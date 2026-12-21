// channel-indexes' other half (1.0.x, migration 0184): the server's own reads of a server's channels, a category's and
// a server's roles, run against the same database as the API on one connection, each measured in a transaction of its
// own that is rolled back (rows-read.ts): as rows read with the server alone, and again with other servers' channels,
// roles and DMs added, and then the plan the planner chooses for each statement it ran, with those still present.
// Sequential scans and parallel workers are off for the counts (measuring), so a read that has an index to use reads only
// its own rows; the plans are the planner's own choice.
//   apps/server/node_modules/.bin/tsx test/integration/channel-indexes.oracle.ts < question.json   (from apps/server)
// Then rows-read.ts's own refusals tried (rowsRead's in a transaction measuring wasn't called in, and Postgres only
// warning, as it does when analyze is run by a role that doesn't own the table). Prints one line, ORACLE <json>.
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import { channelPermissionsOf, getServerAccess } from '../../src/lib/access.ts'
import { channelListQuery } from '../../src/lib/channelList.ts'
import { everyoneRoleId, refreshPrivacy, seenByWholeServer } from '../../src/lib/overrides.ts'
import { schema, type getDb } from '../../src/db/index.ts'
import { addOtherServers, measure, measuring, rowsRead, statementLog, strictly, type Measured } from './rows-read.ts'

const input = JSON.parse(readFileSync(0, 'utf8')) as {
  databaseUrl: string; serverId: string; ownerId: string; memberId: string; categories: [string, string]; channelId: string
}
const client = new pg.Client({ connectionString: input.databaseUrl })
await client.connect()
const log = statementLog()
const db = drizzle(client, { schema, logger: log.logger }) as unknown as ReturnType<typeof getDb>
let added: { channels: number; roles: number } | undefined
const crowd = async () => { added = await addOtherServers(client, { likeServerId: input.serverId }) }

/** The channel list as the route reads it for one person: the list, then what they may do in each. */
function list(userId: string) {
  return async () => {
    const access = (await getServerAccess(db, userId, input.serverId))!
    const rows = await channelListQuery(db, access, userId, input.serverId)
    await channelPermissionsOf(db, userId, input.serverId, access, rows)
    return rows.length
  }
}
/** A category's privacy worked out again (lib/overrides.ts: its @everyone's override, the category and its synced channels). */
const privacy = (categoryId: string) => () => refreshPrivacy(db, categoryId)
/** A category's deletion (its channels let go by the foreign key, parent_id set null). */
const deleting = (categoryId: string) => async () => (await db.delete(schema.channels).where(eq(schema.channels.id, categoryId))).rowCount
/** The foreign key's own statement on a category's deletion, which EXPLAIN of the delete doesn't show: as Postgres runs it. */
const setNull = (categoryId: string) => ({ sql: 'update only "public"."channels" set "parent_id" = null where $1::uuid operator(pg_catalog.=) "parent_id"', params: [categoryId] })
/** A server's @everyone, as each message sent finds it (who hears of the message) and as a channel's privacy does. */
async function everyone() {
  const [c] = await db.select({ id: schema.channels.id, serverId: schema.channels.serverId, parentId: schema.channels.parentId, permissionsSynced: schema.channels.permissionsSynced })
    .from(schema.channels).where(eq(schema.channels.id, input.channelId))
  return { channel: c, run: async () => ({ everyone: await everyoneRoleId(db, input.serverId), whole: await seenByWholeServer(db, { ...c, serverId: c.serverId! }) }) }
}

/**
 * rows-read.ts refusing where its counts would mean nothing, each in transactions rolled back: 'refused', or what it did.
 * `earlier`: rowsRead in a transaction measuring wasn't called in (it was, in the one before). `laterUpdate`: measuring
 * after updates, in a transaction of its own; those counts sent to the statistics as it ends (so the connection's own
 * counts start again from zero, as they do whenever it's idle a while); then an update and rowsRead in a new one. `warning`: a
 * statement Postgres only warns of, as analyze of a table this role doesn't own.
 */
async function refusals() {
  const tried = async (run: () => Promise<unknown>) => { try { return `did ${JSON.stringify(await run())}` } catch (e) { return /measuring\(client\) first|only warned/.test((e as Error).message) ? 'refused' : `failed: ${(e as Error).message}` } }
  const read = () => rowsRead(client, () => client.query('select count(*) from channels where server_id = $1', [input.serverId])).then((r) => r.reads.byTable)
  const touch = () => client.query('update channels set name = name where id = $1', [input.channelId])
  const out: Record<string, string> = {}
  await client.query('begin'); await measuring(client); await client.query('rollback')
  await client.query('begin'); out.earlier = await tried(read); await client.query('rollback')
  await client.query('begin'); for (let i = 0; i < 3; i++) await touch()
  await measuring(client); await client.query('select pg_stat_force_next_flush()'); await client.query('rollback')
  await client.query('begin'); await touch(); out.laterUpdate = await tried(read); await client.query('rollback')
  out.warning = await tried(() => strictly(client, `do $$ begin raise warning 'permission denied to analyze "channels", skipping it'; end $$`))
  return out
}

// The planner told what's there each time (rows-read.ts, measure): the tables the checks are about
const analyze = ['channels', 'roles']
const brief = <T>(m: Measured<T>, plans = false) => ({ reads: m.reads, result: m.result, ...(plans ? { measuredScans: m.measuredScans, chosenScans: m.chosenScans, statements: m.statements.length } : {}) })
const out: Record<string, unknown> = {}
try {
  // Each in a transaction of its own; the writes each on their own category, identical to the other
  const ev = await everyone()
  for (const [name, run, crowdedRun = run, extra] of [
    ['owner', list(input.ownerId)],
    ['member', list(input.memberId)],
    ['privacy', privacy(input.categories[0]), privacy(input.categories[1])],
    ['deleting', deleting(input.categories[0]), deleting(input.categories[1]), [setNull(input.categories[1])]],
    ['everyone', ev.run],
  ] as [string, () => Promise<unknown>, (() => Promise<unknown>)?, { sql: string; params: unknown[] }[]?][]) {
    const alone = await measure(client, log, run, { analyze })
    const crowded = await measure(client, log, crowdedRun, { before: crowd, extra, analyze })
    out[name] = { alone: brief(alone, true), crowded: brief(crowded, true) }
  }
  out.added = added
  out.refusals = await refusals()
} finally {
  await client.query('rollback').catch(() => {})
  await client.end()
}
console.log(`ORACLE ${JSON.stringify(out, (_k, v) => typeof v === 'bigint' ? v.toString() : v)}`)
