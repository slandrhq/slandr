import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import type { FastifyInstance } from 'fastify'
import { and, desc, eq, inArray, sql } from 'drizzle-orm'
import type { InstanceAccess, StorageRowView, StorageView } from '@slandr/shared'
import { instanceJobs, instanceSettings } from '../db/index.js'
import { config } from '../config.js'
import { IMPORTS_DIR, freeSpace, getStorage, type DiskSpace } from './storage.js'
import { STORAGE_REFS, findOrphans } from './storageRefs.js'
import { bucketOwnerKept } from './bucketOwner.js'
import { readJob, type JobContext } from './jobs.js'
import { INSTANCE_AUDIT } from './storageCleanup.js'
import { backupsOnDisk } from './backups.js'

/**
 * What fills the instance's disk (0.9.18, Instance admin → Storage). What has a size on record (attachments, themes,
 * data downloads, the database, Redis) is read when the page is; what doesn't (avatars, icons and banners, badges' pictures, emoji,
 * GIFs and sounds, link previews' pictures, files nothing refers to) is counted by walking the files, a job in the
 * storage lane ("Measure again"), and its answer kept in the job's result. What the server can't see (Docker's logs,
 * and the host's backups until the backup service reports them) is named, not guessed.
 */

/** A measure's answer, kept in its job's result. */
export type Measured = {
  /** Each prefix (attachments, avatars…), and what isn't under one Slandr writes */
  groups: Record<string, { count: number; bytes: number; oldest: string | null }>
  orphans: { count: number; bytes: number; oldest: string | null }
  /** Every file it saw, for the next measure's percentage */
  files: number
}

const older = (a: string | null, b: Date) => (a === null || b.toISOString() < a ? b.toISOString() : a)

/**
 * The measure's work (POST /api/instance/storage/measure): every stored file, by prefix, then the orphans. Its
 * percentage comes from how many files the last measure saw.
 */
export async function measureStorage(fastify: FastifyInstance, ctx: JobContext): Promise<Measured> {
  const [last] = await fastify.db.select({ result: instanceJobs.result }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'storage'), eq(instanceJobs.kind, 'measure'), eq(instanceJobs.status, 'done'))).orderBy(desc(instanceJobs.finishedAt)).limit(1)
  const expected = Number((last?.result as Partial<Measured> | undefined)?.files ?? 0)
  const groups: Measured['groups'] = {}
  let files = 0
  const percent = () => (expected ? Math.min(95, Math.round(files / expected * 90)) : undefined)
  await ctx.progress({ step: 'files', done: 0, ...(expected && { percent: 0 }) })
  for await (const f of getStorage().list()) {
    const top = f.key.split('/')[0]!
    const group = top in STORAGE_REFS ? top : 'other'
    const g = groups[group] ??= { count: 0, bytes: 0, oldest: null }
    g.count++
    g.bytes += f.bytes
    g.oldest = older(g.oldest, f.modified)
    if (++files % 500 === 0) {
      await ctx.checkStop()
      await ctx.progress({ step: 'files', done: files, ...(percent() !== undefined && { percent: percent() }) })
    }
  }
  await ctx.progress({ step: 'orphans', done: files, percent: 95 })
  const orphans: Measured['orphans'] = { count: 0, bytes: 0, oldest: null }
  for await (const part of findOrphans(fastify.db)) {
    await ctx.checkStop()
    for (const o of part) {
      orphans.count++
      orphans.bytes += o.bytes
      orphans.oldest = older(orphans.oldest, o.modified)
    }
  }
  return { groups, orphans, files }
}

/** The waiting imports on the uploads volume, read now (few, and large). */
async function waitingImports() {
  const out = { count: 0, bytes: 0, oldest: null as string | null }
  for (const name of await readdir(IMPORTS_DIR).catch(() => [] as string[])) {
    const s = await stat(path.join(IMPORTS_DIR, name)).catch(() => null)
    if (!s?.isFile()) continue
    out.count++
    out.bytes += s.size
    out.oldest = older(out.oldest, s.mtime)
  }
  return out
}

/** Two looks at one disk? statfs gives no disk's id, and a Docker volume and the container's own layer are different devices on the same disk: the same size and nearly the same room is the same disk. */
const sameDisk = (a: DiskSpace | null, b: DiskSpace | null) => !!a && !!b && a.total === b.total && Math.abs(a.free - b.free) <= a.total * 0.01

