import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'node:crypto'
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { SocketEvents } from '@slandr/shared'
import { attachments, botTokens, erasureHeld, forumPosts, instanceJobs, messageForwards, messages, servers, session, user } from '../db/index.js'
import { userRoom } from '../socket/handlers/presence.js'
import { afterAccountDelete, beforeAccountDelete } from './accountDeletion.js'
import { removeAttachmentsOf } from './attachments.js'
import { auditServer } from './audit.js'
import { channelRoom } from './channelEvents.js'
import { declineTransfersTo } from './deactivation.js'
import { allowedToDelete, heldFor } from './deletions.js'
import { getInstanceSettings } from './instance.js'
import { createJob, LaneBusy, runJob, type JobContext } from './jobs.js'
import { languageOf, tFor } from './i18n.js'
import { composeEmail, sendEmail } from './mailer.js'
import { forgetAllOutgoing, outgoing } from './outgoing.js'
import { dropPollsOf } from './polls.js'
import { tellConversationsOf } from './e2eeRoster.js'
import { dropRevokedSockets } from './profile.js'
import { announceThread } from './threads.js'
import { endCallOf } from './voice.js'

/**
 * Delete account → **Also delete everything I posted** (0.9.21).
 * The account is marked as being deleted (user.erasing_at), signed out everywhere and refused
 * every sign-in at once (lib/auth.ts's session hook); then a job in the instance jobs' `erasure` lane deletes what it
 * posted, everywhere (servers' channels, threads, forums and galleries, DMs and group DMs, encrypted ones too), as a
 * deleted message is deleted (its words emptied, its files and forwards removed, a forum post's title emptied), in
 * batches; writes each server's removal in its audit log as the account's own (member.messages-deleted, erased); then
 * deletes the account the way Delete account does (lib/accountDeletion.ts), which takes its reactions, votes and other
 * files with it; then emails them that it's finished, when the instance sends email.
 *
 *  - **A deletion guard** (a legal hold) that holds some of it leaves those messages, and the email says so.
 *  - **One at a time**, the oldest request first: the lane holds one job, so a second request waits for the first,
 *    its page saying so. What waits is the accounts marked erasing; `startErasures` takes the next whenever the lane is
 *    free (asked, at start, and every minute), so nothing is lost to a restart: a job cut off is marked stopped by the
 *    jobs' own reconcile, and the account, still marked, is taken up again, carrying on from what's left (each batch
 *    is chosen by its author).
 *  - **Its progress** for the page the person lands on (no session) is kept in Redis under a ticket the request
 *    answers with, until two days after it ends; nothing names the account in the lane's job (Instance admin sees "An
 *    account's posts").
 *  - Live: each batch tells a channel's open pages in one event (messages:deleted, the ids), and bots and outgoing
 *    webhooks each message, as the documented message:deleted and message.deleted.
 */

const BATCH = 500
const TICKET_SECONDS = 2 * 24 * 3600
const ticketKey = (ticket: string) => `erasure:ticket:${ticket}`
const userKey = (userId: string) => `erasure:user:${userId}`

/** What a request's page reads (GET /api/erasures/:ticket). */
export interface ErasureStatus {
  state: 'waiting' | 'running' | 'done'; done: number; total: number; held: number; files?: number; posts?: number
  // Each server's count so far (by its id), kept here so a run carried on after a restart writes each server's audit
  // entry with all of it, a server finished before the restart included
  servers?: Record<string, number>
  // The files counted when they asked, for the email's count however the run went
  filesAtStart?: number
}

async function setStatus(fastify: FastifyInstance, ticket: string | null, status: ErasureStatus) {
  if (!ticket) return
  await fastify.redis.set(ticketKey(ticket), JSON.stringify(status), 'EX', TICKET_SECONDS).catch(() => {})
}

export async function readStatus(fastify: FastifyInstance, ticket: string): Promise<ErasureStatus | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(ticket)) return null
  const raw = await fastify.redis.get(ticketKey(ticket))
  if (!raw) return null
  const status = JSON.parse(raw) as ErasureStatus
  // Waiting: whether another account's is still ahead of it
  if (status.state === 'waiting' && !(await laneBusy(fastify))) return { ...status }
  return status
}

/** What is theirs that would go, counted, for the dialog and the progress. A page's discussion root isn't a message. */
const theirs = (userId: string) => sql`${messages.authorId} = ${userId} and ${messages.deletedAt} is null and not exists (select 1 from pages p where p.thread_root_id = ${messages.id})`

