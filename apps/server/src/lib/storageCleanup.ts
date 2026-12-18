import { rm } from 'node:fs/promises'
import type { FastifyInstance } from 'fastify'
import { eq, inArray, sql } from 'drizzle-orm'
import { CLEANUP_AGES, SocketEvents, type CleanupInput, type CleanupKind, type CleanupPreview } from '@slandr/shared'
import { channels, dataExports, serverArchives, serverMembers, servers, user } from '../db/index.js'
import { audit } from './audit.js'
import { removeForRoom } from './attachments.js'
import { sortHeld, type Deletion } from './deletions.js'
import { deleteImage } from './media.js'
import { assertBucketOurs } from './bucketOwner.js'
import { forgetRoom, getStorage } from './storage.js'
import { STORAGE_REFS, findOrphans, textArray, type RefContext } from './storageRefs.js'
import { config } from '../config.js'
import { STORAGE_ROOM } from '../socket/handlers/presence.js'
import { JobStopped, type JobContext } from './jobs.js'

/**
 * Cleaning up from Instance admin → Storage (0.9.18): each kind of thing that can go, asked the same question twice,
 * once for the preview (how many, how big, how many held back) and once for the run, which takes the same items in
 * batches of 500 and looks between batches for a stop. What a module's guard holds (a legal hold, a retention rule)
 * is counted and left; nothing here removes a message, only files, the avatars of deactivated accounts, data waiting
 * to be collected, files nothing refers to, and (the Creator's) audit log entries a year old or more.
 */

const BATCH = 500
// The cleanup's own entries in the audit log: never cleaned, so a run can't erase the record of itself or of another
export const CLEANUP_ACTION = 'storage.cleanup'
// The audit log entries a cleanup may take: the instance's own (no server), never the cleanup's own
export const INSTANCE_AUDIT = sql`server_id is null and action <> ${CLEANUP_ACTION}`
// The integration tests (STORAGE_TEST_ENDPOINTS): how old an orphan must be, in seconds, instead of a day
const TEST_ORPHAN_AGE_KEY = 'slandr:test:storage-orphan-age'
// …and (0.9.18) the keys its run may take, as a JSON list: nothing else in the bucket is touched by a test's run
const TEST_ORPHAN_ONLY_KEY = 'slandr:test:storage-orphan-only'

/** One thing a cleanup would remove. `group` keeps a channel's files together for the guards and the report. */
interface Item {
  id: string
  bytes: number
  group?: { channelId: string | null; serverId: string | null }
}

const cutoff = (age: CleanupInput['olderThan']) => {
  const months = CLEANUP_AGES.find((a) => a.id === age)?.months ?? 60
  return sql`now() - make_interval(months => ${months})`
}

