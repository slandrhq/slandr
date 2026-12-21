import { randomBytes } from 'node:crypto'
import type { FastifyBaseLogger } from 'fastify'
import { and, eq, inArray, isNull, lt, sql } from 'drizzle-orm'
import type { AttachmentInfo } from '@slandr/shared'
import { attachments, messages, type getDb } from '../db/index.js'
import { getStorage } from './storage.js'
import { allowedToDelete } from './deletions.js'
import { textArray } from './storageRefs.js'
import { dropAttachmentJobs, stopVideos, videosOf } from './videoQueue.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/*
 * Files in messages (3.18, 3.19).
 *
 * Images (JPEG, PNG, GIF, WebP, recognised by decoding them, not by their
 * name) are re-encoded as WebP: that drops location and camera data and
 * anything hidden in the file, applies the camera's orientation, keeps GIF
 * animation, and caps the size at 4096 px. Large ones also get a 1280 px
 * copy to show in the message. Every other file is kept byte for byte and
 * only ever served as a download.
 *
 * A PNG is kept lossless (0.9.18): line art, pixel art and screenshots keep
 * every pixel's colour (8 bits a channel), as lossless WebP, in every channel. A JPEG stays lossy at 85,
 * a GIF or an animated WebP as it was, and the 1280 px copy is lossy for all.
 */

// Reading and re-encoding an upload is lib/imageEncode.ts (0.9.18), so a PNG's lossless encode can wait its turn
export { cleanFilename, processUpload, sizeOf, type Processed } from './imageEncode.js'
import { sizeOf, type Processed } from './imageEncode.js'

/** Store it for a channel, unsent (or for a page, to stay with it); returns the row. */
export async function storeUpload(db: Db, channelId: string, uploaderId: string | null, file: Processed, encrypted = false, pageId: string | null = null) {
  try {
    const folder = `attachments/${channelId}/${randomBytes(16).toString('hex')}`
    const storageKey = `${folder}/file`
    const previewKey = file.preview ? `${folder}/preview` : null
    const storage = getStorage()
    const type = file.contentType.startsWith('image/') || file.durationMs ? file.contentType : 'application/octet-stream'
    // A video's copy (0.9.18) is a file in its work folder: streamed to storage from there
    if (file.path) await storage.putFile(storageKey, file.path, type)
    else await storage.put(storageKey, file.data, type)
    // A preview that can't be written (a full disk, 0.9.18) takes the file with it, so nothing is left that no row names
    if (previewKey && file.preview) await storage.put(previewKey, file.preview, 'image/webp').catch(async (err) => { await storage.remove(storageKey).catch(() => {}); throw err })
    const [row] = await db.insert(attachments).values({
      channelId, uploaderId, storageKey, previewKey, filename: file.filename, contentType: file.contentType,
      bytes: sizeOf(file), width: file.width, height: file.height, encrypted, pageId, durationMs: file.durationMs ?? null,
    }).returning()
    return row
  } finally {
    await file.release?.()
  }
}

export const isImage = (a: { contentType: string; width: number | null }) => a.contentType === 'image/webp' && a.width !== null
/** A video that plays in the page (0.9.18): only one the server recognised and copied has a length */
export const isVideo = (a: { contentType: string; width: number | null; durationMs?: number | null }) =>
  (a.contentType === 'video/mp4' || a.contentType === 'video/webm') && a.width !== null && a.durationMs != null
/** An MP4 or WebM still waiting its turn (0.9.19, part twelve): it will play in the page, most likely */
export const isPreparingVideo = (a: { contentType: string; state?: string | null }) =>
  a.state === 'preparing' && (a.contentType === 'video/mp4' || a.contentType === 'video/webm')
/** What's shown rather than offered as a download: a picture, or a video (a gallery's post carries these), one still being prepared too */
export const isShown = (a: { contentType: string; width: number | null; durationMs?: number | null; state?: string | null }) => isImage(a) || isVideo(a) || isPreparingVideo(a)

/** An attachment as the client sees it. One removed to make room keeps its name, size and kind, and says when. */
export function describe(a: typeof attachments.$inferSelect): AttachmentInfo {
  const url = `/api/attachments/${a.id}/${encodeURIComponent(a.filename)}`
  return {
    id: a.id, filename: a.filename, contentType: a.contentType, bytes: a.bytes, image: isImage(a),
    width: a.width, height: a.height, url, previewUrl: a.previewKey ? `${url}?preview=1` : null, altText: a.altText ?? null, ...(a.encrypted && { encrypted: true }),
    ...(isVideo(a) && { video: { duration: a.durationMs! / 1000 } }),
    ...(a.removedAt && { removed: { reason: 'room' as const, at: a.removedAt.toISOString() } }),
    // Waiting its turn, or couldn't be prepared (0.9.19, part twelve)
    ...(a.state && { state: a.state }),
  }
}