export async function erasureCounts(fastify: FastifyInstance, userId: string) {
  const [m] = await fastify.db.select({
    messages: sql<number>`count(*)::int`,
    servers: sql<number>`count(distinct c.server_id)::int`,
    conversations: sql<number>`(count(distinct c.id) filter (where c.server_id is null))::int`,
  }).from(messages).innerJoin(sql`channels c`, sql`c.id = ${messages.channelId}`).where(theirs(userId))
  const [f] = await fastify.db.select({ n: sql<number>`count(*)::int` }).from(attachments).innerJoin(messages, eq(messages.id, attachments.messageId)).where(theirs(userId))
  const [p] = await fastify.db.select({ n: sql<number>`count(*)::int` }).from(forumPosts).innerJoin(messages, eq(messages.id, forumPosts.messageId)).where(theirs(userId))
  return { messages: m?.messages ?? 0, servers: m?.servers ?? 0, conversations: m?.conversations ?? 0, files: f?.n ?? 0, posts: p?.n ?? 0 }
}

async function laneBusy(fastify: FastifyInstance) {
  const [busy] = await fastify.db.select({ id: instanceJobs.id }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'erasure'), inArray(instanceJobs.status, ['queued', 'running']))).limit(1)
  return !!busy
}

/**
 * Mark the account as being deleted: signed out everywhere at once (its sessions, its open pages, any call), transfers
 * to it declined, and from now on no sign-in, however asked. Returns the ticket its page reads progress by.
 */
