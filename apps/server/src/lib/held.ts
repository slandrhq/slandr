import type { FastifyInstance } from 'fastify'
import { and, asc, count, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm'
import { FILLED_IN_LATER, HELD_DAYS, HELD_LISTED, Permissions, SocketEvents, hasPermission, inEnglish, tk, type HeldMine, type HeldView, type Translate } from '@slandr/shared'
import { Refusal, wordsFor } from './i18n.js'
import { attachments, channelModerators, channels, forumTags, heldMessages, memberRoles, messages, roles, serverMembers, servers, user, userNotices } from '../db/index.js'
import { actsBy, can, channelPermissionsIn, getChannelAccess, getServerAccess, saidAdult, type ServerAccess } from './access.js'
import { removeUnsent } from './attachments.js'
import { auditServer } from './audit.js'
import { avatarOf } from './avatar.js'
import type { Verdict } from './filters.js'
import { deliverMessage, writeAlts } from './posting.js'
import { reportsChanged } from './reports.js'
import { pausedIn, timeOut } from './safety.js'
import { allowedMentions } from './mentions.js'
import { userRoom } from '../socket/handlers/presence.js'

// Held messages (0.9.12): what a filter or a link rule holds for a
// moderator. The message waits outside the messages table, so nothing that
// reads messages (history, search, threads, unread marks, notifications,
// archives) can show it. Its sender sees it in place, dimmed; whoever holds
// Manage messages in its channel posts it or doesn't; after three days
// without an answer it is dropped and the sender told.

type Row = typeof heldMessages.$inferSelect

const mine = (h: Row): HeldMine => ({ id: h.id, channelId: h.channelId, parentId: h.parentId, content: h.content, title: h.title, files: h.attachmentIds.length, createdAt: h.createdAt.toISOString() })

/** The sender's other tabs, and this one, look at what they have waiting in the channel again. */
const tellSender = (fastify: FastifyInstance, h: { authorId: string; channelId: string }) =>
  fastify.io.to(userRoom(h.authorId)).emit(SocketEvents.HELD_CHANGED, { channelId: h.channelId })

/** Hold a message that was about to be sent. Its files wait with it. */
export async function holdMessage(fastify: FastifyInstance, p: {
  serverId: string; channelId: string; authorId: string; parentId: string | null; nonce: string
  content: string; title: string | null; tagIds: string[]; attachmentIds: string[]; verdict: Verdict; sensitive?: boolean
  // Its pictures' alt text (0.9.18): it waits on them with the message, for the moderator to read
  alts?: Record<string, string>
}): Promise<HeldMine> {
  const v = p.verdict
  const [row] = await fastify.db.insert(heldMessages).values({
    serverId: p.serverId, channelId: p.channelId, authorId: p.authorId, parentId: p.parentId, nonce: p.nonce, content: p.content, title: p.title,
    tagIds: p.tagIds, attachmentIds: p.attachmentIds, sensitive: !!p.sensitive, heldBy: v.by, filterId: v.filterId, filterName: v.name,
    // An instance filter's word isn't shown in a server, to its moderators either
    word: v.instance ? null : v.word, hit: v.hit,
  }).returning()
  if (p.attachmentIds.length && p.alts) await writeAlts(fastify.db, p.alts, p.authorId)
  if (p.attachmentIds.length) await fastify.db.update(attachments).set({ heldId: row.id }).where(and(inArray(attachments.id, p.attachmentIds), isNull(attachments.messageId)))
  reportsChanged(fastify, 'server', p.serverId)
  tellSender(fastify, row)
  return mine(row)
}

/** What someone has waiting in a channel, oldest first. */
export async function heldMineIn(fastify: FastifyInstance, userId: string, channelId: string): Promise<HeldMine[]> {
  const rows = await fastify.db.select().from(heldMessages)
    .where(and(eq(heldMessages.authorId, userId), eq(heldMessages.channelId, channelId), eq(heldMessages.status, 'waiting'))).orderBy(asc(heldMessages.createdAt))
  return rows.map(mine)
}

/** Whether someone answers what is held in a channel: Manage messages there. */
async function answersIn(fastify: FastifyInstance, userId: string, channelId: string) {
  const access = await getChannelAccess(fastify.db, userId, channelId)
  return !!access && can(access, Permissions.MANAGE_MESSAGES)
}

/** A server's waiting messages, for one moderator: those in channels where they hold Manage messages. */
export async function heldFor(fastify: FastifyInstance, serverId: string, userId: string, t: Translate = inEnglish): Promise<HeldView[]> {
  const db = fastify.db
  // Their channels first, then the oldest there: cut the other way round, 200 waiting in channels they don't answer in
  // would hide every one in theirs
  const waiting = and(eq(heldMessages.serverId, serverId), eq(heldMessages.status, 'waiting'))
  const theirs: string[] = []
  for (const { id } of await db.selectDistinct({ id: heldMessages.channelId }).from(heldMessages).where(waiting)) if (await answersIn(fastify, userId, id)) theirs.push(id)
  if (!theirs.length) return []
  const seen = await db.select().from(heldMessages).where(and(waiting, inArray(heldMessages.channelId, theirs))).orderBy(asc(heldMessages.createdAt)).limit(HELD_LISTED)
  if (!seen.length) return []
  const names = new Map((await db.select({ id: channels.id, name: channels.name }).from(channels).where(inArray(channels.id, [...new Set(seen.map((r) => r.channelId))]))).map((c) => [c.id, c.name]))
  const authorIds = [...new Set(seen.map((r) => r.authorId))]
  const people = new Map((await db.select({ id: user.id, name: user.name, image: avatarOf(user), joinedAt: serverMembers.joinedAt }).from(user)
    .leftJoin(serverMembers, and(eq(serverMembers.userId, user.id), eq(serverMembers.serverId, serverId))).where(inArray(user.id, authorIds))).map((u) => [u.id, u]))
  const held = await db.select({ userId: memberRoles.userId, name: roles.name, position: roles.position }).from(memberRoles).innerJoin(roles, eq(roles.id, memberRoles.roleId))
    .where(and(eq(memberRoles.serverId, serverId), inArray(memberRoles.userId, authorIds)))
  // The alt text waiting on their pictures (0.9.18), in the order they were attached
  const alts = await db.select({ heldId: attachments.heldId, altText: attachments.altText }).from(attachments)
    .where(and(inArray(attachments.heldId, seen.map((h) => h.id)), isNotNull(attachments.altText))).orderBy(attachments.createdAt, attachments.id)
  return seen.map((h) => {
    const who = people.get(h.authorId)
    return {
      ...mine(h), channelName: names.get(h.channelId) ?? null,
      author: {
        id: h.authorId, name: who?.name ?? t('Deleted account'), image: who?.image ?? null, joinedAt: who?.joinedAt?.toISOString() ?? null,
        roles: held.filter((r) => r.userId === h.authorId && r.name !== '@everyone').sort((a, b) => b.position - a.position).map((r) => r.name),
      },
      by: h.heldBy, heldBy: h.filterName, hit: h.hit, word: h.word,
      dropsAt: new Date(h.createdAt.getTime() + HELD_DAYS * 24 * 60 * 60 * 1000).toISOString(),
      alts: alts.filter((a) => a.heldId === h.id).map((a) => a.altText!),
    }
  })
}

/** How many wait for this moderator, for the count beside Reports. */
export async function heldCountFor(fastify: FastifyInstance, serverId: string, userId: string) {
  const access = await getServerAccess(fastify.db, userId, serverId)
  return access ? (await heldCounts(fastify, userId, new Map([[serverId, access]]))).get(serverId) ?? 0 : 0
}

/**
 * The same count for several servers at once (0.9.14, Home's Waiting for moderators), without reading the
 * messages: what waits, counted by channel in one query, then whether they answer in each of those channels
 * (answersIn's test: they see it, it's open to them, they hold Manage messages there) from one read of their
 * channel permissions in all of those servers. Servers where nothing waits for them are left out.
 */
export async function heldCounts(fastify: FastifyInstance, userId: string, accesses: Map<string, ServerAccess>): Promise<Map<string, number>> {
  const db = fastify.db
  const out = new Map<string, number>()
  if (!accesses.size) return out
  const waiting = await db.select({ serverId: heldMessages.serverId, channelId: heldMessages.channelId, n: count() }).from(heldMessages)
    .where(and(inArray(heldMessages.serverId, [...accesses.keys()]), eq(heldMessages.status, 'waiting'))).groupBy(heldMessages.serverId, heldMessages.channelId)
  if (!waiting.length) return out
  const list = await db.select({
    id: channels.id, serverId: channels.serverId, parentId: channels.parentId, permissionsSynced: channels.permissionsSynced, ageRestricted: channels.ageRestricted,
    moderator: sql<boolean>`exists (select 1 from ${channelModerators} cm where cm.channel_id = ${channels.id} and cm.user_id = ${userId})`,
  }).from(channels).where(inArray(channels.id, [...new Set(waiting.map((w) => w.channelId))]))
  const adult = list.some((c) => c.ageRestricted) ? await saidAdult(db, userId) : true
  const answers = new Set<string>()
  for (const [id, bits] of await channelPermissionsIn(db, userId, accesses, list.filter((c) => adult || !c.ageRestricted))) {
    if (hasPermission(bits, Permissions.VIEW_CHANNEL) && hasPermission(bits, Permissions.MANAGE_MESSAGES)) answers.add(id)
  }
  for (const w of waiting) if (answers.has(w.channelId)) out.set(w.serverId, (out.get(w.serverId) ?? 0) + w.n)
  return out
}

/** A held message's answer refused (0.9.20: a Refusal, said in the moderator's words where it's sent) */
export class HeldRefused extends Refusal {
  constructor(phrase: string, readonly status: 403 | 404 | 409 = 409, values: Record<string, unknown> = {}) { super(phrase, values) }
}

/** The waiting message a moderator is answering, if it is theirs to answer. */
async function toAnswer(fastify: FastifyInstance, serverId: string, heldId: string, byId: string) {
  const [h] = await fastify.db.select().from(heldMessages).where(and(eq(heldMessages.id, heldId), eq(heldMessages.serverId, serverId))).limit(1)
  if (!h || !(await answersIn(fastify, byId, h.channelId))) throw new HeldRefused(tk('Not found'), 404)
  if (h.status !== 'waiting') throw new HeldRefused(h.status === 'posted' ? tk('Someone already posted it.') : tk('It’s no longer waiting.'))
  return h
}

/** Only one answer counts: the row moves on from 'waiting' once. */
async function settle(db: Pick<FastifyInstance['db'], 'update'>, h: Row, change: Partial<Row>) {
  const [done] = await db.update(heldMessages).set({ handledAt: new Date(), ...change })
    .where(and(eq(heldMessages.id, h.id), eq(heldMessages.status, 'waiting'))).returning({ id: heldMessages.id })
  if (!done) throw new HeldRefused(tk('Someone answered it first.'))
}

async function freeFiles(fastify: FastifyInstance, h: Row) {
  if (!h.attachmentIds.length) return
  await fastify.db.update(attachments).set({ heldId: null }).where(eq(attachments.heldId, h.id))
  for (const id of h.attachmentIds) await removeUnsent(fastify.db, id, fastify.log).catch(() => {})
}

/** Tell the sender their message wasn't posted, and give its text back. */
async function tellNotPosted(fastify: FastifyInstance, h: Row, how: { note: string | null; dropped: boolean }) {
  const [ch] = await fastify.db.select({ name: channels.name }).from(channels).where(eq(channels.id, h.channelId)).limit(1)
  // In their language (0.9.20), each sentence whole
  const [author] = await fastify.db.select({ language: user.language }).from(user).where(eq(user.id, h.authorId)).limit(1)
  const t = wordsFor(author)
  const v = { channel: ch ? `#${ch.name}` : null, count: HELD_DAYS }
  const text = how.dropped
    ? (ch ? t('Nobody answered your message in {{channel}} within {{count}} days, so it wasn’t posted.', v) : t('Nobody answered your message in a channel within {{count}} days, so it wasn’t posted.', v))
    : (ch ? t('A moderator didn’t post your message in {{channel}}.', v) : t('A moderator didn’t post your message in a channel.'))
  const data = { channelName: ch?.name ?? null, content: h.content, note: how.note, sentAt: h.createdAt.toISOString(), dropped: how.dropped }
  const [row] = await fastify.db.insert(userNotices).values({ userId: h.authorId, kind: 'held', text, data }).returning()
  fastify.io.to(userRoom(h.authorId)).emit(SocketEvents.USER_NOTICE, { id: row.id, kind: 'held', text, createdAt: row.createdAt.toISOString(), held: data })
}

/**
 * Posting a held message failed (1.0.1): whether the message was written after all, by this very answer (`at`, its time
 * on the row). Null when it wasn't, and it's still waiting. The row says which, as it's marked posted in the message's
 * own transaction; locked to read it, so a transaction whose connection broke as it committed has ended first. Not
 * decided by the nonce alone: the sender chose it, and one that an earlier message has makes the insert fail.
 */
async function postedAnyway(fastify: FastifyInstance, h: Row, byId: string, at: Date): Promise<{ id: string } | null> {
  const [now] = await fastify.db.select({ status: heldMessages.status, byId: heldMessages.handledById, at: heldMessages.handledAt }).from(heldMessages).where(eq(heldMessages.id, h.id)).for('update')
  if (now?.status !== 'posted' || now.byId !== byId || now.at?.getTime() !== at.getTime()) return null
  const [message] = await fastify.db.select({ id: messages.id }).from(messages)
    .where(and(sql`${messages.nonce} = ${h.nonce}::uuid`, eq(messages.channelId, h.channelId), eq(messages.authorId, h.authorId))).limit(1)
  return message ?? null
}

/**
 * Post a held message: it arrives as new, with the time it was really sent
 * kept beside it. The sender must still be able to post there; a thread
 * that has since been locked or deleted can't take it. It stops waiting in
 * the transaction that writes the message (1.0.1), so one that can't be
 * written still waits.
 */
export async function postHeld(fastify: FastifyInstance, serverId: string, heldId: string, byId: string): Promise<{ id: string }> {
  const db = fastify.db
  const h = await toAnswer(fastify, serverId, heldId, byId)
  const access = await getChannelAccess(db, h.authorId, h.channelId)
  const [who] = await db.select({ name: user.name }).from(user).where(eq(user.id, h.authorId)).limit(1)
  // (an author whose account is gone: whole sentences of their own, 0.9.20)
  const name = who?.name
  if (!access || access.adminView) {
    throw name
      ? new HeldRefused(tk('{{name}} can’t see this channel any more, so the message can’t be posted for them.', FILLED_IN_LATER), 409, { name })
      : new HeldRefused(tk('They can’t see this channel any more, so the message can’t be posted for them.'))
  }
  if (!can(access, h.parentId && access.channel.type !== 'pages' ? Permissions.SEND_IN_THREADS : Permissions.SEND_MESSAGES)) {
    throw name ? new HeldRefused(tk('{{name}} can’t post in this channel any more.', FILLED_IN_LATER), 409, { name }) : new HeldRefused(tk('They can’t post in this channel any more.'))
  }
  // Posting paused by an instance Admin (0.9.21): it keeps waiting, to be posted once posting resumes
  if (await pausedIn(fastify, serverId)) throw new HeldRefused(tk('Posting is paused in this server by an instance Admin, so it can’t be posted now. It keeps waiting.'))
  if (h.parentId) {
    const [parent] = await db.select({ id: messages.id, repliesLocked: messages.repliesLocked, threadLockedAt: messages.threadLockedAt }).from(messages)
      .where(and(eq(messages.id, h.parentId), eq(messages.channelId, h.channelId), isNull(messages.deletedAt))).limit(1)
    if (!parent) throw new HeldRefused(tk('The message it replied to is gone.'))
    if (parent.repliesLocked || parent.threadLockedAt) throw new HeldRefused(tk('The thread it replied in is locked now.'))
  }
  // The tags that still exist; the files that are still there.
  const tags = h.tagIds.length ? (await db.select({ id: forumTags.id }).from(forumTags).where(and(eq(forumTags.channelId, h.channelId), inArray(forumTags.id, h.tagIds)))).map((t) => t.id) : []
  const files = h.attachmentIds.length ? (await db.select({ id: attachments.id }).from(attachments).where(and(inArray(attachments.id, h.attachmentIds), eq(attachments.heldId, h.id)))).map((a) => a.id) : []
  // Its @everyone, @here and roles as its author may mention them now (0.9.21: a mentions lock set while it waited
  // takes them, as from a message sent now)
  const content = await allowedMentions(db, h.content, access)
  const at = new Date()
  const message: { id: string } = await deliverMessage(fastify, {
    access, userId: h.authorId, nonce: h.nonce, channelId: h.channelId, parentId: h.parentId, content, title: h.title, postTags: tags,
    attachmentIds: h.attachmentIds.filter((id) => files.includes(id)), heldSentAt: h.createdAt, sensitive: h.sensitive,
    // Only one answer counts (settle, above), here with the message: both are written, or neither. The server's row and
    // the channel's first, as their deletion takes them before what waits in them: the other way round each would hold
    // what the other needs
    guard: async (tx) => {
      await tx.select({ id: servers.id }).from(servers).where(eq(servers.id, serverId)).for('key share')
      await tx.select({ id: channels.id }).from(channels).where(eq(channels.id, h.channelId)).for('key share')
      await settle(tx, h, { status: 'posted', handledById: byId, handledAt: at })
    },
  }).catch(async (err: unknown) => {
    if (err instanceof HeldRefused) throw err
    const written = await postedAnyway(fastify, h, byId, at).catch(() => null)
    if (!written) throw err
    // Written, and something after it failed (telling a thread of it, or the commit's answer lost): it's posted
    fastify.log.warn({ err }, 'a held message was posted, but a step after it failed')
    return written
  })
  reportsChanged(fastify, 'server', serverId)
  tellSender(fastify, h)
  await db.update(heldMessages).set({ messageId: message.id }).where(eq(heldMessages.id, h.id))
  await auditServer(db, { actorId: byId, serverId, category: 'moderation', action: 'held.post', targetUserId: h.authorId, details: { name: who?.name, channel: access.channel.id, heldBy: h.filterName } })
  return message
}

/** Don't post it: it's removed, and the sender is told, with the text and a note if the moderator wrote one. A timeout too, where the moderator may give one. */
export async function refuseHeld(fastify: FastifyInstance, serverId: string, heldId: string, by: { id: string; access: ServerAccess }, p: { note?: string; timeoutMinutes?: number }) {
  const db = fastify.db
  const h = await toAnswer(fastify, serverId, heldId, by.id)
  let timedOut = false
  if (p.timeoutMinutes) {
    if (!can(by.access, Permissions.TIMEOUT_MEMBERS)) throw new HeldRefused(tk('A timeout needs Time out members.'), 403)
    const target = await getServerAccess(db, h.authorId, serverId)
    if (target && !target.adminView) {
      if (target.isOwner || !(by.access.isOwner || target.rank < by.access.rank)) throw new HeldRefused(target.isOwner ? tk('Nobody can time out the Principal.') : tk('You can only time out people whose highest role is below yours.'), 403)
      timedOut = true
    }
  }
  await settle(db, h, { status: 'refused', handledById: by.id, note: p.note || null })
  await freeFiles(fastify, h)
  if (timedOut) {
    await timeOut(fastify, serverId, h.authorId, p.timeoutMinutes!)
  }
  const [who] = await db.select({ name: user.name }).from(user).where(eq(user.id, h.authorId)).limit(1)
  await auditServer(db, { actorId: by.id, serverId, category: 'moderation', action: 'held.refuse', targetUserId: h.authorId, details: { name: who?.name, heldBy: h.filterName, ...(timedOut && { minutes: p.timeoutMinutes }) } })
  await tellNotPosted(fastify, h, { note: p.note || null, dropped: false })
  reportsChanged(fastify, 'server', serverId)
  tellSender(fastify, h)
}

/** The sender takes their own waiting message back. */
export async function deleteHeldMine(fastify: FastifyInstance, heldId: string, userId: string) {
  const [h] = await fastify.db.select().from(heldMessages).where(and(eq(heldMessages.id, heldId), eq(heldMessages.authorId, userId))).limit(1)
  if (!h) throw new HeldRefused(tk('Not found'), 404)
  // Sent while they were a member: an instance Admin now looking in read-only leaves the moderators' queue as it is.
  const access = await getServerAccess(fastify.db, userId, h.serverId)
  if (access && !actsBy(access, Permissions.SEND_MESSAGES)) throw new HeldRefused(tk('Not found'), 404)
  if (h.status !== 'waiting') throw new HeldRefused(tk('It’s no longer waiting.'))
  await settle(fastify.db, h, { status: 'deleted' })
  await freeFiles(fastify, h)
  reportsChanged(fastify, 'server', h.serverId)
  tellSender(fastify, h)
}

/** Hourly: what nobody answered in three days is dropped, and each sender told. */
export async function sweepHeld(fastify: FastifyInstance) {
  const old = await fastify.db.select().from(heldMessages)
    .where(and(eq(heldMessages.status, 'waiting'), lt(heldMessages.createdAt, new Date(Date.now() - HELD_DAYS * 24 * 60 * 60 * 1000)))).limit(200)
  for (const h of old) {
    try {
      await settle(fastify.db, h, { status: 'dropped' })
      await freeFiles(fastify, h)
      await tellNotPosted(fastify, h, { note: null, dropped: true })
      reportsChanged(fastify, 'server', h.serverId)
      tellSender(fastify, h)
    } catch (err) {
      if (!(err instanceof HeldRefused)) fastify.log.warn({ err }, 'dropping a held message failed')
    }
  }
}
