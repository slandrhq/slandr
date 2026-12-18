import type { FastifyInstance } from 'fastify'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { Zip, ZipDeflate, ZipPassThrough, zipSync } from 'fflate'
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm'
import {
  GALLERY_VIEWS, type GalleryView, ARCHIVE_EXPORT_DAYS, ARCHIVE_FORMAT, ARCHIVE_MAX_BYTES, ARCHIVE_VERSION, EVENT_DEFAULT_HOURS, EVERYONE_ROLE, MENTION_PATTERN,
  type ArchiveChannel, type ArchiveManifest, type ArchiveMessage, type ArchivePerson, type ArchiveSummary, type ServerArchiveView,
} from '@slandr/shared'
import {
  attachments, channelModerators, channelOverrides, channels, forumPostTags, forumPosts, forumTags, memberRoles, messageForwards, messageReactions, messages, pages, serverEvents, serverSounds, pollAnswers, pollVotes, polls, roles,
  serverArchives, serverEmoji, serverGifs, serverThemes, servers, user, type ArchiveProgress, type ServerArchive,
} from '../db/index.js'
import { fontKey } from './themes.js'
import { config } from '../config.js'
import { getStorage } from './storage.js'
import { notify, noticeSubject } from './reports.js'
import { VERSION } from './version.js'

/**
 * Server archives (0.9.2). An export writes a whole server as one zip in
 * the background: `archive.json` (the server, its roles, channels, emoji
 * and the people named in it), a file of JSON lines per channel, the
 * uploaded files, and `summary.json` last, so a reader can tell a whole
 * archive from one that was cut off. The format is ArchiveManifest in
 * @slandr/shared.
 *
 * What never goes in: accounts (ids, emails, passwords: people are `p1`,
 * `p2`… with the name they show in the server), DMs, invites, bot and
 * webhook secrets, bans, reports and the audit log.
 */

const PAGE = 1000
const safe = (s: string) => s.replace(/[^\p{L}\p{N} ._-]+/gu, '_').slice(0, 60) || 'unnamed'
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null)

export const archiveView = (a: ServerArchive | undefined): ServerArchiveView | null => a ? {
  id: a.id, kind: a.kind as 'export' | 'import', status: a.status as ServerArchiveView['status'], includeFiles: a.includeFiles, source: (a.source as 'archive' | 'discord') ?? 'archive',
  progress: a.progress ?? null, report: a.report ?? null, ...(a.kind === 'import' && { preview: a.preview ?? null }), serverId: a.serverId, size: a.size, error: a.error,
  createdAt: a.createdAt.toISOString(), readyAt: iso(a.readyAt), expiresAt: iso(a.expiresAt),
} : null

/** Jobs asked to stop: checked between pages, so a cancel takes a moment. */
const cancelled = new Set<string>()
export const cancelArchive = (id: string) => cancelled.add(id)
export class ArchiveCancelled extends Error {}

/** Notes how far a job has got, at most once a second. */
export function progressOf(fastify: FastifyInstance, id: string) {
  let last = 0
  return async (p: ArchiveProgress, force = false) => {
    if (cancelled.has(id)) throw new ArchiveCancelled()
    if (!force && Date.now() - last < 1000) return
    last = Date.now()
    await fastify.db.update(serverArchives).set({ progress: p }).where(eq(serverArchives.id, id))
  }
}

/** Start exporting a server; it carries on after the reply. */
export async function startExport(fastify: FastifyInstance, serverId: string, userId: string, includeFiles: boolean) {
  const [row] = await fastify.db.insert(serverArchives).values({ kind: 'export', serverId, userId, includeFiles, progress: { step: 'structure', done: 0, total: 0 } }).returning()
  void makeExport(fastify, row)
  return row
}