/** The batches of what `input` would remove, in a stable order (a run and its preview see the same items). */
async function* batches(fastify: FastifyInstance, input: CleanupInput, refs: RefContext = {}): AsyncGenerator<Item[]> {
  const db = fastify.db
  // Files go only from this instance's own storage (lib/bucketOwner.ts): in another's, a key may be that one's. Only the
  // audit log, which is rows alone, is cleaned whatever the storage says
  if (input.what !== 'audit') await assertBucketOurs(fastify)
  switch (input.what) {
    case 'attachments':
    case 'dm-attachments': {
      // A message's files (never a page's, never one waiting with a held message): in servers, or in direct messages
      // and groups, which are never part of "every server"
      const where = input.what === 'attachments'
        ? sql`c.server_id is not null ${input.serverIds ? sql`and c.server_id = any(${textArray(input.serverIds)}::uuid[])` : sql``}`
        : sql`c.server_id is null`
      let after: { at: string; id: string } | null = null
      for (;;) {
        const rows: { id: string; bytes: number; channel_id: string; server_id: string | null; at: string }[] = (await db.execute<{ id: string; bytes: number; channel_id: string; server_id: string | null; at: string }>(sql`
          select a.id, a.bytes, a.channel_id, c.server_id, a.created_at::text as at from attachments a join channels c on c.id = a.channel_id
          where a.message_id is not null and a.removed_at is null and a.page_id is null and a.created_at < ${cutoff(input.olderThan)} and ${where}
            ${after ? sql`and (a.created_at, a.id) > (${after.at}::timestamptz, ${after.id}::uuid)` : sql``}
          order by a.created_at, a.id limit ${BATCH}`)).rows
        if (!rows.length) return
        after = { at: rows[rows.length - 1]!.at, id: rows[rows.length - 1]!.id }
        yield rows.map((r) => ({ id: r.id, bytes: Number(r.bytes), group: { channelId: r.channel_id, serverId: r.server_id } }))
        if (rows.length < BATCH) return
      }
    }
    case 'downloads': {
      // Data downloads and server archives waiting to be collected, and archives waiting for an import (never one
      // being made or imported now). Asked for again, each is made again.
      const exportsReady = await db.select({ id: dataExports.id, bytes: dataExports.size }).from(dataExports)
        .where(sql`${dataExports.fileKey} is not null and ${dataExports.status} <> 'making'`).orderBy(dataExports.createdAt)
      const archives = await db.select({ id: serverArchives.id, bytes: serverArchives.size }).from(serverArchives)
        .where(sql`${serverArchives.status} <> 'working' and (${serverArchives.fileKey} is not null or ${serverArchives.uploadPath} is not null)`).orderBy(serverArchives.createdAt)
      const all: Item[] = [...exportsReady.map((e) => ({ id: `export:${e.id}`, bytes: e.bytes ?? 0 })), ...archives.map((a) => ({ id: `archive:${a.id}`, bytes: a.bytes ?? 0 }))]
      for (let i = 0; i < all.length; i += BATCH) yield all.slice(i, i + BATCH)
      return
    }
    case 'avatars': {
      // A deactivated account's avatar, and the ones it had in servers; its name stays on what it wrote
      const rows = await db.select({ id: user.id, image: user.image }).from(user)
        .where(sql`${user.deactivatedAt} is not null and (${user.image} like '/media/avatars/%' or exists (select 1 from server_members m where m.user_id = ${user.id} and m.avatar like '/media/avatars/%'))`).orderBy(user.id)
      const storage = getStorage()
      for (let i = 0; i < rows.length; i += BATCH) {
        const part = rows.slice(i, i + BATCH)
        const own = await db.select({ userId: serverMembers.userId, avatar: serverMembers.avatar }).from(serverMembers)
          .where(sql`${inArray(serverMembers.userId, part.map((r) => r.id))} and ${serverMembers.avatar} like '/media/avatars/%'`)
        const items: Item[] = []
        for (const r of part) {
          let bytes = 0
          for (const url of [r.image, ...own.filter((o) => o.userId === r.id).map((o) => o.avatar)]) {
            if (url?.startsWith('/media/avatars/')) bytes += (await storage.stat(url.slice('/media/'.length)))?.bytes ?? 0
          }
          items.push({ id: r.id, bytes })
        }
        yield items
      }
      return
    }
    case 'orphans': {
      const test = config.STORAGE_TEST_ENDPOINTS === 'on'
      const fake = test ? await fastify.redis.get(TEST_ORPHAN_AGE_KEY).catch(() => null) : null
      // The integration tests' run takes only the files they planted, whatever else the bucket holds
      const only = test ? await fastify.redis.get(TEST_ORPHAN_ONLY_KEY).then((v) => (v ? new Set(JSON.parse(v) as string[]) : null)).catch(() => null) : null
      for await (const part of findOrphans(db, { minAge: fake !== null ? Number(fake) * 1000 : undefined, batch: BATCH, refs })) {
        const items = part.map((f) => ({ id: f.imports ? `imports:${f.key}` : f.key, bytes: f.bytes }))
        const mine = only ? items.filter((i) => only.has(i.id)) : items
        if (mine.length) yield mine
      }
      return
    }
    case 'audit': {
      // A year old at least (the schema says so), never the cleanup's own entries, and only the instance's own: an
      // entry with a server is part of that server's own audit log, which this doesn't clean (whether it ever may is
      // the user's to decide). An entry's size is the table's over its rows: Postgres keeps no size for one row
      const [{ size }] = (await db.execute<{ size: string }>(sql`select (pg_total_relation_size('audit_log') / greatest(1, (select count(*) from audit_log)))::bigint::text as size`)).rows
      const each = Number(size)
      let after: { at: string; id: string } | null = null
      for (;;) {
        const rows: { id: string; at: string; server_id: string | null }[] = (await db.execute<{ id: string; at: string; server_id: string | null }>(sql`
          select id, created_at::text as at, server_id from audit_log where ${INSTANCE_AUDIT} and created_at < ${cutoff(input.olderThan)}
            ${after ? sql`and (created_at, id) > (${after.at}::timestamptz, ${after.id}::uuid)` : sql``}
          order by created_at, id limit ${BATCH}`)).rows
        if (!rows.length) return
        after = { at: rows[rows.length - 1]!.at, id: rows[rows.length - 1]!.id }
        yield rows.map((r) => ({ id: r.id, bytes: each, group: { serverId: r.server_id, channelId: null } }))
        if (rows.length < BATCH) return
      }
    }
  }
}

