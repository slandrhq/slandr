import type { FastifyPluginAsync, FastifyReply } from 'fastify'
import { and, asc, count, desc, eq, isNull, max, sql } from 'drizzle-orm'
import {
  CreatePageSchema, PAGE_FILES_MAX, PAGE_LOCK_SECONDS, PAGES_PER_CHANNEL_MAX, Permissions, ReorderPagesSchema, SavePageSchema, SocketEvents,
  type Page, type PageAuthor, type PageLock, type PageSummary, type PageVersion, type PageVersionSummary, issueWords, tk,
} from '@slandr/shared'
import { attachments, channels, messages, pageReads, pageVersions, pages, user, type PageRow } from '../../db/index.js'
import { requireAuth } from '../../middleware/requireAuth.js'
import { can, getChannelAccess, type ChannelAccess } from '../../lib/access.js'
import { auditServer } from '../../lib/audit.js'
import { avatarOf } from '../../lib/avatar.js'
import { channelAudience } from '../../lib/channelEvents.js'
import { rateLimit } from '../../lib/rateLimit.js'
import { requireRoom } from '../../lib/storage.js'
import { limitMessage, postingLimit, nameRefusal } from '../../lib/safety.js'
import { beforeDeleting } from '../../lib/deletions.js'
import { describe, processUpload, removePageFiles, removeUnusedPageFiles, storeUpload } from '../../lib/attachments.js'
import { ImageError } from '../../lib/media.js'
import { LaneAbandoned, LaneFull, PictureUnkeepable, VideoUnavailable, VideoUnreadable, unkeepableCode } from '../../lib/imageEncode.js'
import { limits } from '../../lib/entitlements.js'
import { refuseLockedBits } from '../../lib/locks.js'
import { errorWords } from '../../lib/i18n.js'

type Params = { channelId: string }
type PageParams = Params & { pageId: string }
type PagesAccess = ChannelAccess & { channel: { serverId: string } }

/** Who can write pages here: Edit pages, or a moderator of this channel. Not an Admin looking in. */
export const editsPages = (a: ChannelAccess) => !a.adminView && (can(a, Permissions.EDIT_PAGES) || a.moderator)

const lockOf = (row: { lockedBy: string | null; lockedUntil: Date | null; lockerName: string | null }): PageLock | null =>
  row.lockedBy && row.lockedUntil && row.lockedUntil > new Date()
    ? { userId: row.lockedBy, name: row.lockerName ?? 'Someone', until: row.lockedUntil.toISOString() }
    : null