async function makeExport(fastify: FastifyInstance, job: ServerArchive) {
  const dir = await mkdtemp(path.join(tmpdir(), 'slandr-archive-'))
  const file = path.join(dir, 'archive.zip')
  try {
    const name = await writeArchive(fastify, job, file)
    const key = `archives/${job.serverId}/${job.id}.zip`
    await getStorage().putFile(key, file, 'application/zip')
    const { size } = await stat(file)
    const now = new Date()
    await fastify.db.update(serverArchives).set({
      status: 'ready', fileKey: key, size, readyAt: now, progress: null, expiresAt: new Date(now.getTime() + ARCHIVE_EXPORT_DAYS * 86_400_000),
    }).where(eq(serverArchives.id, job.id))
    await notify(fastify, job.userId, (t) => t('The archive of {{server}} is ready. Download it from Server settings → Export; it’s kept for {{count}} days.', { server: name, count: ARCHIVE_EXPORT_DAYS }), 'archive-ready', job.serverId ? noticeSubject.server(job.serverId) : undefined)
  } catch (err) {
    const stopped = err instanceof ArchiveCancelled
    if (!stopped) fastify.log.error({ err, serverId: job.serverId }, 'exporting a server failed')
    await fastify.db.update(serverArchives).set({ status: stopped ? 'cancelled' : 'failed', progress: null, error: stopped ? null : String(err).slice(0, 300) }).where(eq(serverArchives.id, job.id))
  } finally {
    cancelled.delete(job.id)
    await rm(dir, { recursive: true, force: true })
  }
}

