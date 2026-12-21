import type { FastifyInstance } from 'fastify'
import { and, eq, sql } from 'drizzle-orm'
import { SocketEvents } from '@slandr/shared'
import { channels, LOCK_TIMEOUT_SECONDS } from '../db/index.js'
import { serverRoom } from '../socket/handlers/presence.js'
import { filesGoing, removeAttachmentsIn, removeFilesGone, type FilesGoing } from './attachments.js'
import { auditServer } from './audit.js'
import { channelRoom } from './channelEvents.js'
import { EMPTIED_FIRST, HANGING_LEFT, ROUNDS_MOST } from './channelLinks.js'
import { deleteImage } from './media.js'
import { channelGoing, forgetOutgoing, outgoing, type GoneChannel } from './outgoing.js'
import { textArray } from './storageRefs.js'
import { Turns } from './turns.js'
import { endInvites, endInvitesIn, isCallChannel, tellInvitesEnded, voiceChannelDeleted, type InvitesEnded } from './voice.js'

// ------------------------------------------------------------------
// Deleting a channel that isn't a category (1.0.1). Its row takes everything that names it along (the database's
// cascade), which for 100,000 messages takes 5 to 17 s, and for 300,000 more than the 30 s a statement is given. So what
// can grow (lib/channelLinks.ts) is deleted first, some at a time, and the channel has two steps, each one transaction:
//  1. The first decides. A channel with little in it goes in it, whole.
//  2. With more in it, the audit log says "started deleting". Then, some at a time, each batch a transaction of its own:
//     its call's invitations end; its files go from storage; pages; held messages; forwards from it let go of;
//     messages, newest first (so a reply goes before what it answers); the rest that names it let go of; its webhooks;
//     and invitations and files again, for what came since. People may still post in it until it's gone, and what they
//     post goes too.
//  3. The last step deletes the row with what little came since, and writes "deleted" in the audit log. More than a
//     little: step 2 again, and another last step. Whoever asked may have lost their access since, or closed the app:
//     it's finished all the same.
//
// The order of the locks, in the first and last step alike (`step`):
//  a. `emptyingIn`, shared: a server's deletion takes the same rows in another order, so it holds this alone
//     (`noEmptying`) and the two never run at once. Asked for and not waited for: while a server's deletion holds it or
//     waits for it, the step gives its connection back and asks again, so the server waits for what's under way only.
//  b. The server's row, lightly (`for key share`). The audit entry needs it at the end, while a role's deletion holds it
//     and then writes the channels: taken after the channel's, each would hold what the other waits for.
//  c. The channel's row, alone. A message being sent holds it (its foreign key), so this waits for those on their way and
//     holds off new ones: nothing is put in between the count and the delete.
// A change of permissions may take some of the same rows in another order still: a step Postgres ends for that, or that
// waited too long, starts again. A batch takes (a) only: it writes no audit entry.
//
// Once the row is gone, the members, the outgoing webhooks and the call are told before anything that can fail.
// A process that stops on the way, or a database error, leaves the channel with its older messages and without its
// files: deleting it again finishes it. An error is in the audit log ("stopped") with how many messages had gone, and
// the members' apps read their channel lists again.
//
// One batch at a time in a process, the servers' owners taking turns (lib/turns.ts), so many deletions at once hold one
// connection between their steps, and a long one keeps another waiting for a batch, not for all of it. A second request
// for a channel joins the first in the same process; from another process, both empty it and one of them deletes the row.
// ------------------------------------------------------------------

/** Messages (and held messages) deleted in one batch: each brings its replies, reactions, files' rows and the rest */
const CLEAR_BATCH = 1_000
// A page goes with its versions and everyone's place in it
const PAGES_AT_ONCE = 20
/** Rows let go of in one batch: forwards from the channel, invites to it and the rest that only name it */
const LET_GO_BATCH = 5_000
// A batch that takes longer than this is tried again at half the size, so another owner's deletion waits this long for
// it at most; one of a single row has the usual 30 s. A row somebody holds is waited for this long, then the batch goes
// round again, and the deletion gives up after so many in a row
const BATCH_MS = 3_000
const BATCH_LOCK_MS = 2_000
const LOCKED_TRIES = 15
// A first or last step, the same
const STEP_TRIES = 10
/** An answer after this long, whatever is left: the deletion goes on (a proxy in front gives up at 60 s) */
export const DELETION_ANSWER_MS = 20_000

