// What a read or write costs the database, as a count rather than a time (1.0.x, the server indexes): the rows it
// reads from each table, and the plan the planner chooses for each statement it ran. For an oracle (a .ts file a suite
// runs with tsx) that holds its own connection and measures each thing in a transaction of its own, which it rolls back,
// so nothing it adds stays. A count doesn't flake under load as a timing does.
//   const client = new pg.Client(...); await client.connect()
//   const log = statementLog(); const db = drizzle(client, { schema, logger: log.logger })
//   const alone = await measure(client, log, () => run(db))                    // the server alone
//   const crowded = await measure(client, log, () => run(db), {               // and again with other servers' rows,
//     before: () => addOtherServers(client, { likeServerId }), analyze: ['channels'] })  // with the plans of what it ran
//   crowded.reads.byTable.channels - alone.reads.byTable.channels             // a few rows at most, if it finds its rows by index
//   crowded.measuredScans, crowded.chosenScans                                // which index each statement uses
// Compare the tables a check is about, not the total: a table read whole that the check isn't about (another batch's)
// counts whatever other tests running beside it have made or deleted at that moment. And compare within a margin far
// below what a whole read adds, not for equality: planning a statement reads a few rows too (two roles per planning,
// measured with 5,400 uncommitted roles present: the planner looking at an index's ends for its estimates, it seems),
// and how many depends on how the planner searches and on which rows vacuum has marked all-visible, not only on what
// the statement reads. A whole read adds every row added; the plans (`measuredScans`) are the exact guard.
import type pg from 'pg'

export type Reads = { total: number; byTable: Record<string, number> }

/**
 * Settings for the rest of the open transaction under which the counts mean something: no sequential scan where an
 * index can be used (so a read that has an index reads only its own rows, however small the table), and no parallel
 * workers (whose reads count in their own processes, not this connection's: a parallel scan of a whole table showed
 * here as a few dozen rows). Since this lets any index serve, pair each count with the plans (`measure` gives both the
 * plans under these settings and the planner's own choice). Call it first in each transaction: `rowsRead` needs it, and
 * refuses in any other transaction than the one `measuring` was last called in.
 */
export async function measuring(client: pg.Client) {
  await client.query('set local enable_seqscan = off')
  await client.query('set local max_parallel_workers_per_gather = 0')
  written.set(client, { xact: await xact(client), changed: new Map((await counts(client)).map((r) => [r.relname, Number(r.changed)])) })
}
/**
 * Each connection's rows updated or deleted, per table, as `measuring` found them at its transaction's start, and that
 * transaction. Not zero: pg_stat_xact_user_tables holds the connection's counts not yet sent to the statistics, earlier
 * transactions' too, until they're sent (when the connection is next idle, a second to ten after the last time), when
 * they go back to zero.
 * So counts taken in another transaction say nothing of this one's writes: `rowsRead` checks the transaction first.
 */
const written = new WeakMap<pg.Client, { xact: string; changed: Map<string, number> }>()
/** The open transaction's id (one is given it if it hasn't one yet). Outside a transaction, each statement is its own. */
async function xact(client: pg.Client) {
  return (await client.query<{ x: string }>('select txid_current()::text as x')).rows[0].x
}

/** The planner's own choice again, for the rest of the open transaction (`measuring` undone). */
export async function planning(client: pg.Client) {
  await client.query('reset enable_seqscan')
  await client.query('reset max_parallel_workers_per_gather')
}

async function counts(client: pg.Client) {
  const { rows } = await client.query<{ relname: string; n: string; changed: string }>(
    `select relname, (coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0))::text as n,
       (coalesce(n_tup_upd, 0) + coalesce(n_tup_del, 0))::text as changed from pg_stat_xact_user_tables`)
  return rows
}

/**
 * The rows `run` reads from each table: seq_tup_read + idx_tup_fetch of pg_stat_xact_user_tables (this connection's
 * own counts) after it, less before it. `run` must use `client` (or a drizzle over it).
 * Reads made by foreign keys' actions (a delete's cascade, a set null) count, as they're this connection's too.
 *
 * Refuses to count in a transaction `measuring` wasn't called in, and once the transaction has updated or deleted a row
 * since `measuring` (which must come first, at the transaction's start): a row it wrote leaves a version no longer seen, which a bitmap scan still reads and counts (a
 * category's privacy worked out twice in one transaction read 24 rows, then 47). Inserts (addOtherServers) leave none.
 * So each write is measured in a transaction of its own (`measure`), before anything else in it is written.
 */
