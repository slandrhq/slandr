import { dropPollsOf, withPolls } from '../../lib/polls.js'
import { withReactions } from '../../lib/reactions.js'
import { removeAttachmentsIn, removeAttachmentsOf, withAttachments } from '../../lib/attachments.js'
import { withForwards } from '../../lib/forwards.js'
import type { FastifyPluginAsync } from 'fastify'
import { eq, and, asc, desc, isNull, max, or, sql } from 'drizzle-orm'
import { aroundWindow } from '../../lib/history.js'
import {
  ChannelNameSchema, CreateChannelSchema, EditMessageSchema, UpdateChannelSchema, MessageHistoryQuerySchema, ThreadQuerySchema, Permissions, SocketEvents, ReorderChannelsSchema, PinMessageSchema,
  MAX_CHANNELS_PER_SERVER, slowModeFloor,
  issueWords,
} from '@slandr/shared'
import { alias } from 'drizzle-orm/pg-core'
import { categoryFolds, channels, messageForwards, messages, polls, user, voiceCompact } from '../../db/index.js'
import { isPageRoot } from '../../lib/pages.js'
import { moveToCategory, refreshPrivacy, setPrivate, sync } from '../../lib/overrides.js'
import { allowedMentions } from '../../lib/mentions.js'
import { releaseChannelsOf } from '../../lib/categories.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { requireMember, requirePermission } from '../../middleware/serverAccess.js'
import { LOOKING_ONLY, actsBy, can, channelPermissionsOf, getChannelAccess, visibleChannelsSql } from '../../lib/access.js'
import { postInfos, withPosts } from '../../lib/forums.js'
import { serverRoom, userRoom } from '../../socket/handlers/presence.js'
import { mentionsIn, resolveMentions } from '../../lib/notify.js'
import { auditServer } from '../../lib/audit.js'
import { channelAudience, channelVisibilityChanged } from '../../lib/channelEvents.js'
import { announceThread, followState, lastReplyAtSql, markThreadRead, replyCountSql, setFollowing, threadUnreadSql } from '../../lib/threads.js'
import { authorIn } from '../../lib/profile.js'

import { beforeDeleting } from '../../lib/deletions.js'
import { endInvites, isCallChannel, voiceChannelDeleted } from '../../lib/voice.js'
import { lockValueOf, locksFor, refuseLocked, refuseVoiceLimit } from '../../lib/locks.js'
import { SLOWED_TYPES, edited, limitMessage, postingLimit, secondsText } from '../../lib/safety.js'
import { ACCEPT_TO_POST, mustAcceptAbout } from '../../lib/about.js'
import { channelGoing, forgetOutgoing, outgoing } from '../../lib/outgoing.js'
import { markUnreadAt, readsChanged } from '../../lib/reads.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { channelPeopleCeiling, talkLimitChanged, talkingCeiling } from '../../lib/talk.js'
import { instanceName } from '../../lib/instance.js'
import { servers } from '../../db/index.js'
import { REFUSED_WORDS } from '../../lib/e2eeSend.js'

const channelRoom = (channelId: string) => `channel:${channelId}`

