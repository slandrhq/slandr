import { allowedMentions } from '../../lib/mentions.js'
import type { Server, Socket } from 'socket.io'
import type { FastifyInstance } from 'fastify'
import { Permissions, SocketEvents, SendMessageSchema } from '@slandr/shared'
import { attachments, messages } from '../../db/index.js'
import { checkPostTags } from '../../lib/forums.js'
import { isShown } from '../../lib/attachments.js'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { can, getChannelAccess, isSessionActive } from '../../lib/access.js'
import { dmBlocked } from '../../lib/people.js'
import { DEMO_UNREACHABLE, dmHasDemo } from '../../lib/demo.js'
import { VERIFY_TO_POST, mustVerifyToPost } from '../../lib/verification.js'
import { ACCEPT_TO_POST, mustAcceptAbout } from '../../lib/about.js'

import { allowed } from '../../lib/rateLimit.js'
import { limitMessage, postingCheck, reportCaught } from '../../lib/safety.js'
import { deliverMessage } from '../../lib/posting.js'
import { REFUSED_WORDS, SendRefused, guardSend } from '../../lib/e2eeSend.js'
import { holdMessage } from '../../lib/held.js'
import { channels } from '../../db/index.js'
import { socketT } from '../../lib/i18n.js'
import { READINGS_BUSY, ReadingsBusy } from '../../lib/heavyTurns.js'
import type { Translate } from '@slandr/shared'
import { sayFailed, storeFailure } from '../../lib/stores.js'
import { holdsNul } from '../../lib/longLists.js'