/** How long a batch waits outside its turn while the server itself is being deleted */
export const SERVER_GOING_MS = 500

type Db = FastifyInstance['db']
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

const emptyingIn = (serverId: string) => sql`hashtextextended('server-emptying:' || ${serverId}::uuid::text, 0)`
/**
 * No channel of this server is being deleted until this transaction ends: before the server is. Waited for as long as it
 * takes, as the server's files are gone by now and giving up would leave it without them. That's one batch or step at
 * most (each has a limit of its own, and none begins while this waits), as long as whoever asks has `onlyDeletion`
 * first: another deletion of the same server holds this with no limit at all.
 */
export async function noEmptying(tx: Tx, serverId: string) {
  await tx.execute(sql`select set_config('lock_timeout', '0', true)`)
  await tx.execute(sql`select pg_advisory_xact_lock(${emptyingIn(serverId)})`)
  await tx.execute(sql.raw(`select set_config('lock_timeout', '${LOCK_TIMEOUT_SECONDS}s', true)`))
}

/**
 * Whether this transaction is the only one deleting this server, until it ends. Asked for and not waited for: the other
 * has no time limit, and each that waited for it would hold a connection meanwhile.
 */
export async function onlyDeletion(tx: Tx, serverId: string) {
  const { rows: [{ ours }] } = await tx.execute<{ ours: boolean }>(sql`select pg_try_advisory_xact_lock(hashtextextended('server-deleting:' || ${serverId}::uuid::text, 0)) as ours`)
  return ours
}

/** A first or last step: the shared lock, the server's row, then what `run` takes (the channel's first) */
async function step<T>(db: Db, serverId: string, run: (tx: Tx) => Promise<T>): Promise<T> {
  for (let failed = 0; ;) {
    try {
      const done = await db.transaction(async (tx) => {
        await tx.execute(sql.raw(`select set_config('lock_timeout', '${BATCH_LOCK_MS}ms', true)`))
        const { rows: [{ ours }] } = await tx.execute<{ ours: boolean }>(sql`select pg_try_advisory_xact_lock_shared(${emptyingIn(serverId)}) as ours`)
        if (!ours) return null
        await tx.execute(sql`select 1 from servers where id = ${serverId}::uuid for key share`)
        return { it: await run(tx) }
      })
      if (done) return done.it
      // (the server is going, and this with it; if that fails, this goes on)
      await new Promise((go) => setTimeout(go, SERVER_GOING_MS))
    } catch (err) {
      if (!heldUp(err) || ++failed >= STEP_TRIES) throw err
    }
  }
}

export type DeletedChannel = { id: string; name: string | null; type: string }
/** `gone`: deleted, and everyone told. `missing`: no such channel (already deleted). `deleting`: still at it after
 *  DELETION_ANSWER_MS, and it goes on. `stopped`: an error on the way; `messages` had gone by then */
export type Deletion = { state: 'gone' } | { state: 'missing' } | { state: 'deleting' } | { state: 'stopped'; messages: number }

const turns = new Turns()
// The channels being emptied in this process: a second request for one waits for the first
const emptying = new Map<string, Promise<Deletion>>()

/** Deletes a channel that isn't a category, tells everyone, and writes it in the audit log */
export async function deleteChannel(fastify: FastifyInstance, serverId: string, channelId: string, actorId: string): Promise<Deletion> {
  const key = channelId.toLowerCase()
  const under = emptying.get(key)
  if (under) {
    const then = await answered(under)
    return then.state === 'gone' ? { state: 'missing' } : then
  }
  // (in the map before anything is waited for: a second request for it joins this one)
  const all = begin(fastify, serverId, channelId, actorId).finally(() => emptying.delete(key))
  emptying.set(key, all)
  const answer = await answered(all)
  // (a first step still waiting when whoever asked was answered: nothing was changed, and only the log can say so)
  if (answer.state === 'deleting') all.catch((err) => fastify.log.error({ err, channelId, serverId }, 'deleting a channel failed before it began'))
  return answer
}