const iso = (v: unknown) => (v === null || v === undefined ? null : new Date(v as string).toISOString())
const num = (v: unknown) => Number(v ?? 0)

/** Redis's size: on disk (its append-only file) and in memory. */
async function redisSize(fastify: FastifyInstance) {
  try {
    const info = (await fastify.redis.info('memory')) + (await fastify.redis.info('persistence'))
    const field = (name: string) => Number(new RegExp(`^${name}:(\\d+)`, 'm').exec(info)?.[1] ?? NaN)
    const memory = field('used_memory')
    const aof = field('aof_enabled') === 1 ? field('aof_current_size') : NaN
    if (!Number.isFinite(memory)) return null
    return { bytes: Number.isFinite(aof) ? Math.max(aof, 0) : memory, memory }
  } catch {
    return null
  }
}

/** Docker's logs, as deploy/compose.yml rotates them (LOG_MAX_SIZE, LOG_MAX_FILE): the most they can take, per service. */
function logCeiling() {
  if (!config.LOG_MAX_SIZE) return null
  const m = /^(\d+(?:\.\d+)?)\s*([kmg]?)b?$/i.exec(config.LOG_MAX_SIZE.trim())
  if (!m) return null
  const unit = { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[m[2]!.toLowerCase() as '' | 'k' | 'm' | 'g']
  // deploy/compose.yml's services, every one rotated (those behind a profile count only where they run)
  return { services: 8, maxBytes: Math.round(Number(m[1]) * unit * Number(config.LOG_MAX_FILE ?? 3)) }
}

/** GET /api/instance/storage: the page, for whoever holds Manage storage. */
export async function storageView(fastify: FastifyInstance, access: InstanceAccess): Promise<StorageView> {
  const db = fastify.db
  const storage = getStorage()
  const creator = !!access.isCreator && !access.passwordFirst
  const [room, settingsRows] = await Promise.all([
    freeSpace(fastify),
    db.select({ percent: instanceSettings.storageWarnPercent, warnGb: instanceSettings.storageWarnGb, floorGb: instanceSettings.storageFloorGb }).from(instanceSettings).where(eq(instanceSettings.id, 1)).limit(1),
  ])
  const t = settingsRows[0] ?? { percent: 10, warnGb: 2, floorGb: 1 }

  // Files in messages, by server (direct messages and groups as one), and by year
  const kept = sql`a.message_id is not null and a.removed_at is null and a.page_id is null`
  const byServer = (await db.execute<{ id: string | null; name: string | null; count: number; bytes: string; oldest: string | null }>(sql`
    select c.server_id as id, s.name, count(*)::int as count, coalesce(sum(a.bytes), 0)::bigint::text as bytes, min(a.created_at) as oldest
    from attachments a join channels c on c.id = a.channel_id left join servers s on s.id = c.server_id
    where ${kept} group by c.server_id, s.name order by sum(a.bytes) desc nulls last`)).rows
  const byYear = (await db.execute<{ year: number; count: number; bytes: string; oldest: string | null }>(sql`
    select extract(year from a.created_at)::int as year, count(*)::int as count, coalesce(sum(a.bytes), 0)::bigint::text as bytes, min(a.created_at) as oldest
    from attachments a where ${kept} group by 1 order by 1 desc`)).rows
  const attachmentGroups = byServer.map((r) => ({ id: r.id, name: r.id ? r.name ?? 'A server' : 'Direct messages and groups', count: r.count, bytes: num(r.bytes), oldest: iso(r.oldest) }))
  // Direct messages and groups last, whatever their size: the page draws them as their own row
  attachmentGroups.sort((a, b) => (a.id === null ? 1 : b.id === null ? -1 : 0))
  const attachments = {
    count: byServer.reduce((s, r) => s + r.count, 0),
    bytes: byServer.reduce((s, r) => s + num(r.bytes), 0),
    oldest: byServer.reduce<string | null>((o, r) => (r.oldest && (!o || iso(r.oldest)! < o) ? iso(r.oldest) : o), null),
    byServer: attachmentGroups,
    byYear: byYear.map((r) => ({ year: r.year, count: r.count, bytes: num(r.bytes), oldest: iso(r.oldest) })),
  }

  const one = async <T extends Record<string, unknown>>(q: ReturnType<typeof sql>) => ((await db.execute<T>(q)).rows[0] ?? {}) as Partial<T>
  const [pages, themes, downloads, archivesReady, avatars, dbSize, messages, audit, redis, imports, tours] = await Promise.all([
    one<{ count: number; bytes: string; oldest: string | null }>(sql`select count(*)::int as count, coalesce(sum(bytes), 0)::bigint::text as bytes, min(created_at) as oldest from attachments where page_id is not null and removed_at is null`),
    // The instance's themes and (0.9.18, part ten) those servers uploaded for themselves
    one<{ count: number; bytes: string; oldest: string | null }>(sql`select count(*)::int as count, coalesce(sum(bytes), 0)::bigint::text as bytes, min(created_at) as oldest from (select bytes, created_at from instance_themes union all select bytes, created_at from server_themes) t`),
    one<{ count: number; bytes: string; oldest: string | null }>(sql`select count(*)::int as count, coalesce(sum(size), 0)::bigint::text as bytes, min(created_at) as oldest from data_exports where file_key is not null and status <> 'making'`),
    one<{ count: number; bytes: string; oldest: string | null; waiting: number; waitingBytes: string }>(sql`
      select count(*) filter (where file_key is not null)::int as count, coalesce(sum(size) filter (where file_key is not null), 0)::bigint::text as bytes,
        min(created_at) filter (where file_key is not null) as oldest,
        count(*) filter (where file_key is null and upload_path is not null)::int as waiting, coalesce(sum(size) filter (where file_key is null and upload_path is not null), 0)::bigint::text as "waitingBytes"
      from server_archives where status <> 'working' and (file_key is not null or upload_path is not null)`),
    one<{ accounts: number }>(sql`select count(*)::int as accounts from "user" u where u.deactivated_at is not null and (u.image like '/media/avatars/%' or exists (select 1 from server_members m where m.user_id = u.id and m.avatar like '/media/avatars/%'))`),
    one<{ bytes: string }>(sql`select pg_database_size(current_database())::text as bytes`),
    // A message count is Postgres's estimate where it has one (counting millions takes seconds); the oldest by each
    // channel's index, which a plain min() can't use
    one<{ count: string; bytes: string; oldest: string | null }>(sql`
      select (select case when reltuples >= 0 then reltuples::bigint else (select count(*) from messages) end from pg_class where relname = 'messages')::text as count,
        pg_total_relation_size('messages')::text as bytes,
        (select min(first) from channels c cross join lateral (select m.created_at as first from messages m where m.channel_id = c.id order by m.created_at limit 1) f) as oldest`),
    one<{ count: number; bytes: string; oldest: string | null; old: number }>(sql`
      select count(*)::int as count, pg_total_relation_size('audit_log')::text as bytes, min(created_at) as oldest,
        count(*) filter (where created_at < now() - interval '1 year' and ${INSTANCE_AUDIT})::int as old from audit_log`),
    redisSize(fastify),
    waitingImports(),
    // Public servers' tour videos (0.9.19): their size on record (the posters, a few dozen KB each, aren't counted)
    one<{ count: number; bytes: string; oldest: string | null }>(sql`select count(*)::int as count, coalesce(sum(bytes), 0)::bigint::text as bytes, min(created_at) as oldest from server_tours`),
  ])

  // The last measure, and what runs in the lane now
  const [measuredJob] = await db.select({ result: instanceJobs.result, finishedAt: instanceJobs.finishedAt }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'storage'), eq(instanceJobs.kind, 'measure'), eq(instanceJobs.status, 'done'))).orderBy(desc(instanceJobs.finishedAt)).limit(1)
  const measured = (measuredJob?.result ?? null) as Measured | null
  const [busy] = await db.select({ id: instanceJobs.id }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'storage'), inArray(instanceJobs.status, ['queued', 'running']))).limit(1)
  const job = busy ? (await readJob(db, busy.id))?.view ?? null : null

  const walked = (...prefixes: string[]): Omit<StorageRowView, 'key'> => {
    if (!measured) return { count: null, oldest: null, bytes: null, measured: true }
    const gs = prefixes.map((p) => measured.groups[p]).filter((g) => !!g)
    return { count: gs.reduce((s, g) => s + g.count, 0), bytes: gs.reduce((s, g) => s + g.bytes, 0), oldest: gs.reduce<string | null>((o, g) => (g.oldest && (!o || g.oldest < o) ? g.oldest : o), null), measured: true }
  }
  const downloadsCount = num(downloads.count) + num(archivesReady.count)
  const downloadsBytes = num(downloads.bytes) + num(archivesReady.bytes)
  const rows: StorageRowView[] = [
    { key: 'pages', count: num(pages.count), bytes: num(pages.bytes), oldest: iso(pages.oldest) },
    { key: 'pictures', ...walked('avatars', 'icons', 'banners', 'reports', 'sharing', 'cards', 'badges') },
    { key: 'emoji', ...walked('emoji', 'gifs', 'sounds') },
    { key: 'themes', count: num(themes.count), bytes: num(themes.bytes), oldest: iso(themes.oldest) },
    { key: 'previews', ...walked('previews') },
    { key: 'tours', count: num(tours.count), bytes: num(tours.bytes), oldest: iso(tours.oldest) },
    { key: 'downloads', count: downloadsCount, bytes: downloadsBytes, oldest: [iso(downloads.oldest), iso(archivesReady.oldest)].filter((d): d is string => !!d).sort()[0] ?? null },
    // Waiting imports: their requests' size where they have one, and what lies in the folder (an upload cut off has none)
    { key: 'imports', count: imports.count, bytes: imports.bytes, oldest: imports.oldest },
    { key: 'orphans', count: measured?.orphans.count ?? null, bytes: measured?.orphans.bytes ?? null, oldest: measured?.orphans.oldest ?? null, measured: true },
  ]

  const dbBytes = num(dbSize.bytes)
  const database = dbBytes ? {
    bytes: dbBytes,
    messages: { count: num(messages.count), bytes: num(messages.bytes), oldest: iso(messages.oldest) },
    audit: { count: num(audit.count), bytes: num(audit.bytes), oldest: iso(audit.oldest) },
    other: Math.max(0, dbBytes - num(messages.bytes) - num(audit.bytes)),
  } : null

  // The uploads on the machine's disk: everything measured (or, before a measure, what has a size on record)
  const knownUploads = measured
    ? Object.values(measured.groups).reduce((s, g) => s + g.bytes, 0) + imports.bytes
    : attachments.bytes + num(pages.bytes) + num(themes.bytes) + downloadsBytes + imports.bytes + num(tours.bytes)
  const uploadsOnDisk = storage.driver === 'disk' && (room.uploads === null || sameDisk(room.uploads, room.temp))
  return {
    driver: storage.driver,
    bucket: storage.driver === 's3' ? { name: config.MINIO_BUCKET, endpoint: config.MINIO_PORT && ![80, 443].includes(config.MINIO_PORT) ? `${config.MINIO_ENDPOINT}:${config.MINIO_PORT}` : config.MINIO_ENDPOINT } : null,
    disk: room.temp ?? room.uploads,
    uploadsDisk: storage.driver === 'disk' && !uploadsOnDisk ? room.uploads : null,
    uploadsOnDisk,
    parts: { uploads: uploadsOnDisk ? knownUploads : null, database: database?.bytes ?? null, redis: redis?.bytes ?? null },
    thresholds: { warnPercent: t.percent, warnGb: t.warnGb, floorGb: t.floorGb },
    low: room.low,
    full: room.full,
    attachments,
    rows,
    database,
    redis,
    beside: { backupsKept: Number(process.env.KEEP ?? 14) || 14, backups: await backupsOnDisk(fastify.db), logs: logCeiling() },
    measuredAt: measuredJob?.finishedAt?.toISOString() ?? null,
    job,
    cleanup: {
      downloads: { count: downloadsCount + num(archivesReady.waiting), bytes: downloadsBytes + num(archivesReady.waitingBytes) },
      avatars: { accounts: num(avatars.accounts) },
      orphans: measured ? { count: measured.orphans.count, bytes: measured.orphans.bytes } : null,
      audit: creator ? { count: num(audit.old) } : null,
    },
    canCleanAudit: creator,
    bucketOwner: await bucketOwnerKept(fastify),
  }
}
