import { randomBytes, randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { and, eq, inArray } from 'drizzle-orm'
import {
  EVERYONE_TOKEN, HERE_TOKEN, MENTION_PATTERN, Permissions, ROLE_MENTION_PATTERN, SocketEvents, mentionedIds, mentionedRoleIds,
  type ForwardInfo, type ForwardResult,
  inEnglish, type Translate,
} from '@slandr/shared'
import { attachments, channels, messageForwards, messages, roles, user, type getDb } from '../db/index.js'
import { can, getChannelAccess } from './access.js'
import { ACCEPT_TO_POST, mustAcceptAbout } from './about.js'
import { describe } from './attachments.js'
import { channelAudience } from './channelEvents.js'
import { allowedMentions } from './mentions.js'
import { mentionsIn, notifyNewMessage, resolveMentions } from './notify.js'
import { outgoing } from './outgoing.js'
import { tellTookPart } from './tell.js'
import { dmBlocked } from './people.js'
import { DEMO_UNREACHABLE, dmHasDemo, isDemo } from './demo.js'
import { avatarOf } from './avatar.js'
import { SendRefused, guardSend } from './e2eeSend.js'
import { authorIn } from './profile.js'
import { allowed } from './rateLimit.js'
import { READINGS_BUSY, ReadingsBusy } from './heavyTurns.js'
import { limitMessage, postingLimit, posted } from './safety.js'
import { getStorage } from './storage.js'
import { reopenConversation } from './dms.js'
import { VERIFY_TO_POST, mustVerifyToPost } from './verification.js'

type Db = ReturnType<typeof getDb>

/**
 * Forwarding (0.9.11). A forward is a new message of the forwarder's own in
 * each place it goes: its content is the line they wrote with it, its files
 * are copies of the original's, and a row beside it keeps what was
 * forwarded. The copy stands on its own, so it outlives the original; the
 * way back to the original is kept while that exists.
 */

/** Each forwarded message's copy of what it forwarded. */
export async function forwardsFor(db: Db, messageIds: string[]): Promise<Map<string, ForwardInfo>> {
  const out = new Map<string, ForwardInfo>()
  if (messageIds.length === 0) return out
  const rows = await db
    .select({
      messageId: messageForwards.messageId, sourceMessageId: messageForwards.sourceMessageId, sourceChannelId: messageForwards.sourceChannelId,
      authorName: messageForwards.authorName, content: messageForwards.content, sentAt: messageForwards.sentAt,
      author: { id: user.id, name: user.name, image: avatarOf(user), bot: user.isBot },
      sourceServerId: channels.serverId, sourceGone: messages.deletedAt,
    })
    .from(messageForwards)
    .leftJoin(user, eq(user.id, messageForwards.authorId))
    .leftJoin(channels, eq(channels.id, messageForwards.sourceChannelId))
    .leftJoin(messages, eq(messages.id, messageForwards.sourceMessageId))
    .where(inArray(messageForwards.messageId, messageIds))
  for (const r of rows) {
    out.set(r.messageId, {
      author: r.author?.id ? { id: r.author.id, name: r.author.name, image: r.author.image, ...(r.author.bot && { bot: true }) } : null,
      authorName: r.authorName, content: r.content, sentAt: r.sentAt.toISOString(),
      // The channel it came from, and the message while it's still there
      source: r.sourceChannelId ? { serverId: r.sourceServerId ?? null, channelId: r.sourceChannelId, messageId: r.sourceGone ? null : r.sourceMessageId } : null,
    })
  }
  return out
}

/** Adds `forward` to the messages that are forwards. */
export async function withForwards<T extends { id: string }>(db: Db, rows: T[]): Promise<(T & { forward?: ForwardInfo })[]> {
  const found = await forwardsFor(db, rows.map((r) => r.id))
  return found.size ? rows.map((r) => (found.has(r.id) ? { ...r, forward: found.get(r.id) } : r)) : rows
}

/** A message's text with its mentions written out as names: what's forwarded mentions nobody. */
async function plainMentions(db: Db, serverId: string | null, content: string) {
  const ids = mentionedIds(content), roleIds = mentionedRoleIds(content)
  const people = ids.length ? await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids)) : []
  const named = roleIds.length && serverId ? await db.select({ id: roles.id, name: roles.name }).from(roles).where(and(eq(roles.serverId, serverId), inArray(roles.id, roleIds))) : []
  return content
    .replace(ROLE_MENTION_PATTERN, (_all, id: string) => `@${named.find((r) => r.id === id)?.name ?? 'deleted-role'}`)
    .replace(MENTION_PATTERN, (_all, id: string) => `@${people.find((u) => u.id === id)?.name ?? 'Deleted User'}`)
    .replaceAll(EVERYONE_TOKEN, '@everyone').replaceAll(HERE_TOKEN, '@here')
}