export async function requestErasure(fastify: FastifyInstance, userId: string) {
  const counts = await erasureCounts(fastify, userId)
  // Asked twice at once (two tabs): the second gets the first's ticket, so neither page waits on one nobody runs
  const [marked] = await fastify.db.update(user).set({ erasingAt: new Date(), updatedAt: new Date() }).where(and(eq(user.id, userId), isNull(user.erasingAt))).returning({ id: user.id })
  if (!marked) {
    // The first request writes its ticket at once; this one waits a moment for it
    for (let i = 0; i < 30; i++) {
      const existing = await fastify.redis.get(userKey(userId)).catch(() => null)
      if (existing) return { ticket: existing, counts, waiting: await laneBusy(fastify) }
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  const ticket = randomBytes(24).toString('base64url')
  await fastify.redis.set(userKey(userId), ticket, 'EX', TICKET_SECONDS * 15)
  await setStatus(fastify, ticket, { state: 'waiting', done: 0, total: counts.messages, held: 0, filesAtStart: counts.files })
  await fastify.db.delete(session).where(eq(session.userId, userId))
  await dropRevokedSockets(fastify, userId)
  // Its bots stop now too (0.10.0, S63), not when the job ends: their tokens revoked, their connections closed, their
  // calls ended (lib/bots.ts also refuses a bot whose owner is being deleted)
  await stopBotsOf(fastify, userId).catch((err) => fastify.log.warn({ err }, 'stopping the bots of an account being deleted failed'))
  await declineTransfersTo(fastify, userId).catch((err) => fastify.log.warn({ err }, 'declining transfers to an account being deleted failed'))
  await endCallOf(fastify, userId).catch((err) => fastify.log.warn({ err }, 'ending the call of an account being deleted failed'))
  // Its devices are off every encrypted conversation's roster now (0.10.0 E3-4, S84): each hears of it
  if (marked) await tellConversationsOf(fastify, userId)
  const waiting = await laneBusy(fastify)
  void startErasures(fastify)
  return { ticket, counts, waiting }
}

/** An account's bots, stopped while it is deleted: tokens revoked, connections closed, calls ended. */
async function stopBotsOf(fastify: FastifyInstance, ownerId: string) {
  const bots = await fastify.db.select({ id: user.id }).from(user).where(and(eq(user.botOwnerId, ownerId), eq(user.isBot, true)))
  if (!bots.length) return
  await fastify.db.update(botTokens).set({ revokedAt: new Date() }).where(and(inArray(botTokens.botId, bots.map((b) => b.id)), isNull(botTokens.revokedAt)))
  for (const bot of bots) {
    fastify.io.in(userRoom(bot.id)).disconnectSockets(true)
    await endCallOf(fastify, bot.id).catch((err) => fastify.log.warn({ err }, 'ending the call of a bot being deleted failed'))
  }
}

// This process is taking the queue now (another call while it does only notes there may be more)
let draining = false
let again = false

/**
 * Take the waiting erasures, one at a time, the oldest first, while the lane is free. Safe to call any time, from any
 * server node: the lane's unique index lets one job through; another node's call finds it busy and leaves it.
 */
export async function startErasures(fastify: FastifyInstance) {
  if (draining) { again = true; return }
  draining = true
  try {
    for (;;) {
      again = false
      // The oldest still marked, unless its last try failed in the last quarter hour (a hold on the account itself,
      // say): it's tried again after that, not in a loop
      const [next] = await fastify.db.select({ id: user.id }).from(user)
        .where(and(isNotNull(user.erasingAt), sql`not exists (select 1 from instance_jobs j where j.lane = 'erasure' and j.status = 'failed' and j.payload->>'userId' = ${user.id} and j.finished_at > now() - interval '15 minutes')`))
        .orderBy(user.erasingAt).limit(1)
      if (!next) { if (again) continue; return }
      let job
      try {
        job = await createJob(fastify, { lane: 'erasure', kind: 'erase', requestedBy: null, payload: { userId: next.id } })
      } catch (err) {
        if (err instanceof LaneBusy) return
        throw err
      }
      await runJob(fastify, job.id, (ctx) => erase(fastify, ctx, next.id))
    }
  } catch (err) {
    fastify.log.error({ err }, 'taking up the waiting account deletions failed; tried again within a minute')
  } finally {
    draining = false
  }
}

type Row = { id: string; channel_id: string; parent_id: string | null; server_id: string | null }

/**
 * Delete these messages as a deleted message is deleted: words emptied, unpinned, a forum post's title emptied, its
 * poll, forwards and files removed, open pages and bots and webhooks told. Returns how many files and posts went.
 */
async function deleteRows(fastify: FastifyInstance, rows: Row[]) {
  const db = fastify.db
  const ids = rows.map((r) => r.id)
  if (!ids.length) return { files: 0, posts: 0 }
  const [{ n: files }] = (await db.select({ n: sql<number>`count(*)::int` }).from(attachments).where(inArray(attachments.messageId, ids)))
  const posts = await db.update(forumPosts).set({ title: '' }).where(inArray(forumPosts.messageId, ids)).returning({ id: forumPosts.messageId })
  await db.update(messages).set({ deletedAt: new Date(), content: '', pinnedAt: null, pinnedBy: null, repliesLocked: false }).where(inArray(messages.id, ids))
  await db.delete(messageForwards).where(inArray(messageForwards.messageId, ids))
  await dropPollsOf(db, ids)
  for (const id of ids) await removeAttachmentsOf(db, id, fastify.log)
  await tellDeleted(fastify, rows)
  return { files, posts: posts.length }
}

/** Blank others' forwards of an erased account's messages: the copied words and name, and the files copied with them. */
async function blankForwards(fastify: FastifyInstance, ids: string[]) {
  if (!ids.length) return 0
  const done = await fastify.db.update(messageForwards).set({ content: '', authorName: '' }).where(inArray(messageForwards.messageId, ids)).returning({ messageId: messageForwards.messageId })
  for (const f of done) await removeAttachmentsOf(fastify.db, f.messageId, fastify.log)
  return done.length
}

/** One account's erasure: what it posted, then the account, then the email. What it did is the job's result. */
async function erase(fastify: FastifyInstance, ctx: JobContext, userId: string) {
  const db = fastify.db
  const [who] = await db.select({ id: user.id, name: user.name, email: user.email, language: user.language, image: user.image, erasingAt: user.erasingAt }).from(user).where(eq(user.id, userId)).limit(1)
  if (!who?.erasingAt) return { gone: true }
  // Its bots stopped again as the job starts (fix round 1, N2; nothing to do if requestErasure already did): one made or
  // given a token in between, or a request that failed halfway, can't carry on through the job
  await stopBotsOf(fastify, userId).catch((err) => fastify.log.warn({ err }, 'stopping the bots of an account being deleted failed'))
  const ticket = await fastify.redis.get(userKey(userId)).catch(() => null)
  const start = await erasureCounts(fastify, userId)
  // Carried on after a restart: what the run before did counts too (its tallies are kept with the ticket)
  const before = ticket ? await fastify.redis.get(ticketKey(ticket)).then((raw) => (raw ? JSON.parse(raw) as ErasureStatus : null)).catch(() => null) : null
  const carried = before?.state === 'running' ? before : null
  // Its own messages a hold kept back (not others' forwards of them, also recorded there)
  const heldNow = async () => (await db.select({ n: sql<number>`count(*)::int` }).from(erasureHeld).where(and(eq(erasureHeld.accountId, userId), eq(erasureHeld.kind, 'message'))))[0]?.n ?? 0
  const heldBefore = await heldNow()
  const total = Math.max(start.messages + heldBefore, carried?.total ?? 0)
  const went = { messages: total - start.messages - heldBefore, files: carried?.files ?? 0, posts: carried?.posts ?? 0 }
  const perServer = new Map<string, number>(Object.entries(carried?.servers ?? {}))
  const filesAtStart = before?.filesAtStart
  const status = async (state: ErasureStatus['state']) => setStatus(fastify, ticket, { state, done: went.messages, total, held: await heldNow(), files: went.files, posts: went.posts, servers: Object.fromEntries(perServer), filesAtStart })
  await status('running')
  await ctx.progress({ step: 'messages', done: went.messages, total })

  for (;;) {
    // What a hold kept back is in erasure_held, so it isn't asked again here, nor after a restart
    const rows = (await db.execute<Row>(sql`
      select m.id, m.channel_id, m.parent_id, c.server_id from messages m join channels c on c.id = m.channel_id
      where m.author_id = ${userId} and m.deleted_at is null
        and not exists (select 1 from pages p where p.thread_root_id = m.id)
        and not exists (select 1 from erasure_held h where h.message_id = m.id)
      order by m.id limit ${BATCH}`)).rows
    if (!rows.length) break
    // A guard (a legal hold) is asked about each, channel by channel, as a sweep asks: what it holds is recorded with
    // whose it was, and deleted when the guard lets it go (sweepHeldErasures)
    const byChannel = new Map<string, typeof rows>()
    for (const r of rows) byChannel.set(r.channel_id, [...(byChannel.get(r.channel_id) ?? []), r])
    const allowed: typeof rows = []
    for (const [channelId, list] of byChannel) {
      const ok = await allowedToDelete(list, { kind: 'message', serverId: list[0]!.server_id, channelId, actorId: userId, reason: 'deleted' })
      allowed.push(...ok)
      const kept = list.filter((r) => !ok.includes(r))
      if (kept.length) await db.insert(erasureHeld).values(kept.map((r) => ({ messageId: r.id, channelId, serverId: r.server_id, accountId: userId, name: who.name }))).onConflictDoNothing()
    }
    const done = await deleteRows(fastify, allowed)
    went.messages += allowed.length
    went.files += done.files
    went.posts += done.posts
    for (const r of allowed) if (r.server_id) perServer.set(r.server_id, (perServer.get(r.server_id) ?? 0) + 1)
    await ctx.progress({ step: 'messages', done: went.messages, total })
    await status('running')
  }

  // What went, read back from what's there, so a restart between a batch and its tally loses nothing: their messages
  // deleted since they asked (the author is still theirs until the account goes), by server; their posts the same; files
  // as counted when they asked, less any on what a hold kept
  const since = who.erasingAt
  const gone = (await db.execute<{ server_id: string | null; n: number; posts: number }>(sql`
    select c.server_id, count(*)::int as n, count(f.message_id)::int as posts from messages m join channels c on c.id = m.channel_id
    left join forum_posts f on f.message_id = m.id
    where m.author_id = ${userId} and m.deleted_at >= ${since} group by c.server_id`)).rows
  perServer.clear()
  for (const g of gone) if (g.server_id) perServer.set(g.server_id, g.n)
  went.messages = gone.reduce((n, g) => n + g.n, 0)
  went.posts = gone.reduce((n, g) => n + g.posts, 0)
  const asked = carried?.filesAtStart ?? before?.filesAtStart
  if (asked !== undefined) {
    const [{ n: heldFiles }] = (await db.select({ n: sql<number>`count(*)::int` }).from(attachments).innerJoin(erasureHeld, eq(erasureHeld.messageId, attachments.messageId)).where(and(eq(erasureHeld.accountId, userId), eq(erasureHeld.kind, 'message'))))
    went.files = Math.max(0, asked - heldFiles)
  }

  // Other people's forwards of what it wrote: the copied words, the name and the copied files, before the account goes
  // (a forward is the forwarder's message; their own line stays). Each asked of the guards with its own channel, as a
  // deletion is: one a hold keeps is recorded and blanked by the sweep once the hold lets it go
  const theirForwards = (await db.execute<Row>(sql`
    select f.message_id as id, m.channel_id, m.parent_id, c.server_id from message_forwards f
    join messages m on m.id = f.message_id join channels c on c.id = m.channel_id
    where f.author_id = ${userId} and m.deleted_at is null and not (f.content = '' and f.author_name = '')
      and not exists (select 1 from erasure_held h where h.message_id = f.message_id)`)).rows
  const forwardsByChannel = new Map<string, Row[]>()
  for (const f of theirForwards) forwardsByChannel.set(f.channel_id, [...(forwardsByChannel.get(f.channel_id) ?? []), f])
  let forwards = 0
  for (const [channelId, list] of forwardsByChannel) {
    const ok = await allowedToDelete(list, { kind: 'message', serverId: list[0]!.server_id, channelId, actorId: userId, reason: 'deleted' })
    forwards += await blankForwards(fastify, ok.map((f) => f.id))
    const kept = list.filter((f) => !ok.includes(f))
    if (kept.length) await db.insert(erasureHeld).values(kept.map((f) => ({ messageId: f.id, channelId, serverId: f.server_id, accountId: userId, name: who.name, kind: 'forward' as const }))).onConflictDoNothing()
  }

  // A hold on the account itself stops it here, before anything is written down: the job fails and is tried again later
  const accountHeld = await heldFor({ kind: 'account', ids: [userId], actorId: userId, reason: 'deleted' })
  if (accountHeld) throw new Error(`The account itself is held (${accountHeld}); its deletion is tried again later.`)

  // Each server's audit log: the removal as the account's own, while it still has its name (all of it, a run before a
  // restart included), once: a server already written down for this request isn't written again on a later try
  const written = new Set((await db.execute<{ server_id: string }>(sql`
    select distinct server_id from audit_log where action = 'member.messages-deleted' and target_user_id = ${userId}
      and details->>'erased' = 'true' and created_at >= ${since} and server_id is not null`)).rows.map((r) => r.server_id))
  for (const [serverId, count] of perServer) {
    if (written.has(serverId)) continue
    await auditServer(db, { actorId: userId, serverId, category: 'moderation', action: 'member.messages-deleted', targetUserId: userId, details: { name: who.name, count, erased: true } })
  }

  // Then the account, as Delete account deletes it (a hold on it, or a server it owns, fails the job: tried again later)
  await ctx.progress({ step: 'account', done: went.messages, total })
  await beforeAccountDelete({ id: userId })
  const auth = await fastify.auth.$context
  await auth.internalAdapter.deleteUser(userId)
  await auth.internalAdapter.deleteUserSessions(userId)
  await auth.internalAdapter.deleteAccounts(userId)
  await afterAccountDelete({ id: userId, image: who.image })
  forgetAllOutgoing()
  await fastify.redis.del(userKey(userId)).catch(() => {})
  const held = await heldNow()
  const heldServers = held ? (await db.selectDistinct({ name: servers.name }).from(erasureHeld).innerJoin(servers, eq(servers.id, erasureHeld.serverId)).where(and(eq(erasureHeld.accountId, userId), eq(erasureHeld.kind, 'message')))).map((r) => r.name) : []
  await status('done')
  await tellFinished(fastify, who, { ...went, held }, heldServers).catch((err) => fastify.log.warn({ err }, 'the email saying an account’s deletion finished could not be sent'))
  return { messages: went.messages, files: went.files, posts: went.posts, held, forwards }
}

// One sweep at a time in this process, and across server nodes a Postgres advisory lock ("erasure-held" as an int4)
let sweeping = false
const SWEEP_LOCK = 0x6572_6873

/**
 * What a hold kept back of an erased account, dealt with once the guard lets it go: its own messages deleted as the job
 * deletes them, others' forwards of them blanked. Only once the account is gone (so the job and the sweep never count
 * the same message), one sweep at a time (the lock), and each row asked again only after 2^tries minutes, at most a
 * day apart, so a hold that never ends costs a question a day per row, not one a minute. The power is taken of at most
 * 11 (2^11 minutes is past a day already): tries keeps counting one a day, and 2^31 doesn't fit an int, which would
 * stop every sweep three weeks into a hold. Each server's audit log gets
 * one entry per account for what went (the account is gone, so it's the instance's doing, naming whose it was). A
 * message deleted meanwhile some other way leaves the list. Restart-safe: the list is a table.
 */
export async function sweepHeldErasures(fastify: FastifyInstance) {
  if (sweeping) return 0
  sweeping = true
  const client = await fastify.db.$client.connect()
  try {
    const [{ locked }] = (await client.query<{ locked: boolean }>('select pg_try_advisory_lock($1) as locked', [SWEEP_LOCK])).rows
    if (!locked) return 0
    try {
      return await sweepHeld(fastify)
    } finally {
      await client.query('select pg_advisory_unlock($1)', [SWEEP_LOCK]).catch(() => {})
    }
  } finally {
    client.release()
    sweeping = false
  }
}

async function sweepHeld(fastify: FastifyInstance) {
  const db = fastify.db
  let deleted = 0, blanked = 0
  const perServer = new Map<string, { serverId: string; name: string; count: number }>()
  // A message (or forward) deleted meanwhile some other way leaves the list at once, whatever its wait
  await db.execute(sql`delete from erasure_held h using messages m where m.id = h.message_id and m.deleted_at is not null`)
  for (let after = ''; ;) {
    const rows = (await db.execute<Row & { account_id: string; name: string; kind: 'message' | 'forward'; gone: boolean }>(sql`
      select h.message_id as id, h.channel_id, m.parent_id, h.server_id, h.account_id, h.name, h.kind, m.deleted_at is not null as gone
      from erasure_held h join messages m on m.id = h.message_id
      where h.message_id::text > ${after}
        and not exists (select 1 from "user" u where u.id = h.account_id)
        and h.asked_at <= now() - make_interval(mins => least(power(2, least(h.tries, 11))::int, 1440))
      order by h.message_id::text limit ${BATCH}`)).rows
    if (!rows.length) break
    after = rows[rows.length - 1]!.id
    const gone = rows.filter((r) => r.gone)
    if (gone.length) await db.delete(erasureHeld).where(inArray(erasureHeld.messageId, gone.map((r) => r.id)))
    const byChannel = new Map<string, typeof rows>()
    for (const r of rows.filter((x) => !x.gone)) byChannel.set(r.channel_id, [...(byChannel.get(r.channel_id) ?? []), r])
    const allowed: typeof rows = []
    for (const [channelId, list] of byChannel) {
      allowed.push(...await allowedToDelete(list, { kind: 'message', serverId: list[0]!.server_id, channelId, actorId: null, reason: 'deleted' }))
    }
    // Still held: asked again later, each time twice as long after
    const still = rows.filter((r) => !r.gone && !allowed.includes(r))
    if (still.length) await db.update(erasureHeld).set({ askedAt: new Date(), tries: sql`${erasureHeld.tries} + 1` }).where(inArray(erasureHeld.messageId, still.map((r) => r.id)))
    const messagesNow = allowed.filter((r) => r.kind === 'message'), forwardsNow = allowed.filter((r) => r.kind === 'forward')
    if (messagesNow.length) await deleteRows(fastify, messagesNow)
    blanked += await blankForwards(fastify, forwardsNow.map((r) => r.id))
    if (allowed.length) await db.delete(erasureHeld).where(inArray(erasureHeld.messageId, allowed.map((r) => r.id)))
    deleted += messagesNow.length
    for (const r of messagesNow) {
      if (!r.server_id) continue
      const key = `${r.server_id}|${r.account_id}`
      perServer.set(key, { serverId: r.server_id, name: r.name, count: (perServer.get(key)?.count ?? 0) + 1 })
    }
    if (rows.length < BATCH) break
  }
  // One entry per server and account for the whole sweep
  for (const { serverId, name, count } of perServer.values()) {
    await auditServer(db, { actorId: null, serverId, category: 'moderation', action: 'member.messages-deleted', details: { name, count, erased: true, afterHold: true, auto: true } })
  }
  if (deleted || blanked) fastify.log.info({ deleted, blanked }, 'erasure: what a hold had kept back was dealt with once it let it go')
  return deleted
}

/** A batch gone: each channel's open pages in one event; bots and outgoing webhooks each message, as documented. */
async function tellDeleted(fastify: FastifyInstance, rows: { id: string; channel_id: string; parent_id: string | null; server_id: string | null }[]) {
  const byChannel = new Map<string, typeof rows>()
  for (const r of rows) byChannel.set(r.channel_id, [...(byChannel.get(r.channel_id) ?? []), r])
  for (const [channelId, list] of byChannel) {
    const sockets = await fastify.io.in(channelRoom(channelId)).fetchSockets()
    for (const s of sockets) {
      if (s.data.bot) for (const m of list) s.emit(SocketEvents.MESSAGE_DELETED, { id: m.id, channelId, parentId: m.parent_id })
      else s.emit(SocketEvents.MESSAGES_DELETED, { channelId, messages: list.map((m) => ({ id: m.id, parentId: m.parent_id })) })
    }
    for (const m of list) if (m.server_id) outgoing(fastify, m.server_id, 'message.deleted', { message: { id: m.id, channelId } }, channelId)
    // Each thread that lost replies: its count changes (one whose own first message went has none to show)
    const gone = new Set(list.map((m) => m.id))
    for (const parentId of new Set(list.filter((m) => m.parent_id && !gone.has(m.parent_id)).map((m) => m.parent_id!))) {
      await announceThread(fastify, channelId, parentId, null).catch(() => {})
    }
  }
}

/** The email when it's finished (when the instance sends email), in their language: what went, what stayed. */
async function tellFinished(fastify: FastifyInstance, who: { name: string; email: string; language: string | null; erasingAt: Date | null }, went: { messages: number; files: number; posts: number; held: number }, heldServers: string[]) {
  const settings = await getInstanceSettings(fastify.db)
  if (!settings.emailEnabled || !who.email) return
  const language = languageOf(who)
  const t = tFor(language)
  const what = t('{{messages}} messages, {{files}} files, {{posts}} forum and gallery posts and replies, and your reactions and votes', { messages: went.messages, files: went.files, posts: went.posts })
  const paragraphs = went.held
    ? [t('Hi {{name}}, everything you posted on {{instance}} has been deleted, as you asked, except what’s held below: {{what}}. Then your account was deleted.', { name: who.name, instance: settings.name, what }),
      t('Some of it is held. {{count}} messages in {{servers}} are kept by {{instance}}’s Admins for a legal matter, so they weren’t deleted. They’re deleted when the hold ends; you won’t get another email.', { count: went.held, servers: heldServers.join(', ') || t('a conversation'), instance: settings.name })]
    : [t('Hi {{name}}, everything you posted on {{instance}} has been deleted, as you asked: {{what}}. Then your account was deleted.', { name: who.name, instance: settings.name, what })]
  paragraphs.push(t('Your edits to shared pages stay, shown as “Deleted User”. Copies already in someone’s download of their data, or in a server’s archive, weren’t reached.'))
  await sendEmail(fastify.db, {
    to: who.email,
    subject: t('Your account on {{instance}} is deleted', { instance: settings.name }),
    ...composeEmail({
      instanceName: settings.name,
      language,
      heading: t('Your account is deleted'),
      paragraphs,
      footnote: t('You asked for this on {{date}}. There’s no account left to sign in to, and nobody can undo it. If you didn’t ask for it, write to {{instance}}’s Admins.', { date: asked(who.erasingAt ?? new Date(), language), instance: settings.name }),
    }),
  })
}

/** When they asked, as their language writes a date and time ("Dec 2, 2026, 9:14 AM"), in the instance's server's zone */
const asked = (at: Date, language: string | undefined) => {
  try { return new Intl.DateTimeFormat(language ?? 'en', { dateStyle: 'medium', timeStyle: 'short' }).format(at) } catch { return at.toISOString().slice(0, 16).replace('T', ' ') }
}

/** Every minute (app.ts), and at start: the next waiting erasure, if the lane is free. */
export async function erasureTick(fastify: FastifyInstance) {
  const [any] = await fastify.db.select({ id: user.id }).from(user).where(isNotNull(user.erasingAt)).limit(1)
  if (any) await startErasures(fastify)
  // …and what holds kept back, deleted once they let it go
  const [held] = await fastify.db.select({ id: erasureHeld.messageId }).from(erasureHeld).limit(1)
  if (held) await sweepHeldErasures(fastify)
}