const KIND_OF: Record<CleanupKind, Deletion['kind'] | null> = {
  attachments: 'attachment', 'dm-attachments': 'attachment', avatars: 'avatar', audit: 'audit',
  // Waiting to be collected, or referred to by nothing: no guard has a say (nothing a hold could be about)
  downloads: null, orphans: null,
}

/** A batch sorted into what may go and what a guard holds, a channel's files at a time. */
async function sortBatch(items: Item[], what: CleanupKind, actorId: string | null, announce: boolean) {
  const kind = KIND_OF[what]
  if (!kind) return { allowed: items, held: [] as { items: Item[]; group: Item['group']; reason: string }[] }
  const groups = new Map<string, Item[]>()
  for (const item of items) {
    const g = `${item.group?.serverId ?? ''}:${item.group?.channelId ?? ''}`
    groups.set(g, [...(groups.get(g) ?? []), item])
  }
  const allowed: Item[] = []
  const held: { items: Item[]; group: Item['group']; reason: string }[] = []
  for (const part of groups.values()) {
    const group = part[0]!.group
    const sorted = await sortHeld(part, { kind, actorId, reason: 'cleanup', serverId: group?.serverId ?? null, channelId: group?.channelId ?? null }, announce)
    allowed.push(...sorted.allowed)
    if (sorted.held.length) held.push({ items: sorted.held, group, reason: sorted.reason ?? 'Held' })
  }
  return { allowed, held }
}

/** Where held items are, by name: the three places holding most. */
async function heldPlaces(fastify: FastifyInstance, held: Map<string, { group: Item['group']; count: number; reason: string }>) {
  const top = [...held.values()].sort((a, b) => b.count - a.count).slice(0, 3)
  const ids = top.map((h) => h.group?.channelId).filter((id): id is string => !!id)
  const names = ids.length ? await fastify.db.select({ id: channels.id, channel: channels.name, server: servers.name }).from(channels)
    .leftJoin(servers, eq(servers.id, channels.serverId)).where(inArray(channels.id, ids)) : []
  return top.map((h) => {
    const n = names.find((x) => x.id === h.group?.channelId)
    return { server: n?.server ?? null, channel: n?.channel ?? null, count: h.count, reason: h.reason }
  })
}

const heldKey = (g: Item['group'], reason: string) => `${g?.serverId ?? ''}:${g?.channelId ?? ''}:${reason}`