// ------------------------------------------------------------------
// Pages (0.7.4), mounted at /api/channels/:channelId/pages: the pages of a
// pages channel (3.57), saved one editor at a time (3.58) with every
// version kept (3.59), each with a discussion thread (3.60). Reading needs
// only View channel; writing needs Edit pages (4.14).
// ------------------------------------------------------------------
const pageRoutes: FastifyPluginAsync = async (fastify) => {
  const db = fastify.db

  /** The channel, if it's a pages channel they can see; else a 404 is sent. */
  async function pagesChannel(channelId: string, userId: string, reply: FastifyReply): Promise<PagesAccess | null> {
    const access = await getChannelAccess(db, userId, channelId)
    if (!access || !access.channel.serverId || access.channel.type !== 'pages' || !can(access, Permissions.VIEW_CHANNEL)) {
      reply.status(404).send({ error: reply.request.t('Not found') })
      return null
    }
    return access as PagesAccess
  }

  /** Editors only, and not while timed out or before accepting the rules. */
  async function mayWrite(access: PagesAccess, userId: string, reply: FastifyReply) {
    if (!editsPages(access)) {
      reply.status(403).send({ error: reply.request.t('Your roles here don’t include Edit pages.') })
      return false
    }
    const limit = await postingLimit(fastify, { userId, access, kind: 'edit', t: reply.request.t })
    if (limit) {
      const [ch] = await db.select({ name: channels.name }).from(channels).where(eq(channels.id, access.channel.id)).limit(1)
      reply.status(403).send({ error: limitMessage(limit, ch?.name ?? '', reply.request.t), code: limit.code, limit })
      return false
    }
    return true
  }

  const updatedBy = { id: user.id, name: user.name, image: avatarOf(user) }
  const locker = sql<string | null>`(select lu.name from "user" lu where lu.id = ${pages.lockedBy})`

  /** Changed since you last read it (or joined), by someone else. */
  const updatedFor = (me: string, serverId: string) => sql<boolean>`(
    ${pages.updatedBy} is distinct from ${me} and ${pages.updatedAt} > coalesce(
      (select pr.read_at from page_reads pr where pr.user_id = ${me} and pr.page_id = ${pages.id}),
      (select sm.joined_at from server_members sm where sm.user_id = ${me} and sm.server_id = ${serverId}),
      ${pages.createdAt}
    )
  )`

  async function summaries(channelId: string, me: string, serverId: string, pageId?: string): Promise<PageSummary[]> {
    const rows = await db
      .select({ page: pages, by: updatedBy, lockerName: locker, updated: updatedFor(me, serverId) })
      .from(pages)
      .leftJoin(user, eq(user.id, pages.updatedBy))
      .where(pageId ? and(eq(pages.channelId, channelId), eq(pages.id, pageId)) : eq(pages.channelId, channelId))
      .orderBy(asc(pages.position), asc(pages.createdAt))
    return rows.map((r) => summary(r.page, r.by?.id ? r.by as PageAuthor : null, r.lockerName, r.updated))
  }

  const summary = (p: PageRow, by: PageAuthor | null, lockerName: string | null, updated: boolean): PageSummary => ({
    id: p.id, channelId: p.channelId, title: p.title, position: p.position, version: p.version,
    updatedAt: p.updatedAt.toISOString(), updatedBy: by, updated, lock: lockOf({ ...p, lockerName }), threadRootId: p.threadRootId,
  })

  async function full(pageId: string, channelId: string, me: string, serverId: string): Promise<Page | null> {
    const [s] = await summaries(channelId, me, serverId, pageId)
    if (!s) return null
    const [row] = await db.select({ content: pages.content, createdAt: pages.createdAt, threadRootId: pages.threadRootId }).from(pages).where(eq(pages.id, pageId)).limit(1)
    const [{ replies }] = await db.select({ replies: count() }).from(messages).where(and(eq(messages.parentId, row.threadRootId), isNull(messages.deletedAt)))
    return { ...s, content: row.content, createdAt: row.createdAt.toISOString(), replyCount: replies }
  }

  /**
   * Tell everyone who can see the channel. The summary's `updated` is from
   * the author's side (false); each client marks it updated unless it's theirs.
   */
  async function announce(access: PagesAccess, event: string, payload: Record<string, unknown>) {
    fastify.io.to(await channelAudience(fastify, access.channel)).emit(event, { channelId: access.channel.id, serverId: access.channel.serverId, ...payload })
  }
  async function announcePage(access: PagesAccess, pageId: string, me: string) {
    const [page] = await summaries(access.channel.id, me, access.channel.serverId, pageId)
    if (page) await announce(access, SocketEvents.PAGE_UPDATED, { page: { ...page, updated: false } })
  }

  const markRead = (me: string, pageId: string) => db.insert(pageReads).values({ userId: me, pageId, readAt: new Date() })
    .onConflictDoUpdate({ target: [pageReads.userId, pageReads.pageId], set: { readAt: new Date() } })

  async function pageIn(channelId: string, pageId: string) {
    const [page] = await db.select().from(pages).where(and(eq(pages.id, pageId), eq(pages.channelId, channelId))).limit(1)
    return page ?? null
  }

  /** Someone else is editing it: saving and restoring wait for them. */
  async function heldByOther(page: PageRow, me: string, reply: FastifyReply) {
    if (!page.lockedBy || page.lockedBy === me || !page.lockedUntil || page.lockedUntil <= new Date()) return false
    const [who] = await db.select({ name: user.name }).from(user).where(eq(user.id, page.lockedBy)).limit(1)
    const lock = lockOf({ ...page, lockerName: who?.name ?? null })
    reply.status(423).send({ error: lock?.name ? reply.request.t('{{name}} is editing this page.', { name: lock.name }) : reply.request.t('Someone is editing this page.'), lock })
    return true
  }

  // ----------------------------------------------------------------
  // GET / — the channel's pages, in order, with what's changed for you
  // ----------------------------------------------------------------
  fastify.get('/', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { channelId } = request.params as Params
      const me = request.user!.id
      const access = await pagesChannel(channelId, me, reply)
      if (!access) return
      return reply.send({ pages: await summaries(channelId, me, access.channel.serverId), canEdit: editsPages(access) })
    },
  })

  // ----------------------------------------------------------------
  // POST / — a new page, at the end of the list
  // ----------------------------------------------------------------
  fastify.post('/', {
    preHandler: [requireAuth, rateLimit('pageSave')],
    async handler(request, reply) {
      const { channelId } = request.params as Params
      const me = request.user!.id
      const access = await pagesChannel(channelId, me, reply)
      if (!access || !(await mayWrite(access, me, reply))) return
      const body = CreatePageSchema.safeParse(request.body)
      if (!body.success) return reply.status(400).send({ error: body.error.issues[0] ? issueWords(body.error.issues[0], request.t) : request.t('Validation failed') })
      // The filters read a page like anything else written here (0.9.12); a page can't wait for a moderator.
      const refused = access.channel.serverId ? await nameRefusal(fastify, { serverId: access.channel.serverId, channelId, userId: me, texts: [body.data.title, body.data.content], what: 'page', t: request.t }) : null
      if (refused) return reply.status(403).send({ error: refused, code: 'WORD_FILTER' })
      const [{ n, top }] = await db.select({ n: count(), top: max(pages.position) }).from(pages).where(eq(pages.channelId, channelId))
      if (n >= PAGES_PER_CHANNEL_MAX) return reply.status(400).send({ error: request.t('A pages channel holds up to {{max}} pages.', { max: PAGES_PER_CHANNEL_MAX }) })

      const page = await db.transaction(async (tx) => {
        // The discussion's root: a message in the channel, never shown itself.
        const [root] = await tx.insert(messages).values({ channelId, authorId: me, content: body.data.title }).returning({ id: messages.id })
        const [page] = await tx.insert(pages).values({
          channelId, title: body.data.title, content: body.data.content, position: top === null ? 0 : top + 1,
          threadRootId: root.id, createdBy: me, updatedBy: me,
        }).returning()
        await tx.insert(pageVersions).values({ pageId: page.id, version: 1, title: page.title, content: page.content, authorId: me })
        await auditServer(tx, { actorId: me, serverId: access.channel.serverId, category: 'servers', action: 'page.create', details: { channel: await channelName(channelId), page: page.title } })
        return page
      })
      await markRead(me, page.id)
      await announcePage(access, page.id, me)
      return reply.status(201).send({ page: await full(page.id, channelId, me, access.channel.serverId) })
    },
  })

  // ----------------------------------------------------------------
  // PUT /order — reorder the pages (editors drag them, 3.57)
  // ----------------------------------------------------------------
  fastify.put('/order', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { channelId } = request.params as Params
      const me = request.user!.id
      const access = await pagesChannel(channelId, me, reply)
      if (!access || !(await mayWrite(access, me, reply))) return
      const body = ReorderPagesSchema.safeParse(request.body)
      if (!body.success) return reply.status(400).send({ error: request.t('Validation failed') })
      const ids = (await db.select({ id: pages.id }).from(pages).where(eq(pages.channelId, channelId))).map((p) => p.id)
      const wanted = body.data.pageIds
      if (wanted.length !== ids.length || new Set(wanted).size !== ids.length || !wanted.every((id) => ids.includes(id))) {
        return reply.status(400).send({ error: request.t('Name every page in the channel once.') })
      }
      await db.transaction(async (tx) => {
        for (const [i, id] of wanted.entries()) await tx.update(pages).set({ position: i }).where(eq(pages.id, id))
      })
      await announce(access, SocketEvents.PAGES_REORDERED, { pageIds: wanted })
      return reply.send({ pageIds: wanted })
    },
  })

  // ----------------------------------------------------------------
  // GET /:pageId — a page, opened (and read)
  // ----------------------------------------------------------------
  fastify.get('/:pageId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { channelId, pageId } = request.params as PageParams
      const me = request.user!.id
      const access = await pagesChannel(channelId, me, reply)
      if (!access) return
      if (!(await pageIn(channelId, pageId))) return reply.status(404).send({ error: request.t('Not found') })
      await markRead(me, pageId)
      return reply.send({ page: await full(pageId, channelId, me, access.channel.serverId), canEdit: editsPages(access) })
    },
  })

  // ----------------------------------------------------------------
  // PUT /:pageId — save it. Refused while someone else is editing (423),
  // or if it changed since the editor opened it (409, with the page as it
  // is now, so both texts can be shown).
  // ----------------------------------------------------------------
  fastify.put('/:pageId', {
    preHandler: [requireAuth, rateLimit('pageSave')],
    async handler(request, reply) {
      const { channelId, pageId } = request.params as PageParams
      const me = request.user!.id
      const access = await pagesChannel(channelId, me, reply)
      if (!access || !(await mayWrite(access, me, reply))) return
      const body = SavePageSchema.safeParse(request.body)
      if (!body.success) return reply.status(400).send({ error: body.error.issues[0] ? issueWords(body.error.issues[0], request.t) : request.t('Validation failed') })
      const page = await pageIn(channelId, pageId)
      if (!page) return reply.status(404).send({ error: request.t('Not found') })
      if (await heldByOther(page, me, reply)) return
      const refused = access.channel.serverId ? await nameRefusal(fastify, { serverId: access.channel.serverId, channelId, userId: me, texts: [body.data.title, body.data.content], what: 'page', t: request.t }) : null
      if (refused) return reply.status(403).send({ error: refused, code: 'WORD_FILTER' })
      if (body.data.baseVersion !== page.version) {
        return reply.status(409).send({ error: request.t('This page changed while you were editing.'), current: await full(pageId, channelId, me, access.channel.serverId) })
      }
      const ok = await saveVersion(access, page, me, { title: body.data.title, content: body.data.content, note: body.data.note || null, restoredFrom: null })
      if (!ok) return reply.status(409).send({ error: request.t('This page changed while you were editing.'), current: await full(pageId, channelId, me, access.channel.serverId) })
      return reply.send({ page: await full(pageId, channelId, me, access.channel.serverId) })
    },
  })

  /** A new version: the page moves on, the editor lets go, the discussion's root keeps the title. */
  async function saveVersion(access: PagesAccess, page: PageRow, me: string, v: { title: string; content: string; note: string | null; restoredFrom: number | null }) {
    const version = page.version + 1
    const saved = await db.transaction(async (tx) => {
      // Only from the version read: a save that raced this one loses.
      const [row] = await tx.update(pages).set({
        title: v.title, content: v.content, version, updatedBy: me, updatedAt: new Date(),
        ...(page.lockedBy === me && { lockedBy: null, lockedUntil: null }),
      }).where(and(eq(pages.id, page.id), eq(pages.version, page.version))).returning({ id: pages.id })
      if (!row) return false
      await tx.insert(pageVersions).values({ pageId: page.id, version, title: v.title, content: v.content, note: v.note, authorId: me, restoredFrom: v.restoredFrom })
      if (v.title !== page.title) await tx.update(messages).set({ content: v.title }).where(eq(messages.id, page.threadRootId))
      await auditServer(tx, {
        actorId: me, serverId: access.channel.serverId, category: 'servers', action: v.restoredFrom ? 'page.restore' : 'page.edit',
        details: { channel: await channelName(access.channel.id), page: v.title, ...(v.title !== page.title && { was: page.title }), ...(v.restoredFrom && { version: v.restoredFrom }) },
      })
      return true
    })
    if (!saved) return false
    const savedAt = new Date()
    await markRead(me, page.id)
    await announcePage(access, page.id, me)
    // What was uploaded while editing and didn't make it into the page goes.
    await removeUnusedPageFiles(db, page.id, savedAt, fastify.log)
    return true
  }

  // ----------------------------------------------------------------
  // DELETE /:pageId — the page, its versions and its discussion
  // ----------------------------------------------------------------
  fastify.delete('/:pageId', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { channelId, pageId } = request.params as PageParams
      const me = request.user!.id
      const access = await pagesChannel(channelId, me, reply)
      if (!access || !(await mayWrite(access, me, reply))) return
      const page = await pageIn(channelId, pageId)
      if (!page) return reply.status(404).send({ error: request.t('Not found') })
      if (await heldByOther(page, me, reply)) return
      await beforeDeleting({ kind: 'page', ids: [pageId], serverId: access.channel.serverId, channelId, actorId: me, reason: 'deleted' })
      // Its pictures and files first: their rows would go with the page, their stored files wouldn't.
      await removePageFiles(db, pageId, fastify.log)
      await db.transaction(async (tx) => {
        await tx.delete(pages).where(eq(pages.id, pageId))
        // Its replies go with it (parent_id cascades).
        await tx.delete(messages).where(eq(messages.id, page.threadRootId))
        await auditServer(tx, { actorId: me, serverId: access.channel.serverId, category: 'servers', action: 'page.delete', details: { channel: await channelName(channelId), page: page.title } })
      })
      await announce(access, SocketEvents.PAGE_DELETED, { pageId })
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /:pageId/lock — start or keep editing (the open editor renews it);
  // DELETE lets go. Someone else's live lock: 423, with who.
  // ----------------------------------------------------------------
  fastify.post('/:pageId/lock', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { channelId, pageId } = request.params as PageParams
      const me = request.user!.id
      const access = await pagesChannel(channelId, me, reply)
      if (!access || !(await mayWrite(access, me, reply))) return
      const page = await pageIn(channelId, pageId)
      if (!page) return reply.status(404).send({ error: request.t('Not found') })
      if (await heldByOther(page, me, reply)) return
      const until = new Date(Date.now() + PAGE_LOCK_SECONDS * 1000)
      const [taken] = await db.update(pages).set({ lockedBy: me, lockedUntil: until })
        .where(and(eq(pages.id, pageId), sql`(${pages.lockedBy} is null or ${pages.lockedBy} = ${me} or ${pages.lockedUntil} <= now())`))
        .returning({ id: pages.id })
      if (!taken) return heldByOther((await pageIn(channelId, pageId))!, me, reply)
      // Others hear when it starts, not on every renewal.
      const fresh = page.lockedBy !== me || !page.lockedUntil || page.lockedUntil <= new Date()
      const [{ name }] = await db.select({ name: user.name }).from(user).where(eq(user.id, me)).limit(1)
      const lock: PageLock = { userId: me, name, until: until.toISOString() }
      if (fresh) await announce(access, SocketEvents.PAGE_LOCK, { pageId, lock })
      return reply.send({ lock, version: page.version })
    },
  })

  fastify.delete('/:pageId/lock', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { channelId, pageId } = request.params as PageParams
      const me = request.user!.id
      const access = await pagesChannel(channelId, me, reply)
      if (!access) return
      // An instance Admin looking in edits no page (editsPages), so holds no lock to let go of here.
      if (access.adminView) return reply.status(403).send({ error: request.t('Your roles here don’t include Edit pages.') })
      const [freed] = await db.update(pages).set({ lockedBy: null, lockedUntil: null })
        .where(and(eq(pages.id, pageId), eq(pages.channelId, channelId), eq(pages.lockedBy, me))).returning({ id: pages.id })
      if (freed) {
        const letGo = new Date()
        // Said at once: a lock taken again straight after must be heard after this, not before.
        await announce(access, SocketEvents.PAGE_LOCK, { pageId, lock: null })
        // An edit that was dropped leaves nothing behind (what's uploaded from now on belongs to the next edit).
        await removeUnusedPageFiles(db, pageId, letGo, fastify.log)
      }
      return reply.status(204).send()
    },
  })

  // ----------------------------------------------------------------
  // POST /:pageId/files — a picture or a file for the page (0.9.6;
  // multipart, field "file"), by whoever may edit it. Stored like a
  // message's attachment (pictures re-encoded, everything else kept as a
  // download) and served by /api/attachments to whoever can see the
  // channel. The page's Markdown points at it; one that no saved version
  // uses is removed when the edit ends.
  // ----------------------------------------------------------------
  fastify.post('/:pageId/files', {
    preHandler: [requireAuth, rateLimit('attach'), requireRoom],
    async handler(request, reply) {
      const { channelId, pageId } = request.params as PageParams
      const me = request.user!.id
      const access = await pagesChannel(channelId, me, reply)
      if (!access || !(await mayWrite(access, me, reply))) return
      // The Files lock (0.9.0) holds for a page's files too (0.9.21: they asked Edit pages only, so it never stopped them)
      if ((access.withheld ?? 0n) & Permissions.ATTACH_FILES) return refuseLockedBits(request, reply, [tk('Attach files')])
      const page = await pageIn(channelId, pageId)
      if (!page) return reply.status(404).send({ error: request.t('Not found') })
      if (await heldByOther(page, me, reply)) return
      const [{ n }] = await db.select({ n: count() }).from(attachments).where(eq(attachments.pageId, pageId))
      if (n >= PAGE_FILES_MAX) return reply.status(409).send({ error: request.t('A page holds up to {{max}} pictures and files.', { max: PAGE_FILES_MAX }), code: 'PAGE_FILES_FULL' })

      // The same size as a message's file here (lib/entitlements.ts).
      const { 'server.attachmentMb': limitMb } = await limits(db, ['server.attachmentMb'], { serverId: access.channel.serverId })
      let file
      try {
        file = await request.file({ limits: { fileSize: limitMb * 1024 * 1024, files: 1, fields: 0 } })
      } catch {
        return reply.status(400).send({ error: request.t('Send the file as multipart form data') })
      }
      if (!file) return reply.status(400).send({ error: request.t('No file') })
      const data = await file.toBuffer().catch(() => null)
      if (!data || file.file.truncated) return reply.status(413).send({ error: request.t('Files can be up to {{limitMb}} MB here.', { limitMb }), limitMb })
      if (data.length === 0) return reply.status(400).send({ error: request.t('That file is empty.') })
      // A video on a page (0.9.18) is copied in its turn, as in a message; given up with the request
      const gone = new AbortController()
      reply.raw.on('close', () => { if (!reply.raw.writableFinished) gone.abort() })
      let processed
      try {
        processed = await processUpload(data, file.filename, file.mimetype, { owner: me, signal: gone.signal, maxBytes: limitMb * 1024 * 1024 })
      } catch (err) {
        if (err instanceof LaneFull) {
          return reply.status(429).send(err.what === 'videos'
            ? { error: request.t('Videos are still getting ready: try again in a moment.'), code: 'VIDEOS_PREPARING' }
            : { error: request.t('Pictures are still being prepared: try again in a moment.'), code: 'PICTURES_PREPARING' })
        }
        if (err instanceof LaneAbandoned) return reply.status(400).send({ error: request.t('Cancelled') })
        if (err instanceof VideoUnavailable) return reply.status(503).send({ error: errorWords(err, request.t), code: 'VIDEO_UNAVAILABLE' })
        if (err instanceof VideoUnreadable) return reply.status(422).send({ error: errorWords(err, request.t), code: 'VIDEO_UNREADABLE' })
        if (err instanceof PictureUnkeepable) return reply.status(422).send({ error: errorWords(err, request.t), code: unkeepableCode(err) })
        return reply.status(400).send({ error: err instanceof ImageError ? errorWords(err, request.t) : request.t('Could not read that image.') })
      }
      const row = await storeUpload(db, channelId, me, processed, false, pageId)
      return reply.status(201).send({ file: describe(row) })
    },
  })

  // ----------------------------------------------------------------
  // GET /:pageId/versions — History (3.59), newest first; anyone who can
  // read the page sees it. GET /:pageId/versions/:version — one, in full.
  // ----------------------------------------------------------------
  const versionAuthor = { id: user.id, name: user.name, image: avatarOf(user) }
  const versionRow = (v: typeof pageVersions.$inferSelect, author: { id: string | null; name: string | null; image: string | null } | null): PageVersionSummary => ({
    version: v.version, title: v.title, note: v.note, author: author?.id ? author as PageAuthor : null, createdAt: v.createdAt.toISOString(), restoredFrom: v.restoredFrom,
  })

  fastify.get('/:pageId/versions', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { channelId, pageId } = request.params as PageParams
      const me = request.user!.id
      const access = await pagesChannel(channelId, me, reply)
      if (!access) return
      if (!(await pageIn(channelId, pageId))) return reply.status(404).send({ error: request.t('Not found') })
      const rows = await db.select({ v: pageVersions, author: versionAuthor }).from(pageVersions)
        .leftJoin(user, eq(user.id, pageVersions.authorId)).where(eq(pageVersions.pageId, pageId)).orderBy(desc(pageVersions.version))
      return reply.send({ versions: rows.map((r) => versionRow(r.v, r.author)), canEdit: editsPages(access) })
    },
  })

  fastify.get('/:pageId/versions/:version', {
    preHandler: [requireAuth],
    async handler(request, reply) {
      const { channelId, pageId, version } = request.params as PageParams & { version: string }
      const me = request.user!.id
      const access = await pagesChannel(channelId, me, reply)
      if (!access) return
      const v = await oneVersion(channelId, pageId, version)
      if (!v) return reply.status(404).send({ error: request.t('Not found') })
      return reply.send({ version: v })
    },
  })

  async function oneVersion(channelId: string, pageId: string, version: string): Promise<PageVersion | null> {
    const n = Number(version)
    if (!Number.isInteger(n) || n < 1 || !(await pageIn(channelId, pageId))) return null
    const [row] = await db.select({ v: pageVersions, author: versionAuthor }).from(pageVersions)
      .leftJoin(user, eq(user.id, pageVersions.authorId)).where(and(eq(pageVersions.pageId, pageId), eq(pageVersions.version, n))).limit(1)
    return row ? { ...versionRow(row.v, row.author), content: row.v.content } : null
  }

  // ----------------------------------------------------------------
  // POST /:pageId/versions/:version/restore — saves that version again as a
  // new one, so the current text stays in History.
  // ----------------------------------------------------------------
  fastify.post('/:pageId/versions/:version/restore', {
    preHandler: [requireAuth, rateLimit('pageSave')],
    async handler(request, reply) {
      const { channelId, pageId, version } = request.params as PageParams & { version: string }
      const me = request.user!.id
      const access = await pagesChannel(channelId, me, reply)
      if (!access || !(await mayWrite(access, me, reply))) return
      const page = await pageIn(channelId, pageId)
      const v = await oneVersion(channelId, pageId, version)
      if (!page || !v) return reply.status(404).send({ error: request.t('Not found') })
      if (await heldByOther(page, me, reply)) return
      if (v.version === page.version) return reply.status(400).send({ error: request.t('That’s the current version.') })
      const ok = await saveVersion(access, page, me, { title: v.title, content: v.content, note: null, restoredFrom: v.version })
      if (!ok) return reply.status(409).send({ error: request.t('This page changed meanwhile. Try again.') })
      return reply.send({ page: await full(pageId, channelId, me, access.channel.serverId) })
    },
  })

  async function channelName(channelId: string) {
    const [c] = await db.select({ name: channels.name }).from(channels).where(eq(channels.id, channelId)).limit(1)
    return c?.name ?? null
  }
}

export default pageRoutes
