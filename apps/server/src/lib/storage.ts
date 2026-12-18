import { createReadStream } from 'node:fs'
import { copyFile, mkdir, opendir, readFile, rm, stat, statfs, writeFile, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Readable } from 'node:stream'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import * as Minio from 'minio'
import { eq } from 'drizzle-orm'
import { config } from '../config.js'
import { instanceSettings } from '../db/index.js'
import { tk } from '@slandr/shared'
import { Refusal } from './i18n.js'

/**
 * Where uploaded images live (5.3), chosen by STORAGE_DRIVER:
 *  - disk: files in a folder (UPLOADS_DIR), the simple choice for one machine;
 *  - s3: a bucket on any S3-compatible server (MinIO, Garage, SeaweedFS…),
 *    reached with the MINIO_* settings.
 * Keys are always <kind>/<owner>/<name>.webp, checked by the caller.
 */
export interface Storage {
  readonly driver: 'disk' | 's3'
  init(): Promise<void>
  put(key: string, data: Buffer, contentType: string): Promise<void>
  // A large file already on disk (a data download), without reading it into memory
  putFile(key: string, file: string, contentType: string): Promise<void>
  get(key: string): Promise<Readable>
  // Bytes start to end, both included (0.9.18: a video played from where someone skipped to)
  getRange(key: string, start: number, end: number): Promise<Readable>
  remove(key: string): Promise<void>
  // What is stored (0.9.18, Instance admin → Storage: measuring, and the orphan sweep): every file under `prefix` (all
  // of them without one), with its size and when it was last written. The disk driver also lists half-written .tmp
  // files, which carry the key they were for; never what lies outside the keys (waiting imports in .imports)
  list(prefix?: string): AsyncIterable<StoredFile>
  // One file's size and time, or null when there's none
  stat(key: string): Promise<StoredFile | null>
  // A small file's bytes (0.9.18, lib/bucketOwner.ts): null only when it isn't there; any other failure (no access, the
  // storage out of reach) throws, so a caller never takes "can't read it" for "there's none"
  readSmall(key: string): Promise<Buffer | null>
  // Written only when nothing is there yet (the disk's exclusive create, S3's If-None-Match: *): false when something was
  putIfAbsent(key: string, data: Buffer, contentType: string): Promise<boolean>
}

const SMALL_MAX = 64 * 1024
const errCode = (err: unknown) => (err as { code?: string } | null)?.code

export interface StoredFile {
  key: string
  bytes: number
  modified: Date
}

class DiskStorage implements Storage {
  readonly driver = 'disk' as const
  private readonly root = path.resolve(config.UPLOADS_DIR)

  // Never outside the folder, whatever the key says.
  private file(key: string) {
    const file = path.resolve(this.root, key)
    if (!file.startsWith(this.root + path.sep)) throw new Error('Bad storage key') // i18n-english: a programmer's error
    return file
  }
  async init() { await mkdir(this.root, { recursive: true }) }
  async put(key: string, data: Buffer) {
    const file = this.file(key)
    // Written whole, then moved into place: a reader never sees half a file. A write that fails (a full disk, 0.9.18)
    // leaves no half-written .tmp behind.
    const temp = `${file}.${process.pid}.tmp`
    try {
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(temp, data)
      await injectedNoSpace()
      await rename(temp, file)
    } catch (err) {
      throw await writeFailed(err, temp)
    }
  }
  async putFile(key: string, source: string) {
    const file = this.file(key)
    const temp = `${file}.${process.pid}.tmp`
    try {
      await mkdir(path.dirname(file), { recursive: true })
      await copyFile(source, temp)
      await injectedNoSpace()
      await rename(temp, file)
    } catch (err) {
      throw await writeFailed(err, temp)
    }
  }
  async get(key: string) {
    const stream = createReadStream(this.file(key))
    // Fail here (not mid-response) when it isn't there.
    await new Promise<void>((resolve, reject) => { stream.once('open', () => resolve()); stream.once('error', reject) })
    return stream
  }
  async getRange(key: string, start: number, end: number) {
    const stream = createReadStream(this.file(key), { start, end })
    await new Promise<void>((resolve, reject) => { stream.once('open', () => resolve()); stream.once('error', reject) })
    return stream
  }
  async remove(key: string) { await rm(this.file(key), { force: true }) }
  async *list(prefix = '') {
    // A prefix names a folder (attachments/, avatars/…) or nothing; a folder not made yet holds nothing
    const start = prefix ? this.file(prefix.replace(/\/+$/, '')) : this.root
    yield* walk(this.root, start)
  }
  async stat(key: string) {
    const s = await stat(this.file(key)).catch(() => null)
    return s?.isFile() ? { key, bytes: s.size, modified: s.mtime } : null
  }
  async readSmall(key: string) {
    try {
      return (await readFile(this.file(key))).subarray(0, SMALL_MAX)
    } catch (err) {
      if (errCode(err) === 'ENOENT') return null
      throw err
    }
  }
  async putIfAbsent(key: string, data: Buffer) {
    const file = this.file(key)
    await mkdir(path.dirname(file), { recursive: true })
    try {
      await writeFile(file, data, { flag: 'wx' })
      return true
    } catch (err) {
      if (errCode(err) === 'EEXIST') return false
      throw err
    }
  }
}

