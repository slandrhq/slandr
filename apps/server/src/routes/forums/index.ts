import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import { and, count, eq, isNotNull, isNull, max, sql } from 'drizzle-orm'
import { CreateForumTagSchema, FORUM_PINS_MAX, FORUM_TAGS_MAX, ForumPostsQuerySchema, GalleryViewSchema, Permissions, SensitiveSchema, SocketEvents, UpdateForumPostSchema, UpdateForumTagSchema, type ForumSort, type GalleryView, issueWords } from '@slandr/shared'
import { z } from 'zod'
import { attachments, channels, forumPostTags, forumPosts, forumTags, galleryViews, messages } from '../../db/index.js'
import { isShown } from '../../lib/attachments.js'
import { announceFiles } from '../../lib/posting.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { nameRefusal, pausedWords } from '../../lib/safety.js'
import { actsBy, can, getChannelAccess } from '../../lib/access.js'
import { auditServer } from '../../lib/audit.js'
import { announcePost, checkPostTags, forumTagsOf, listPosts, postInfos } from '../../lib/forums.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
type Params = { serverId: string; channelId: string }

// ------------------------------------------------------------------
// Forums (0.9.11): a forum channel's posts and tags, and locking a
// thread anywhere. Mounted at /api/servers/:serverId/channels.
// A post is made like any message (the socket's message:send, with a
// title and tags); what's here reads the list and changes a post.
// ------------------------------------------------------------------
const forumRoutes: FastifyPluginAsync = async (fastify) => {
  /** The channel and what you may do in it, or null with the reply sent. */
  async function open(request: { params: unknown; user?: { id: string } | null; t: FastifyRequest['t'] }, reply: { status: (n: number) => { send: (b: unknown) => unknown } }, forumOnly = true) {
    const { serverId, channelId } = request.params as Params
    const access = UUID.test(channelId) ? await getChannelAccess(fastify.db, request.user!.id, channelId) : null
    if (!access || access.channel.serverId !== serverId || !can(access, Permissions.VIEW_CHANNEL) || (forumOnly && access.channel.type !== 'forum')) {
      reply.status(404).send({ error: request.t('Not found') }); return null
    }
    return access
  }

  // ----------------------------------------------------------------
  // GET /:channelId/posts?state=open|closed|all&sort=activity|newest|reactions&tag=&q=&offset=&limit=
  // The forum's posts, pinned ones first among the open, with its tags
  // and how many posts are open and closed. A gallery (0.9.18) also says
  // its layout, where its view starts, and the view you keep in it.
  // ----------------------------------------------------------------
  fastify.get<{ Params: Params }>('/:channelId/posts', { preHandler: [requireAuth] }, async (request, reply) => {
    const access = await open(request, reply)
    if (!access) return
    if (!can(access, Permissions.READ_HISTORY)) return reply.status(403).send({ error: request.t('Forbidden') })
    const query = ForumPostsQuerySchema.safeParse(request.query)
    if (!query.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: query.error.flatten((i) => issueWords(i, request.t)) })
    const [forum] = await fastify.db.select({ sort: channels.forumSort, requireTag: channels.forumRequireTag, layout: channels.forumLayout, galleryView: channels.forumGalleryView })
      .from(channels).where(eq(channels.id, request.params.channelId)).limit(1)
    const sort: ForumSort = query.data.sort ?? (forum?.sort === 'newest' || forum?.sort === 'reactions' ? forum.sort : 'activity')
    const list = await listPosts(fastify.db, request.params.serverId, request.params.channelId, request.user!.id, { ...query.data, sort, gallery: forum?.layout === 'gallery' })
    const [mine] = await fastify.db.select({ view: galleryViews.view }).from(galleryViews).where(and(eq(galleryViews.userId, request.user!.id), eq(galleryViews.channelId, request.params.channelId))).limit(1)
    const galleryView = (forum?.galleryView ?? 'masonry') as GalleryView
    return reply.send({
      ...list, sort, requireTag: !!forum?.requireTag, tags: await forumTagsOf(fastify.db, request.params.channelId),
      layout: forum?.layout === 'gallery' ? 'gallery' : 'list', galleryView, view: (mine?.view ?? galleryView) as GalleryView,
    })
  })

  // ----------------------------------------------------------------
  // PUT /:channelId/gallery-view  { view }
  // The view you keep in a gallery (0.9.18): masonry, grid, large or list,
  // remembered for you in this gallery on every device.
  // ----------------------------------------------------------------
  fastify.put<{ Params: Params }>('/:channelId/gallery-view', { preHandler: [requireAuth] }, async (request, reply) => {
    const access = await open(request, reply)
    if (!access) return
    const body = GalleryViewSchema.safeParse(request.body ?? {})
    if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: body.error.flatten((i) => issueWords(i, request.t)) })
    await fastify.db.insert(galleryViews).values({ userId: request.user!.id, channelId: request.params.channelId, view: body.data.view })
      .onConflictDoUpdate({ target: [galleryViews.userId, galleryViews.channelId], set: { view: body.data.view, updatedAt: new Date() } })
    return reply.send({ view: body.data.view })
  })

  // ----------------------------------------------------------------
  // PUT /:channelId/messages/:messageId/sensitive  { sensitive }
  // A message's pictures marked Sensitive, or not (0.9.18): blurred until
  // someone chooses Show. Its sender chooses when sending; afterwards it's
  // for Manage threads or Manage messages, in any channel of messages.
  // ----------------------------------------------------------------
  fastify.put<{ Params: Params & { messageId: string } }>('/:channelId/messages/:messageId/sensitive', { preHandler: [requireAuth] }, async (request, reply) => {
    const access = await open(request, reply, false)
    if (!access) return
    const { serverId, channelId, messageId } = request.params
    if (access.channel.type === 'category') return reply.status(404).send({ error: request.t('Not found') })
    const body = SensitiveSchema.safeParse(request.body ?? {})
    if (!body.success) return reply.status(400).send({ error: request.t('Validation failed') })
    const [m] = UUID.test(messageId)
      ? await fastify.db.select({ id: messages.id, authorId: messages.authorId, sensitive: messages.sensitive }).from(messages)
        .where(and(eq(messages.id, messageId), eq(messages.channelId, channelId), isNull(messages.deletedAt))).limit(1)
      : []
    if (!m) return reply.status(404).send({ error: request.t('Not found') })
    if (!can(access, Permissions.MANAGE_THREADS) && !can(access, Permissions.MANAGE_MESSAGES)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Marking pictures Sensitive takes Manage threads or Manage messages.') })
    const pictures = (await fastify.db.select({ contentType: attachments.contentType, width: attachments.width, durationMs: attachments.durationMs }).from(attachments).where(eq(attachments.messageId, messageId))).filter(isShown)
    if (body.data.sensitive && !pictures.length) return reply.status(400).send({ error: request.t('Bad request'), message: request.t('Only a message with pictures is marked Sensitive.') })
    if (m.sensitive !== body.data.sensitive) {
      await fastify.db.update(messages).set({ sensitive: body.data.sensitive }).where(eq(messages.id, messageId))
      if (m.authorId !== request.user!.id) {
        const [ch] = await fastify.db.select({ name: channels.name }).from(channels).where(eq(channels.id, channelId)).limit(1)
        await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'moderation', action: body.data.sensitive ? 'message.sensitive' : 'message.not-sensitive', targetUserId: m.authorId ?? undefined, details: { channel: ch?.name } })
      }
      await announceFiles(fastify, messageId)
    }
    return reply.send({ sensitive: body.data.sensitive })
  })

  // ----------------------------------------------------------------
  // PATCH /:channelId/posts/:messageId  { title?, tagIds?, closed?, locked?, pinned? }
  // Its author renames it, changes its tags (not the moderators' ones)
  // and closes or reopens it. Manage threads does all of that on
  // anyone's, and locks and pins (two pinned posts a forum at most).
  // ----------------------------------------------------------------
  // (counted with message edits, 30 a minute: everyone with the forum open is told of each one, 0.10.0 seams)
  fastify.patch<{ Params: Params & { messageId: string } }>('/:channelId/posts/:messageId', { preHandler: [requireAuth, rateLimit('edit')] }, async (request, reply) => {
    const access = await open(request, reply)
    if (!access) return
    const { serverId, channelId, messageId } = request.params
    const body = UpdateForumPostSchema.safeParse(request.body ?? {})
    if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: body.error.flatten((i) => issueWords(i, request.t)) })
    const [post] = UUID.test(messageId)
      ? await fastify.db.select({ authorId: messages.authorId, title: forumPosts.title, closedAt: forumPosts.closedAt, pinnedAt: forumPosts.pinnedAt, lockedAt: messages.threadLockedAt })
        .from(forumPosts).innerJoin(messages, eq(messages.id, forumPosts.messageId))
        .where(and(eq(forumPosts.messageId, messageId), eq(forumPosts.channelId, channelId), isNull(messages.deletedAt))).limit(1)
      : []
    if (!post) return reply.status(404).send({ error: request.t('Not found') })
    // Its author as a member; an instance Admin looking in changes a post with Manage threads or not at all, their own included.
    const me = request.user!.id, manages = can(access, Permissions.MANAGE_THREADS), mine = post.authorId === me && actsBy(access, Permissions.MANAGE_THREADS)
    const { title, tagIds, closed, locked, pinned } = body.data
    if (!manages && !mine) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Only its author, or someone with Manage threads, changes a post.') })
    if (!manages && (locked !== undefined || pinned !== undefined)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Locking and pinning a post take Manage threads.') })
    // A locked post is left as it is by its author.
    if (!manages && post.lockedAt) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('This post is locked.') })
    // Posting paused by an instance Admin (0.9.21): a post's title and tags are what it says, so they wait too (closing,
    // locking and pinning are a moderator's, and stay open); an Admin looking in can
    if ((title !== undefined || tagIds !== undefined) && !access.adminView) {
      const paused = await pausedWords(fastify, serverId, request.t)
      if (paused) return reply.status(403).send({ error: request.t('Forbidden'), code: 'PAUSED', message: paused })
    }

    // Only a gallery's post goes without a title (0.9.18)
    if (title === '') {
      const [forum] = await fastify.db.select({ layout: channels.forumLayout }).from(channels).where(eq(channels.id, channelId)).limit(1)
      if (forum?.layout !== 'gallery') return reply.status(400).send({ error: request.t('Bad request'), message: request.t('A post here needs a title.') })
    }
    // A new title is read by the filters, like the first one was (0.9.12).
    if (title && title !== post.title) {
      const refused = await nameRefusal(fastify, { serverId, channelId, userId: me, texts: [title], what: 'title', t: request.t })
      if (refused) return reply.status(403).send({ error: request.t('Forbidden'), message: refused, code: 'WORD_FILTER' })
    }

    let tags: string[] | undefined
    if (tagIds !== undefined) {
      const [forum] = await fastify.db.select({ requireTag: channels.forumRequireTag }).from(channels).where(eq(channels.id, channelId)).limit(1)
      const already = (await fastify.db.select({ tagId: forumPostTags.tagId }).from(forumPostTags).where(eq(forumPostTags.messageId, messageId))).map((t) => t.tagId)
      const checked = await checkPostTags(fastify.db, { id: channelId, requireTag: !!forum?.requireTag }, tagIds, manages, already, request.t)
      if ('error' in checked) return reply.status(400).send({ error: request.t('Bad request'), message: checked.error })
      tags = checked.ok
    }
    if (pinned === true && !post.pinnedAt) {
      const [{ n }] = await fastify.db.select({ n: count() }).from(forumPosts).innerJoin(messages, eq(messages.id, forumPosts.messageId))
        .where(and(eq(forumPosts.channelId, channelId), isNotNull(forumPosts.pinnedAt), isNull(messages.deletedAt)))
      if (n >= FORUM_PINS_MAX) return reply.status(409).send({ error: request.t('Conflict'), code: 'TOO_MANY_PINS', message: request.t('A forum has {{max}} pinned posts at most. Unpin one first.', { max: FORUM_PINS_MAX }) })
    }

    await fastify.db.transaction(async (tx) => {
      const set = {
        ...(title !== undefined && { title }),
        ...(closed !== undefined && { closedAt: closed ? post.closedAt ?? new Date() : null, closedBy: closed ? me : null }),
        ...(pinned !== undefined && { pinnedAt: pinned ? post.pinnedAt ?? new Date() : null }),
      }
      if (Object.keys(set).length) await tx.update(forumPosts).set(set).where(eq(forumPosts.messageId, messageId))
      if (locked !== undefined) await tx.update(messages).set({ threadLockedAt: locked ? post.lockedAt ?? new Date() : null, threadLockedBy: locked ? me : null }).where(eq(messages.id, messageId))
      if (tags) {
        await tx.delete(forumPostTags).where(eq(forumPostTags.messageId, messageId))
        if (tags.length) await tx.insert(forumPostTags).values(tags.map((tagId) => ({ messageId, tagId })))
      }
    })
    // What a moderator does to someone else's post is on the record.
    if (!mine) {
      const did = [locked === true && 'post.lock', locked === false && 'post.unlock', closed === true && 'post.close', pinned === true && 'post.pin', title !== undefined && title !== post.title && 'post.rename'].filter(Boolean) as string[]
      for (const action of did) await auditServer(fastify.db, { actorId: me, serverId, category: 'moderation', action, targetUserId: post.authorId ?? undefined, details: { post: title ?? post.title } })
    }
    announcePost(fastify, channelId, messageId, 'updated')
    return reply.send({ post: (await postInfos(fastify.db, [messageId])).get(messageId) })
  })

  // ----------------------------------------------------------------
  // PUT /:channelId/messages/:messageId/thread-lock  { locked }
  // Lock a thread (no more replies) or unlock it: any top-level message's
  // in a text channel, or a forum's post. With Manage threads.
  // ----------------------------------------------------------------
  fastify.put<{ Params: Params & { messageId: string } }>('/:channelId/messages/:messageId/thread-lock', { preHandler: [requireAuth] }, async (request, reply) => {
    const access = await open(request, reply, false)
    if (!access) return
    const { serverId, channelId, messageId } = request.params
    if (access.channel.type !== 'text' && access.channel.type !== 'forum') return reply.status(404).send({ error: request.t('Not found') })
    if (!can(access, Permissions.MANAGE_THREADS)) return reply.status(403).send({ error: request.t('Forbidden'), message: request.t('Locking a thread takes Manage threads.') })
    const body = z.object({ locked: z.boolean() }).safeParse(request.body ?? {})
    if (!body.success) return reply.status(400).send({ error: request.t('Validation failed') })
    const me = request.user!.id
    const [updated] = UUID.test(messageId)
      ? await fastify.db.update(messages).set({ threadLockedAt: body.data.locked ? new Date() : null, threadLockedBy: body.data.locked ? me : null })
        .where(and(eq(messages.id, messageId), eq(messages.channelId, channelId), isNull(messages.parentId), isNull(messages.deletedAt)))
        .returning({ id: messages.id, authorId: messages.authorId })
      : []
    if (!updated) return reply.status(404).send({ error: request.t('Not found') })
    await auditServer(fastify.db, { actorId: me, serverId, category: 'moderation', action: body.data.locked ? 'thread.lock' : 'thread.unlock', targetUserId: updated.authorId ?? undefined, details: {} })
    fastify.io.to(`channel:${channelId}`).emit(SocketEvents.THREAD_LOCKED, { channelId, parentId: messageId, locked: body.data.locked })
    if (access.channel.type === 'forum') announcePost(fastify, channelId, messageId, 'updated')
    return reply.status(204).send()
  })

  // ---------------------------------------------------------------- tags (Manage channels)
  const manage = async (request: { params: unknown; user?: { id: string } | null; t: FastifyRequest['t'] }, reply: { status: (n: number) => { send: (b: unknown) => unknown } }) => {
    const access = await open(request, reply)
    if (!access) return null
    if (!can(access, Permissions.MANAGE_CHANNELS)) { reply.status(403).send({ error: request.t('Forbidden'), message: request.t('A forum’s tags take Manage channels.') }); return null }
    return access
  }

  // GET /:channelId/tags — with how many posts carry each
  fastify.get<{ Params: Params }>('/:channelId/tags', { preHandler: [requireAuth] }, async (request, reply) => {
    if (!(await open(request, reply))) return
    return reply.send({ tags: await forumTagsOf(fastify.db, request.params.channelId, true), max: FORUM_TAGS_MAX })
  })

  // POST /:channelId/tags  { name, color?, moderated? }
  fastify.post<{ Params: Params }>('/:channelId/tags', { preHandler: [requireAuth] }, async (request, reply) => {
    if (!(await manage(request, reply))) return
    const { serverId, channelId } = request.params
    const body = CreateForumTagSchema.safeParse(request.body ?? {})
    if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: body.error.flatten((i) => issueWords(i, request.t)) })
    const [{ n, last }] = await fastify.db.select({ n: count(), last: max(forumTags.position) }).from(forumTags).where(eq(forumTags.channelId, channelId))
    if (n >= FORUM_TAGS_MAX) return reply.status(409).send({ error: request.t('Conflict'), code: 'TOO_MANY_TAGS', message: request.t('A forum has {{max}} tags at most. Delete one first.', { max: FORUM_TAGS_MAX }) })
    const [same] = await fastify.db.select({ id: forumTags.id }).from(forumTags).where(and(eq(forumTags.channelId, channelId), sql`lower(${forumTags.name}) = lower(${body.data.name})`)).limit(1)
    if (same) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('This forum has a tag by that name.') })
    const [tag] = await fastify.db.insert(forumTags).values({ channelId, name: body.data.name, color: body.data.color ?? null, moderated: body.data.moderated ?? false, position: (last ?? -1) + 1 }).returning()
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'forum.tag-create', details: { tag: tag.name } })
    announcePost(fastify, channelId, '', 'updated')
    return reply.status(201).send({ tag: { id: tag.id, name: tag.name, color: tag.color, moderated: tag.moderated, position: tag.position, posts: 0 } })
  })

  // PATCH /:channelId/tags/:tagId  { name?, color?, moderated?, position? }
  fastify.patch<{ Params: Params & { tagId: string } }>('/:channelId/tags/:tagId', { preHandler: [requireAuth] }, async (request, reply) => {
    if (!(await manage(request, reply))) return
    const { channelId, tagId } = request.params
    const body = UpdateForumTagSchema.safeParse(request.body ?? {})
    if (!body.success) return reply.status(400).send({ error: request.t('Validation failed'), issues: body.error.flatten((i) => issueWords(i, request.t)) })
    if (!UUID.test(tagId)) return reply.status(404).send({ error: request.t('Not found') })
    if (body.data.name !== undefined) {
      const [same] = await fastify.db.select({ id: forumTags.id }).from(forumTags).where(and(eq(forumTags.channelId, channelId), sql`lower(${forumTags.name}) = lower(${body.data.name})`)).limit(1)
      if (same && same.id !== tagId) return reply.status(409).send({ error: request.t('Conflict'), message: request.t('This forum has a tag by that name.') })
    }
    const [tag] = await fastify.db.update(forumTags).set(body.data).where(and(eq(forumTags.id, tagId), eq(forumTags.channelId, channelId))).returning()
    if (!tag) return reply.status(404).send({ error: request.t('Not found') })
    announcePost(fastify, channelId, '', 'updated')
    return reply.send({ tag: { id: tag.id, name: tag.name, color: tag.color, moderated: tag.moderated, position: tag.position } })
  })

  // DELETE /:channelId/tags/:tagId — it comes off every post that carried it
  fastify.delete<{ Params: Params & { tagId: string } }>('/:channelId/tags/:tagId', { preHandler: [requireAuth] }, async (request, reply) => {
    if (!(await manage(request, reply))) return
    const { serverId, channelId, tagId } = request.params
    const [gone] = UUID.test(tagId) ? await fastify.db.delete(forumTags).where(and(eq(forumTags.id, tagId), eq(forumTags.channelId, channelId))).returning({ name: forumTags.name }) : []
    if (!gone) return reply.status(404).send({ error: request.t('Not found') })
    await auditServer(fastify.db, { actorId: request.user!.id, serverId, category: 'servers', action: 'forum.tag-delete', details: { tag: gone.name } })
    announcePost(fastify, channelId, '', 'updated')
    return reply.status(204).send()
  })
}

export default forumRoutes