/** Writes the zip; returns the server's name. */
async function writeArchive(fastify: FastifyInstance, job: ServerArchive, file: string) {
  const db = fastify.db, serverId = job.serverId!
  const storage = getStorage()
  const progress = progressOf(fastify, job.id)
  const out = createWriteStream(file)
  const done = new Promise<void>((resolve, reject) => { out.once('finish', resolve); out.once('error', reject) })
  let failed: Error | null = null
  let written = 0
  // The zip format holds 4 GB without its 64-bit extension, which the writer doesn't have.
  const fits = () => { if (written > ARCHIVE_MAX_BYTES) throw new Error('This server is too large for one archive (4 GB). Export it without files.') }
  const zip = new Zip((err, chunk, final) => {
    if (err) { failed = err; out.destroy(err); return }
    written += chunk.length
    out.write(chunk)
    if (final) out.end()
  })
  const drained = async () => { if (out.writableNeedDrain) await new Promise<void>((r) => out.once('drain', () => r())) }
  const addJson = (name: string, data: unknown) => {
    const f = new ZipDeflate(name, { level: 6 })
    zip.add(f)
    f.push(new TextEncoder().encode(JSON.stringify(data, null, 2) + '\n'), true)
  }
  let bytes = 0
  // A stored file, copied in as it streams (already compressed: images, zips…). False when it's missing.
  const addStream = async (name: string, key: string) => {
    let stream: Readable
    try { stream = await storage.get(key) } catch { return false }
    const f = new ZipPassThrough(name)
    zip.add(f)
    try {
      for await (const chunk of stream) {
        bytes += (chunk as Uint8Array).length
        f.push(chunk as Uint8Array, false)
        await drained()
        fits()
      }
    } catch (err) {
      if (written > ARCHIVE_MAX_BYTES) throw err
      fastify.log.warn({ err, key }, 'a file for a server archive could not be read')
    }
    f.push(new Uint8Array(0), true)
    return true
  }
  const mediaKey = (url: string | null) => (url?.startsWith('/media/') ? url.slice('/media/'.length) : null)

  const [server] = await db.select().from(servers).where(eq(servers.id, serverId)).limit(1)
  if (!server) throw new Error('The server is gone.')

  // People are named, never identified: p1, p2… in the order they're met.
  const people = new Map<string, ArchivePerson>()
  const refs = async (ids: (string | null)[]) => {
    const fresh = [...new Set(ids.filter((i): i is string => !!i && !people.has(i)))]
    if (!fresh.length) return
    const rows = await db.select({ id: user.id, name: user.name, bot: user.isBot }).from(user).where(inArray(user.id, fresh))
    for (const r of rows) people.set(r.id, { id: `p${people.size + 1}`, name: r.name, ...(r.bot && { bot: true }) })
  }
  const ref = (id: string | null) => (id ? people.get(id)?.id ?? null : null)
  // Mentions of people point at accounts, which an archive doesn't hold: they become the same p-ids.
  const rewrite = (content: string) => content.replace(MENTION_PATTERN, (whole, id: string) => (people.has(id) ? `<@${people.get(id)!.id}>` : whole))

  // ---------------------------------------------------------------- roles, channels, emoji
  const roleRows = await db.select().from(roles).where(eq(roles.serverId, serverId)).orderBy(asc(roles.position))
  const grants = await db.select({ roleId: memberRoles.roleId, userId: memberRoles.userId }).from(memberRoles).where(eq(memberRoles.serverId, serverId))
  await refs(grants.map((g) => g.userId))
  const channelRows = await db.select().from(channels).where(eq(channels.serverId, serverId)).orderBy(asc(channels.position))
  const channelIds = channelRows.map((c) => c.id)
  const overrideRows = channelIds.length ? await db.select().from(channelOverrides).where(inArray(channelOverrides.channelId, channelIds)) : []
  const modRows = channelIds.length ? await db.select().from(channelModerators).where(inArray(channelModerators.channelId, channelIds)) : []
  await refs([...overrideRows.filter((o) => o.kind === 'user').map((o) => o.subjectId), ...modRows.map((m) => m.userId)])
  const pageRows = channelIds.length ? await db.select().from(pages).where(inArray(pages.channelId, channelIds)).orderBy(asc(pages.position)) : []
  // A page's comments hang off a hidden first message; neither is a channel message.
  const pageRoots = new Set(pageRows.map((p) => p.threadRootId))
  // A page's pictures and files (0.9.6): the ones its text uses now (earlier versions aren't exported, nor what only they used).
  const pageFileRows = pageRows.length ? await db.select().from(attachments).where(inArray(attachments.pageId, pageRows.map((p) => p.id))) : []
  const fileQueue: { name: string; key: string }[] = []
  const pageFiles = (p: (typeof pageRows)[number]) => pageFileRows.filter((f) => f.pageId === p.id && p.content.includes(f.id)).map((f) => {
    const name = `files/${f.id}-${safe(f.filename)}`
    // One removed to make room (0.9.18) is described, with no file
    if (job.includeFiles && f.storageKey) fileQueue.push({ name, key: f.storageKey })
    return { id: f.id, name: f.filename, type: f.contentType, bytes: f.bytes, width: f.width, height: f.height, file: job.includeFiles && f.storageKey ? name : null }
  })
  const emojiRows = await db.select().from(serverEmoji).where(eq(serverEmoji.serverId, serverId)).orderBy(asc(serverEmoji.createdAt))
  const gifRows = await db.select().from(serverGifs).where(eq(serverGifs.serverId, serverId)).orderBy(asc(serverGifs.createdAt))
  // The soundboard's sounds, and the events that haven't ended (0.9.11)
  const soundRows = await db.select().from(serverSounds).where(eq(serverSounds.serverId, serverId)).orderBy(asc(serverSounds.createdAt))
  const eventRows = (await db.select().from(serverEvents).where(eq(serverEvents.serverId, serverId)).orderBy(asc(serverEvents.startsAt)))
    .filter((e) => (e.endsAt ?? new Date(e.startsAt.getTime() + EVENT_DEFAULT_HOURS * 3_600_000)) > new Date())

  // Forums (0.9.11): each one's tags, by the ids its posts name them with
  const tagRows = channelIds.length ? await db.select().from(forumTags).where(inArray(forumTags.channelId, channelIds)).orderBy(asc(forumTags.position), asc(forumTags.createdAt)) : []
  const archived: ArchiveChannel[] = channelRows.map((c) => ({
    id: c.id, name: c.name, type: c.type, topic: c.topic, position: c.position, parentId: c.parentId, permissionsSynced: c.permissionsSynced,
    isPrivate: c.isPrivate, memberLimit: c.memberLimit, talkLimit: c.talkLimit, slowModeSeconds: c.slowModeSeconds,
    overrides: overrideRows.filter((o) => o.channelId === c.id).flatMap((o) => {
      // A person's own override names them by p-id; anything that isn't a role or a person is left out.
      const subject = o.kind === 'user' ? ref(o.subjectId) : o.kind === 'role' ? o.subjectId : null
      return subject ? [{ kind: o.kind as 'role' | 'user', subject, allow: String(o.allow), deny: String(o.deny) }] : []
    }),
    moderators: modRows.filter((m) => m.channelId === c.id).flatMap((m) => ref(m.userId) ?? []),
    messages: c.type === 'category' || c.type === 'pages' ? null : `channels/${c.id}.jsonl`,
    ...(c.type === 'forum' && { forum: { requireTag: c.forumRequireTag, sort: c.forumSort === 'newest' || c.forumSort === 'reactions' ? c.forumSort : 'activity' as const,
      tags: tagRows.filter((t) => t.channelId === c.id).map((t) => ({ id: t.id, name: t.name, color: t.color, moderated: t.moderated })),
      // Its layout and where a gallery's view starts (0.9.18)
      layout: c.forumLayout === 'gallery' ? 'gallery' as const : 'list' as const, galleryView: (GALLERY_VIEWS as readonly string[]).includes(c.forumGalleryView) ? c.forumGalleryView as GalleryView : 'masonry' } }),
    ...(c.type === 'pages' && { pages: pageRows.filter((p) => p.channelId === c.id).map((p) => ({ title: p.title, content: p.content, position: p.position, createdAt: p.createdAt.toISOString(), updatedAt: p.updatedAt.toISOString(), files: pageFiles(p) })) }),
  }))

  // ---------------------------------------------------------------- messages, a channel at a time
  const [{ total }] = channelIds.length
    ? await db.select({ total: count() }).from(messages).where(and(inArray(messages.channelId, channelIds), isNull(messages.deletedAt)))
    : [{ total: 0 }]
  const summary: ArchiveSummary = { channels: channelRows.length, roles: roleRows.length, emoji: emojiRows.length, messages: 0, files: 0, bytes: 0 }
  for (const c of channelRows) {
    if (c.type === 'category' || c.type === 'pages') continue
    const entry = new ZipDeflate(`channels/${c.id}.jsonl`, { level: 6 })
    zip.add(entry)
    const enc = new TextEncoder()
    let after: { at: Date; id: string } | null = null
    for (;;) {
      await progress({ step: 'messages', label: `#${c.name}`, done: summary.messages, total })
      const page: (typeof messages.$inferSelect)[] = await db.select().from(messages)
        .where(and(eq(messages.channelId, c.id), isNull(messages.deletedAt),
          after ? or(gt(messages.createdAt, after.at), and(eq(messages.createdAt, after.at), gt(messages.id, after.id))) : undefined))
        .orderBy(asc(messages.createdAt), asc(messages.id)).limit(PAGE)
      const rows = page.filter((m) => !pageRoots.has(m.id) && !(m.parentId && pageRoots.has(m.parentId)))
      const ids = rows.map((m) => m.id)
      await refs(rows.flatMap((m) => [m.authorId, ...[...m.content.matchAll(MENTION_PATTERN)].map((x) => x[1])]))
      // In the order they were attached (0.9.18: a gallery's post's first is its card's)
      const files = ids.length ? await db.select().from(attachments).where(inArray(attachments.messageId, ids)).orderBy(asc(attachments.createdAt), asc(attachments.id)) : []
      const reactions = ids.length
        ? await db.select({ messageId: messageReactions.messageId, emoji: messageReactions.emoji, n: count() }).from(messageReactions)
          .where(inArray(messageReactions.messageId, ids)).groupBy(messageReactions.messageId, messageReactions.emoji)
        : []
      const pollRows = ids.length ? await db.select().from(polls).where(inArray(polls.messageId, ids)) : []
      // What each forwarded message forwards (0.9.11)
      const forwardRows = ids.length ? await db.select().from(messageForwards).where(inArray(messageForwards.messageId, ids)) : []
      // A forum's posts (0.9.11): each one's title, tags and state go with its first message
      const postRows = ids.length && c.type === 'forum' ? await db.select().from(forumPosts).where(inArray(forumPosts.messageId, ids)) : []
      const postTagRows = postRows.length ? await db.select().from(forumPostTags).where(inArray(forumPostTags.messageId, postRows.map((p) => p.messageId))) : []
      const answers = pollRows.length
        ? await db.select({ pollId: pollAnswers.pollId, position: pollAnswers.position, text: pollAnswers.text, emoji: pollAnswers.emoji,
          votes: sql<number>`(select count(*)::int from ${pollVotes} v where v.answer_id = ${pollAnswers.id})` })
          .from(pollAnswers).where(inArray(pollAnswers.pollId, pollRows.map((p) => p.id))).orderBy(asc(pollAnswers.position))
        : []
      let text = ''
      for (const m of rows) {
        const poll = pollRows.find((p) => p.messageId === m.id)
        const post = postRows.find((p) => p.messageId === m.id)
        const fwd = forwardRows.find((f) => f.messageId === m.id)
        const line: ArchiveMessage = {
          id: m.id, author: ref(m.authorId), at: m.createdAt.toISOString(), editedAt: iso(m.editedAt), parentId: m.parentId, content: rewrite(m.content),
          pinnedAt: iso(m.pinnedAt), ...(m.repliesLocked && { repliesLocked: true }), ...(m.threadLockedAt && { threadLocked: true }), ...(m.sensitive && { sensitive: true }),
          ...(post && { post: { title: post.title, tags: postTagRows.filter((t) => t.messageId === m.id).map((t) => t.tagId), closedAt: iso(post.closedAt), pinnedAt: iso(post.pinnedAt) } }),
          ...(fwd && { forward: { author: fwd.authorName, content: fwd.content, at: fwd.sentAt.toISOString() } }),
          reactions: reactions.filter((r) => r.messageId === m.id).map((r) => ({ emoji: r.emoji, count: r.n })),
          files: files.filter((f) => f.messageId === m.id).map((f) => {
            const name = `files/${f.id}-${safe(f.filename)}`
            // One removed to make room (0.9.18) is described, with no file
            if (job.includeFiles && f.storageKey) fileQueue.push({ name, key: f.storageKey })
            return { name: f.filename, type: f.contentType, bytes: f.bytes, width: f.width, height: f.height, file: job.includeFiles && f.storageKey ? name : null, ...(f.altText && { alt: f.altText }) }
          }),
          ...(poll && { poll: { question: poll.question, multiple: poll.multiple, anonymous: poll.anonymous, endsAt: poll.endsAt.toISOString(), endedAt: iso(poll.endedAt),
            answers: answers.filter((a) => a.pollId === poll.id).map((a) => ({ text: a.text, emoji: a.emoji, votes: a.votes })) } }),
        }
        text += JSON.stringify(line) + '\n'
      }
      summary.messages += rows.length
      if (text) { entry.push(enc.encode(text), false); await drained(); fits() }
      if (page.length < PAGE) break
      after = { at: page[page.length - 1].createdAt, id: page[page.length - 1].id }
    }
    entry.push(new Uint8Array(0), true)
  }

  // ---------------------------------------------------------------- its own themes (0.9.18, part ten): each a package again, theme.json and its fonts
  const ownThemes = await db.select({ id: serverThemes.id, name: serverThemes.name, theme: serverThemes.theme }).from(serverThemes).where(eq(serverThemes.serverId, serverId)).orderBy(asc(serverThemes.createdAt))
  const themeRef = (ref: string | null) => (ref === 'light' || ref === 'dark' || ref === 'midnight' ? ref : ref?.startsWith('server:') && ownThemes.some((t) => `server:${t.id}` === ref) ? `own:${ref.slice('server:'.length)}` : null)

  // ---------------------------------------------------------------- the manifest (after the messages, so everyone named in them is in it)
  const iconKey = mediaKey(server.iconUrl)
  // Its banner (version 4, 0.9.21): the uploaded picture (an animated one as it moves) and the one made in the app
  const bannerKey = mediaKey(server.bannerUrl)
  const manifest: ArchiveManifest = {
    format: ARCHIVE_FORMAT, version: ARCHIVE_VERSION, exportedAt: new Date().toISOString(), instance: config.CLIENT_URL, slandr: VERSION, includesFiles: job.includeFiles,
    server: {
      name: server.name, description: server.description,
      icon: { file: iconKey ? 'icon.webp' : null, color: server.iconColor, label: server.iconLabel, style: server.iconStyle },
      welcome: server.welcome, rules: server.rules, rulesRequired: server.rulesRequired, onboardingEnabled: server.onboardingEnabled,
      pickQuestion: server.pickQuestion, startChannels: server.startChannelIds,
      requireVerifiedEmail: server.requireVerifiedEmail, newMemberWaitMinutes: server.newMemberWaitMinutes, newMemberNeedsEmail: server.newMemberNeedsEmail, spamLimits: server.spamLimits,
      talkLimitDefault: server.talkLimitDefault,
      ownerTitle: server.ownerTitle,
      theme: { wears: themeRef(server.theme), partner: themeRef(server.themePartner) },
      banner: { file: bannerKey ? 'banner.webp' : null, design: server.bannerDesign ?? null, inApp: server.bannerInApp },
    },
    people: [...people.values()],
    roles: roleRows.map((r) => ({
      id: r.id, name: r.name, everyone: r.name === EVERYONE_ROLE && r.position === 0, permissions: String(r.permissions), color: r.color, position: r.position,
      pickable: r.pickable, mentionable: r.mentionable, members: grants.filter((g) => g.roleId === r.id).flatMap((g) => ref(g.userId) ?? []),
      // Which seeded role it is (0.9.21), so the server finds its Provost wherever it's moved
      ...(r.seeded && { seeded: r.seeded }),
    })),
    channels: archived,
    emoji: emojiRows.map((e) => ({ id: e.id, name: e.name, animated: e.animated, file: `emoji/${e.id}` })),
    gifs: gifRows.map((g) => ({ file: `gifs/${g.id}`, width: g.width, height: g.height, alt: g.alt })),
    sounds: soundRows.map((s) => ({ id: s.id, name: s.name, file: `sounds/${s.id}` })),
    themes: ownThemes.map((t) => ({ id: t.id, name: t.name, file: `themes/${t.id}.zip` })),
    events: eventRows.map((e) => ({
      name: e.name, description: e.description, startsAt: e.startsAt.toISOString(), endsAt: iso(e.endsAt),
      kind: e.kind === 'stage' ? 'stage' as const : e.kind === 'voice' ? 'voice' as const : 'place' as const, channel: e.channelId, place: e.place,
    })),
  }
  addJson('archive.json', manifest)

  // ---------------------------------------------------------------- the icon, emoji and GIFs (always), then the uploaded files
  if (iconKey) await addStream('icon.webp', iconKey)
  if (bannerKey) await addStream('banner.webp', bannerKey)
  for (const e of emojiRows) { const key = mediaKey(e.url); if (key) await addStream(`emoji/${e.id}`, key) }
  for (const g of gifRows) { const key = mediaKey(g.url); if (key) await addStream(`gifs/${g.id}`, key) }
  for (const s of soundRows) { const key = mediaKey(s.url); if (key) await addStream(`sounds/${s.id}`, key) }
  for (const t of ownThemes) {
    const files: Record<string, Uint8Array> = { 'theme.json': new TextEncoder().encode(JSON.stringify({ ...t.theme, package: undefined })) }
    for (const f of t.theme.fonts ?? []) {
      try {
        const chunks: Uint8Array[] = []
        for await (const chunk of await storage.get(fontKey(t.id, f.file))) chunks.push(chunk as Uint8Array)
        files[f.file] = new Uint8Array(Buffer.concat(chunks))
      } catch (err) { fastify.log.warn({ err, theme: t.id }, 'a theme font for a server archive could not be read') }
    }
    const pack = new ZipPassThrough(`themes/${t.id}.zip`)
    zip.add(pack)
    const bytesOf = zipSync(files, { level: 0 })
    bytes += bytesOf.length
    pack.push(bytesOf, true)
    await drained()
    fits()
  }
  for (const [i, f] of fileQueue.entries()) {
    await progress({ step: 'files', done: i, total: fileQueue.length })
    if (await addStream(f.name, f.key)) summary.files++
  }
  await progress({ step: 'finishing', done: 1, total: 1 }, true)
  summary.bytes = bytes
  addJson('summary.json', summary)
  zip.end()
  await done
  if (failed) throw failed
  return server.name
}