/** Every file under `dir`, keyed from `root`; dot folders at the top (.imports) are outside the keys. */
async function* walk(root: string, dir: string): AsyncGenerator<StoredFile> {
  const entries = await opendir(dir).catch(() => null)
  if (!entries) return
  for await (const e of entries) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (dir === root && e.name.startsWith('.')) continue
      yield* walk(root, full)
    } else if (e.isFile()) {
      const s = await stat(full).catch(() => null)
      if (s) yield { key: path.relative(root, full).split(path.sep).join('/'), bytes: s.size, modified: s.mtime }
    }
  }
}

class S3Storage implements Storage {
  readonly driver = 's3' as const
  private readonly client = new Minio.Client({
    endPoint: config.MINIO_ENDPOINT,
    port: config.MINIO_PORT,
    useSSL: config.MINIO_USE_SSL,
    accessKey: config.MINIO_ACCESS_KEY!,
    secretKey: config.MINIO_SECRET_KEY!,
  })
  async init() {
    if (!(await this.client.bucketExists(config.MINIO_BUCKET))) await this.client.makeBucket(config.MINIO_BUCKET)
  }
  async put(key: string, data: Buffer, contentType: string) {
    try {
      await injectedNoSpace()
      await this.client.putObject(config.MINIO_BUCKET, key, data, data.length, { 'Content-Type': contentType })
    } catch (err) {
      throw await writeFailed(err)
    }
  }
  async putFile(key: string, file: string, contentType: string) {
    try {
      await injectedNoSpace()
      await this.client.fPutObject(config.MINIO_BUCKET, key, file, { 'Content-Type': contentType })
    } catch (err) {
      throw await writeFailed(err)
    }
  }
  get(key: string) { return this.client.getObject(config.MINIO_BUCKET, key) }
  getRange(key: string, start: number, end: number) { return this.client.getPartialObject(config.MINIO_BUCKET, key, start, end - start + 1) }
  async remove(key: string) { await this.client.removeObject(config.MINIO_BUCKET, key) }
  async *list(prefix = '') {
    const stream = this.client.listObjectsV2(config.MINIO_BUCKET, prefix, true)
    for await (const o of stream as AsyncIterable<{ name?: string; size?: number; lastModified?: Date }>) {
      if (o.name) yield { key: o.name, bytes: o.size ?? 0, modified: o.lastModified ?? new Date() }
    }
  }
  async stat(key: string) {
    const s = await this.client.statObject(config.MINIO_BUCKET, key).catch(() => null)
    return s ? { key, bytes: s.size, modified: s.lastModified } : null
  }
  async readSmall(key: string) {
    let stream: Readable
    try {
      stream = await this.client.getObject(config.MINIO_BUCKET, key)
    } catch (err) {
      if (errCode(err) === 'NoSuchKey' || errCode(err) === 'NotFound') return null
      throw err
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk as Buffer))
      size += (chunk as Buffer).length
      if (size >= SMALL_MAX) { stream.destroy(); break }
    }
    return Buffer.concat(chunks).subarray(0, SMALL_MAX)
  }
  async putIfAbsent(key: string, data: Buffer, contentType: string) {
    // A server that ignores If-None-Match writes anyway: the caller reads it back
    if (await this.readSmall(key)) return false
    try {
      await this.client.putObject(config.MINIO_BUCKET, key, data, data.length, { 'Content-Type': contentType, 'If-None-Match': '*' })
      return true
    } catch (err) {
      if (errCode(err) === 'PreconditionFailed' || (err as { code?: string; statusCode?: number } | null)?.statusCode === 412) return false
      throw err
    }
  }
}