/** Each message's files, in the order they were attached. */
export async function attachmentsFor(db: Db, messageIds: string[]): Promise<Map<string, AttachmentInfo[]>> {
  const out = new Map<string, AttachmentInfo[]>()
  if (messageIds.length === 0) return out
  const rows = await db.select().from(attachments).where(inArray(attachments.messageId, messageIds)).orderBy(attachments.createdAt, attachments.id)
  for (const r of rows) {
    const list = out.get(r.messageId!) ?? []
    list.push(describe(r))
    out.set(r.messageId!, list)
  }
  return out
}

/**
 * A posted message's files in a new order (0.10.2), as sending puts them (lib/posting.ts): each file's created_at
 * becomes the earliest one's plus i ms, in the order given, which is the order every reader reads them back in. The
 * list must be exactly the message's files, each once, those removed to make room and videos still being prepared
 * included (they hold their places); anything else changes nothing. In one transaction with the message's row locked,
 * so two orders sent at once are taken one after the other, never mixed. 'same' when the order is already this one
 * (nothing written, and nobody needs telling).
 */
export async function reorderFiles(db: Db, messageId: string, ids: string[]): Promise<'gone' | 'mismatch' | 'same' | 'done'> {
  return db.transaction(async (tx) => {
    const [m] = await tx.select({ id: messages.id }).from(messages).where(and(eq(messages.id, messageId), isNull(messages.deletedAt))).for('update').limit(1)
    if (!m) return 'gone'
    const files = await tx.select({ id: attachments.id }).from(attachments).where(eq(attachments.messageId, messageId)).orderBy(attachments.createdAt, attachments.id)
    const given = new Set(ids)
    if (given.size !== ids.length || ids.length !== files.length || files.some((f) => !given.has(f.id))) return 'mismatch'
    if (files.every((f, i) => f.id === ids[i])) return 'same'
    // (one statement, the earliest time read in the database: its microseconds kept, which a Date would drop)
    await tx.execute(sql`
      update attachments a set created_at = first.at + (o.i - 1) * interval '1 millisecond'
      from unnest(${textArray(ids)}::uuid[]) with ordinality o(id, i),
        (select min(created_at) at from attachments where message_id = ${messageId}) first
      where a.id = o.id and a.message_id = ${messageId}`)
    return 'done'
  })
}

/** Adds each message's files to it (an empty list when it has none). */
export async function withAttachments<T extends { id: string }>(db: Db, rows: T[]): Promise<(T & { attachments: AttachmentInfo[] })[]> {
  const found = await attachmentsFor(db, rows.map((r) => r.id))
  return rows.map((r) => ({ ...r, attachments: found.get(r.id) ?? [] }))
}

async function removeRows(db: Db, found: { id: string }[], log?: FastifyBaseLogger) {
  if (found.length === 0) return
  const ids = found.map((r) => r.id)
  // A video still waiting its turn (0.9.19, part twelve): its job stopped and its original deleted first, then its keys
  // read again, by id: a video finished meanwhile has keys it didn't have when the caller looked
  await dropAttachmentJobs(db, ids)
  const rows = await db.select(keys).from(attachments).where(inArray(attachments.id, ids))
  const storage = getStorage()
  for (const r of rows) {
    for (const key of [r.storageKey, r.previewKey]) {
      if (key) await storage.remove(key).catch((err) => log?.warn({ err, key }, 'could not delete an attachment file'))
    }
  }
  await db.delete(attachments).where(inArray(attachments.id, ids))
}

/**
 * These attachments, their files and any video's place in the queue with its original (0.9.19, part twelve): for a
 * caller that deletes rows another way would leave files and originals behind (an import's leftovers).
 */
export async function removeAttachmentIds(db: Db, ids: string[], log?: FastifyBaseLogger) {
  await removeRows(db, ids.map((id) => ({ id })), log)
}

const keys = { id: attachments.id, storageKey: attachments.storageKey, previewKey: attachments.previewKey }
/** Uploaded for a message and not sent yet (a page's files are never "unsent"). */
// A held message's files (0.9.12) wait with it: not unsent while it waits.
export const unsent = and(isNull(attachments.messageId), isNull(attachments.pageId), isNull(attachments.heldId))

/** A deleted message's files go with it. */
export async function removeAttachmentsOf(db: Db, messageId: string, log?: FastifyBaseLogger) {
  await removeRows(db, await db.select(keys).from(attachments).where(eq(attachments.messageId, messageId)), log)
}

/** One upload, taken back before it was sent. */
export async function removeUnsent(db: Db, id: string, log?: FastifyBaseLogger) {
  await removeRows(db, await db.select(keys).from(attachments).where(and(eq(attachments.id, id), unsent)), log)
}