export function registerMessageHandlers(
  io: Server,
  socket: Socket,
  fastify: FastifyInstance,
  userId: string
) {
  // Its refusals in the words of whoever is connected (0.9.20, lib/i18n.ts's socketT; read at each answer)
  const t: Translate = (key, options) => socketT(socket)(key, options)
  socket.on(SocketEvents.MESSAGE_SEND, async (data, ack) => {
    // Its limit before it's read (0.10.0): past it, nothing is parsed; Redis not answering refuses it too
    if (!(await allowed(fastify, 'message', (socket.data.limitKey as string | undefined) ?? userId).catch(() => false))) {
      return ack?.({ success: false, error: t("You're sending messages too fast. Wait a moment."), code: 'RATE_LIMITED' })
    }
    const result = SendMessageSchema.safeParse(data)
    // (a NUL anywhere in it, which the database can't keep, is refused as app.ts refuses one in a request: 1.0.1)
    if (!result.success || holdsNul(result.data)) {
      return ack?.({ success: false, error: t('Invalid message data') })
    }

    // Anything sealed (1.0.0): encrypted messages aren't in this version, so a message with an epoch (an app of 0.10.2 or
    // earlier) is refused before anything else reads it, wherever it was sent
    if (result.data.e2ee) return ack?.({ success: false, error: t(REFUSED_WORDS.ENCRYPTION_UNAVAILABLE.send), code: 'ENCRYPTION_UNAVAILABLE' })

    const { nonce, channelId, parentId } = result.data
    let content = result.data.content
    const attachmentIds = [...new Set(result.data.attachmentIds ?? [])]

    try {
      if (!(await isSessionActive(fastify.db, socket.data.sessionId))) {
        socket.disconnect(true)
        return
      }

      // Same answer for "no such channel" and "not a member" so the socket
      // can't be used to probe for channel ids.
      const access = await getChannelAccess(fastify.db, userId, channelId)
      if (!access || !can(access, Permissions.VIEW_CHANNEL)) {
        return ack?.({ success: false, error: t('Not found') })
      }
      // A reply in a thread takes Send messages in threads (0.9.11), so a channel can be read-only and still be
      // discussed under its messages; a page's discussion stays under Send messages, as a pages channel has nothing else to send.
      const inThread = !!parentId && !access.dm && access.channel.type !== 'pages'
      if (!can(access, inThread ? Permissions.SEND_IN_THREADS : Permissions.SEND_MESSAGES)) {
        return ack?.({ success: false, error: inThread ? t('Your roles here don’t include Send messages in threads.') : t('Forbidden') })
      }
      if (await mustVerifyToPost(fastify.db, userId, access.channel.serverId)) {
        return ack?.({ success: false, error: t(VERIFY_TO_POST), code: 'EMAIL_UNVERIFIED' })
      }
      // A change to About <instance> waits to be accepted (0.7.2).
      if (await mustAcceptAbout(fastify.db, userId)) {
        return ack?.({ success: false, error: t(ACCEPT_TO_POST), code: 'ABOUT_NOT_ACCEPTED' })
      }
      // A block either way ends a one-to-one conversation (2.10); the history
      // stays readable. In a group, their messages collapse for you instead.
      if (access.dm && !access.channel.isGroup && (await dmBlocked(fastify.db, channelId, userId))) {
        return ack?.({ success: false, error: t('You can’t message them.') })
      }
      // A demo account (0.9.19) sends and takes no direct messages, even in a conversation from before it was one
      if (access.dm && (socket.data.demo || (await dmHasDemo(fastify.db, channelId, userId)))) {
        return ack?.({ success: false, error: t(DEMO_UNREACHABLE), code: 'DEMO' })
      }

      // An encrypted conversation (0.9.2) takes no plain message (1.0.0: nor a sealed one, refused above), until someone in
      // it continues without encryption. Read here so it's refused before the filters or anything else reads its words, and
      // again first in the message's transaction (lib/e2eeSend.ts), so a plain message is never stored while it's on.
      const [{ encryption }] = access.dm ? await fastify.db.select({ encryption: channels.encryption }).from(channels).where(eq(channels.id, channelId)).limit(1) : [{ encryption: 'off' }]
      if (encryption === 'on') return ack?.({ success: false, error: t(REFUSED_WORDS.ENCRYPTED_ONLY.send), code: 'ENCRYPTED_ONLY' })

      // @everyone, @here and roles only as the sender may mention them (0.7.5).
      content = await allowedMentions(fastify.db, content, access)

      // Nonce-based deduplication — prevents double-send on retry. Scoped to
      // the author so replaying someone else's nonce reveals nothing.
      const existing = await fastify.db
        .select({ id: messages.id, createdAt: messages.createdAt })
        .from(messages)
        .where(and(eq(messages.nonce, nonce), eq(messages.authorId, userId)))
        .limit(1)

      if (existing.length > 0) {
        return ack?.({ success: true, messageId: existing[0].id, createdAt: existing[0].createdAt.toISOString(), duplicate: true })
      }

      // A reply goes in the thread of a top-level message in this channel.
      // Direct messages have no threads.
      if (parentId && access.dm) return ack?.({ success: false, error: t("Direct messages don't have threads.") })
      // A pages channel (0.7.4) has no messages of its own, only each page's discussion.
      if (!parentId && access.channel.type === 'pages') return ack?.({ success: false, error: t('Pages channels hold pages. Reply in a page’s discussion instead.') })
      // A forum (0.9.11): what's sent to the channel itself is a post, with a title and its tags.
      // A gallery's post (0.9.18) may have no title (its first line shows instead), and carries a picture.
      const forum = access.channel.type === 'forum'
      let postTags: string[] = []
      let title = forum && !parentId ? result.data.title : undefined
      if (forum && !parentId) {
        const [settings] = await fastify.db.select({ requireTag: channels.forumRequireTag, layout: channels.forumLayout }).from(channels).where(eq(channels.id, channelId)).limit(1)
        const gallery = settings?.layout === 'gallery'
        if (gallery) {
          title = title ?? ''
          const files = attachmentIds.length ? await fastify.db.select({ id: attachments.id, contentType: attachments.contentType, width: attachments.width, durationMs: attachments.durationMs, state: attachments.state })
            .from(attachments).where(and(inArray(attachments.id, attachmentIds), eq(attachments.uploaderId, userId), eq(attachments.channelId, channelId), isNull(attachments.messageId))) : []
          // A video plays as a picture shows (0.9.18): a post may start with either
          if (!files.some(isShown)) return ack?.({ success: false, error: t('Add a picture or a video: every post here starts with one.'), code: 'PICTURE_NEEDED' })
          if (files.some((f) => !isShown(f))) return ack?.({ success: false, error: t('A post here carries pictures and videos only. Attach other files in a reply.'), code: 'PICTURES_ONLY' })
        } else if (!title) return ack?.({ success: false, error: t('A post needs a title.'), code: 'TITLE_NEEDED' })
        const checked = await checkPostTags(fastify.db, { id: channelId, requireTag: !!settings?.requireTag }, result.data.tagIds ?? [], can(access, Permissions.MANAGE_THREADS), [], t)
        if ('error' in checked) return ack?.({ success: false, error: checked.error, code: 'TAGS' })
        postTags = checked.ok
      }
      if (parentId) {
        const [parent] = await fastify.db
          .select({ id: messages.id, repliesLocked: messages.repliesLocked, threadLockedAt: messages.threadLockedAt })
          .from(messages)
          .where(and(eq(messages.id, parentId), eq(messages.channelId, channelId), isNull(messages.parentId), isNull(messages.deletedAt)))
          .limit(1)
        if (!parent) return ack?.({ success: false, error: t("That message can't be replied to.") })
        // A pinned message with replies turned off (3.1).
        if (parent.repliesLocked) return ack?.({ success: false, error: t('Replies are turned off for this message.') })
        // A thread, or a forum's post, locked by someone with Manage threads (0.9.11).
        if (parent.threadLockedAt) return ack?.({ success: false, error: forum ? t('This post is locked.') : t('This thread is locked.'), code: 'THREAD_LOCKED' })
      }

      // A poll (0.7.5): Create polls where you can post (anyone in a DM), no
      // files with it, and the question is the message.
      const poll = result.data.poll
      if (poll) {
        if (!access.dm && !can(access, Permissions.CREATE_POLLS)) return ack?.({ success: false, error: t('Your roles here don’t include Create polls.') })
        if (attachmentIds.length) return ack?.({ success: false, error: t('A poll can’t have files with it.') })
        // (its question is the message, and the poll's own: @everyone, @here and roles only as the sender may mention
        // them, as above, in what's stored and what notifies)
        poll.question = await allowedMentions(fastify.db, poll.question, access)
        content = poll.question
      }

      // Files (3.18): your own uploads for this channel, not yet sent.
      let scanHold = false
      let mine: { id: string; encrypted: boolean; scanHold: boolean; contentType: string; width: number | null; durationMs: number | null; altText: string | null; state: 'preparing' | 'failed' | null }[] = []
      if (attachmentIds.length) {
        if (!access.dm && !can(access, Permissions.ATTACH_FILES)) return ack?.({ success: false, error: t('Your roles here don\u2019t include Attach files.') })
        mine = await fastify.db
          .select({ id: attachments.id, encrypted: attachments.encrypted, scanHold: attachments.scanHold, contentType: attachments.contentType, width: attachments.width, durationMs: attachments.durationMs, altText: attachments.altText, state: attachments.state })
          .from(attachments)
          .where(and(inArray(attachments.id, attachmentIds), eq(attachments.uploaderId, userId), eq(attachments.channelId, channelId), isNull(attachments.messageId), isNull(attachments.pageId)))
        if (mine.length !== attachmentIds.length) return ack?.({ success: false, error: t('Some of the files are gone. Attach them again.') })
        // A video that couldn't be prepared (0.9.19, part twelve): nothing of it was kept, so there's nothing to send
        if (mine.some((a) => a.state === 'failed')) return ack?.({ success: false, error: t('A video couldn’t be prepared. Remove it, then send.'), code: 'VIDEO_FAILED' })
        // A plain message carries no sealed file (0.9.2; 1.0.0 takes no new one, but one uploaded before the update can be waiting).
        if (mine.some((a) => a.encrypted)) return ack?.({ success: false, error: t('Some of the files were attached before encryption changed here. Attach them again.'), code: 'ENCRYPTION_MISMATCH' })
        scanHold = mine.some((a) => a.scanHold)
      }
      // Alt text for its pictures (0.9.18): what's sent with it, for its own uploads. It's written
      // only once the message may go (deliverMessage), or waits with it when it's held. Read by the filters below with
      // what each picture already carries (written in the tray earlier, before a filter that now catches it).
      const alts = Object.fromEntries(Object.entries(result.data.alts ?? {}).filter(([id]) => attachmentIds.includes(id)))
      const altTexts = [...Object.values(alts), ...mine.filter((a) => !(a.id in alts) && a.altText).map((a) => a.altText!)].filter(Boolean)
      // Sensitive blurs pictures and videos: a message of other files alone isn't
      const sensitive = !!result.data.sensitive && mine.some(isShown)

      // Timeouts, new members, slow mode and spam (0.6.0), and the filters and link rules over everything written
      // (0.9.12): the message, a post's title, a poll's question and answers. Last, so a message that would have been
      // turned away for another reason costs nobody a timeout.
      const found = await postingCheck(fastify, {
        userId, access, kind: 'message', content, also: [title, ...altTexts, ...(poll?.answers.map((a) => a.text) ?? [])],
        // A message or a forum post can wait for a moderator; a poll can't.
        canHold: !poll, what: 'a poll', t,
      })
      if (found.limit) {
        const [ch] = await fastify.db.select({ name: channels.name }).from(channels).where(eq(channels.id, channelId)).limit(1)
        return ack?.({ success: false, error: limitMessage(found.limit, ch?.name ?? '', t), code: found.limit.code, limit: found.limit })
      }
      // A picture an image scanner wants looked at holds its message the same way.
      const hold = found.hold ?? (scanHold ? { action: 'hold' as const, by: 'filter' as const, filterId: null, name: 'Image scanning', instance: true, word: null, hit: null, timeoutMinutes: 0, report: false } : null) // i18n-english: the hold's name, stored with the held message
      if (hold && access.channel.serverId) {
        const held = await holdMessage(fastify, { serverId: access.channel.serverId, channelId, authorId: userId, parentId: parentId ?? null, nonce, content, title: title ?? null, tagIds: postTags, attachmentIds, sensitive, alts, verdict: hold })
        return ack?.({ success: true, held })
      }

      const message = await deliverMessage(fastify, {
        access, userId, nonce, channelId, parentId: parentId ?? null, content, title, postTags, poll, attachmentIds, sensitive, alts,
        // (0.10.0 E3-4: a direct conversation's flag, checked again first in the message's transaction)
        ...(access.dm && { guard: (tx) => guardSend(tx, { channelId }) }),
      })
      // Let through and reported: the report points at the message.
      if (found.report && access.channel.serverId) {
        await reportCaught(fastify, { verdict: found.report, serverId: access.channel.serverId, channelId, userId, content: [content, title, ...altTexts].filter(Boolean).join('\n'), messageId: message.id, letThrough: true })
      }
      ack?.({ success: true, messageId: message.id, createdAt: new Date(message.createdAt).toISOString() })
    } catch (err) {
      if (err instanceof ReadingsBusy) return ack?.({ success: false, error: t(READINGS_BUSY), code: err.code })
      // (0.10.0 E3-4: refused inside the message's transaction, nothing stored: lib/e2eeSend.ts)
      if (err instanceof SendRefused) return ack?.({ success: false, error: t(REFUSED_WORDS[err.code].send), code: err.code })
      // (a store that didn't answer said at most once a minute, not once a message: lib/stores.ts)
      if (storeFailure(err)) sayFailed(fastify.log, 'Saving a message', err, 'error')
      else fastify.log.error(err, 'Failed to save message')
      ack?.({ success: false, error: t('Failed to send message') })
    }
  })
}