let storage: Storage | null = null

/** The storage in use (one per process), for code that has no Fastify instance. */
export function getStorage(): Storage {
  storage ??= config.STORAGE_DRIVER === 'disk' ? new DiskStorage() : new S3Storage()
  return storage
}

// ------------------------------------------------------------------
// Room on the disk (0.9.18). A full disk used to come out of here as a bare
// 500 with the half-written .tmp left behind. Now a write that runs out of
// room removes its .tmp and throws StorageFull (app.ts answers 507 with its
// message), and uploads are refused before they're read once free space is
// under the instance's floor (requireRoom), so Postgres keeps room to run and
// the instance slows down instead of stopping. /health says how much is left.
// ------------------------------------------------------------------

export const STORAGE_FULL_MESSAGE = tk('This instance is out of room; its admins have been told.')

/** The disk (or the bucket) is out of room. */
export class StorageFull extends Refusal {
  constructor(options?: { cause?: unknown }) {
    super(STORAGE_FULL_MESSAGE, {}, options)
    this.name = 'StorageFull'
  }
}

/** Out of room: the disk (ENOSPC), a quota (EDQUOT), or MinIO's own word for it. */
export function isNoSpace(err: unknown) {
  const code = (err as { code?: unknown } | null)?.code
  return code === 'ENOSPC' || code === 'EDQUOT' || code === 'XMinioStorageFull'
}

/** What a failed write throws: StorageFull when it ran out of room, else the error itself; its .tmp removed either way. */
async function writeFailed(err: unknown, temp?: string) {
  if (temp) await rm(temp, { force: true }).catch(() => {})
  if (!isNoSpace(err)) return err
  cached = null
  onFull?.()
  return new StorageFull({ cause: err })
}

/**
 * Waiting imports (0.9.2's uploaded archives) live on the uploads volume, beside the files and outside their keys
 * (which always start with a kind: lib/storage's callers check them). They used to wait in the container's /tmp,
 * where an update deleted them and the free-space check measured the wrong disk.
 */
export const IMPORTS_DIR = path.join(path.resolve(config.UPLOADS_DIR), '.imports')

// The integration tests (config.ts: STORAGE_TEST_ENDPOINTS, on outside production): Redis says how much room both
// disks have ({ free, total } in bytes, not cached; for an import's own looks only, under its own key, so the request
// that starts it still passes), and that the next write runs out of room after its .tmp is written (once).
const TEST_FREE_KEY = 'slandr:test:storage-free'
const TEST_IMPORT_FREE_KEY = 'slandr:test:storage-free-import'
const TEST_NO_SPACE_KEY = 'slandr:test:storage-enospc'
let testRedis: { get(key: string): Promise<string | null>; getdel(key: string): Promise<string | null> } | null = null
// Told when a write runs out of room (plugins/storage.ts: the log, and Manage storage's room)
let onFull: (() => void) | null = null

/** Set up by the storage plugin: the tests' stand-ins (only with STORAGE_TEST_ENDPOINTS on), and who hears of a full disk. */
export function useStorageHooks(hooks: { redis?: NonNullable<typeof testRedis>; onFull?: () => void }) {
  if (hooks.redis && config.STORAGE_TEST_ENDPOINTS === 'on') testRedis = hooks.redis
  if (hooks.onFull) onFull = hooks.onFull
}

// …and (0.10.0) that removing a deleted account's files takes this many milliseconds (lib/accountFiles.ts), to show what
// waits on it and what doesn't
const TEST_SLOW_REMOVE_KEY = 'slandr:test:storage-slow-remove'

/** The tests' stand-in for a slow disk when a deleted account's files go (STORAGE_TEST_ENDPOINTS only). */
export async function injectedSlowRemove() {
  const ms = testRedis ? Number(await testRedis.get(TEST_SLOW_REMOVE_KEY).catch(() => null)) : 0
  if (ms > 0) await new Promise((r) => setTimeout(r, Math.min(ms, 30_000)))
}

async function injectedNoSpace() {
  if (testRedis && (await testRedis.getdel(TEST_NO_SPACE_KEY))) {
    throw Object.assign(new Error('ENOSPC: no space left on device (STORAGE_TEST_ENDPOINTS)'), { code: 'ENOSPC' }) // i18n-english: a test stand-in for the system's error
  }
}

export interface DiskSpace {
  free: number
  total: number
}