async function bytesOf(key: string) {
  const chunks: Buffer[] = []
  for await (const chunk of await getStorage().get(key)) chunks.push(Buffer.from(chunk as Uint8Array))
  return Buffer.concat(chunks)
}

type Refusal = { status: number; body: { error: string; message?: string; code?: string } }

/**
 * Forward a message the person can read to each of `to`, with `note`.
 * Answers a refusal when the message itself can't be forwarded, and
 * otherwise what happened in each place: forwarding to three places where
 * one is closed to you still reaches the other two.
 */
/** (its refusals and each place's answer in the forwarder's words, `t`, 0.9.20) */
export async function forwardMessage(fastify: FastifyInstance, me: { id: string }, messageId: string, to: string[], note: string, t: Translate = inEnglish): Promise<Refusal | { results: ForwardResult[] }> {
  const db = fastify.db
  const notFound: Refusal = { status: 404, body: { error: t('Not found') } }
  const [source] = await db
    .select({
      id: messages.id, channelId: messages.channelId, content: messages.content, authorId: messages.authorId, importedAuthor: messages.importedAuthor,
      createdAt: messages.createdAt, deletedAt: messages.deletedAt, event: messages.event, e2eeEpoch: messages.e2eeEpoch, authorName: user.name, sensitive: messages.sensitive,
    })
    .from(messages).leftJoin(user, eq(user.id, messages.authorId)).where(eq(messages.id, messageId)).limit(1)
  const from = source && await getChannelAccess(db, me.id, source.channelId)
  // The same answer for a message that isn't there and one you can't read.
  if (!source || source.deletedAt || !from || !can(from, Permissions.VIEW_CHANNEL) || !can(from, Permissions.READ_HISTORY)) return notFound
  if (source.event) return { status: 400, body: { error: t('Validation failed'), message: t('That line isn’t a message, so it can’t be forwarded.') } }
  // The server can't read it: the person's own device sends its text again (the app does this by itself).
  if (source.e2eeEpoch) return { status: 400, body: { error: t('Validation failed'), code: 'ENCRYPTED_SOURCE', message: t('That message is encrypted, and this version of Slandr can’t forward it.') } }
  if (await mustAcceptAbout(db, me.id)) return { status: 403, body: { error: t('Forbidden'), message: t(ACCEPT_TO_POST), code: 'ABOUT_NOT_ACCEPTED' } }

  // A forward of a forward carries the original: who first wrote it, and where that was.
  const [earlier] = await db.select().from(messageForwards).where(eq(messageForwards.messageId, source.id)).limit(1)
  const copy = earlier
    ? { sourceMessageId: earlier.sourceMessageId, sourceChannelId: earlier.sourceChannelId, authorId: earlier.authorId, authorName: earlier.authorName, content: earlier.content, sentAt: earlier.sentAt }
    : {
      sourceMessageId: source.id, sourceChannelId: source.channelId, authorId: source.authorId, authorName: source.authorName ?? source.importedAuthor ?? 'Deleted User', // i18n-english: stored with the forward as it was
      content: await plainMentions(db, from.channel.serverId, source.content), sentAt: source.createdAt,
    }
  // Not what was removed to make room (0.9.18): there's no file left to copy
  const all = await db.select().from(attachments).where(and(eq(attachments.messageId, source.id), eq(attachments.encrypted, false))).orderBy(attachments.createdAt, attachments.id)
  // A video still waiting its turn (0.9.19, part twelve) can be forwarded once it's ready; one that failed has nothing to copy
  if (all.some((f) => f.state === 'preparing')) return { status: 409, body: { error: t('Conflict'), code: 'VIDEO_PREPARING', message: t('Its video is still being prepared. Forward it once it’s ready.') } }
  const files = all.filter((f): f is typeof f & { storageKey: string } => f.storageKey !== null && !f.removedAt)
  // Only a video that couldn't be prepared: nothing of it was kept, in its own words (not "removed to make room")
  if (!copy.content && files.length === 0 && all.length && all.every((f) => f.state === 'failed')) return { status: 410, body: { error: t('Gone'), code: 'VIDEO_FAILED', message: t('Its video couldn’t be prepared, so there’s nothing to forward.') } }
  if (!copy.content && files.length === 0 && all.length) return { status: 410, body: { error: t('Gone'), code: 'REMOVED_FOR_ROOM', message: t('Its files were removed to make room, so there’s nothing to forward.') } }
  if (!copy.content && files.length === 0) return { status: 400, body: { error: t('Validation failed'), message: t('There’s nothing in that message to forward.') } }

  const storage = getStorage()
  const results: ForwardResult[] = []
  // A demo account (0.9.19) sends and takes no direct messages: a forward into one is a direct message too
  const demoSender = await isDemo(db, me.id)
  for (const channelId of [...new Set(to)]) {
    const no = (error: string, code?: string) => { results.push({ channelId, error, ...(code && { code }) }) }
    const access = await getChannelAccess(db, me.id, channelId)
    if (!access || !can(access, Permissions.VIEW_CHANNEL)) { no(t('Not found'), 'NOT_FOUND'); continue }
    const [place] = await db.select({ name: channels.name, type: channels.type, encryption: channels.encryption }).from(channels).where(eq(channels.id, channelId)).limit(1)
    if (!access.dm && place.type !== 'text') { no(t('Messages are forwarded to text channels and direct messages.'), 'WRONG_KIND'); continue }
    if (!can(access, Permissions.SEND_MESSAGES)) { no(t('Your roles there don’t include Send messages.'), 'NO_SEND'); continue }
    if (files.length && !access.dm && !can(access, Permissions.ATTACH_FILES)) { no(t('It has files, and your roles there don’t include Attach files.'), 'NO_FILES'); continue }
    if (await mustVerifyToPost(db, me.id, access.channel.serverId)) { no(t(VERIFY_TO_POST), 'EMAIL_UNVERIFIED'); continue }
    if (access.dm && !access.channel.isGroup && (await dmBlocked(db, channelId, me.id))) { no(t('You can’t message them.')); continue }
    if (access.dm && (demoSender || (await dmHasDemo(db, channelId, me.id)))) { no(t(DEMO_UNREACHABLE), 'DEMO'); continue }
    // An encrypted conversation takes nothing plain (1.0.0: and nothing sealed, which this version doesn't make).
    if (access.dm && place.encryption === 'on') { no(t('That conversation is encrypted, and this version of Slandr can’t send into it.'), 'ENCRYPTED_PLACE'); continue }
    if (!(await allowed(fastify, 'message', me.id))) { no(t('You’re sending messages too fast. Wait a moment.'), 'RATE_LIMITED'); continue }
    const said = access.dm ? note : await allowedMentions(db, note, access)
    // Timeouts, slow mode, word filters and spam limits judge the whole of what arrives: the line and what's forwarded,
    // and its pictures' alt text (0.9.18), which comes with them. A forward can't wait for a moderator: a holding
    // filter refuses it, and one that reports lets it through with the alt text in the report.
    // (One place's filters too busy to read it: not sent there, and each other place still gets its own answer)
    let limit: Awaited<ReturnType<typeof postingLimit>>
    try {
      limit = await postingLimit(fastify, { t, userId: me.id, access, kind: 'message', content: [said, copy.content].filter(Boolean).join('\n'), also: files.map((f) => f.altText) })
    } catch (err) {
      if (!(err instanceof ReadingsBusy)) throw err
      no(t(READINGS_BUSY), err.code)
      continue
    }
    if (limit) { no(limitMessage(limit, place.name ?? '', t), limit.code); continue }

    // The files are copied, so each message's files are its own (deleting the original takes only the original's).
    const copied: { storageKey: string; previewKey: string | null; of: (typeof files)[number] }[] = []
    try {
      for (const f of files) {
        const folder = `attachments/${channelId}/${randomBytes(16).toString('hex')}`
        const storageKey = `${folder}/file`, previewKey = f.previewKey ? `${folder}/preview` : null
        await storage.put(storageKey, await bytesOf(f.storageKey), f.contentType.startsWith('image/') || f.durationMs != null ? f.contentType : 'application/octet-stream')
        copied.push({ storageKey, previewKey: null, of: f })
        if (previewKey && f.previewKey) { await storage.put(previewKey, await bytesOf(f.previewKey), 'image/webp'); copied[copied.length - 1].previewKey = previewKey }
      }
      const { message, rows } = await db.transaction(async (tx) => {
        // (0.10.0 E3-4 fix round 1, the reader's S3: into a conversation, the send guard first in the insert's transaction,
        // as every message there: the flag read above was read before the files were copied, and a turn-on since then
        // refuses the forward here, ENCRYPTED_ONLY. lib/e2eeSend.ts)
        if (access.dm) await guardSend(tx, { channelId })
        const [{ search: _search, ...message }] = await tx.insert(messages)
          // Sensitive and the pictures' alt text go with them (0.9.18)
          .values({ nonce: randomUUID(), channelId, authorId: me.id, content: said, parentId: null, viaAdmin: access.adminView === 'moderate', sensitive: source.sensitive && copied.some((c) => c.of.width !== null) })
          .returning()
        await tx.insert(messageForwards).values({ messageId: message.id, ...copy })
        // Into a conversation someone closed: back on their list (0.9.18)
        if (access.dm) await reopenConversation(tx, channelId)
        const rows = copied.length ? await tx.insert(attachments).values(copied.map((c) => ({
          messageId: message.id, channelId, uploaderId: me.id, storageKey: c.storageKey, previewKey: c.previewKey, filename: c.of.filename,
          contentType: c.of.contentType, bytes: c.of.bytes, width: c.of.width, height: c.of.height, altText: c.of.altText, createdAt: c.of.createdAt, sentAt: message.createdAt,
          // A video plays where it's forwarded to, as where it came from (0.9.18): its length comes along
          durationMs: c.of.durationMs,
        }))).returning() : []
        return { message, rows }
      })
      await posted(fastify, access, me.id)
      const serverId = access.channel.serverId
      const [author] = await db.select((({ id, name, image, bot, demo }) => ({ id, name, image, bot, demo }))(authorIn(serverId))).from(user).where(eq(user.id, me.id)).limit(1)
      const forward = (await forwardsFor(db, [message.id])).get(message.id)
      const described = rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id)).map(describe)
      const resolved = await resolveMentions(db, serverId, [message.content])
      fastify.io.to(`channel:${channelId}`).emit(SocketEvents.MESSAGE_NEW, { ...message, author, mentions: access.dm ? [] : mentionsIn(message.content, resolved), attachments: described, reactions: [], forward })
      if (serverId) outgoing(fastify, serverId, 'message.posted', { message: { id: message.id, channelId, parentId: null, content: message.content, createdAt: new Date(message.createdAt).toISOString(), author: { id: author.id, name: author.name, bot: !!author.bot } } }, channelId)
      void tellTookPart('message.posted', db, me.id, serverId, channelId)
      fastify.io.to(await channelAudience(fastify, access.channel)).emit(SocketEvents.CHANNEL_ACTIVITY, { serverId, channelId, messageId: message.id, authorId: me.id })
      // What a notification says: their own line, or that something was forwarded (which mentions nobody).
      const what = copy.content || (described.length === 1 ? `📎 ${described[0].filename}` : `📎 ${described.length} files`)
      notifyNewMessage(fastify, { id: message.id, channelId, authorId: me.id, content: message.content || `Forwarded: ${what}` })
        .catch((err) => fastify.log.error({ err }, 'sending notifications failed'))
      results.push({ channelId, messageId: message.id })
    } catch (err) {
      for (const c of copied) for (const key of [c.storageKey, c.previewKey]) if (key) await storage.remove(key).catch(() => {})
      if (err instanceof SendRefused) { no(t('That conversation is encrypted, and this version of Slandr can’t send into it.'), 'ENCRYPTED_PLACE'); continue }
      // A file gone from storage meanwhile (removed to make room, 0.9.18): said plainly, not as a failure of ours
      const code = (err as { code?: string } | null)?.code
      if (code === 'ENOENT' || code === 'NoSuchKey' || code === 'NotFound') { no(t('A file in it was removed to make room.'), 'REMOVED_FOR_ROOM'); continue }
      fastify.log.error({ err }, 'forwarding a message failed')
      no(t('That didn’t send.'))
    }
  }
  return { results }
}