export async function rowsRead<T>(client: pg.Client, run: () => Promise<T>): Promise<{ reads: Reads; result: T }> {
  const start = written.get(client)
  if (!start || start.xact !== await xact(client)) throw new Error('rowsRead: call measuring(client) first, at the start of this transaction')
  const first = await counts(client)
  const wrote = first.filter((r) => Number(r.changed) > (start.changed.get(r.relname) ?? 0)).map((r) => r.relname)
  if (wrote.length) throw new Error(`rowsRead: this transaction has already updated or deleted rows of ${wrote.join(', ')}; measure in a transaction of its own`)
  const before = new Map(first.map((r) => [r.relname, Number(r.n)]))
  const result = await run()
  const after = await counts(client)
  const byTable: Record<string, number> = {}
  let total = 0
  for (const r of after) {
    const d = Number(r.n) - (before.get(r.relname) ?? 0)
    if (d) byTable[r.relname] = d
    total += d
  }
  return { reads: { total, byTable }, result }
}

export type Statement = { sql: string; params: unknown[] }

/** Records the statements a drizzle makes while `record`'s run is going: pass `logger` to drizzle(client, { logger }). */
export function statementLog() {
  let into: Statement[] | null = null
  return {
    logger: { logQuery(sql: string, params: unknown[]) { into?.push({ sql, params }) } },
    async record<T>(run: () => Promise<T>): Promise<{ result: T; statements: Statement[] }> {
      const statements: Statement[] = []
      into = statements
      try { return { result: await run(), statements } } finally { into = null }
    },
  }
}

export type Measured<T> = { reads: Reads; result: T; statements: Statement[]; measuredScans: StatementScan[]; chosenScans: StatementScan[] }
export type StatementScan = Scan & { statement: number }

/**
 * `run` measured in a transaction of its own, rolled back: `before` first (other servers' rows, say: not counted), then
 * the rows `run` reads under `measuring`; then the plans of each statement `run` made through a drizzle with `log`'s
 * logger, and of `extra` (statements it runs some other way, as a foreign key's action), explained (not run again) with
 * those rows still present: `measuredScans` under `measuring` (the plans the counts came from: which index each read
 * used, and whether any read a table whole through an index with no condition), `chosenScans` under the planner's own
 * choice. `statement` is the statement's place: `run`'s, then `extra`'s.
 *
 * `analyze`: tables whose statistics are taken again after `before`, so that the planner knows what's there, the rows
 * `before` added included. Without it the planner works from whatever the last analysis saw: on a test database where
 * other suites make and delete servers, it once found a channel by its primary key with a sequential scan, as it does
 * only for a table it thinks small. The statistics are undone with the transaction, all but the table's row count in
 * pg_class, which keeps the rolled-back rows until the next vacuum or analysis counts them again. Analysing takes the
 * tables' owner (the role that runs the migrations): as any other role Postgres only warns and skips the table, so
 * `measure` refuses then (`strictly`), rather than count under whatever statistics there are.
 */
export async function measure<T>(client: pg.Client, log: ReturnType<typeof statementLog>, run: () => Promise<T>, {
  before, extra = [], analyze = [],
}: { before?: () => Promise<unknown>; extra?: Statement[]; analyze?: string[] } = {}): Promise<Measured<T>> {
  await client.query('begin')
  try {
    await measuring(client)
    if (before) await before()
    for (const table of analyze) await strictly(client, `analyze ${table}`)
    const { reads, result: { result, statements } } = await rowsRead(client, () => log.record(run))
    const plans = async () => {
      const scans: StatementScan[] = []
      for (const [i, s] of [...statements, ...extra].entries()) {
        const found = await scansOf(client, s.sql, s.params).catch((e: Error) => { throw new Error(`explaining statement ${i} (${s.sql.slice(0, 200)}): ${e.message}`) })
        for (const scan of found) scans.push({ ...scan, statement: i })
      }
      return scans
    }
    const measuredScans = await plans()
    await planning(client)
    return { reads, result, statements, measuredScans, chosenScans: await plans() }
  } finally {
    await client.query('rollback')
  }
}

/**
 * `text` run, refused if Postgres only warned of it (a warning's code is in class 01): `analyze` of a table this role
 * doesn't own warns `permission denied to analyze "channels", skipping it` (Postgres 16) and does nothing.
 */