/** Step 1, then the rest. Fails only before anything was changed */
async function begin(fastify: FastifyInstance, serverId: string, channelId: string, actorId: string): Promise<Deletion> {
  const first = await step(fastify.db, serverId, async (tx) => {
    const channel = await held(tx, serverId, channelId)
    if (!channel) return { state: 'missing' as const }
    const by = await actorIn(tx, actorId)
    if (await littleIn(tx, channelId)) return { state: 'gone' as const, gone: await removeRow(tx, serverId, channel, by) }
    await auditServer(tx, { ...by, serverId, category: 'servers', action: 'channel.deleting', details: { ...by.details, channel: channel.name } })
    const { rows } = await tx.execute<{ owner: string }>(sql`select owner_id::text as owner from servers where id = ${serverId}::uuid`)
    return { state: 'emptying' as const, channel, owner: rows[0].owner, by }
  })
  if (first.state === 'missing') return first
  if (first.state === 'gone') {
    await tellChannelGone(fastify, serverId, first.gone)
    return { state: 'gone' }
  }
  return empty(fastify, serverId, first.channel, first.owner, first.by)
}

/** What came of it, or `deleting` after DELETION_ANSWER_MS */
const answered = async (rest: Promise<Deletion>) => {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<Deletion>((done) => { timer = setTimeout(() => done({ state: 'deleting' }), DELETION_ANSWER_MS) })
  try { return await Promise.race([rest, late]) } finally { clearTimeout(timer) }
}

/** Steps 2 and 3. Never throws: an error is said in the log and in the audit log, and `stopped` */
async function empty(fastify: FastifyInstance, serverId: string, channel: DeletedChannel, owner: string, by: Actor): Promise<Deletion> {
  const { db } = fastify
  let messages = 0
  try {
    const inTurn: InTurn = (piece) => turns.take(owner, channel.id, piece)
    for (let round = 1; ; round++) {
      await clear(fastify, serverId, channel, inTurn, (n) => { messages += n })
      const last = await step(db, serverId, async (tx) => {
        const now = await held(tx, serverId, channel.id)
        // (gone meanwhile: its server deleted, or another process finished it)
        if (!now) return { state: 'missing' as const }
        if (!(await littleIn(tx, channel.id, round))) return { state: 'more' as const }
        return { state: 'gone' as const, gone: await removeRow(tx, serverId, now, await actorIn(tx, by.actorId, by)) }
      })
      if (last.state === 'missing') return last
      if (last.state === 'gone') {
        await tellChannelGone(fastify, serverId, last.gone)
        return { state: 'gone' }
      }
    }
  } catch (err) {
    fastify.log.error({ err, channelId: channel.id, serverId, messages }, 'deleting a channel stopped on the way')
    void sayStopped(fastify, serverId, channel, by, messages)
    return { state: 'stopped', messages }
  }
}

// ------------------------------------------------------------------ in a step

/** The channel, its row held to the end of the transaction: nothing that names it can be added meanwhile */
async function held(tx: Tx, serverId: string, channelId: string): Promise<DeletedChannel | undefined> {
  const [channel] = await tx.select({ id: channels.id, name: channels.name, type: channels.type }).from(channels)
    .where(and(eq(channels.id, channelId), eq(channels.serverId, serverId))).for('update').limit(1)
  return channel
}

/** Who an entry names: their id only while the account is there, their name as it was when they asked */
type Actor = { actorId: string | null; details: { actorName?: string } }
// (held so the account stays until the entry is written; one being deleted this moment, or held for another reason, is
// passed over, not waited for: the entry has the name alone)
async function actorIn(tx: Tx, id: string | null, was?: Actor): Promise<Actor> {
  if (!id) return { actorId: null, details: was?.details ?? {} }
  const { rows: ours } = await tx.execute(sql`select 1 from "user" where id = ${id} for key share skip locked`)
  const { rows: [named] } = was ? { rows: [] } : await tx.execute<{ name: string }>(sql`select name from "user" where id = ${id}`)
  return { actorId: ours.length ? id : null, details: was?.details ?? (named ? { actorName: named.name } : {}) }
}

/**
 * Whether so little is left in a channel that its row may take it along (lib/channelLinks.ts has the numbers).
 * Each count stops one past its number, so the question costs little however much there is. Each `round` of emptying
 * allows that much more, up to ten times: people who go on posting as fast as it's emptied can't keep it from ending.
 */