export interface Room {
  /** The disk the uploads volume is on (waiting imports too, whatever the driver); null when it can't be read */
  uploads: DiskSpace | null
  /** The disk under the server's temporary folder, where data downloads and archives are built, even with S3 */
  temp: DiskSpace | null
  /** The one with less free space */
  least: DiskSpace | null
  /** Under the warning (Admins are told) */
  low: boolean
  /** Under the floor (uploads refused) */
  full: boolean
  /** The floor, in bytes: what must stay free (an archive upload keeps it beside its own room) */
  floorBytes: number
}

const GIB = 1024 ** 3
const CACHE_MS = 30_000
let cached: { at: number; room: Room } | null = null

/** A folder's disk, or its nearest folder's that exists (a folder not made yet is on its parent's). */
async function measure(dir: string): Promise<DiskSpace | null> {
  for (let at = path.resolve(dir); ; at = path.dirname(at)) {
    const s = await statfs(at).catch(() => null)
    if (s) return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }
    if (path.dirname(at) === at) return null
  }
}

/**
 * The instance's thresholds (Instance admin → Storage), or their defaults when they can't be read within a second and
 * a half: /health answers with them, and must answer while Postgres is away.
 */
async function thresholds(fastify: FastifyInstance) {
  let row: { percent: number; warnGb: number; floorGb: number } | undefined
  try {
    // One promise (a query builder runs again each time it is awaited), whose failure after the race is nobody's
    const read = (async () => fastify.db.select({ percent: instanceSettings.storageWarnPercent, warnGb: instanceSettings.storageWarnGb, floorGb: instanceSettings.storageFloorGb })
      .from(instanceSettings).where(eq(instanceSettings.id, 1)).limit(1))()
    read.catch(() => {})
    ;[row] = (await Promise.race([read, new Promise<[]>((r) => setTimeout(() => r([]), 1500).unref())]))
  } catch { /* the database away: the defaults */ }
  return { percent: row?.percent ?? 10, warnGb: row?.warnGb ?? 2, floorGb: row?.floorGb ?? 1 }
}

function roomOf(uploads: DiskSpace | null, temp: DiskSpace | null, t: Awaited<ReturnType<typeof thresholds>>): Room {
  const disks = [uploads, temp].filter((d): d is DiskSpace => d !== null)
  const least = disks.reduce<DiskSpace | null>((a, d) => (!a || d.free < a.free ? d : a), null)
  return {
    uploads, temp, least,
    low: disks.some((d) => d.free < Math.max(d.total * t.percent / 100, t.warnGb * GIB)),
    full: disks.some((d) => d.free < t.floorGb * GIB),
    floorBytes: t.floorGb * GIB,
  }
}

/**
 * How much room the instance has (statfs, at most every 30 seconds). Never throws: what can't be read is null. `reader`
 * names who asks, for the tests' stand-in only.
 */
export async function freeSpace(fastify: FastifyInstance, reader?: 'import'): Promise<Room> {
  if (testRedis) {
    const fake = (reader === 'import' ? await testRedis.get(TEST_IMPORT_FREE_KEY).catch(() => null) : null)
      ?? await testRedis.get(TEST_FREE_KEY).catch(() => null)
    if (fake) {
      const disk = JSON.parse(fake) as DiskSpace
      return roomOf(disk, disk, await thresholds(fastify))
    }
  }
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.room
  const [uploads, temp, t] = await Promise.all([measure(config.UPLOADS_DIR), measure(tmpdir()), thresholds(fastify)])
  const room = roomOf(uploads, temp, t)
  cached = { at: Date.now(), room }
  return room
}

/** Forget the room measured (the thresholds were changed, or files removed to make room): the next look measures again. */
export function forgetRoom() {
  cached = null
}

/**
 * Uploads stop under the floor (a preHandler, before the file is read): 507 with the message, and Manage storage's
 * room is told. Everything else (reading, posting text, deleting files to make room) goes on.
 */
export async function requireRoom(request: FastifyRequest, reply: FastifyReply) {
  const room = await freeSpace(request.server)
  if (!room.full) return
  tellFull()
  return reply.status(507).send({ error: request.t('Insufficient storage'), code: 'STORAGE_FULL', message: request.t(STORAGE_FULL_MESSAGE) })
}

/** Tell those who hold Manage storage that the disk is out of room (the storage plugin's hook: the log and their room). */
export function tellFull() {
  onFull?.()
}