/** A server's latest export. */
export async function latestExport(fastify: FastifyInstance, serverId: string) {
  const [row] = await fastify.db.select().from(serverArchives).where(and(eq(serverArchives.serverId, serverId), eq(serverArchives.kind, 'export'))).orderBy(desc(serverArchives.createdAt)).limit(1)
  return row
}

/** Remove an archive's file and row. */
export async function removeArchive(fastify: FastifyInstance, a: ServerArchive) {
  if (a.fileKey) await getStorage().remove(a.fileKey).catch(() => undefined)
  // An uploaded archive that was never imported waits on this machine's disk.
  if (a.uploadPath) await rm(a.uploadPath, { force: true })
  await fastify.db.delete(serverArchives).where(eq(serverArchives.id, a.id))
}

/**
 * Hourly: exports past their week go (file and row), uploaded archives an
 * import is done with go too, and jobs cut off by a restart are marked
 * failed so they can be started again.
 */
export async function sweepArchives(fastify: FastifyInstance) {
  const now = new Date()
  const old = await fastify.db.select().from(serverArchives).where(and(isNotNull(serverArchives.expiresAt), lt(serverArchives.expiresAt, now)))
  for (const a of old) await removeArchive(fastify, a)
  await fastify.db.update(serverArchives).set({ status: 'failed', progress: null, sourceSecret: null, error: 'The server restarted while it was working.' })
    .where(and(eq(serverArchives.status, 'working'), lt(serverArchives.createdAt, new Date(now.getTime() - 6 * 3600_000))))
}