async function littleIn(tx: Tx, channelId: string, round = 1) {
  const times = Math.min(round, ROUNDS_MOST), hanging = HANGING_LEFT * times
  const counts = sql.join(Object.entries(EMPTIED_FIRST).map(([link, { left }]) => {
    const [table, column] = link.split('.')
    return sql`(select count(*) from (select 1 from ${sql.identifier(table)} where ${sql.identifier(column)} = ${channelId}::uuid limit ${left * times + 1}) x) <= ${left * times}`
  }), sql` and `)
  const { rows: [{ little }] } = await tx.execute<{ little: boolean }>(sql`select ${counts} as little`)
  if (!little) return false
  const { rows: ids } = await tx.execute<{ id: string }>(sql`select id from messages where channel_id = ${channelId}::uuid`)
  const { rows: pages } = await tx.execute<{ id: string }>(sql`select id from pages where channel_id = ${channelId}::uuid`)
  if (!ids.length && !pages.length) return true
  const of = sql`(${sql.join(ids.length ? ids.map(({ id }) => sql`${id}::uuid`) : [sql`null::uuid`], sql`, `)})`
  const ofPages = sql`(${sql.join(pages.length ? pages.map(({ id }) => sql`${id}::uuid`) : [sql`null::uuid`], sql`, `)})`
  const { rows: [{ n }] } = await tx.execute<{ n: number }>(sql`select count(*)::int as n from (
    (select 1 from message_reactions where message_id in ${of} limit ${hanging + 1})
    union all (select 1 from poll_votes v join polls p on p.id = v.poll_id where p.message_id in ${of} limit ${hanging + 1})
    union all (select 1 from thread_reads where parent_id in ${of} limit ${hanging + 1})
    union all (select 1 from thread_follows where parent_id in ${of} limit ${hanging + 1})
    union all (select 1 from message_forwards where source_message_id in ${of} limit ${hanging + 1})
    union all (select 1 from page_versions where page_id in ${ofPages} limit ${hanging + 1})
    union all (select 1 from page_reads where page_id in ${ofPages} limit ${hanging + 1})
    union all (select 1 from reports where message_id in ${of} limit ${hanging + 1})) x`)
  return n <= hanging
}

/** A channel whose row has gone: what it was, and who's still to be told and what's still to be removed */
export type GoneRow = { channel: DeletedChannel; hooks: GoneChannel; invites?: InvitesEnded; files?: FilesGoing }
async function removeRow(tx: Tx, serverId: string, channel: DeletedChannel, by: Actor): Promise<GoneRow> {
  const files = await filesGoing(tx, { channelId: channel.id })
  // (a call's invitations end before its channel goes: the row's delete would leave them open, naming none)
  const invites = isCallChannel(channel.type) ? await endInvitesIn(tx, channel.id) : undefined
  // Which webhooks may hear of its going: by its permissions and who answers for each, before they go with it (1.0.0),
  // read in the step itself, so a change made while it waited counts
  const hooks = await channelGoing(tx as unknown as Db, serverId, channel.id)
  await tx.delete(channels).where(eq(channels.id, channel.id))
  await auditServer(tx, { actorId: by.actorId, serverId, category: 'servers', action: 'channel.delete', details: { ...by.details, channel: channel.name } })
  return { channel, hooks, invites, files }
}

// ------------------------------------------------------------------ telling

/**
 * A channel's row has gone: its members, its outgoing webhooks and its call are told, then what it
 * left behind is removed. Each step stands alone: the channel is gone, so one that fails is said in the log.
 */
export async function tellChannelGone(fastify: FastifyInstance, serverId: string, { channel, hooks, invites, files }: GoneRow) {
  const channelId = channel.id
  const step = async (what: string, run: () => unknown) => {
    try { await run() } catch (err) { fastify.log.error({ err, channelId, serverId }, `a deleted channel: ${what} failed`) }
  }
  await step('telling its server', () => fastify.io.to(serverRoom(serverId)).emit(SocketEvents.CHANNEL_DELETED, { serverId, channelId }))
  await step('telling its webhooks', () => outgoing(fastify, serverId, 'channel.deleted', { channel: { id: channelId } }, channelId, hooks))
  await step('closing its room', () => fastify.io.in(channelRoom(channelId)).socketsLeave(channelRoom(channelId)))
  if (invites) await step('ending its invitations', () => tellInvitesEnded(fastify, channelId, invites))
  // Anyone in it is disconnected (4.6)
  if (isCallChannel(channel.type)) await step('closing its call', () => voiceChannelDeleted(fastify, channelId, serverId))
  // No webhook ticks it any more (1.0.0: a gone tick counted as one nobody could see)
  await step('unticking it in its webhooks', async () => {
    await fastify.db.execute(sql`update outgoing_webhooks set channel_ids = array_remove(channel_ids, ${channelId}::uuid), private_ids = array_remove(private_ids, ${channelId}::uuid)
      where server_id = ${serverId}::uuid and ${channelId}::uuid = any(channel_ids || private_ids)`)
    forgetOutgoing(serverId)
  })
  if (files) await step('removing its files', () => removeFilesGone(files, fastify.log))
}