export async function strictly(client: pg.Client, text: string) {
  const warned: string[] = []
  const heard = (n: { severity?: string; code?: string; message?: string }) => { if (n.severity === 'WARNING' || n.code?.startsWith('01')) warned.push(n.message ?? '') }
  client.on('notice', heard)
  try { await client.query(text) } finally { client.off('notice', heard) }
  if (warned.length) throw new Error(`${text}: Postgres only warned (${warned.join('; ')}). Measure as the role that owns the tables (the one that runs the migrations), or the counts depend on whatever statistics there are`)
}

/**
 * Other servers' rows, inside the open transaction: `servers` servers (each a copy of `likeServerId`'s row, its owner
 * included, but for its id) with `perServer` channels each, a quarter of them in five categories, and `rolesPerServer`
 * roles each (an @everyone at position 0 and the rest above it); and `dms` direct messages (a DM is a channels row with
 * no server). 10,000 channels and 5,400 roles in all by default. Returns how many of each it added.
 */
export async function addOtherServers(client: pg.Client, { likeServerId, servers = 18, perServer = 500, dms = 1_000, rolesPerServer = 300 }: {
  likeServerId: string; servers?: number; perServer?: number; dms?: number; rolesPerServer?: number
}): Promise<{ channels: number; roles: number }> {
  const cols = (await client.query<{ c: string }>(
    `select quote_ident(column_name) as c from information_schema.columns where table_schema = 'public' and table_name = 'servers' and column_name <> 'id' order by ordinal_position`)).rows.map((r) => r.c).join(', ')
  const ids = (await client.query<{ id: string }>(
    `insert into servers (${cols}) select ${cols} from servers s, generate_series(1, $2::int) g where s.id = $1 returning id`, [likeServerId, servers])).rows.map((r) => r.id)
  const cats = (await client.query<{ id: string; server_id: string }>(
    `insert into channels (server_id, name, type, position) select sid, 'other-cat-' || k, 'category', 1000 + k from unnest($1::uuid[]) sid, generate_series(1, 5) k returning id, server_id`, [ids])).rows
  const inCats = Math.floor(perServer / 4) - 5
  await client.query(`insert into channels (server_id, name, type, position, parent_id) select c.server_id, 'other-in-' || g, 'text', g, c.id from unnest($1::uuid[], $2::uuid[]) c(id, server_id), generate_series(1, $3::int) g`,
    [cats.map((c) => c.id), cats.map((c) => c.server_id), Math.ceil(inCats / 5)])
  const have = Number((await client.query<{ n: string }>(`select count(*)::text as n from channels where server_id = any($1::uuid[])`, [ids])).rows[0].n)
  const rest = servers * perServer - have
  if (rest > 0) await client.query(`insert into channels (server_id, name, type, position) select ($1::uuid[])[1 + g % $3::int], 'other-' || g, 'text', 2000 + g from generate_series(1, $2::int) g`, [ids, rest, servers])
  if (dms) await client.query(`insert into channels (name, type, dm_key) select '', 'text', 'other-dm:' || txid_current() || ':' || g from generate_series(1, $1::int) g`, [dms])
  if (rolesPerServer) await client.query(`insert into roles (server_id, name, position) select sid, case when k = 0 then '@everyone' else 'other-role-' || k end, k from unnest($1::uuid[]) sid, generate_series(0, $2::int - 1) k`, [ids, rolesPerServer])
  return { channels: servers * perServer + dms, roles: servers * rolesPerServer }
}

/** `whole`: it reads the table whole, a sequential scan or an index scan with no condition (as a hash join's side). */
export type Scan = { node: string; relation: string; index: string | null; whole: boolean }

/** Every scan in `text`'s plan (EXPLAIN, not run), subplans included: its node, the table, the index it uses, if whole. */
export async function scansOf(client: pg.Client, text: string, params: unknown[] = []): Promise<Scan[]> {
  const { rows } = await client.query<{ 'QUERY PLAN': { Plan: PlanNode }[] }>(`explain (format json) ${text}`, params)
  const out: Scan[] = []
  const walk = (n: PlanNode) => {
    const node = n['Node Type']
    if (n['Relation Name'] || n['Index Name']) out.push({ node, relation: n['Relation Name'] ?? '', index: n['Index Name'] ?? null,
      whole: node === 'Seq Scan' || ((node === 'Index Scan' || node === 'Index Only Scan') && !n['Index Cond']) })
    for (const c of n.Plans ?? []) walk(c)
  }
  walk(rows[0]['QUERY PLAN'][0].Plan)
  return out
}
type PlanNode = { 'Node Type': string; 'Relation Name'?: string; 'Index Name'?: string; 'Index Cond'?: string; Plans?: PlanNode[] }