/** What `input` would remove now: how many, how big, how many held back and where. */
export async function previewCleanup(fastify: FastifyInstance, input: CleanupInput, actorId: string): Promise<CleanupPreview> {
  let count = 0, bytes = 0, heldCount = 0
  const held = new Map<string, { group: Item['group']; count: number; reason: string }>()
  for await (const batch of batches(fastify, input)) {
    const sorted = await sortBatch(batch, input.what, actorId, false)
    count += sorted.allowed.length
    bytes += sorted.allowed.reduce((s, i) => s + i.bytes, 0)
    for (const h of sorted.held) {
      heldCount += h.items.length
      const key = heldKey(h.group, h.reason)
      held.set(key, { group: h.group, reason: h.reason, count: (held.get(key)?.count ?? 0) + h.items.length })
    }
  }
  return { count, bytes, held: heldCount, heldIn: heldCount ? await heldPlaces(fastify, held) : [] }
}

/** Remove one batch's items that may go; returns how many went and the bytes freed. */
async function removeBatch(fastify: FastifyInstance, what: CleanupKind, items: Item[], refs: RefContext) {
  if (!items.length) return { count: 0, bytes: 0 }
  // Whose the storage is, asked again before each batch's files go
  if (what !== 'audit') await assertBucketOurs(fastify)
  const db = fastify.db
  const storage = getStorage()
  switch (what) {
    case 'attachments':
    case 'dm-attachments':
      return removeForRoom(db, items.map((i) => i.id), fastify.log)
    case 'downloads': {
      let count = 0, bytes = 0
      for (const item of items) {
        const [kind, id] = item.id.split(':') as ['export' | 'archive', string]
        if (kind === 'export') {
          const [gone] = await db.delete(dataExports).where(sql`${dataExports.id} = ${id} and ${dataExports.status} <> 'making'`).returning({ key: dataExports.fileKey })
          if (!gone) continue
          if (gone.key) await storage.remove(gone.key).catch((err) => fastify.log.warn({ err, key: gone.key }, 'could not remove a data download'))
        } else {
          const [gone] = await db.delete(serverArchives).where(sql`${serverArchives.id} = ${id} and ${serverArchives.status} <> 'working'`).returning({ key: serverArchives.fileKey, path: serverArchives.uploadPath })
          if (!gone) continue
          if (gone.key) await storage.remove(gone.key).catch((err) => fastify.log.warn({ err, key: gone.key }, 'could not remove a server archive'))
          if (gone.path) await rm(gone.path, { force: true }).catch(() => undefined)
        }
        count++
        bytes += item.bytes
      }
      return { count, bytes }
    }
    case 'avatars': {
      let count = 0, bytes = 0
      for (const item of items) {
        // Taken off the account first, then the files go (a stop between leaves only files nothing names)
        const [before] = await db.select({ image: user.image }).from(user).where(sql`${user.id} = ${item.id} and ${user.deactivatedAt} is not null`).limit(1)
        if (!before) continue
        const mine = sql`${serverMembers.userId} = ${item.id} and ${serverMembers.avatar} like '/media/avatars/%'`
        const own = await db.select({ avatar: serverMembers.avatar }).from(serverMembers).where(mine)
        if (own.length) await db.update(serverMembers).set({ avatar: null }).where(mine)
        const urls = own.map((o) => o.avatar)
        if (before.image?.startsWith('/media/avatars/')) {
          await db.update(user).set({ image: null, avatarStyle: null, updatedAt: new Date() }).where(eq(user.id, item.id))
          urls.push(before.image)
        }
        for (const url of urls) await deleteImage(fastify, url)
        count++
        bytes += item.bytes
      }
      return { count, bytes }
    }
    case 'orphans': {
      // Asked again just before: a row may have come to name one since it was found (a link preview's picture, written
      // again for a new link)
      const stillNamed = new Set<string>()
      const byPrefix = new Map<string, string[]>()
      for (const item of items) if (!item.id.startsWith('imports:')) byPrefix.set(item.id.split('/')[0]!, [...(byPrefix.get(item.id.split('/')[0]!) ?? []), item.id])
      for (const [prefix, keys] of byPrefix) for (const k of await STORAGE_REFS[prefix]?.referenced(db, keys, refs) ?? keys) stillNamed.add(k)
      const paths = items.filter((i) => i.id.startsWith('imports:')).map((i) => i.id.slice('imports:'.length))
      if (paths.length) for (const r of (await db.execute<{ path: string }>(sql`select upload_path as path from server_archives where upload_path = any(${textArray(paths)})`)).rows) stillNamed.add(`imports:${r.path}`)
      let count = 0, bytes = 0
      for (const item of items) {
        if (stillNamed.has(item.id)) continue
        if (item.id.startsWith('imports:')) await rm(item.id.slice('imports:'.length), { force: true }).catch(() => undefined)
        else await storage.remove(item.id).catch((err) => fastify.log.warn({ err, key: item.id }, 'could not remove a file nothing refers to'))
        count++
        bytes += item.bytes
      }
      return { count, bytes }
    }
    case 'audit': {
      const gone = await db.execute<{ id: string }>(sql`delete from audit_log where id = any(${textArray(items.map((i) => i.id))}::uuid[]) and ${INSTANCE_AUDIT} returning id`)
      return { count: gone.rows.length, bytes: gone.rows.length * (items[0]?.bytes ?? 0) }
    }
  }
}