/** A deletion stopped on the way: said in the audit log (tried again for a while: what stopped it may be the database) */
async function sayStopped(fastify: FastifyInstance, serverId: string, channel: DeletedChannel, by: Actor, messages: number) {
  for (const wait of [0, 5_000, 20_000, 60_000]) {
    await new Promise((go) => setTimeout(go, wait).unref())
    try {
      await fastify.db.transaction(async (tx) => {
        const now = await actorIn(tx, by.actorId, by)
        await auditServer(tx, { actorId: now.actorId, serverId, category: 'servers', action: 'channel.delete-stopped', details: { ...now.details, channel: channel.name, count: messages } })
      })
      fastify.io.to(serverRoom(serverId)).emit(SocketEvents.CHANNELS_CHANGED, { serverId })
      return
    } catch (err) { fastify.log.warn({ err, channelId: channel.id, serverId }, 'saying that a channel’s deletion stopped failed') }
  }
}

// ------------------------------------------------------------------ between the steps

type InTurn = <T>(piece: () => Promise<T>) => Promise<T>

/** Everything in the channel that can grow, some at a time, each batch in its turn (`inTurn`) */
async function clear(fastify: FastifyInstance, serverId: string, channel: DeletedChannel, inTurn: InTurn, counted: (messages: number) => void) {
  const { db } = fastify
  const id = channel.id
  const rowsOf = (run: (tx: Tx, n: number) => Promise<{ rowCount: number | null }>) => async (tx: Tx, n: number) => (await run(tx, n)).rowCount ?? 0
  const filesAndInvites = async () => {
    if (isCallChannel(channel.type)) await endInvites(fastify, id)
    await removeAttachmentsIn(db, [id], fastify.log)
  }
  await filesAndInvites()
  // Pages first: each names the message its discussion hangs from, which can't go before it
  await inBatches(db, serverId, inTurn, PAGES_AT_ONCE, async (tx, n) => {
    const { rows } = await tx.execute<{ id: string }>(sql`select id from pages where channel_id = ${id} limit ${n} for update`)
    const ids = rows.map((r) => r.id)
    const files = await filesGoing(tx, { pageIds: ids })
    await tx.execute(sql`delete from pages where id = any(${textArray(ids)}::uuid[])`)
    return { n: ids.length, after: () => removeFilesGone(files, fastify.log) }
  })
  await inBatches(db, serverId, inTurn, CLEAR_BATCH, rowsOf((tx, n) => tx.execute(sql`delete from held_messages where id in (select id from held_messages where channel_id = ${id} limit ${n})`)))
  // Before the messages: one message forwarded very many times is one row of a batch, and takes them all
  await inBatches(db, serverId, inTurn, LET_GO_BATCH, rowsOf((tx, n) => tx.execute(sql`update message_forwards set source_channel_id = null, source_message_id = null
    where message_id in (select message_id from message_forwards where source_channel_id = ${id} limit ${n})`)))
  // Each batch from where the last one ended, as text (a Date would lose the microseconds), so none reads again past
  // what's already gone
  let from = 'infinity'
  await inBatches(db, serverId, inTurn, CLEAR_BATCH, async (tx, n) => {
    // (held first, and any reply they still have: nothing can be added to them between the look at their files, posted
    // since the channel's went, and the delete)
    const { rows } = await tx.execute<{ id: string; at: string }>(sql`select m.id, m.created_at::text as at from messages m where m.channel_id = ${id} and m.created_at <= ${from}::timestamptz
      and not exists (select 1 from pages p where p.thread_root_id = m.id) order by m.created_at desc limit ${n} for update of m`)
    if (!rows.length) return 0
    const ids = textArray(rows.map((r) => r.id))
    const replies = await tx.execute<{ id: string }>(sql`select id from messages where parent_id = any(${ids}::uuid[]) for update`)
    const all = [...new Set([...rows, ...replies.rows].map((r) => r.id))]
    const files = await filesGoing(tx, { messageIds: all })
    await tx.execute(sql`delete from messages where id = any(${ids}::uuid[])`)
    return { n: rows.length, after: () => { counted(all.length); from = rows.at(-1)!.at; return removeFilesGone(files, fastify.log) } }
  })
  await inBatches(db, serverId, inTurn, LET_GO_BATCH, rowsOf((tx, n) => tx.execute(sql`update invites set channel_id = null where id in (select id from invites where channel_id = ${id} limit ${n})`)))
  await inBatches(db, serverId, inTurn, LET_GO_BATCH, rowsOf((tx, n) => tx.execute(sql`update voice_invites set channel_id = null, ended_at = coalesce(ended_at, now())
    where ctid = any(array(select ctid from voice_invites where channel_id = ${id} limit ${n}))`)))
  await inBatches(db, serverId, inTurn, LET_GO_BATCH, rowsOf((tx, n) => tx.execute(sql`update call_reports set channel_id = null where id in (select id from call_reports where channel_id = ${id} limit ${n})`)))
  await inBatches(db, serverId, inTurn, LET_GO_BATCH, rowsOf((tx, n) => tx.execute(sql`update server_events set channel_id = null where id in (select id from server_events where channel_id = ${id} limit ${n})`)))
  // Its webhooks, each as Delete webhook does it: the trigger takes its account along, and its picture goes. After the
  // messages, which are most of what each wrote
  await inBatches(db, serverId, inTurn, 1, async (tx) => {
    const { rows: [hook] } = await tx.execute<{ image: string | null }>(sql`with hook as (select w.id, u.image from webhooks w left join "user" u on u.id = w.user_id where w.channel_id = ${id} limit 1),
      gone as (delete from webhooks where id in (select id from hook)) select image from hook`)
    return { n: hook ? 1 : 0, after: () => deleteImage(fastify, hook?.image).catch((err) => fastify.log.warn({ err }, 'could not delete a webhook’s picture')) }
  })
  await filesAndInvites()
}