// Registered with prefix /api/servers/:serverId/channels, so every route here
// has :serverId in its params and the server access guards work unchanged.
//
// Every channel-level query filters by BOTH channelId and serverId. Without
// that, a user with MANAGE_CHANNELS in server A could edit or delete a channel
// in server B just by knowing its id.
const channelRoutes: FastifyPluginAsync = async (fastify) => {
  /** What a new voice channel starts with: the server's own default (0.9.18, part seven). The lower of it and the instance's ceiling holds. */
  async function newTalkLimit(serverId: string) {
    const [s] = await fastify.db.select({ n: servers.talkLimitDefault }).from(servers).where(eq(servers.id, serverId)).limit(1)
    return s?.n ?? null
  }

  /** One of this server's categories (0.7.5). */
  const categoryIn = async (serverId: string, id: string) =>
    (await fastify.db.select({ id: channels.id }).from(channels).where(and(eq(channels.id, id), eq(channels.serverId, serverId), eq(channels.type, 'category'))).limit(1)).length > 0

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/channels
  // List all channels in a server, in sidebar order. createdAt is the
  // tiebreaker in case two channels ever end up with the same position.
  // ----------------------------------------------------------------
  fastify.get('/', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }

      // The channels you can see, each by its own permissions (visibleChannelsSql, below): 0.10.0 asks View channel
      // server-wide no longer first, so a member whose roles don't give it (a server whose @everyone isn't given View,
      // the "verified role" setup) sees what a channel's allow, moderating it or Manage channels opens, as
      // getChannelAccess does.

      // Unread: someone else posted since you last had the channel open, or
      // since you joined if you never have. The outer columns are spelled
      // out: drizzle writes a bare "id" in a one-table query, which inside
      // the subquery would mean the message's id.
      const me = request.user!.id
      // Where you left off: the "New" divider goes before the first message
      // after this.
      const lastReadAt = sql<Date>`coalesce(
        (select r.last_read_at from channel_reads r where r.user_id = ${me} and r.channel_id = "channels"."id"),
        (select sm.joined_at from server_members sm where sm.user_id = ${me} and sm.server_id = "channels"."server_id")
      )`.mapWith(messages.createdAt)
      // A pages channel (0.7.4) is unread while a page has changed since you
      // last read it (by someone else); its messages are only discussions.
      const pagesUnread = sql`exists (
        select 1 from pages p
        where p.channel_id = "channels"."id"
          and p.updated_by is distinct from ${me}
          and p.updated_at > coalesce(
            (select pr.read_at from page_reads pr where pr.user_id = ${me} and pr.page_id = p.id),
            (select sm.joined_at from server_members sm where sm.user_id = ${me} and sm.server_id = "channels"."server_id"),
            p.created_at
          )
      )`
      const unread = sql<boolean>`case when "channels"."type" = 'pages' then ${pagesUnread} when "channels"."type" = 'stage' then false else exists (
        select 1 from messages m
        where m.channel_id = "channels"."id"
          and m.parent_id is null
          and m.deleted_at is null
          and m.author_id is distinct from ${me}
          and m.created_at > coalesce(
            (select r.last_read_at from channel_reads r where r.user_id = ${me} and r.channel_id = "channels"."id"),
            (select sm.joined_at from server_members sm where sm.user_id = ${me} and sm.server_id = "channels"."server_id")
          )
      ) end`

      // Someone mentioned you there since then (the "@" in the channel list). Never someone you blocked (0.9.13),
      // as the server list's count and Home's Mentions leave them out (lib/unreadMentions.ts): the three agree.
      // Their message is still unread there: `unread` above asks nothing about blocks.
      // i18n-english: SQL
      const mentioned = sql<boolean>`"channels"."type" <> 'pages' and exists (
        select 1 from messages m
        where m.channel_id = "channels"."id"
          and m.parent_id is null
          and m.deleted_at is null
          and m.author_id is distinct from ${me}
          and m.created_at > ${lastReadAt}
          and not exists (select 1 from blocks bl where bl.blocker_id = ${me} and bl.blocked_id = m.author_id)
          and (position(${`<@${me}>`} in m.content) > 0
            -- @everyone, @here and your roles (0.7.5), unless you ignore them here
            or ((position('<!everyone>' in m.content) > 0 or position('<!here>' in m.content) > 0)
              and not coalesce((select ns.ignore_everyone from notification_settings ns where ns.user_id = ${me} and ns.server_id = "channels"."server_id"), false))
            or (position('<@&' in m.content) > 0
              and not coalesce((select ns.ignore_roles from notification_settings ns where ns.user_id = ${me} and ns.server_id = "channels"."server_id"), false)
              and exists (select 1 from member_roles mr where mr.user_id = ${me} and mr.server_id = "channels"."server_id"
                and position('<@&' || mr.role_id::text || '>' in m.content) > 0)))
      )`

      const rows = await fastify.db
        .select({
          id: channels.id,
          serverId: channels.serverId,
          name: channels.name,
          type: channels.type,
          topic: channels.topic,
          position: channels.position,
          createdAt: channels.createdAt,
          updatedAt: channels.updatedAt,
          unread,
          mentioned,
          lastReadAt,
          isPrivate: channels.isPrivate,
          // Categories (0.7.5): the one it's in, whether it follows its
          // permissions, and (for a category) whether you've folded it
          parentId: channels.parentId,
          permissionsSynced: channels.permissionsSynced,
          folded: sql<boolean>`exists (select 1 from category_folds f where f.category_id = "channels"."id" and f.user_id = ${me})`,
          // (a voice channel) whether you show its people as avatars only (0.7.7)
          compact: sql<boolean>`exists (select 1 from voice_compact v where v.channel_id = "channels"."id" and v.user_id = ${me})`,
          memberLimit: channels.memberLimit,
          // People talking at once (0.9.18, part seven): its own number, or null
          talkLimit: channels.talkLimit,
          slowModeSeconds: channels.slowModeSeconds,
          // A forum (0.9.11): what it asks of a post, and how its list starts out
          forumRequireTag: channels.forumRequireTag,
          forumSort: channels.forumSort,
          // Its layout, and where a gallery's view starts (0.9.18)
          forumLayout: channels.forumLayout,
          forumGalleryView: channels.forumGalleryView,
          // Age-restricted (0.9.12)
          ageRestricted: channels.ageRestricted,
          moderator: sql<boolean>`exists (select 1 from channel_moderators cm where cm.channel_id = "channels"."id" and cm.user_id = ${me})`,
        })
        .from(channels)
        .where(visibleChannelsSql(request.serverAccess!, me, serverId))
        .orderBy(asc(channels.position), asc(channels.createdAt))

      // What you may do in each (0.9.11): your roles' permissions with the channel's own on top
      const mine = await channelPermissionsOf(fastify.db, me, serverId, request.serverAccess!, rows)
      // An age-restricted channel shows its name and the question until you've said you're 18 or older (0.9.12):
      // nothing of what's in it, no unread mark, nothing you may do there. `gated` says whether you're still to be
      // asked or answered no.
      const [mineAge] = rows.some((c) => c.ageRestricted) ? await fastify.db.select({ adult: user.adult, isBot: user.isBot }).from(user).where(eq(user.id, me)).limit(1) : []
      const closed = !!mineAge && !(mineAge.adult === true || mineAge.isBot)
      return reply.send({
        channels: rows.map((c) => c.ageRestricted && closed
          ? { ...c, topic: null, unread: false, mentioned: false, lastReadAt: null, permissions: 0n, gated: mineAge.adult === false ? 'no' as const : 'ask' as const }
          : { ...c, permissions: mine.get(c.id) ?? 0n }),
      })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/channels
  // Create a channel. New channels go to the bottom of the list
  // (max position + 1, or 0 for the first channel).
  // ----------------------------------------------------------------
  fastify.post('/', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }

      const result = CreateChannelSchema.safeParse(request.body)
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }

      const { name, type, topic, isPrivate, memberLimit, parentId, forumLayout } = result.data
      // Settings locked by an instance Admin (0.9.0): voice channels take at most so many.
      if (type === 'voice') {
        const locks = await locksFor(fastify.db, serverId)
        const cap = lockValueOf(locks, 'video')?.memberLimitMax
        if (cap && (!memberLimit || memberLimit > cap)) return refuseVoiceLimit(request, reply, locks.video, cap)
        // People in one call (0.9.18, slice 7b): a channel's own number stays under the instance's
        const ceiling = await channelPeopleCeiling(fastify.db)
        if (memberLimit && memberLimit > ceiling) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('{{instance}} takes at most {{count}} people in one call.', { instance: instanceName(), count: ceiling, defaultValue_one: '{{instance}} takes at most {{count}} person in one call.' }) })
      }
      // Its category (0.7.5): one of this server's.
      if (parentId && !(await categoryIn(serverId, parentId))) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('No such category here.') })

      const [{ maxPosition, count: existing }] = await fastify.db
        .select({ maxPosition: max(channels.position), count: sql<number>`count(*)::int` })
        .from(channels)
        .where(eq(channels.serverId, serverId))
      // A server has at most so many channels and categories (0.9.0), so the
      // channel list stays one list.
      if (existing >= MAX_CHANNELS_PER_SERVER) {
        return reply.status(409).send({ error: request.t('Conflict'), code: 'TOO_MANY_CHANNELS', message: request.t('A server has at most {{max}} channels and categories. Delete one first.', { max: MAX_CHANNELS_PER_SERVER }) })
      }

      let [channel] = await fastify.db
        .insert(channels)
        .values({
          serverId,
          name,
          type,
          topic: topic ?? null,
          memberLimit: memberLimit ?? null,
          // A new voice channel starts with the server's own number of people talking at once (0.9.18, part seven), under the ceiling
          ...(type === 'voice' && { talkLimit: await newTalkLimit(serverId) }),
          parentId: parentId ?? null,
          position: maxPosition === null ? 0 : maxPosition + 1,
          // Create a channel's Gallery card (0.9.18): a forum with the Gallery layout
          ...(type === 'forum' && forumLayout && { forumLayout }),
        })
        .returning()
      // A category's private channels follow it; one made private itself keeps its own permissions.
      // Made in a private category, it is private too (1.0.0: it was stored as public, and outgoing webhooks believed it).
      if (isPrivate || parentId) {
        if (isPrivate) await setPrivate(fastify.db, channel.id, serverId, true)
        else await refreshPrivacy(fastify.db, channel.id)
        ;[channel] = await fastify.db.select().from(channels).where(eq(channels.id, channel.id))
      }

      // A private channel only reaches those who can see it (4.1).
      fastify.io.to(await channelAudience(fastify, channel)).emit(SocketEvents.CHANNEL_CREATED, { channel })
      outgoing(fastify, serverId, 'channel.created', { channel: { id: channel.id, name: channel.name, type: channel.type } }, channel.id)
      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'channel.create', details: { channel: channel.name } })
      return reply.status(201).send({ channel })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/channels/:channelId
  // Get a single channel. 404 if it doesn't exist, belongs to a different
  // server, or is a private channel you aren't let into (4.1): the same
  // answer, so its name and topic don't leak to someone with its id.
  // ----------------------------------------------------------------
  fastify.get('/:channelId', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId, channelId } = request.params as { serverId: string; channelId: string }

      const access = await getChannelAccess(fastify.db, request.user!.id, channelId)
      if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL)) {
        return reply.status(404).send({ error: request.t('Not found') })
      }
      const [channel] = await fastify.db
        .select()
        .from(channels)
        .where(and(eq(channels.id, channelId), eq(channels.serverId, serverId)))
        .limit(1)
      if (!channel) return reply.status(404).send({ error: request.t('Not found') })

      return reply.send({ channel })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/channels/:channelId/messages?before=&limit=
  // A page of history, going back in time. Returned oldest → newest so the
  // client can prepend it as-is; pass the first (oldest) id as `before` to
  // get the page before it. Cursor is (createdAt, id), so messages sharing a
  // timestamp are never skipped or repeated across pages.
  // ?around= gives the messages either side of one (a search result or a
  // pin, however old), with hasNewer; ?after= the next ones on from the
  // newest loaded, until hasNewer is false (0.7.0).
  //
  // Uses getChannelAccess so per-channel overrides (private channels) apply
  // here automatically once they exist.
  // ----------------------------------------------------------------
  fastify.get('/:channelId/messages', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, channelId } = request.params as { serverId: string; channelId: string }

      const query = MessageHistoryQuerySchema.safeParse(request.query)
      if (!query.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), issues: query.error.flatten((i) => issueWords(i, request.t)) })
      }
      const { before, after, limit, since } = query.data
      let { around } = query.data

      const access = await getChannelAccess(fastify.db, request.user!.id, channelId)
      if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL)) {
        return reply.status(404).send({ error: request.t('Not found') })
      }
      if (!can(access, Permissions.READ_HISTORY)) {
        return reply.status(403).send({ error: request.t('Forbidden') })
      }

      // Opening where you'd read up to (0.9.13): the first message from someone else after that time is the
      // one to open around, once most of a page has come in after it. Fewer than that (or none), and it's the
      // newest page as ever: it holds that message with a few read ones above it, and the channel stays live.
      // The client holds both times to the millisecond, so "after" starts a millisecond on. The outer id is
      // spelled out: a bare "id" inside the subquery would mean the reply's.
      if (since) {
        const topLevel = and(
          eq(messages.channelId, channelId),
          isNull(messages.parentId),
          or(isNull(messages.deletedAt), sql`exists (select 1 from messages r where r.parent_id = "messages"."id" and r.deleted_at is null offset 0)`),
        )
        const [first] = await fastify.db
          .select({ id: messages.id })
          .from(messages)
          .where(and(
            topLevel,
            sql`${messages.authorId} is distinct from ${request.user!.id}`,
            sql`${messages.createdAt} >= ${since}::timestamptz + interval '1 millisecond'`,
          ))
          .orderBy(asc(messages.createdAt), asc(messages.id))
          .limit(1)
        if (first) {
          // Five read ones stay above it on the newest page
          const room = Math.max(1, limit - 5)
          const newer = await fastify.db
            .select({ id: messages.id })
            .from(messages)
            .where(and(topLevel, sql`(${messages.createdAt}, ${messages.id}) > (select f.created_at, f.id from messages f where f.id = ${first.id})`))
            .limit(room)
          if (newer.length >= room) around = first.id
        }
      }

      const anchorId = before ?? after ?? around
      if (anchorId) {
        const [anchor] = await fastify.db
          .select({ id: messages.id })
          .from(messages)
          .where(and(eq(messages.id, anchorId), eq(messages.channelId, channelId)))
          .limit(1)
        if (!anchor) {
          return reply.status(400).send({ error: request.t('Unknown cursor') })
        }
      }
      // Compare against the anchor inside SQL: created_at has microsecond
      // precision, and a round trip through a JS Date (milliseconds) would
      // skip messages sent earlier in the same millisecond.
      const anchorRow = sql`(select created_at, id from ${messages} where id = ${anchorId ?? null})`
      const position = sql`(${messages.createdAt}, ${messages.id})`

      // One page from the cursor, newest first (older) or oldest first
      // (newer), with one extra row to tell whether there's more.
      const fetchPage = (cursor: ReturnType<typeof sql> | undefined, newer: boolean, n: number) => fastify.db
        .select({
          id: messages.id,
          channelId: messages.channelId,
          authorId: messages.authorId,
          content: messages.content,
          viaAdmin: messages.viaAdmin,
          editedAt: messages.editedAt,
          createdAt: messages.createdAt,
          deleted: sql<boolean>`${messages.deletedAt} is not null`,
          pinnedAt: messages.pinnedAt,
          repliesLocked: messages.repliesLocked,
          // Its thread is locked (0.9.11, Manage threads)
          threadLocked: sql<boolean>`${messages.threadLockedAt} is not null`,
          previewsHidden: messages.previewsHidden,
          // Its pictures blurred until someone chooses Show (0.9.18)
          sensitive: messages.sensitive,
          // Its thread (3.2): how many replies, the latest, and whether
          // there are some you haven't seen (only if you take part).
          replyCount: replyCountSql,
          lastReplyAt: lastReplyAtSql,
          threadUnread: threadUnreadSql(request.user!.id),
          // Public fields only; null once the author deleted their account.
          author: authorIn(serverId),
          // An imported message (0.9.2): the name its author had, with no account behind it
          importedAuthor: messages.importedAuthor,
        })
        .from(messages)
        .leftJoin(user, eq(messages.authorId, user.id))
        // Top-level messages only; a deleted one stays as a placeholder
        // while its thread has replies. (0.9.18: "offset 0" keeps the check
        // one look-up in messages_parent_idx per deleted row; without it
        // Postgres hashes every live reply on the instance, a full scan of
        // messages, for any page that holds a deleted message: 27 ms at
        // 175,000 rows, growing with the instance, against 0.2 ms.)
        .where(and(
          eq(messages.channelId, channelId),
          isNull(messages.parentId),
          or(isNull(messages.deletedAt), sql`exists (select 1 from messages r where r.parent_id = ${messages.id} and r.deleted_at is null offset 0)`),
          cursor,
        ))
        .orderBy(...(newer ? [asc(messages.createdAt), asc(messages.id)] : [desc(messages.createdAt), desc(messages.id)]))
        .limit(n + 1)

      let page: Awaited<ReturnType<typeof fetchPage>>
      let hasMore: boolean
      // Whether newer messages than these exist (after and around only).
      let hasNewer: boolean | undefined
      if (after) {
        const rows = await fetchPage(sql`${position} > ${anchorRow}`, true, limit)
        hasNewer = rows.length > limit
        page = rows.slice(0, limit)
        // Older ones are already loaded: this follows on from them.
        hasMore = true
      } else if (around) {
        // Half before (the message itself included), half after; near either
        // end, the other side fills the page.
        const window = await aroundWindow(fetchPage, sql`${position} <= ${anchorRow}`, sql`${position} > ${anchorRow}`, limit)
        ;({ hasMore, hasNewer, page } = window)
      } else {
        const rows = await fetchPage(before ? sql`${position} < ${anchorRow}` : undefined, false, limit)
        hasMore = rows.length > limit
        page = rows.slice(0, limit).reverse()
      }

      const resolved = await resolveMentions(fastify.db, serverId, page.map((m) => m.content))
      const plain = page.map((m) => ({ ...m, author: m.author?.id ? m.author : null, mentions: mentionsIn(m.content, resolved) }))
      // A forum's history is its posts: each carries its title and state (0.9.11)
      const shaped = access.channel.type === 'forum' ? await withPosts(fastify.db, plain) : plain
      return reply.send({ messages: await withForwards(fastify.db, await withAttachments(fastify.db, await withPolls(fastify.db, await withReactions(fastify.db, shaped, request.user!.id), request.user!.id))), hasMore, ...(hasNewer !== undefined && { hasNewer }) })
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/channels/:channelId/messages/:messageId/thread
  // A thread (3.2): the message it hangs off and every reply, oldest first.
  // ?replies=n (0.10.2): only the newest n replies (&before=<reply id>: the n just before that one), and `earlier`, how
  // many replies come before the first carried. A gallery's viewer draws the newest 30.
  // ----------------------------------------------------------------
  fastify.get('/:channelId/messages/:messageId/thread', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, channelId, messageId } = request.params as { serverId: string; channelId: string; messageId: string }
      const access = await getChannelAccess(fastify.db, request.user!.id, channelId)
      if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL) || !can(access, Permissions.READ_HISTORY)) {
        return reply.status(404).send({ error: request.t('Not found') })
      }
      const columns = {
        id: messages.id, channelId: messages.channelId, parentId: messages.parentId, authorId: messages.authorId,
        content: messages.content, viaAdmin: messages.viaAdmin, editedAt: messages.editedAt, createdAt: messages.createdAt,
        deleted: sql<boolean>`${messages.deletedAt} is not null`, pinnedAt: messages.pinnedAt, repliesLocked: messages.repliesLocked,
        threadLocked: sql<boolean>`${messages.threadLockedAt} is not null`,
        previewsHidden: messages.previewsHidden,
        sensitive: messages.sensitive,
        author: authorIn(serverId),
        // An imported message (0.9.2): the name its author had, with no account behind it
        importedAuthor: messages.importedAuthor,
      }
      const [parent] = await fastify.db
        .select(columns)
        .from(messages)
        .leftJoin(user, eq(messages.authorId, user.id))
        .where(and(eq(messages.id, messageId), eq(messages.channelId, channelId), isNull(messages.parentId)))
        .limit(1)
      if (!parent) return reply.status(404).send({ error: request.t('Not found') })
      const query = ThreadQuerySchema.safeParse(request.query)
      if (!query.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: query.error.flatten((i) => issueWords(i, request.t)) })
      const { replies: newest, before } = query.data
      // The reply a page of earlier ones ends before: one of this thread's (a deleted one still marks its place). Compared
      // in the database, whose times are finer than a JavaScript Date
      if (before) {
        const [mark] = await fastify.db.select({ id: messages.id }).from(messages).where(and(eq(messages.id, before), eq(messages.parentId, messageId))).limit(1)
        if (!mark) return reply.status(400).send({ error: request.t('Validation failed') })
      }
      const live = and(eq(messages.parentId, messageId), isNull(messages.deletedAt))
      const earlierThan = (id: string) => sql`(${messages.createdAt}, ${messages.id}) < (select m.created_at, m.id from messages m where m.id = ${id})`
      const beforeUntil = before ? earlierThan(before) : undefined
      const replies = newest
        ? (await fastify.db
          .select(columns)
          .from(messages)
          .leftJoin(user, eq(messages.authorId, user.id))
          .where(and(live, beforeUntil))
          .orderBy(desc(messages.createdAt), desc(messages.id))
          .limit(newest)).reverse()
        : await fastify.db
          .select(columns)
          .from(messages)
          .leftJoin(user, eq(messages.authorId, user.id))
          .where(live)
          .orderBy(asc(messages.createdAt), asc(messages.id))
      // How many come before the first one carried (none when they're all here)
      const first = replies[0]
      const earlier = !newest || !first || replies.length < newest ? 0 : Number((await fastify.db.select({ n: sql<number>`count(*)::int` }).from(messages)
        .where(and(live, earlierThan(first.id))))[0]?.n ?? 0)
      const all = [parent, ...replies]
      const resolved = await resolveMentions(fastify.db, serverId, all.map((m) => m.content))
      const shape = (m: typeof parent) => ({ ...m, content: m.deleted ? '' : m.content, author: m.author?.id ? m.author : null, mentions: mentionsIn(m.content, resolved) })
      const [withParent, ...withReplies] = await withForwards(fastify.db, await withAttachments(fastify.db, await withPolls(fastify.db, await withReactions(fastify.db, all.map(shape), request.user!.id), request.user!.id)))
      // Whether you follow it (3.23), and why: chose to, or took part.
      const follow = await followState(fastify.db, request.user!.id, messageId)
      // A forum's post (0.9.11): its title, tags and state go with its first message
      const post = access.channel.type === 'forum' ? (await postInfos(fastify.db, [messageId])).get(messageId) : undefined
      return reply.send({ parent: post ? { ...withParent, post } : withParent, replies: withReplies, earlier, following: follow.following, followWhy: follow.why })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/servers/:serverId/channels/:channelId/messages/:messageId/thread/follow  { following }
  // Follow a thread by hand, or unfollow one you took part in (3.23).
  // ----------------------------------------------------------------
  fastify.put('/:channelId/messages/:messageId/thread/follow', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, channelId, messageId } = request.params as { serverId: string; channelId: string; messageId: string }
      // (the channel first, then the body: 0.10.0 F9a, S115)
      const access = await getChannelAccess(fastify.db, request.user!.id, channelId)
      if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL) || !can(access, Permissions.READ_HISTORY)) return reply.status(404).send({ error: request.t('Not found') })
      const following = (request.body as { following?: unknown } | null)?.following
      if (typeof following !== 'boolean') return reply.status(400).send({ error: request.t('Validation failed'), message: request.t('following must be true or false') })
      // A thread's followers are named to the channel with each reply: a read-only look isn't among them.
      if (!actsBy(access, Permissions.SEND_IN_THREADS)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(LOOKING_ONLY) })
      const [parent] = await fastify.db.select({ id: messages.id }).from(messages)
        .where(and(eq(messages.id, messageId), eq(messages.channelId, channelId), isNull(messages.parentId))).limit(1)
      if (!parent) return reply.status(404).send({ error: request.t('Not found') })
      await setFollowing(fastify.db, request.user!.id, messageId, following)
      // Following counts as having seen it so far: the dot is for what comes next.
      if (following) await markThreadRead(fastify.db, request.user!.id, messageId)
      return reply.send({ following })
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/channels/:channelId/messages/:messageId/thread/read
  // You've seen this thread's replies up to now.
  // ----------------------------------------------------------------
  fastify.post('/:channelId/messages/:messageId/thread/read', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, channelId, messageId } = request.params as { serverId: string; channelId: string; messageId: string }
      const access = await getChannelAccess(fastify.db, request.user!.id, channelId)
      if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL)) return reply.status(404).send({ error: request.t('Not found') })
      const [parent] = await fastify.db.select({ id: messages.id }).from(messages)
        .where(and(eq(messages.id, messageId), eq(messages.channelId, channelId), isNull(messages.parentId))).limit(1)
      if (!parent) return reply.status(404).send({ error: request.t('Not found') })
      await markThreadRead(fastify.db, request.user!.id, messageId)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // GET /api/servers/:serverId/channels/:channelId/pins
  // The channel's pinned messages (3.1), most recently pinned first.
  // ----------------------------------------------------------------
  fastify.get('/:channelId/pins', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, channelId } = request.params as { serverId: string; channelId: string }
      const access = await getChannelAccess(fastify.db, request.user!.id, channelId)
      if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL) || !can(access, Permissions.READ_HISTORY)) {
        return reply.status(404).send({ error: request.t('Not found') })
      }
      const pinner = alias(user, 'pinner')
      const rows = await fastify.db
        .select({
          id: messages.id, channelId: messages.channelId, authorId: messages.authorId, content: messages.content,
          viaAdmin: messages.viaAdmin, editedAt: messages.editedAt, createdAt: messages.createdAt,
          pinnedAt: messages.pinnedAt, repliesLocked: messages.repliesLocked,
          pinnedBy: { id: pinner.id, name: pinner.name },
          replyCount: replyCountSql,
          author: authorIn(serverId),
          // An imported message (0.9.2): the name its author had, with no account behind it
          importedAuthor: messages.importedAuthor,
        })
        .from(messages)
        .leftJoin(user, eq(messages.authorId, user.id))
        .leftJoin(pinner, eq(messages.pinnedBy, pinner.id))
        .where(and(eq(messages.channelId, channelId), sql`${messages.pinnedAt} is not null`, isNull(messages.deletedAt)))
        .orderBy(desc(messages.pinnedAt))
      const resolved = await resolveMentions(fastify.db, serverId, rows.map((m) => m.content))
      return reply.send({
        pins: await withForwards(fastify.db, rows.map((m) => ({ ...m, author: m.author?.id ? m.author : null, pinnedBy: m.pinnedBy?.id ? m.pinnedBy : null, mentions: mentionsIn(m.content, resolved) }))),
      })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/servers/:serverId/channels/:channelId/messages/:messageId/pin  { allowReplies }
  // Pin a message (3.1), or, once pinned, turn its replies on or off. Pin
  // messages, or moderating the channel. Only top-level messages.
  // ----------------------------------------------------------------
  const pinnedPayload = async (messageId: string) => {
    const [row] = await fastify.db
      .select({ id: messages.id, channelId: messages.channelId, pinnedAt: messages.pinnedAt, repliesLocked: messages.repliesLocked, pinnedBy: { id: user.id, name: user.name } })
      .from(messages)
      .leftJoin(user, eq(messages.pinnedBy, user.id))
      .where(eq(messages.id, messageId))
      .limit(1)
    return { ...row, pinnedBy: row.pinnedBy?.id ? row.pinnedBy : null }
  }

  fastify.put('/:channelId/messages/:messageId/pin', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, channelId, messageId } = request.params as { serverId: string; channelId: string; messageId: string }
      const parsed = PinMessageSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const access = await getChannelAccess(fastify.db, request.user!.id, channelId)
      if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL)) return reply.status(404).send({ error: request.t('Not found') })
      if (!can(access, Permissions.PIN_MESSAGES)) return reply.status(403).send({ error: request.t('Forbidden') })
      if (await isPageRoot(fastify.db, messageId)) return reply.status(404).send({ error: request.t('Not found') })
      const [updated] = await fastify.db
        .update(messages)
        .set({
          pinnedAt: sql`coalesce(${messages.pinnedAt}, now())`,
          pinnedBy: sql`case when ${messages.pinnedAt} is null then ${request.user!.id} else ${messages.pinnedBy} end`,
          repliesLocked: !parsed.data.allowReplies,
        })
        .where(and(eq(messages.id, messageId), eq(messages.channelId, channelId), isNull(messages.parentId), isNull(messages.deletedAt)))
        .returning({ id: messages.id })
      if (!updated) return reply.status(404).send({ error: request.t('Not found') })
      const pin = await pinnedPayload(messageId)
      fastify.io.to(channelRoom(channelId)).emit(SocketEvents.MESSAGE_PINNED, pin)
      return reply.send({ pin })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId/channels/:channelId/messages/:messageId/pin
  // Unpin it; its replies turn back on.
  // ----------------------------------------------------------------
  fastify.delete('/:channelId/messages/:messageId/pin', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, channelId, messageId } = request.params as { serverId: string; channelId: string; messageId: string }
      const access = await getChannelAccess(fastify.db, request.user!.id, channelId)
      if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL)) return reply.status(404).send({ error: request.t('Not found') })
      if (!can(access, Permissions.PIN_MESSAGES)) return reply.status(403).send({ error: request.t('Forbidden') })
      const [updated] = await fastify.db
        .update(messages)
        .set({ pinnedAt: null, pinnedBy: null, repliesLocked: false })
        .where(and(eq(messages.id, messageId), eq(messages.channelId, channelId), sql`${messages.pinnedAt} is not null`))
        .returning({ id: messages.id })
      if (!updated) return reply.status(404).send({ error: request.t('Not found') })
      fastify.io.to(channelRoom(channelId)).emit(SocketEvents.MESSAGE_PINNED, { id: messageId, channelId, pinnedAt: null, pinnedBy: null, repliesLocked: false })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/servers/:serverId/channels/:channelId
  // Update name/topic/position. Type is fixed at creation — converting
  // a text channel to voice would orphan its message history.
  // ----------------------------------------------------------------
  fastify.patch('/:channelId', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)],
    async handler(request, reply) {
      const { serverId, channelId } = request.params as { serverId: string; channelId: string }

      const result = UpdateChannelSchema.safeParse(request.body)
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }

      const [before] = await fastify.db.select({ name: channels.name, isPrivate: channels.isPrivate, type: channels.type, ageRestricted: channels.ageRestricted }).from(channels).where(and(eq(channels.id, channelId), eq(channels.serverId, serverId))).limit(1)
      if (before && before.type !== 'voice' && result.data.memberLimit != null) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Only voice channels have a member limit.') })
      }
      // People talking at once (0.9.18, part seven): a voice channel's own, never above the instance's ceiling
      if (before && before.type !== 'voice' && result.data.talkLimit != null) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Only voice channels have a number of people talking at once.') })
      }
      if (before && result.data.talkLimit != null) {
        const ceiling = await talkingCeiling(fastify.db)
        if (result.data.talkLimit > ceiling) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('{{instance}} lets at most {{count}} talk at once in one channel.', { instance: instanceName(), count: ceiling }) })
      }
      if (before && before.type === 'voice' && result.data.slowModeSeconds) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Only text channels have slow mode.') })
      }
      // A slow mode floor (0.9.21): a channel's own can be longer, never shorter
      if (before && SLOWED_TYPES.has(before.type) && result.data.slowModeSeconds !== undefined) {
        const locks = await locksFor(fastify.db, serverId)
        const floor = slowModeFloor(locks)
        if (result.data.slowModeSeconds < floor) return refuseLocked(request, reply, locks.slowMode, 'slowMode', { length: secondsText(floor, request.t) })
      }
      if (before && before.type !== 'forum' && (result.data.forumRequireTag !== undefined || result.data.forumSort !== undefined || result.data.forumLayout !== undefined || result.data.forumGalleryView !== undefined)) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Only a forum has those settings.') })
      }
      if (before && before.type === 'category' && result.data.ageRestricted) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Mark the channels in a category, one by one.') })
      }
      if (before && before.type === 'voice' && result.data.memberLimit !== undefined) {
        const locks = await locksFor(fastify.db, serverId)
        const cap = lockValueOf(locks, 'video')?.memberLimitMax
        if (cap && (!result.data.memberLimit || result.data.memberLimit > cap)) return refuseVoiceLimit(request, reply, locks.video, cap)
        // People in one call (0.9.18, slice 7b): a channel's own number stays under the instance's
        const ceiling = await channelPeopleCeiling(fastify.db)
        if (result.data.memberLimit && result.data.memberLimit > ceiling) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('{{instance}} takes at most {{count}} people in one call.', { instance: instanceName(), count: ceiling, defaultValue_one: '{{instance}} takes at most {{count}} person in one call.' }) })
      }
      const [talkBefore] = result.data.talkLimit !== undefined
        ? await fastify.db.select({ n: channels.talkLimit }).from(channels).where(eq(channels.id, channelId)).limit(1)
        : []
      const [slowBefore] = result.data.slowModeSeconds !== undefined
        ? await fastify.db.select({ s: channels.slowModeSeconds }).from(channels).where(eq(channels.id, channelId)).limit(1)
        : []
      // Private (4.1) is a View channel deny for @everyone (0.7.5); the rest are columns.
      const { isPrivate, parentId, syncPermissions, ...fields } = result.data
      if (!before) return reply.status(404).send({ error: request.t('Not found') })
      if (fields.name !== undefined && before.type !== 'category' && !ChannelNameSchema.safeParse(fields.name).success) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Lowercase letters, numbers, hyphens and underscores only.') })
      }
      // Into a category, or out of every one (0.7.5): synced unless asked to keep its own permissions.
      if (parentId !== undefined) {
        if (before.type === 'category' && parentId) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('A category can’t go in a category.') })
        if (parentId && !(await categoryIn(serverId, parentId))) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('No such category here.') })
        await moveToCategory(fastify.db, channelId, parentId, syncPermissions ?? true)
      } else if (syncPermissions === true) {
        await sync(fastify.db, channelId)
      }
      if (isPrivate !== undefined && isPrivate !== before.isPrivate) await setPrivate(fastify.db, channelId, serverId, isPrivate)
      const [updated] = await fastify.db
        .update(channels)
        .set({ ...fields, updatedAt: new Date() })
        .where(and(eq(channels.id, channelId), eq(channels.serverId, serverId)))
        .returning()

      if (!updated) {
        return reply.status(404).send({ error: request.t('Not found') })
      }

      // A private channel's details only reach those who can see it.
      fastify.io.to(await channelAudience(fastify, updated)).emit(SocketEvents.CHANNEL_UPDATED, { channel: updated })
      outgoing(fastify, serverId, 'channel.updated', { channel: { id: updated.id, name: updated.name, type: updated.type } }, updated.id)
      // Moved into a category or synced with it (1.0.0), who can see it may have changed even when the lock didn't
      // (a category closed to some roles only): sockets that can't see it any more leave it, as the reorder route does.
      if (before && (before.isPrivate !== updated.isPrivate || parentId !== undefined || syncPermissions === true)) await channelVisibilityChanged(fastify, serverId, channelId)
      if (before && before.isPrivate !== updated.isPrivate) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: 'channel.private', details: { channel: updated.name, isPrivate: updated.isPrivate } })
      }
      // Age-restricted or no longer (0.9.12): everyone's list shows it or the question, and whoever can't read it now stops hearing it.
      if (before && before.ageRestricted !== updated.ageRestricted) {
        await channelVisibilityChanged(fastify, serverId, channelId)
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: 'channel.age-restricted', details: { channel: updated.name, ageRestricted: updated.ageRestricted } })
      }
      if (talkBefore && talkBefore.n !== updated.talkLimit) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'channel.talk-limit', details: { channel: updated.name, talking: updated.talkLimit } })
        await talkLimitChanged(fastify, channelId)
      }
      if (slowBefore && slowBefore.s !== updated.slowModeSeconds) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: 'channel.slow-mode', details: { channel: updated.name, seconds: updated.slowModeSeconds } })
      }
      if (before && before.name !== updated.name) {
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'channel.rename', details: { from: before.name, to: updated.name } })
      }
      return reply.send({ channel: updated })
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/servers/:serverId/channels/order  { channelIds }
  // The whole channel list in its new order, top to bottom. Every channel
  // (private ones too; channel managers see them all) exactly once, so
  // positions stay 0..n-1 with no ties.
  // ----------------------------------------------------------------
  fastify.put('/order', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)],
    async handler(request, reply) {
      const { serverId } = request.params as { serverId: string }
      const parsed = ReorderChannelsSchema.safeParse(request.body ?? {})
      if (!parsed.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: parsed.error.flatten((i) => issueWords(i, request.t)) })
      const ids = parsed.data.channelIds
      const existing = await fastify.db.select({ id: channels.id }).from(channels).where(eq(channels.serverId, serverId))
      const known = new Set(existing.map((c) => c.id))
      if (ids.length !== known.size || new Set(ids).size !== ids.length || !ids.every((id) => known.has(id))) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t("List every one of the server's channels exactly once.") })
      }
      // Moving channels between categories (0.7.5): into one of this server's, never a category into a category.
      const parents = parsed.data.parents ?? {}
      const kinds = new Map((await fastify.db.select({ id: channels.id, type: channels.type, parentId: channels.parentId }).from(channels).where(eq(channels.serverId, serverId))).map((c) => [c.id, c]))
      for (const [id, parent] of Object.entries(parents)) {
        const c = kinds.get(id)
        if (!c || (parent && (kinds.get(parent)?.type !== 'category' || c.type === 'category'))) {
          return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Channels go only in this server’s categories.') })
        }
      }
      await fastify.db.transaction(async (tx) => {
        for (const [position, id] of ids.entries()) {
          await tx.update(channels).set({ position, updatedAt: new Date() }).where(and(eq(channels.id, id), eq(channels.serverId, serverId)))
        }
        for (const [id, parent] of Object.entries(parents)) {
          if (kinds.get(id)?.parentId !== parent) await moveToCategory(tx, id, parent, parsed.data.syncPermissions ?? true)
        }
        await auditServer(tx, { actorId: request.user!.id, serverId, category: 'servers', action: 'channel.reorder' })
      })
      // Moved channels may now be seen by others: sockets that can't see one any more leave it.
      for (const id of Object.keys(parents)) await channelVisibilityChanged(fastify, serverId, id)
      // Everyone refetches their (filtered) list in the new order.
      fastify.io.to(serverRoom(serverId)).emit(SocketEvents.CHANNELS_CHANGED, { serverId })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/servers/:serverId/channels/:channelId/fold  { folded }
  // Fold or unfold a category in your channel list (0.7.5), on every device.
  // ----------------------------------------------------------------
  fastify.put('/:channelId/fold', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId, channelId } = request.params as { serverId: string; channelId: string }
      const folded = (request.body as { folded?: unknown } | undefined)?.folded
      if (typeof folded !== 'boolean') return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Say whether it’s folded.') })
      const access = await getChannelAccess(fastify.db, request.user!.id, channelId)
      if (!access || access.channel.serverId !== serverId || access.channel.type !== 'category') return reply.status(404).send({ error: request.t('Not found') })
      const me = request.user!.id
      if (folded) await fastify.db.insert(categoryFolds).values({ userId: me, categoryId: channelId }).onConflictDoNothing()
      else await fastify.db.delete(categoryFolds).where(and(eq(categoryFolds.userId, me), eq(categoryFolds.categoryId, channelId)))
      fastify.io.to(userRoom(me)).emit(SocketEvents.CATEGORY_FOLDED, { serverId, categoryId: channelId, folded })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // PUT /api/servers/:serverId/channels/:channelId/compact  { compact }
  // A voice channel's people as avatars only, or as a list (0.7.7), on every device.
  // ----------------------------------------------------------------
  fastify.put('/:channelId/compact', {
    preHandler: [requireAuth, requireMember],
    async handler(request, reply) {
      const { serverId, channelId } = request.params as { serverId: string; channelId: string }
      const compact = (request.body as { compact?: unknown } | undefined)?.compact
      if (typeof compact !== 'boolean') return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Say whether it’s compact.') })
      const access = await getChannelAccess(fastify.db, request.user!.id, channelId)
      if (!access || access.channel.serverId !== serverId || !isCallChannel(access.channel.type) || !can(access, Permissions.VIEW_CHANNEL)) return reply.status(404).send({ error: request.t('Not found') })
      const me = request.user!.id
      if (compact) await fastify.db.insert(voiceCompact).values({ userId: me, channelId }).onConflictDoNothing()
      else await fastify.db.delete(voiceCompact).where(and(eq(voiceCompact.userId, me), eq(voiceCompact.channelId, channelId)))
      fastify.io.to(userRoom(me)).emit(SocketEvents.VOICE_COMPACT, { serverId, channelId, compact })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId/channels/:channelId
  // Hard delete. Messages (and their attachments) cascade via the DB.
  // ----------------------------------------------------------------
  fastify.delete('/:channelId', {
    preHandler: [requireAuth, requirePermission(Permissions.MANAGE_CHANNELS)],
    async handler(request, reply) {
      const { serverId, channelId } = request.params as { serverId: string; channelId: string }

      // Its call's invitations end (the card says so) before it goes.
      const [inServer] = await fastify.db.select({ type: channels.type }).from(channels).where(and(eq(channels.id, channelId), eq(channels.serverId, serverId))).limit(1)
      if (inServer) await beforeDeleting({ kind: 'channel', ids: [channelId], serverId, channelId, actorId: request.user!.id, reason: 'deleted' })
      if (isCallChannel(inServer?.type)) await endInvites(fastify, channelId)
      // Its files, from storage (the rows go with the channel).
      if (inServer) await removeAttachmentsIn(fastify.db, [channelId], fastify.log)
      // A category's channels stay, keeping its permissions as their own (0.7.5).
      if (inServer?.type === 'category') await releaseChannelsOf(fastify.db, channelId)
      // Which webhooks may hear of its going: by its permissions and who answers for each, before they go with it (1.0.0)
      const going = await channelGoing(fastify.db, serverId, channelId)
      const [deleted] = await fastify.db
        .delete(channels)
        .where(and(eq(channels.id, channelId), eq(channels.serverId, serverId)))
        .returning({ id: channels.id, name: channels.name, type: channels.type })

      if (!deleted) {
        return reply.status(404).send({ error: request.t('Not found') })
      }
      // Anyone in it is disconnected (4.6).
      if (isCallChannel(deleted.type)) await voiceChannelDeleted(fastify, channelId, serverId)
      // No webhook ticks it any more (1.0.0 fix round 3, read 2 B1: a gone tick counted as one nobody could see)
      await fastify.db.execute(sql`update outgoing_webhooks set channel_ids = array_remove(channel_ids, ${channelId}::uuid), private_ids = array_remove(private_ids, ${channelId}::uuid)
        where server_id = ${serverId}::uuid and ${channelId}::uuid = any(channel_ids || private_ids)`)
      forgetOutgoing(serverId)

      await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'channel.delete', details: { channel: deleted.name } })
      fastify.io.to(serverRoom(serverId)).emit(SocketEvents.CHANNEL_DELETED, { serverId, channelId })
      outgoing(fastify, serverId, 'channel.deleted', { channel: { id: channelId } }, channelId, going)
      fastify.io.in(channelRoom(channelId)).socketsLeave(channelRoom(channelId))
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/channels/:channelId/read
  // You've seen everything in the channel up to now. Stored as the newest
  // message's own created_at (never a JS Date, which would lose the
  // microseconds), and never moved backwards.
  // ----------------------------------------------------------------
  fastify.post('/:channelId/read', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, channelId } = request.params as { serverId: string; channelId: string }
      const me = request.user!.id

      const access = await getChannelAccess(fastify.db, me, channelId)
      if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL)) {
        return reply.status(404).send({ error: request.t('Not found') })
      }

      await fastify.db.execute(sql`
        insert into channel_reads (user_id, channel_id, last_read_at)
        values (${me}, ${channelId}, coalesce((select max(created_at) from messages where channel_id = ${channelId} and parent_id is null), now()))
        on conflict (user_id, channel_id)
        do update set last_read_at = greatest(channel_reads.last_read_at, excluded.last_read_at)
      `)
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /api/servers/:serverId/channels/:channelId/messages/:messageId/unread
  // Mark unread (0.9.18): your place in the channel goes back to just
  // before this message (in its thread, for a reply), until you read it
  // again. Your devices are told. → { lastReadAt }
  // ----------------------------------------------------------------
  fastify.post('/:channelId/messages/:messageId/unread', {
    preHandler: [requireAuth, rateLimit('readMarks')],
    async handler(request, reply) {
      const { serverId, channelId, messageId } = request.params as { serverId: string; channelId: string; messageId: string }
      const me = request.user!.id

      const access = await getChannelAccess(fastify.db, me, channelId)
      if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL)) {
        return reply.status(404).send({ error: request.t('Not found') })
      }
      // A page's discussion root isn't a message in the channel (0.7.4).
      if (await isPageRoot(fastify.db, messageId)) return reply.status(404).send({ error: request.t('Not found') })
      const [message] = await fastify.db
        .select({ id: messages.id, channelId: messages.channelId, parentId: messages.parentId })
        .from(messages)
        .where(and(eq(messages.id, messageId), eq(messages.channelId, channelId), isNull(messages.deletedAt)))
        .limit(1)
      if (!message) return reply.status(404).send({ error: request.t('Not found') })

      const lastReadAt = await markUnreadAt(fastify.db, me, message)
      readsChanged(fastify, me, { kind: 'unread', serverId, channelIds: [channelId], ...(message.parentId && { threads: true }) })
      return reply.send({ lastReadAt })
    },
  })

  // ----------------------------------------------------------------
  // PATCH /api/servers/:serverId/channels/:channelId/messages/:messageId
  // Edit your own message. Nobody edits anyone else's, moderators included.
  // ----------------------------------------------------------------
  fastify.patch('/:channelId/messages/:messageId', {
    // (each edit reaches everyone in the channel: limited, 0.10.0)
    preHandler: [requireAuth, rateLimit('edit')],
    async handler(request, reply) {
      const { serverId, channelId, messageId } = request.params as { serverId: string; channelId: string; messageId: string }
      const me = request.user!.id

      const result = EditMessageSchema.safeParse(request.body)
      if (!result.success) {
        return reply.status(400).send({ error: request.t('Validation failed'), issues: result.error.flatten((i) => issueWords(i, request.t)) })
      }
      // Anything sealed (1.0.0): a server's channel never took one, and an edit with an epoch is refused before it's read
      if (result.data.e2ee) return reply.status(409).send({ error: request.t('Conflict'), message: request.t(REFUSED_WORDS.ENCRYPTION_UNAVAILABLE.save), code: 'ENCRYPTION_UNAVAILABLE' })

      const access = await getChannelAccess(fastify.db, me, channelId)
      if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL)) {
        return reply.status(404).send({ error: request.t('Not found') })
      }

      // A page's discussion root isn't a message to edit or delete (0.7.4).
      if (await isPageRoot(fastify.db, messageId)) return reply.status(404).send({ error: request.t('Not found') })

      const [message] = await fastify.db
        .select({ authorId: messages.authorId })
        .from(messages)
        .where(and(eq(messages.id, messageId), eq(messages.channelId, channelId), isNull(messages.deletedAt)))
        .limit(1)
      if (!message) return reply.status(404).send({ error: request.t('Not found') })
      if (message.authorId !== me) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('You can only edit your own messages.') })
      // What an instance Admin wrote here earlier, as a member or as a moderator, a read-only look leaves as it is.
      if (!actsBy(access, Permissions.SEND_MESSAGES) && !actsBy(access, Permissions.SEND_IN_THREADS)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(LOOKING_ONLY) })
      if (await mustAcceptAbout(fastify.db, me)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t(ACCEPT_TO_POST), code: 'ABOUT_NOT_ACCEPTED' })
      // Timed out, or the new words are filtered (0.6.0).
      // A poll (0.7.5) isn't edited: its question and answers stay as voted on.
      if ((await fastify.db.select({ id: polls.id }).from(polls).where(eq(polls.messageId, messageId)).limit(1)).length) {
        return reply.status(400).send({ error: request.t('Bad request'), message: request.t('A poll can’t be edited.') })
      }
      const limit = await postingLimit(fastify, { userId: me, access, kind: 'edit', content: result.data.content, t: request.t, messageId })
      if (limit) {
        const [ch] = await fastify.db.select({ name: channels.name }).from(channels).where(eq(channels.id, channelId)).limit(1)
        return reply.status(403).send({ error: request.t('Forbidden'), message: limitMessage(limit, ch?.name ?? '', request.t), code: limit.code, limit })
      }

      const [updated] = await fastify.db
        .update(messages)
        // Mentions of many at once only as the editor may make them (0.7.5).
        .set({ content: await allowedMentions(fastify.db, result.data.content, access), editedAt: new Date() })
        .where(and(eq(messages.id, messageId), isNull(messages.deletedAt)))
        .returning({ id: messages.id, channelId: messages.channelId, parentId: messages.parentId, content: messages.content, editedAt: messages.editedAt })
      if (!updated) return reply.status(404).send({ error: request.t('Not found') })
      // Slow mode's wait for edits starts (0.10.0)
      await edited(fastify, access, me, messageId)

      // An edit can add or remove mentions (it doesn't notify anyone again).
      const withMentions = { ...updated, mentions: mentionsIn(updated.content, await resolveMentions(fastify.db, serverId, [updated.content])) }
      fastify.io.to(channelRoom(channelId)).emit(SocketEvents.MESSAGE_EDITED, withMentions)
      outgoing(fastify, serverId, 'message.edited', { message: { id: updated.id, channelId, content: updated.content, editedAt: (updated.editedAt ?? new Date()).toISOString() } }, channelId)
      return reply.send({ message: withMentions })
    },
  })

  // ----------------------------------------------------------------
  // DELETE /api/servers/:serverId/channels/:channelId/messages/:messageId
  // Your own message, or anyone's with Manage messages. The row stays (so
  // history cursors keep working) but its content is wiped.
  // ----------------------------------------------------------------
  fastify.delete('/:channelId/messages/:messageId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { serverId, channelId, messageId } = request.params as { serverId: string; channelId: string; messageId: string }
      const me = request.user!.id

      const access = await getChannelAccess(fastify.db, me, channelId)
      if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL)) {
        return reply.status(404).send({ error: request.t('Not found') })
      }

      // A page's discussion root isn't a message to edit or delete (0.7.4).
      if (await isPageRoot(fastify.db, messageId)) return reply.status(404).send({ error: request.t('Not found') })

      const [message] = await fastify.db
        .select({ authorId: messages.authorId, parentId: messages.parentId })
        .from(messages)
        .where(and(eq(messages.id, messageId), eq(messages.channelId, channelId), isNull(messages.deletedAt)))
        .limit(1)
      if (!message) return reply.status(404).send({ error: request.t('Not found') })
      // Your own as a member; an instance Admin looking in deletes with Manage messages or not at all, their own included.
      const own = message.authorId === me && actsBy(access, Permissions.MANAGE_MESSAGES)
      if (!own && !can(access, Permissions.MANAGE_MESSAGES)) {
        return reply.status(403).send({ error: request.t('Forbidden') })
      }
      await beforeDeleting({ kind: 'message', ids: [messageId], serverId, channelId, actorId: me, reason: 'deleted' })

      await fastify.db
        .update(messages)
        // A deleted message is no longer pinned.
        .set({ deletedAt: new Date(), content: '', pinnedAt: null, pinnedBy: null, repliesLocked: false })
        .where(eq(messages.id, messageId))
      // Its files go with it (3.19), and what it forwarded (0.9.11), and its poll (0.9.21).
      await removeAttachmentsOf(fastify.db, messageId, fastify.log)
      await dropPollsOf(fastify.db, [messageId])
      await fastify.db.delete(messageForwards).where(eq(messageForwards.messageId, messageId))
      // An instance Admin deleting someone's message from the Moderator view.
      if (access.adminView && message.authorId !== me) {
        const [author] = message.authorId ? await fastify.db.select({ name: user.name }).from(user).where(eq(user.id, message.authorId)).limit(1) : []
        const [channel] = await fastify.db.select({ name: channels.name }).from(channels).where(eq(channels.id, channelId)).limit(1)
        await auditServer(fastify.db, {
          actorId: me, serverId, category: 'moderation', action: 'message.delete', targetUserId: message.authorId,
          details: { name: author?.name ?? null, channel: channel?.name, byAdmin: true },
        })
      }

      fastify.io.to(channelRoom(channelId)).emit(SocketEvents.MESSAGE_DELETED, { id: messageId, channelId, parentId: message.parentId })
      outgoing(fastify, serverId, 'message.deleted', { message: { id: messageId, channelId } }, channelId)
      // A reply gone: its thread's count changes.
      if (message.parentId) await announceThread(fastify, channelId, message.parentId, null)
      return reply.status(204).send()
    },
  })
}

export default channelRoutes