/**
 * A cleanup's run (the storage lane's job, kind 'cleanup'): the same items as its preview, a batch at a time, a stop
 * looked for between batches (what's done stays done), then one audit entry with who ran it, what went and what was
 * held. Returns the report the page shows.
 */
export async function runCleanup(fastify: FastifyInstance, ctx: JobContext, input: CleanupInput, expect: { count: number; bytes: number }) {
  const actorId = ctx.job.requestedBy
  let count = 0, bytes = 0, heldCount = 0
  const held = new Map<string, { group: Item['group']; count: number; reason: string }>()
  const started = Date.now()
  const report = async (stopped: boolean) => ({
    what: input.what, olderThan: input.olderThan ?? null, count, bytes, held: heldCount,
    heldIn: heldCount ? await heldPlaces(fastify, held) : [], seconds: Math.round((Date.now() - started) / 1000), ...(stopped && { stopped: true }),
  })
  let ended: 'done' | 'stopped' | 'failed' = 'failed'
  // Its step names the cleanup, and how old (attachments:2y), so a page that didn't start it can say what it is
  const step = `${input.what}${input.olderThan ? `:${input.olderThan}` : ''}`
  try {
    await ctx.progress({ step, done: 0, total: expect.count, bytes: 0 })
    // One look at what's posted for the whole run (GIFs in messages: lib/storageRefs.ts)
    const refs: RefContext = {}
    for await (const batch of batches(fastify, input, refs)) {
      await ctx.checkStop(await report(true))
      const sorted = await sortBatch(batch, input.what, actorId, true)
      for (const h of sorted.held) {
        heldCount += h.items.length
        const key = heldKey(h.group, h.reason)
        held.set(key, { group: h.group, reason: h.reason, count: (held.get(key)?.count ?? 0) + h.items.length })
      }
      const removed = await removeBatch(fastify, input.what, sorted.allowed, refs)
      count += removed.count
      bytes += removed.bytes
      await ctx.progress({ step, done: count, total: Math.max(expect.count, count), bytes })
    }
    ended = 'done'
    return await report(false)
  } catch (err) {
    if (err instanceof JobStopped) ended = 'stopped'
    throw err
  } finally {
    forgetRoom()
    fastify.io?.to(STORAGE_ROOM).emit(SocketEvents.INSTANCE_HEALTH, {})
    const chosen = input.serverIds ? await fastify.db.select({ name: servers.name }).from(servers).where(inArray(servers.id, input.serverIds)) : null
    await audit(fastify.db, {
      actorId, category: 'access', action: CLEANUP_ACTION,
      details: { what: input.what, olderThan: input.olderThan ?? null, ...(chosen && { servers: chosen.map((s) => s.name) }), count, bytes, held: heldCount, ...(ended !== 'done' && { ended }) },
    }).catch((err) => fastify.log.error({ err }, 'could not write a cleanup to the audit log'))
  }
}