const codeOf = (err: unknown) => {
  for (let e = err, depth = 0; e && typeof e === 'object' && depth < 5; e = (e as { cause?: unknown }).cause, depth++) if (typeof (e as { code?: unknown }).code === 'string') return (e as { code: string }).code
}

/** A row somebody holds (55P03), or waits for while holding another this wants (40P01): worth another try */
export const heldUp = (err: unknown) => ['55P03', '40P01'].includes(codeOf(err) ?? '')

/**
 * `run` again and again, `size` rows at a time, until it finds fewer: each a transaction of its own, in its turn. One
 * that takes longer than BATCH_MS is tried again at half the size, down to one row (it has the usual 30 s), and the size
 * doubles again after some that went. It gives how many rows it did, and what to do once they're committed.
 */
type Batch = number | { n: number; after: () => unknown }
async function inBatches(db: Db, serverId: string, inTurn: InTurn, size: number, run: (tx: Tx, n: number) => Promise<Batch>) {
  let n = size, well = 0, locked = 0
  for (;;) {
    try {
      const done = await inTurn(() => db.transaction(async (tx) => {
        await tx.execute(sql.raw(`select set_config('lock_timeout', '${BATCH_LOCK_MS}ms', true)${n > 1 ? `, set_config('statement_timeout', '${BATCH_MS}ms', true)` : ''}`))
        const { rows: [{ ours }] } = await tx.execute<{ ours: boolean }>(sql`select pg_try_advisory_xact_lock_shared(${emptyingIn(serverId)}) as ours`)
        return ours ? run(tx, n) : null
      }))
      if (done === null) {
        // (the server is going, and this with it; if that fails, this goes on)
        await new Promise((go) => setTimeout(go, SERVER_GOING_MS))
        continue
      }
      const did = typeof done === 'number' ? done : done.n
      if (typeof done !== 'number') await done.after()
      if (did < n) return
      locked = 0
      if (++well >= 8 && n < size) { n = Math.min(size, n * 2); well = 0 }
    } catch (err) {
      well = 0
      // (57014: too long for one batch)
      if (codeOf(err) === '57014' && n > 1) n = Math.floor(n / 2)
      else if (!heldUp(err) || ++locked >= LOCKED_TRIES) throw err
    }
  }
}