/** Every file in these channels (before the channels, or their server, are deleted), some at a time: a statement takes 65,535 values at most */
export async function removeAttachmentsIn(db: Db, channelIds: string[], log?: FastifyBaseLogger) {
  if (channelIds.length === 0) return
  for (;;) {
    const found = await db.select(keys).from(attachments).where(inArray(attachments.channelId, channelIds)).limit(FILES_AT_ONCE)
    await removeRows(db, found, log)
    if (found.length < FILES_AT_ONCE) return
  }
}
const FILES_AT_ONCE = 1_000

/**
 * What these files keep outside the database, read in the transaction that deletes what they belong to (a channel, some
 * of its messages or pages: their rows go with it): their keys in storage, and the originals of videos still being
 * prepared. Their rows are held, so a video that's ready this moment either has its keys here or finds its row gone and
 * removes them itself. For `removeFilesGone`, once that transaction has committed.
 */
export type FilesGoing = { keys: string[]; videos: Awaited<ReturnType<typeof videosOf>> }
export async function filesGoing(tx: Tx, of: { channelId: string } | { messageIds: string[] } | { pageIds: string[] }): Promise<FilesGoing> {
  const where = 'channelId' in of ? eq(attachments.channelId, of.channelId)
    : 'messageIds' in of ? sql`${attachments.messageId} = any(${textArray(of.messageIds)}::uuid[])` : sql`${attachments.pageId} = any(${textArray(of.pageIds)}::uuid[])`
  // (a video's place in the queue first, then its file: the order in which a video that's ready takes them)
  const videos = await videosOf(tx, where)
  const rows = await tx.select(keys).from(attachments).where(where).for('update')
  return { keys: rows.flatMap((r) => [r.storageKey, r.previewKey]).filter((key): key is string => !!key), videos }
}
/** Never throws: the rows are gone, so a file that can't be deleted is said in the log */
export async function removeFilesGone(files: FilesGoing, log?: FastifyBaseLogger) {
  await stopVideos(files.videos).catch((err) => log?.warn({ err }, 'could not delete the original of a video whose channel is gone'))
  const storage = getStorage()
  for (const key of files.keys) await storage.remove(key).catch((err) => log?.warn({ err, key }, 'could not delete an attachment file'))
}

/** Uploads never sent within a day. */
export async function sweepUnsent(db: Db, log?: FastifyBaseLogger) {
  const found = await db.select(keys).from(attachments).where(and(unsent, lt(attachments.createdAt, sql`now() - interval '1 day'`)))
  // A module may hold some (lib/deletions.ts); those wait for the next sweep.
  const stale = await allowedToDelete(found, { kind: 'attachment', actorId: null, reason: 'swept' })
  await removeRows(db, stale, log)
  if (stale.length) log?.info({ removed: stale.length }, 'removed unsent attachments')
}

/** A deleted page's pictures and files go with it (before the page: its rows cascade, their files wouldn't). */
export async function removePageFiles(db: Db, pageId: string, log?: FastifyBaseLogger) {
  await removeRows(db, await db.select(keys).from(attachments).where(eq(attachments.pageId, pageId)), log)
}

/**
 * A page's uploads that no version of it uses: put in while editing, then
 * taken out again before saving (or the edit was dropped). What any saved
 * version shows is kept, so History and Restore still have their pictures.
 * `before`: when that edit ended; later uploads belong to the next one.
 */
export async function removeUnusedPageFiles(db: Db, pageId: string, before: Date, log?: FastifyBaseLogger) {
  await removeRows(db, await db.select(keys).from(attachments).where(and(
    eq(attachments.pageId, pageId), lt(attachments.createdAt, before),
    sql`not exists (select 1 from page_versions v where v.page_id = ${pageId} and position(${attachments.id}::text in v.content) > 0)`,
  )), log)
}

/**
 * Files removed to make room (0.9.18, Instance admin → Storage), their rows kept: each message keeps "File removed to
 * make room" with the name and size it had. The row is marked first and its files go after, so a stop between the two
 * leaves files nothing refers to (which the orphan sweep finds), never a row that names a file that's gone. Returns the
 * bytes freed.
 */
export async function removeForRoom(db: Db, ids: string[], log?: FastifyBaseLogger) {
  if (ids.length === 0) return { count: 0, bytes: 0 }
  const marked = await db.execute<{ id: string; storage_key: string | null; preview_key: string | null; bytes: number }>(sql`
    update attachments a set removed_at = now(), removed_reason = 'room', storage_key = null, preview_key = null
    from (select id, storage_key, preview_key from attachments where id = any(${textArray(ids)}::uuid[]) and removed_at is null for update) old
    where a.id = old.id
    returning a.id, old.storage_key, old.preview_key, a.bytes`)
  const storage = getStorage()
  for (const r of marked.rows) {
    for (const key of [r.storage_key, r.preview_key]) {
      if (key) await storage.remove(key).catch((err) => log?.warn({ err, key }, 'could not remove an attachment file to make room'))
    }
  }
  return { count: marked.rows.length, bytes: marked.rows.reduce((sum, r) => sum + Number(r.bytes), 0) }
}
