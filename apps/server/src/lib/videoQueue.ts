import type { FastifyBaseLogger, FastifyInstance } from 'fastify'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { link, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm'
import { SocketEvents, tourLength, TOUR_MAX_BYTES, TOUR_MAX_MS, type TourPending, type VideoFailReason, type VideoJobUpdate, type VideoQueuePlace, tk, FILLED_IN_LATER } from '@slandr/shared'
import { attachments, channels, messages, serverTours, videoJobs, type ServerTourRow, type VideoJobRow, type getDb } from '../db/index.js'
import { AUDIO_BRANDS, VIDEO_QUEUE_DIR, clearVideoWork, VIDEO_TYPES, VideoNotReady, VideoRefused, majorBrand, otherVideoType, playsInPage, prepareVideo, probeVideoBytes, stripVideo, type OtherVideoKind, type PreparedVideo, type StrippedVideo, type VideoKind } from './video.js'
import { VIDEO_LANES, VideoUnreadable, cleanFilename, videoLane, videoTestFlag, withExtension } from './imageEncode.js'
import { freeSpace, getStorage } from './storage.js'
import { imageScanners, scanImage } from './imageScan.js'
import { textArray } from './storageRefs.js'
import { userRoom } from '../socket/handlers/presence.js'
import { Refusal } from './i18n.js'
import { sayFailed, storeFailure } from './stores.js'

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

/*
 * Videos wait their turn (0.9.19, part twelve: sent now, filled in later). Getting a video ready (ffmpeg's
 * copy without its metadata, and its cover) used to happen inside the upload's request, in turns, and a busy server
 * answered "try again". Now a video is accepted at once: its original is written to the queue's folder on the server's
 * own disk (VIDEO_QUEUE_DIR, in UPLOADS_DIR/.video: the server's alone, never the video service's, never served, never in the bucket, never backed up), a job row
 * names it, and its attachment exists as 'preparing', so its message can be sent at once and shows "Preparing video…"
 * until it's ready. A worker in the server process takes the jobs in order (FOR UPDATE SKIP LOCKED, so two processes
 * never take the same one) through the same video lane and per-step limits as before, picks up 'waiting' jobs and
 * 'preparing' ones whose heartbeat went quiet when it starts, and deletes the original the moment its clean copy exists.
 * A step cut off (its time, memory or output) is tried once more once the first tries are done, then the video is
 * marked failed, its original deleted and its sender told (a socket event and a notification line). Nothing of an
 * original is ever kept once its job ends.
 *
 * Limits: VIDEO_QUEUE_PER_PERSON (10) of one person's waiting at once, and VIDEO_QUEUE_MAX_BYTES on what the waiting
 * originals take on the disk (by default the lesser of 2 GB and a quarter of the free disk): past either, the upload is
 * refused as busy, as before. A server archive's videos aren't anyone's, so only the room counts for them, and the
 * import waits for room rather than leaving them out.
 */

const PER_PERSON = Math.max(1, Number(process.env.VIDEO_QUEUE_PER_PERSON) || 10)
const CAP_FROM_ENV = Number(process.env.VIDEO_QUEUE_MAX_BYTES) || 0
const DEFAULT_CAP = 2 * 1024 ** 3
// A running job's heartbeat; one quiet for STALE was cut off by a stop, and waits again
const HEARTBEAT_MS = 10_000
const STALE = '30 seconds'
// Started this many times and still cut off: failed
const TRIES = 2
// …and taken up again after this many stops (a restart mid-preparation) at most, so a video that brings the server down
// can't keep doing it (counted apart from its tries, video_jobs.restarts)
const MAX_STARTS = 3
// A Postgres advisory lock's key for taking a video into the queue: "vidq" as an int4
const ADMIT_LOCK = 0x7669_6471
// Finished jobs are kept this long as their record (Instance admin → Health), then the daily sweep takes them
const KEEP_RECORDS = '7 days'

/** The queue is full: too many of this person's videos wait already ('person'), or the originals' room is used up. */
export class QueueFull extends Refusal {
  // `alone`: no other video waits, and this one still doesn't fit (the disk's room is that short): waiting won't help
  constructor(readonly why: 'person' | 'room', readonly alone = false) { super(why === 'person' ? tk('Your other videos are still waiting their turn: send this one in a moment.') : tk('Videos can’t be accepted right now: try again in a moment.')) }
}
// What a tour's picture may be: what every browser plays (H.265 has its own refusal)
const TOUR_CODECS: Record<VideoKind, string[]> = { mp4: ['h264'], webm: ['vp8', 'vp9', 'av1'] }
/** A tour video is already waiting or being prepared for this server. */
export class TourBusy extends Error {}

/**
 * What the waiting originals may take on the disk: a quarter of its room, counting the room they take already (`queued`)
 * as room, so the cap doesn't shrink as the queue fills.
 */
async function capBytes(fastify: FastifyInstance, queued = 0) {
  if (CAP_FROM_ENV) return CAP_FROM_ENV
  const free = (await freeSpace(fastify)).uploads?.free
  return free === undefined ? DEFAULT_CAP : Math.min(DEFAULT_CAP, Math.floor((free + queued) / 4))
}

/**
 * This queue's id: the uploads disk's own (.video/queue/.queue-id, made once), kept on each job, so a server process on
 * another machine, with its own disk, never takes a job whose original it can't reach. Processes on one machine share it.
 * The queue is one machine's (Slandr Enterprise's several machines will revisit it).
 */
let queueIdKept: string | null = null
// This process made the id (a new disk, or one emptied by a restore): the jobs of the queue before it are stranded
let madeNewId = false
export async function queueId() {
  if (queueIdKept) return queueIdKept
  const file = path.join(VIDEO_QUEUE_DIR, '.queue-id')
  await mkdir(VIDEO_QUEUE_DIR, { recursive: true })
  const found = (await readFile(file, 'utf8').catch(() => '')).trim()
  if (/^[0-9a-f-]{36}$/.test(found)) return (queueIdKept = found)
  const made = randomUUID()
  // Written whole to a file of its own, then linked into place: whichever process gets there first (a link never
  // replaces a file), and nobody ever reads half of one; then read back
  const temp = path.join(VIDEO_QUEUE_DIR, `.queue-id-${randomBytes(6).toString('hex')}`)
  await writeFile(temp, made)
  const linked = await link(temp, file).then(() => true, () => false)
  await rm(temp, { force: true })
  queueIdKept = (await readFile(file, 'utf8')).trim()
  if (linked && queueIdKept === made) madeNewId = true
  return queueIdKept
}

/**
 * Jobs no process here can finish: another queue's (a disk this one replaced, or emptied by a restore, which brings back
 * the database's rows but never the originals) whose original isn't on this disk. Failed (gone), their senders told and
 * their places freed. `olderThan`: only those that old (the daily sweep's day), else all of them (a new id just made).
 */
async function failStranded(db: Db, olderThan?: string) {
  const queue = await queueId()
  const rows = await db.select().from(videoJobs).where(and(inArray(videoJobs.state, ['waiting', 'preparing']), sql`${videoJobs.queue} is distinct from ${queue}`,
    olderThan ? sql`${videoJobs.createdAt} < now() - ${olderThan}::interval` : sql`true`))
  let failed = 0
  for (const job of rows) {
    if (existsSync(originalPath(job.original))) continue
    await failJob(job, 'gone', db)
    failed++
  }
  return failed
}

/** What's waiting: one person's, and the bytes the originals take (`lock`: under the admission lock, in its transaction). */
async function waiting(db: Db, ownerId: string | null, source: 'upload' | 'import') {
  const [r] = (await db.execute<{ n: number; bytes: string | null }>(sql`
    select count(*) filter (where owner_id = ${ownerId} and source = 'upload')::int as n, sum(bytes) as bytes
    from video_jobs where state in ('waiting', 'preparing')`)).rows
  return { mine: source === 'upload' && ownerId ? Number(r?.n ?? 0) : 0, bytes: Number(r?.bytes ?? 0) }
}

const originalPath = (name: string) => path.join(VIDEO_QUEUE_DIR, name)

/** Where the jobs stand: the videos ahead of each (those being prepared, then those waiting before it). */
async function places(db: Db, where: ReturnType<typeof sql>) {
  return (await db.execute<{ id: string; kind: 'attachment' | 'tour'; attachment_id: string | null; server_id: string | null; owner_id: string | null; state: 'waiting' | 'preparing'; ahead: number }>(sql`
    with q as (
      select j.id, j.kind, j.attachment_id, j.server_id, j.owner_id, j.state, j.source,
        case when j.state = 'preparing' then 0
          else (select count(*) from video_jobs p where p.state = 'preparing')
            + row_number() over (partition by j.state order by (j.tries > 0), j.created_at, j.id) - 1 end as ahead
      from video_jobs j where j.state in ('waiting', 'preparing'))
    select id, kind, attachment_id, server_id, owner_id, state, ahead::int as ahead from q where ${where}`)).rows
}

/** One job's place, or null once it's no longer waiting or being prepared. */
export async function placeOf(db: Db, jobId: string): Promise<VideoQueuePlace | null> {
  const [p] = await places(db, sql`id = ${jobId}::uuid`)
  return p ? { state: p.state, ahead: Number(p.ahead) } : null
}

/** An attachment's place in the queue (its sender's tray), or null when it isn't waiting. */
export async function placeOfAttachment(db: Db, attachmentId: string): Promise<VideoQueuePlace | null> {
  const [p] = await places(db, sql`attachment_id = ${attachmentId}::uuid`)
  return p ? { state: p.state, ahead: Number(p.ahead) } : null
}

let app: FastifyInstance | null = null
const tell = (ownerId: string | null, update: VideoJobUpdate) => {
  if (ownerId && app) app.io.to(userRoom(ownerId)).emit(SocketEvents.VIDEO_JOB, update)
}

/** Every waiting video's sender hears where it stands now (after one was taken, or one finished). */
async function announcePlaces() {
  if (!app) return
  const rows = await places(app.db, sql`owner_id is not null and source = 'upload'`)
  for (const r of rows) {
    tell(r.owner_id, r.kind === 'attachment'
      ? { kind: 'attachment', id: r.attachment_id!, state: r.state, ahead: Number(r.ahead) }
      : { kind: 'tour', serverId: r.server_id!, state: r.state, ahead: Number(r.ahead) })
  }
}

/**
 * Takes the original into the queue: written to its folder, then (in one transaction, under a lock, so two at once
 * don't both pass the limits) `insert` writes the rows the job belongs to and the job. On any failure the original goes.
 */
async function admit(fastify: FastifyInstance, data: Buffer, p: { ownerId: string | null; source: 'upload' | 'import' }, insert: (tx: Db, original: string, queue: string) => Promise<VideoJobRow>) {
  const flag = await videoTestFlag()
  if (flag === 'busy') throw new QueueFull('room')
  // (once the original is written, the disk's free room is less by its size: counted back, as the queue's own)
  const limits = async (w: { mine: number; bytes: number }, written = false) => {
    if (w.mine >= PER_PERSON) throw new QueueFull('person')
    if (w.bytes + data.length > await capBytes(fastify, w.bytes + (written ? data.length : 0))) throw new QueueFull('room', !w.bytes)
  }
  // A cheap look first, nothing locked: plainly full, nothing is written (an import waiting for room asks often)
  await limits(await waiting(fastify.db, p.ownerId, p.source))
  const queue = await queueId()
  const original = randomUUID()
  try {
    // Inside the try: a disk that fills while it's written (ENOSPC) leaves nothing behind
    await writeFile(originalPath(original), data)
    return await fastify.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${ADMIT_LOCK})`)
      await limits(await waiting(tx as unknown as Db, p.ownerId, p.source), true)
      return insert(tx as unknown as Db, original, queue)
    })
  } catch (err) {
    await rm(originalPath(original), { force: true })
    throw err
  }
}

/** ffprobe's looks at uploads take turns, two at once: each reads only headers, but many at once needn't */
const LOOKS = 2
let looking = 0
const lookTurns: (() => void)[] = []
async function inLookTurn<T>(work: () => Promise<T>) {
  // A slot is handed straight to the next one waiting, never freed and taken again (nobody slips in between)
  if (looking >= LOOKS) await new Promise<void>((go) => lookTurns.push(go))
  else looking++
  try { return await work() } finally {
    const next = lookTurns.shift()
    if (next) next()
    else looking--
  }
}

export interface Look { read: boolean; width: number | null; height: number | null; codec: string | null; durationMs: number | null }
const unknown: Look = { read: false, width: null, height: null, codec: null, durationMs: null }
/**
 * What ffprobe reads of an MP4 or WebM before it waits (its size, codec, length; `read` false when it couldn't say, cut
 * off); unreadable ones are refused now (VideoUnreadable). An import probes once and waits for room with what it read.
 */
export async function lookAt(data: Buffer, kind: VideoKind | null): Promise<Look> {
  if (!kind) return unknown
  return inLookTurn(async () => {
    try {
      // In a work folder of its own (lib/video.ts: the video service's volume where there's one, 0.10.0)
      return { read: true, ...(await probeVideoBytes(data, kind)) }
    } catch (err) {
      // ffprobe can't read it at all: refused at once, as before (its metadata couldn't be taken out). Cut off: it waits
      // all the same, its size unknown
      if (err instanceof VideoNotReady && err.why === 'unreadable') throw new VideoUnreadable()
      return unknown
    }
  })
}

/**
 * A message's video, accepted at once: its attachment row as 'preparing' (for `channelId`, unsent unless `messageId`
 * says whose it is: an import's), and its job. Throws QueueFull past the limits, VideoUnreadable when ffprobe can't read
 * an MP4 or WebM at all. (A page's videos still wait in the upload's request: pages aren't sent before they're ready.)
 */
export async function queueAttachmentVideo(fastify: FastifyInstance, p: {
  data: Buffer; kind: VideoKind | null; other: OtherVideoKind | null; filename: string | undefined; channelId: string; uploaderId: string | null
  maxBytes: number; source?: 'upload' | 'import'; messageId?: string; createdAt?: Date; sentAt?: Date; seen?: Look
}) {
  const source = p.source ?? 'upload'
  const seen = p.seen ?? await lookAt(p.data, p.kind)
  const name = cleanFilename(p.filename)
  // Its type while it waits says what it will be: a video that plays in the page only when ffprobe found a picture a
  // browser plays (or couldn't say), an audio file by its brand, else a file (a gallery takes only the first)
  const audio = AUDIO_BRANDS.has(majorBrand(p.data) ?? '')
  const plays = !!p.kind && (!seen.read || (!!seen.codec && seen.width !== null && playsInPage(p.kind, seen.codec)))
  const contentType = plays ? VIDEO_TYPES[p.kind!] : audio ? 'audio/mp4' : p.kind ? 'application/octet-stream' : otherVideoType(p.other!)
  let row: typeof attachments.$inferSelect | undefined
  const job = await admit(fastify, p.data, { ownerId: p.uploaderId, source }, async (tx, original, queue) => {
    ;[row] = await tx.insert(attachments).values({
      channelId: p.channelId, uploaderId: p.uploaderId, storageKey: null, previewKey: null, filename: name,
      contentType, bytes: p.data.length, width: plays ? seen.width : null, height: plays ? seen.height : null,
      state: 'preparing', ...(p.messageId && { messageId: p.messageId, sentAt: p.sentAt ?? new Date() }), ...(p.createdAt && { createdAt: p.createdAt }),
    }).returning()
    const [j] = await tx.insert(videoJobs).values({
      kind: 'attachment', attachmentId: row.id, ownerId: p.uploaderId, source, original, queue, fileName: name,
      videoKind: p.kind ?? p.other!, bytes: p.data.length, maxBytes: p.maxBytes,
    }).returning()
    return j
  })
  kickVideoQueue()
  return { attachment: row!, place: (await placeOf(fastify.db, job.id)) ?? { state: 'waiting' as const, ahead: 0 } }
}

/**
 * A public server's tour video, accepted at once once ffprobe has read it: H.265 and a clip over the tour's length are
 * refused now (VideoRefused), before it waits. One at a time for a server (TourBusy); a failed one before it is
 * dismissed by it. The tour shown meanwhile is the one before it, if any.
 */
export async function queueTourVideo(fastify: FastifyInstance, p: { data: Buffer; kind: VideoKind; serverId: string; ownerId: string; fileName: string | null }) {
  const seen = await lookAt(p.data, p.kind)
  if (seen.codec === 'hevc') throw new VideoRefused('hevc', 'hevc', seen.durationMs ?? 0)
  // A picture browsers don't play (an MP4 of MPEG-4 Part 2, say): a tour video is never a download
  if (seen.codec && !TOUR_CODECS[p.kind].includes(seen.codec)) throw new VideoRefused('codec', seen.codec, seen.durationMs ?? 0)
  if (seen.durationMs !== null && seen.durationMs > TOUR_MAX_MS) throw new VideoRefused('long', seen.codec ?? '', seen.durationMs)
  const job = await admit(fastify, p.data, { ownerId: p.ownerId, source: 'upload' }, async (tx, original, queue) => {
    const [busy] = (await tx.execute<{ id: string }>(sql`select id from video_jobs where server_id = ${p.serverId}::uuid and kind = 'tour' and state in ('waiting', 'preparing') for update`)).rows
    if (busy) throw new TourBusy()
    await tx.delete(videoJobs).where(and(eq(videoJobs.serverId, p.serverId), eq(videoJobs.kind, 'tour'), eq(videoJobs.state, 'failed')))
    const [j] = await tx.insert(videoJobs).values({
      kind: 'tour', serverId: p.serverId, ownerId: p.ownerId, original, queue, fileName: p.fileName, videoKind: p.kind, bytes: p.data.length, maxBytes: TOUR_MAX_BYTES,
    }).returning()
    return j
  })
  kickVideoQueue()
  return job
}

/** A server's tour on its way, for Search and sharing (null when none is waiting, being prepared or failed). */
export async function tourPending(db: Db, serverId: string): Promise<TourPending | null> {
  const [j] = await db.select().from(videoJobs).where(and(eq(videoJobs.serverId, serverId), eq(videoJobs.kind, 'tour'), inArray(videoJobs.state, ['waiting', 'preparing', 'failed'])))
    .orderBy(sql`${videoJobs.createdAt} desc`).limit(1)
  if (!j) return null
  const place = j.state === 'failed' ? null : await placeOf(db, j.id)
  return { state: j.state === 'failed' ? 'failed' : place?.state ?? 'waiting', ahead: place?.ahead ?? 0, fileName: j.fileName, reason: j.error ?? null, createdAt: j.createdAt.toISOString() }
}

// ------------------------------------------------------------------ the worker

let active = 0
let pumping = false
let again = false
let stopping = false
// The jobs this process is running: their stop, and their original's name
const running = new Map<string, { ctrl: AbortController; original: string }>()

/** Something new may be waiting: take what the lanes have room for. */
export function kickVideoQueue() {
  void pump().catch((err) => app?.log.warn({ err }, 'the video queue could not take a job'))
}

async function pump() {
  if (!app || stopping) return
  if (pumping) { again = true; return }
  pumping = true
  try {
    do {
      again = false
      while (active < VIDEO_LANES && !stopping) {
        // The tests hold the queue to see videos wait
        if (await videoTestFlag() === 'hold') break
        const job = await claim(app.db)
        if (!job) break
        active++
        void runJob(app, job)
          .catch((err) => app?.log.error({ err, job: job.id }, 'a video job failed unexpectedly'))
          .finally(() => { active--; kickVideoQueue() })
        void announcePlaces().catch(() => {})
      }
    } while (again && !stopping)
  } finally {
    pumping = false
  }
}

/**
 * The next job of this machine's queue (or one from before 0134 named none), first tries before second ones, oldest
 * first; marked preparing, its start counted.
 */
async function claim(db: Db): Promise<VideoJobRow | null> {
  const queue = await queueId()
  const rows = (await db.execute<Record<string, unknown>>(sql`
    update video_jobs set state = 'preparing', started_at = now(), heartbeat_at = now(), tries = tries + 1
    where id = (select id from video_jobs where state = 'waiting' and (queue = ${queue} or queue is null)
      order by (tries > 0), created_at, id limit 1 for update skip locked)
    returning id`)).rows
  if (!rows.length) return null
  const [job] = await db.select().from(videoJobs).where(eq(videoJobs.id, rows[0]!.id as string)).limit(1)
  return job ?? null
}

/**
 * Jobs of this machine's queue whose heartbeat went quiet (their process stopped mid-way): at start and every ten seconds,
 * never one this process is running. One whose original is still there waits again, its start not counted as a try (a
 * stop isn't the video's fault), unless stops have cut it off MAX_STARTS times (a video that keeps bringing the server
 * down). One whose original is gone (the stop came after its clean copy was made, before it was stored) can't be
 * prepared again: it fails, and its sender is told.
 */
export async function recover(db: Db) {
  const queue = await queueId()
  // A new id was just made (a restore emptied the disk, or a new one): the jobs of the queue before it can't be finished
  if (madeNewId && app) { madeNewId = false; await failStranded(db) }
  const mine = [...running.keys()]
  const stale = (await db.execute<{ id: string }>(sql`
    select id from video_jobs
    where state = 'preparing' and (queue = ${queue} or queue is null) and (heartbeat_at is null or heartbeat_at < now() - ${STALE}::interval)
      ${mine.length ? sql`and not (id = any(${textArray(mine)}::uuid[]))` : sql``}`)).rows
  let taken = 0
  for (const { id } of stale) {
    // Taken atomically, by the same staleness: of two processes (or two looks) at once, one gets each job
    const [job] = await db.update(videoJobs).set({ heartbeatAt: sql`now()` })
      .where(and(eq(videoJobs.id, id), eq(videoJobs.state, 'preparing'), sql`(${videoJobs.heartbeatAt} is null or ${videoJobs.heartbeatAt} < now() - ${STALE}::interval)`))
      .returning()
    if (!job) continue
    taken++
    if (!existsSync(originalPath(job.original))) { await failJob(job, 'gone', db); continue }
    if (job.restarts + 1 >= MAX_STARTS) { await failJob(job, 'cut-off', db); continue }
    await db.update(videoJobs).set({ state: 'waiting', heartbeatAt: null, tries: sql`greatest(${videoJobs.tries} - 1, 0)`, restarts: sql`${videoJobs.restarts} + 1` })
      .where(and(eq(videoJobs.id, id), eq(videoJobs.state, 'preparing')))
  }
  return taken
}

let timer: NodeJS.Timeout | null = null
/** Starts the worker (app.ts, once listening): picks up what waits, and looks again every ten seconds. */
export function startVideoQueue(fastify: FastifyInstance) {
  app = fastify
  // One look at a time: a slow one (a busy database) is never overlapped by the next
  let looking = false
  const tick = () => {
    if (looking) return
    looking = true
    void recover(fastify.db).then(() => pump()).catch((err) => { if (storeFailure(err)) sayFailed(fastify.log, 'The video queue looking for work', err); else fastify.log.warn({ err }, 'the video queue could not look for work') }).finally(() => { looking = false })
  }
  void tick()
  timer = setInterval(tick, HEARTBEAT_MS)
  timer.unref()
}

/**
 * Stops it (the server closing, app.ts's onClose): jobs stopped mid-way wait again for the next start, which takes them
 * up at once (the stop isn't their fault, so it isn't counted as a try).
 */
export async function stopVideoQueue(fastify: Pick<FastifyInstance, 'db'>) {
  stopping = true
  if (timer) clearInterval(timer)
  // Only those whose original is still there: one whose clean copy was made is left to recover(), which fails it
  const ids = [...running.entries()].filter(([, r]) => existsSync(originalPath(r.original))).map(([id]) => id)
  for (const r of running.values()) r.ctrl.abort()
  if (ids.length) {
    await fastify.db.execute(sql`update video_jobs set state = 'waiting', heartbeat_at = null, tries = greatest(tries - 1, 0)
      where state = 'preparing' and id = any(${textArray(ids)}::uuid[])`).catch(() => {})
  }
}

/** Failing for a reason of its own (too large, refused by a scanner, not a video a tour can be). */
class FailNow extends Error {
  constructor(readonly reason: VideoFailReason) { super(reason) }
}

async function runJob(fastify: FastifyInstance, job: VideoJobRow) {
  const ctrl = new AbortController()
  running.set(job.id, { ctrl, original: job.original })
  const beat = setInterval(() => {
    // The database's clock, as the staleness it's judged by
    fastify.db.update(videoJobs).set({ heartbeatAt: sql`now()` }).where(and(eq(videoJobs.id, job.id), eq(videoJobs.state, 'preparing'))).catch(() => {})
  }, HEARTBEAT_MS)
  beat.unref()
  const original = originalPath(job.original)
  tell(job.ownerId, job.kind === 'attachment' ? { kind: 'attachment', id: job.attachmentId!, state: 'preparing', ahead: 0 } : { kind: 'tour', serverId: job.serverId!, state: 'preparing', ahead: 0 })
  try {
    if (!existsSync(original)) throw new FailNow('gone')
    if (await videoTestFlag() === 'cutoff') throw new VideoNotReady('busy', 'cut off (the tests stand in for a step past its limits)')
    const kind = job.videoKind as VideoKind | OtherVideoKind
    const tour = job.kind === 'tour'
    const ready = await videoLane(async () => (kind === 'mp4' || kind === 'webm'
      ? prepareVideo({ path: original }, kind, { signal: ctrl.signal, maxBytes: job.maxBytes, ...(tour && { refuse: ({ codec, durationMs }) => (codec === 'hevc' ? 'hevc' : durationMs > TOUR_MAX_MS ? 'long' : null) }) })
      : stripVideo({ path: original }, kind, { signal: ctrl.signal, maxBytes: job.maxBytes })), { signal: ctrl.signal, waitMs: Infinity })
    // The clean copy exists: the original goes now, whatever happens to the copy (prepareVideo took it already)
    await rm(original, { force: true })
    if (!ready) throw new VideoNotReady('busy', 'no turn')
    try {
      if (job.kind === 'attachment') await finishAttachment(fastify, job, ready)
      else await finishTour(fastify, job, ready)
    } finally {
      await ready.release()
    }
  } catch (err) {
    if (ctrl.signal.aborted) {
      // Stopping: it waits again (onClose). Deleted with what it belonged to: its original is gone with it
      if (!stopping) await rm(original, { force: true })
      return
    }
    if (err instanceof VideoNotReady && err.why === 'busy') {
      // Cut off: once more, after the first tries waiting now; then failed
      if (job.tries < TRIES) {
        await fastify.db.update(videoJobs).set({ state: 'waiting', heartbeatAt: null }).where(and(eq(videoJobs.id, job.id), eq(videoJobs.state, 'preparing')))
        return
      }
      await failJob(job, 'cut-off')
    } else if (err instanceof VideoNotReady) {
      // What ffmpeg or the video service said (0.10.0), for whoever reads the log: never the video's own words, which
      // ffmpeg at -v error doesn't print
      fastify.log.info({ job: job.id, why: err.message.slice(0, 300) }, 'a video couldn’t be read')
      await failJob(job, 'unreadable')
    } else if (err instanceof VideoRefused) await failJob(job, err.why === 'hevc' ? 'hevc' : 'long')
    else if (err instanceof FailNow) await failJob(job, err.reason)
    else {
      fastify.log.error({ err, job: job.id }, 'a video could not be prepared')
      await failJob(job, 'error')
    }
  } finally {
    clearInterval(beat)
    running.delete(job.id)
  }
}

const preparedOf = (r: PreparedVideo | StrippedVideo): r is PreparedVideo => r.kind !== 'stripped'

/** Stores the clean copy and its cover, then makes the attachment ready, if it and its job are still there. */
async function finishAttachment(fastify: FastifyInstance, job: VideoJobRow, ready: PreparedVideo | StrippedVideo) {
  const db = fastify.db
  const [a] = await db.select().from(attachments).where(eq(attachments.id, job.attachmentId!)).limit(1)
  if (!a || a.state !== 'preparing') return
  if (ready.bytes > job.maxBytes) throw new FailNow('too-large')
  // An image scanner (a module's; none ships) is shown the cover, as it was in the upload's request before
  let verdict: 'pass' | 'hold' | 'refuse' = 'pass'
  if (preparedOf(ready) && imageScanners().length && !a.encrypted) {
    const [ch] = await db.select({ serverId: channels.serverId }).from(channels).where(eq(channels.id, a.channelId)).limit(1)
    if (ch?.serverId) verdict = await scanImage({ data: ready.cover, contentType: 'image/webp', width: null, height: null, videoCover: true, uploaderId: a.uploaderId ?? '', channelId: a.channelId, serverId: ch.serverId }, fastify.log)
    if (verdict === 'refuse') throw new FailNow('refused')
  }
  const storage = getStorage()
  const folder = `attachments/${a.channelId}/${randomBytes(16).toString('hex')}`
  const storageKey = `${folder}/file`
  const previewKey = preparedOf(ready) ? `${folder}/preview` : null
  const unstore = () => Promise.all([storage.remove(storageKey), previewKey ? storage.remove(previewKey) : null]).catch(() => {})
  const name = a.filename
  const values = preparedOf(ready)
    ? { contentType: VIDEO_TYPES[ready.kind], filename: withExtension(name, ready.kind), width: ready.width, height: ready.height, durationMs: ready.durationMs }
    : { contentType: ready.contentType, filename: (ready.keeps ?? [ready.extension]).some((e) => name.toLowerCase().endsWith(`.${e}`)) ? name : withExtension(name, ready.extension), width: null, height: null, durationMs: null }
  await storage.putFile(storageKey, ready.path, preparedOf(ready) ? values.contentType : 'application/octet-stream')
  try {
    if (preparedOf(ready)) await storage.put(previewKey!, ready.cover, 'image/webp')
  } catch (err) {
    await unstore()
    throw err
  }
  // Ready only while its job is still there (deleting the message, the server or the account takes the job first) and its
  // message isn't deleted; whether a scanner's hold can still hold it, read here too, as it is now (sent meanwhile: it
  // can't, so it's refused)
  const result = await db.transaction(async (tx) => {
    const [still] = await tx.select({ id: videoJobs.id }).from(videoJobs).where(and(eq(videoJobs.id, job.id), eq(videoJobs.state, 'preparing'))).for('update').limit(1)
    if (!still) return { gone: true as const }
    const [now] = await tx.select({ a: attachments, deletedAt: messages.deletedAt }).from(attachments).leftJoin(messages, eq(messages.id, attachments.messageId))
      .where(eq(attachments.id, a.id)).for('update', { of: attachments }).limit(1)
    if (!now || now.a.state !== 'preparing') return { gone: true as const }
    if (now.deletedAt) {
      // Its message deleted meanwhile (its files about to go): nothing stored, nobody told
      await tx.update(videoJobs).set({ state: 'failed', error: 'gone', finishedAt: new Date() }).where(eq(videoJobs.id, job.id))
      return { gone: true as const }
    }
    if (verdict === 'hold' && (now.a.messageId || now.a.heldId)) return { refused: true as const }
    const [updated] = await tx.update(attachments).set({ storageKey, previewKey, bytes: ready.bytes, state: null, stateReason: null, ...values, ...(verdict === 'hold' && { scanHold: true }) })
      .where(eq(attachments.id, a.id)).returning()
    await tx.update(videoJobs).set({ state: 'done', finishedAt: new Date() }).where(eq(videoJobs.id, job.id))
    return { row: updated }
  })
  if (!('row' in result)) {
    await unstore()
    if ('refused' in result) throw new FailNow('refused')
    return
  }
  const row = result.row!
  const { describe } = await import('./attachments.js')
  tell(job.ownerId, { kind: 'attachment', id: row.id, state: 'ready', attachment: describe(row) })
  await announceLive(fastify, row.messageId)
}

/** Everyone looking at its message hears of its files, unless it was deleted meanwhile (then there's nothing to hear). */
async function announceLive(fastify: FastifyInstance, messageId: string | null) {
  if (!messageId) return
  const [m] = await fastify.db.select({ deletedAt: messages.deletedAt }).from(messages).where(eq(messages.id, messageId)).limit(1)
  if (!m || m.deletedAt) return
  const { announceFiles } = await import('./posting.js')
  await announceFiles(fastify, messageId)
}

/** Stores a tour's video and poster and makes it the server's tour, the one before it removed. */
async function finishTour(fastify: FastifyInstance, job: VideoJobRow, ready: PreparedVideo | StrippedVideo) {
  // Not one a browser plays: a tour video is never a download (an H.264 with no key frame near its start says so)
  if (!preparedOf(ready)) throw new FailNow(ready.why === 'no-keyframe' ? 'no-keyframe' : 'unreadable')
  if (ready.codec === 'hevc') throw new FailNow('hevc')
  if (ready.durationMs > TOUR_MAX_MS) throw new FailNow('long')
  if (ready.bytes > TOUR_MAX_BYTES) throw new FailNow('too-large')
  const serverId = job.serverId!
  const base = `tours/${serverId}/${randomBytes(16).toString('hex')}`
  const videoKey = `${base}.${ready.kind}`, posterKey = `${base}.webp`
  const unstore = () => Promise.all([fastify.storage.remove(videoKey), fastify.storage.remove(posterKey)]).catch(() => {})
  await fastify.storage.putFile(videoKey, ready.path, VIDEO_TYPES[ready.kind])
  try {
    await fastify.storage.put(posterKey, ready.cover, 'image/webp')
  } catch (err) {
    await unstore()
    throw err
  }
  const values = {
    videoUrl: `/media/${videoKey}`, posterUrl: `/media/${posterKey}`, contentType: VIDEO_TYPES[ready.kind], durationMs: ready.durationMs,
    width: ready.width, height: ready.height, bytes: ready.bytes, codec: ready.codec, fileName: job.fileName, posterAtMs: null, uploadedBy: job.ownerId, createdAt: new Date(),
  }
  let before: ServerTourRow | undefined | null
  try {
    before = await fastify.db.transaction(async (tx) => {
      // Cancelled (its job deleted) or the server gone meanwhile: nothing changes
      const [still] = await tx.select({ id: videoJobs.id }).from(videoJobs).where(and(eq(videoJobs.id, job.id), eq(videoJobs.state, 'preparing'))).for('update').limit(1)
      if (!still) return null
      const [was] = await tx.select().from(serverTours).where(eq(serverTours.serverId, serverId)).for('update').limit(1)
      await tx.insert(serverTours).values({ serverId, ...values }).onConflictDoUpdate({ target: serverTours.serverId, set: values })
      await tx.update(videoJobs).set({ state: 'done', finishedAt: new Date() }).where(eq(videoJobs.id, job.id))
      return was ?? undefined
    })
  } catch (err) {
    await unstore()
    throw err
  }
  if (before === null) { await unstore(); return }
  const { deleteImage } = await import('./media.js')
  if (before) {
    await deleteImage(fastify, before.videoUrl)
    await deleteImage(fastify, before.posterUrl)
  }
  const { auditServer } = await import('./audit.js')
  if (job.ownerId) await auditServer(fastify.db, { actorId: job.ownerId, serverId, category: 'servers', action: 'server.tour', details: { length: tourLength(ready.durationMs), replaced: !!before } })
  tell(job.ownerId, { kind: 'tour', serverId, state: 'ready' })
}

/** Why a video couldn't be prepared, each notice said whole (0.9.20): an attachment's (its file name) and a tour video's */
const FAILED_WORDS: Record<VideoFailReason, [attachment: string, tour: string]> = {
  unreadable: [tk('Your video “{{file}}” couldn’t be prepared: the file may be damaged, or isn’t a kind Slandr can read. Nothing of it was kept. Try sending it again.', FILLED_IN_LATER), tk('A tour video couldn’t be prepared: the file may be damaged, or isn’t a kind Slandr can read. Nothing of it was kept. Add it again in Server settings → Search and sharing.')],
  'cut-off': [tk('Your video “{{file}}” couldn’t be prepared: the server was too busy to finish it, twice. Nothing of it was kept. Try sending it again.', FILLED_IN_LATER), tk('A tour video couldn’t be prepared: the server was too busy to finish it, twice. Nothing of it was kept. Add it again in Server settings → Search and sharing.')],
  'too-large': [tk('Your video “{{file}}” couldn’t be prepared: its copy came out over the size limit. Nothing of it was kept. Try sending it again.', FILLED_IN_LATER), tk('A tour video couldn’t be prepared: its copy came out over the size limit. Nothing of it was kept. Add it again in Server settings → Search and sharing.')],
  refused: [tk('Your video “{{file}}” couldn’t be prepared: it wasn’t accepted there. Nothing of it was kept. Try sending it again.', FILLED_IN_LATER), tk('A tour video couldn’t be prepared: it wasn’t accepted there. Nothing of it was kept. Add it again in Server settings → Search and sharing.')],
  hevc: [tk('Your video “{{file}}” couldn’t be prepared: it’s H.265 (HEVC), which most browsers can’t play. Nothing of it was kept. Try sending it again.', FILLED_IN_LATER), tk('A tour video couldn’t be prepared: it’s H.265 (HEVC), which most browsers can’t play. Nothing of it was kept. Add it again in Server settings → Search and sharing.')],
  long: [tk('Your video “{{file}}” couldn’t be prepared: it’s longer than a tour video can be ({{minutes}} minutes). Nothing of it was kept. Try sending it again.', FILLED_IN_LATER), tk('A tour video couldn’t be prepared: it’s longer than a tour video can be ({{minutes}} minutes). Nothing of it was kept. Add it again in Server settings → Search and sharing.', FILLED_IN_LATER)],
  error: [tk('Your video “{{file}}” couldn’t be prepared: something went wrong on the server. Nothing of it was kept. Try sending it again.', FILLED_IN_LATER), tk('A tour video couldn’t be prepared: something went wrong on the server. Nothing of it was kept. Add it again in Server settings → Search and sharing.')],
  gone: [tk('Your video “{{file}}” couldn’t be prepared: its file was lost (the server stopped while it waited). Nothing of it was kept. Try sending it again.', FILLED_IN_LATER), tk('A tour video couldn’t be prepared: its file was lost (the server stopped while it waited). Nothing of it was kept. Add it again in Server settings → Search and sharing.')],
  'no-keyframe': [tk('Your video “{{file}}” couldn’t be prepared: it can’t be played in a browser as it is (it has no key frame at its start): export it again with keyframes. Nothing of it was kept. Try sending it again.', FILLED_IN_LATER), tk('A tour video couldn’t be prepared: it can’t be played in a browser as it is (it has no key frame at its start): export it again with keyframes. Nothing of it was kept. Add it again in Server settings → Search and sharing.')],
}

/** Marks a job failed: its original deleted, its attachment (or tour) failed, its sender told. */
async function failJob(job: VideoJobRow, reason: VideoFailReason, db: Db | null = app?.db ?? null) {
  await rm(originalPath(job.original), { force: true })
  if (!db) return
  const [still] = await db.update(videoJobs).set({ state: 'failed', error: reason, finishedAt: new Date() })
    .where(and(eq(videoJobs.id, job.id), inArray(videoJobs.state, ['waiting', 'preparing']))).returning({ id: videoJobs.id })
  // Deleted with what it belonged to meanwhile: nobody to tell
  if (!still) return
  if (job.kind === 'attachment') {
    const [row] = await db.update(attachments).set({ state: 'failed', stateReason: reason, width: null, height: null })
      .where(and(eq(attachments.id, job.attachmentId!), eq(attachments.state, 'preparing'))).returning()
    // Its sender told, and its message's viewers, where this runs in the server (not the daily sweep's own run)
    if (!row || !app) return
    const fastify = app
    const { notify } = await import('./reports.js')
    const { describe } = await import('./attachments.js')
    tell(job.ownerId, { kind: 'attachment', id: row.id, state: 'failed', reason, attachment: describe(row) })
    await announceLive(fastify, row.messageId)
    if (job.ownerId) await notify(fastify, job.ownerId, (t) => t(FAILED_WORDS[reason][0], { file: row.filename, minutes: TOUR_MAX_MS / 60_000 }), 'video').catch(() => {})
  } else {
    if (!app) return
    const fastify = app
    const { notify } = await import('./reports.js')
    tell(job.ownerId, { kind: 'tour', serverId: job.serverId!, state: 'failed', reason })
    if (job.ownerId) await notify(fastify, job.ownerId, (t) => t(FAILED_WORDS[reason][1], { minutes: TOUR_MAX_MS / 60_000 }), 'video').catch(() => {})
  }
}

// ------------------------------------------------------------------ gone with what they belong to

/** Stops and removes these jobs: their originals deleted, a running one stopped (in this process), their rows gone. */
async function drop(db: Db, jobs: Pick<VideoJobRow, 'id' | 'original'>[]) {
  if (!jobs.length) return
  for (const j of jobs) running.get(j.id)?.ctrl.abort()
  await db.delete(videoJobs).where(inArray(videoJobs.id, jobs.map((j) => j.id)))
  for (const j of jobs) await rm(originalPath(j.original), { force: true })
}

const live = inArray(videoJobs.state, ['waiting', 'preparing'])
/** Before these attachments go (a deleted message, an upload taken back, a channel or server deleted). */
export async function dropAttachmentJobs(db: Db, attachmentIds: string[]) {
  if (!attachmentIds.length) return
  await drop(db, await db.select({ id: videoJobs.id, original: videoJobs.original }).from(videoJobs).where(and(inArray(videoJobs.attachmentId, attachmentIds), live)))
}
/** These attachments' videos on their way, held, in the transaction that deletes what they belong to (lib/attachments.ts filesGoing)… */
export async function videosOf(tx: Tx, where: SQL) {
  return tx.select({ id: videoJobs.id, original: videoJobs.original }).from(videoJobs)
    .where(and(inArray(videoJobs.attachmentId, tx.select({ id: attachments.id }).from(attachments).where(where)), live)).for('update')
}
/** …and once it has committed: one being prepared in this process stopped, their originals deleted */
export async function stopVideos(jobs: Pick<VideoJobRow, 'id' | 'original'>[]) {
  for (const j of jobs) running.get(j.id)?.ctrl.abort()
  for (const j of jobs) await rm(originalPath(j.original), { force: true })
}
/** A server's tour on its way: cancelled (Search and sharing), or the server deleted. `failed` too: dismissed. */
export async function dropTourJobs(db: Db, serverId: string, { failed = false } = {}) {
  const states = failed ? ['waiting', 'preparing', 'failed'] as const : ['waiting', 'preparing'] as const
  const jobs = await db.select({ id: videoJobs.id, original: videoJobs.original }).from(videoJobs)
    .where(and(eq(videoJobs.serverId, serverId), eq(videoJobs.kind, 'tour'), inArray(videoJobs.state, [...states])))
  await drop(db, jobs)
  return jobs.length
}
/** An account's videos on their way, read before it's deleted (their rows cascade with it). */
export async function videoJobsOf(db: Db, userId: string) {
  return db.select({ id: videoJobs.id, original: videoJobs.original }).from(videoJobs).where(and(eq(videoJobs.ownerId, userId), live))
}
/** …and removed once it's gone: originals deleted, what they'd have filled in marked failed. */
export async function dropAccountJobs(db: Db, jobs: Pick<VideoJobRow, 'id' | 'original'>[]) {
  await drop(db, jobs)
  await settleOrphans(db)
}

/**
 * Attachments still 'preparing' with no job left to finish them (its row and its job are written in one transaction,
 * so there's no moment between them): failed. Returns how many.
 */
async function settleOrphans(db: Db) {
  const rows = (await db.execute<{ id: string; message_id: string | null }>(sql`
    update attachments a set state = 'failed', state_reason = 'gone', width = null, height = null
    where a.state = 'preparing'
      and not exists (select 1 from video_jobs j where j.attachment_id = a.id and j.state in ('waiting', 'preparing'))
    returning a.id, a.message_id`)).rows
  if (app) for (const m of new Set(rows.map((r) => r.message_id).filter((m): m is string => !!m))) await announceLive(app, m).catch(() => {})
  return rows.length
}

/**
 * The daily sweep's part (lib/retention.ts): originals in the queue's folder no job names (a stop between writing one
 * and its row, or a job's row cascaded away with its account or server), attachments left 'preparing' with no job, and
 * finished jobs' records past their week.
 */
export async function sweepVideoQueue(db: Db, log?: FastifyBaseLogger) {
  const named = new Set((await db.select({ original: videoJobs.original }).from(videoJobs).where(live)).map((j) => j.original))
  let originals = 0
  for (const name of await readdir(VIDEO_QUEUE_DIR).catch(() => [] as string[])) {
    // (its own id, .queue-id, is no original)
    if (named.has(name) || name.startsWith('.')) continue
    const at = originalPath(name)
    // A moment old at least: one being written now has no row yet
    const age = Date.now() - ((await stat(at).catch(() => null))?.mtimeMs ?? Date.now())
    if (age < 10 * 60_000) continue
    await rm(at, { recursive: true, force: true }).catch((err) => log?.warn({ err, name }, 'could not delete a video original no job names'))
    originals++
  }
  // …and the work folders of server processes that stopped (a live one's stays), and another queue's jobs a day old whose
  // originals aren't on this disk (a restore, a disk replaced): failed, never left waiting for ever
  await clearVideoWork()
  const stranded = await failStranded(db, '1 day') // i18n-english: an SQL interval
  const stuck = await settleOrphans(db)
  const records = (await db.execute(sql`delete from video_jobs where state in ('done', 'failed') and finished_at < now() - ${KEEP_RECORDS}::interval returning id`)).rows.length
  return { originals, stuck, records, stranded }
}

/** Instance admin → Health's line and Home's card (0.9.19, part twelve). */
export async function videoQueueView(fastify: FastifyInstance) {
  const [r] = (await fastify.db.execute<{ waiting: number; preparing: number; oldest: Date | string | null; bytes: string | null; failed: number }>(sql`
    select count(*) filter (where state = 'waiting')::int as waiting, count(*) filter (where state = 'preparing')::int as preparing,
      min(created_at) filter (where state in ('waiting', 'preparing')) as oldest,
      sum(bytes) filter (where state in ('waiting', 'preparing')) as bytes,
      count(*) filter (where state = 'failed' and finished_at > now() - interval '1 day')::int as failed
    from video_jobs`)).rows
  return {
    waiting: Number(r?.waiting ?? 0), preparing: Number(r?.preparing ?? 0),
    oldestAt: r?.oldest ? new Date(r.oldest).toISOString() : null,
    bytes: Number(r?.bytes ?? 0), capBytes: await capBytes(fastify), lanes: VIDEO_LANES, failedToday: Number(r?.failed ?? 0),
  }
}
