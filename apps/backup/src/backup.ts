import { spawn, type ChildProcess } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { copyFile, lstat, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createGzip } from 'node:zlib'
import { config, VERSION } from './config.js'
import { db, finishJob, notify, report, stopAsked, type Job, type Progress } from './db.js'
import { readSchedule } from './schedule.js'
import { findBackups, giveToOwner, prune, room, size, stampOf, syncBackups } from './folders.js'
import { copyOff, readOffsite, tools, type CopyResult } from './offsite.js'

/**
 * One backup, the same folder deploy/backup.sh made before this service: the database (pg_dump, custom format, the
 * Postgres image's own client so its version always matches), the uploads (tar, gzipped; with the disk driver, without
 * archives waiting for an import or half-written files), deploy/.env and VERSION, written into <name>.partial and
 * renamed when whole. Then the oldest beyond the number kept are removed. Twice the last backup's size must be free
 * first: a backup that filled the disk would stop Postgres and everything with it.
 *
 * Then, when copies off the machine are set up, a copy is sent with restic (offsite.ts); the backup on the machine is
 * whole whatever happens to the copy, and the job ends done, saying whether the copy went.
 *
 * Its progress, log and heartbeat go to its job's row; each change is announced (NOTIFY instance_job_updated) at most
 * once a second. It looks for a stop between files and every couple of seconds while pg_dump runs: stopped, nothing of
 * the run is kept and the backups before it are untouched.
 */

/** Why it failed, in a word the page and Home's card can say: 'room' is "not enough room". */
type Reason = 'room' | 'database' | 'uploads' | 'env' | 'stopped'
class Failed extends Error {
  constructor(readonly reason: Reason, message: string) { super(message) }
}

const HEARTBEAT_MS = 10_000
const STOPPED = 'Stopped before it finished. Nothing was kept from this run; the backups before it are untouched.'
const FILLED = 'The disk filled while the backup was written, so nothing was kept from this run; the backups before it are untouched. Make room (keep fewer, or clean up in Control panel → Storage), then back up again.'
const isFull = (err: unknown) => (err as { code?: string } | null)?.code === 'ENOSPC'

export interface RunOptions {
  /**
   * How many to keep after this one, this time only (the command line's --keep); otherwise the settings' number as it
   * is when this one ends, so a number lowered on the page while it ran is the one kept
   */
  keep?: number
  /** Who asked, for the first line of its log */
  by: 'you' | 'schedule' | 'command line'
  /** Each line of its log, also printed (the command line shows them as they come) */
  print?: (line: string) => void
}

/** The job's own end, when the service is asked to stop mid-backup (an update, a restart). */
export const interrupted = { reason: '' }

const utc = (d = new Date()) => `${d.toISOString().slice(0, 19).replace('T', ' ')} UTC`

export async function runBackup(job: Job, options: RunOptions) {
  const started = Date.now()
  const children = new Set<ChildProcess>()
  let lost = false
  const say = async (line: string) => {
    options.print?.(line)
    if (!(await report(job.id, undefined, line))) lost = true
  }
  // Progress written at most once a second (the heartbeat goes with it), and announced with it
  let lastSent = 0
  let pending: Progress | null = null
  const progress = async (p: Progress, now = false) => {
    pending = p
    if (!now && Date.now() - lastSent < 1000) return
    lastSent = Date.now()
    pending = null
    if (!(await report(job.id, p))) lost = true
    await notify(job.id).catch(() => {})
  }
  const beat = setInterval(() => {
    report(job.id, pending ?? undefined).then((ok) => { if (!ok) lost = true }).catch(() => {})
  }, HEARTBEAT_MS)
  // A stop asked for while a child runs: it's killed, and the run ends at its next look
  let stopSeen = false
  const watch = setInterval(() => {
    stopAsked(job.id).then((stop) => {
      if (stop || interrupted.reason) {
        stopSeen = true
        for (const c of children) c.kill('SIGTERM')
      }
    }).catch(() => {})
  }, 2000)
  const checkStop = async () => {
    if (interrupted.reason) throw new Failed('stopped', interrupted.reason)
    if (lost || (await stopAsked(job.id))) throw new Failed('stopped', STOPPED)
  }

  // Named by the second it starts; one already made in that second (the command line's, say) and this waits for the next
  let stamp = stampOf(new Date())
  while (await exists(path.join(config.backupsDir, stamp)) || await exists(path.join(config.backupsDir, `${stamp}.partial`))) {
    await new Promise((r) => setTimeout(r, 1000))
    stamp = stampOf(new Date())
  }
  const dir = path.join(config.backupsDir, stamp)
  const work = `${dir}.partial`
  const steps: NonNullable<Progress['steps']> = []
  try {
    await say(`${utc()}  backup ${stamp} started ${options.by === 'you' ? 'from the Control panel' : options.by === 'schedule' ? 'by the nightly schedule' : 'from the command line'}, keeping ${options.keep ?? (await readSchedule()).keep}`)

    // Room for it first: twice the last backup, where backups go
    const before = await findBackups()
    const last = [...before].reverse().find((b) => b.complete)
    const space = await room()
    if (last) {
      await say(`free space ${size(space.free)} · the last backup ${size(last.bytes)}`)
      if (space.free < last.bytes * 2) {
        await say(`refused: needs ${size(last.bytes * 2)} free (twice the last backup)`)
        await say(`nothing was written; the ${before.length === 1 ? 'one backup' : `${before.length} backups`} kept ${before.length === 1 ? 'is' : 'are'} untouched`)
        throw new Failed('room', `It didn’t start: the disk has ${size(space.free)} free, and a backup needs twice the last one’s size (${size(last.bytes * 2)}), so it can’t fill the disk halfway through.`)
      }
    } else {
      // The first: nothing to go by but what it packs, the database and the uploads as they are (both shrink when
      // packed, so this asks for more than it takes)
      const estimate = (await databaseSize()) + (config.storageDriver === 'disk' ? await uploadsSize(config.uploadsDir) : 0)
      await say(`free space ${size(space.free)} · the first backup here; the database and uploads are ${size(estimate)} before they're packed`)
      if (space.free < estimate) {
        await say(`refused: needs up to ${size(estimate)} free`)
        throw new Failed('room', `It didn’t start: the disk has ${size(space.free)} free, and the database and uploads come to ${size(estimate)} before they’re packed, so the first backup could fill the disk.`)
      }
    }

    await mkdir(work, { mode: 0o700 })

    // 1. The database
    await progress({ step: 'database', bytes: 0, steps }, true)
    const dbStart = Date.now()
    const dumped = await dumpDatabase(path.join(work, 'database.dump'), children, (bytes) => progress({ step: 'database', bytes, steps }))
    await checkStop()
    steps.push({ step: 'database', bytes: dumped, seconds: Math.round((Date.now() - dbStart) / 1000) })
    await say(`the database: ${size(dumped)} in ${seconds(Date.now() - dbStart)}`)

    // 2. The uploads
    let uploadsBytes: number | null = null
    if (config.storageDriver === 'disk') {
      const upStart = Date.now()
      const total = await uploadsSize(config.uploadsDir)
      await progress({ step: 'uploads', done: 0, total, percent: 0, steps }, true)
      uploadsBytes = await packUploads(path.join(work, 'uploads.tar.gz'), total, children, async (done) => {
        const elapsed = (Date.now() - upStart) / 1000
        const left = done > 0 && elapsed >= 3 ? Math.round((total - done) / (done / elapsed)) : undefined
        await progress({ step: 'uploads', done, total, percent: total ? Math.min(99, Math.round(done / total * 100)) : 0, ...(left !== undefined && { secondsLeft: left }), steps })
      }, say)
      await checkStop()
      steps.push({ step: 'uploads', bytes: uploadsBytes, seconds: Math.round((Date.now() - upStart) / 1000) })
      await say(`the uploads: ${size(total)} packed into ${size(uploadsBytes)} in ${seconds(Date.now() - upStart)}`)
    } else {
      await say('the uploads are in an S3 bucket: back that up with your storage provider’s tools')
    }

    // 3. The settings, and which version made it
    await progress({ step: 'finishing', steps }, true)
    // deploy/.env's secrets unlock the rest: a backup without them is only whole when there's no .env to read at all
    // (a platform that keeps the settings elsewhere); one this service can't read is a failure, not a quieter backup
    let hasEnv = true
    try {
      await copyFile(config.envFile, path.join(work, 'env'))
    } catch (err) {
      const code = (err as { code?: string }).code
      if (code === 'ENOSPC') throw err
      if (code !== 'ENOENT') throw new Failed('env', `deploy/.env couldn’t be read (${code ?? 'an error'}), and a backup without its secrets can’t be restored. Check the backup service mounts deploy/ (deploy/compose.yml), then back up again.`)
      hasEnv = false
      await say('there’s no deploy/.env where this service reads it, so it isn’t in this backup: keep a copy of your settings yourself')
    }
    await writeFile(path.join(work, 'VERSION'), `Slandr ${VERSION}, backed up ${stamp}\n`, { mode: 0o600 })
    await checkStop()
    // Given to the owner of deploy/backups before it gets its name, so a finished backup is never root's
    const given = await giveToOwner(work)
    if (given !== true) await say(`couldn’t give it to the owner of deploy/backups (${given}); it belongs to the backup service’s user`)
    await rename(work, dir)
    const secondsTaken = Math.round((Date.now() - started) / 1000)

    // The oldest beyond the number kept
    const removed = await prune(options.keep ?? (await readSchedule()).keep, say)
    const found = await syncBackups({ stamp, jobId: job.id, seconds: secondsTaken })
    const mine = found.find((f) => f.stamp === stamp)
    await say(`backed up to deploy/backups/${stamp} (${size(mine?.bytes ?? 0)}) in ${seconds(secondsTaken * 1000)}`)

    // 4. A copy off the machine, when it's set up (offsite.ts): only what changed is sent. The backup here is whole
    // whatever happens to the copy; a copy that failed says why, on the page and on Home's card
    let offsite: CopyResult | null = null
    if (tools.restic && (await readOffsite())) {
      await progress({ step: 'offsite', percent: 0, steps }, true)
      offsite = await copyOff(stamp, dir, {
        children, say,
        stopping: () => stopSeen || !!interrupted.reason || lost,
        onProgress: (p) => { progress({ step: 'offsite', ...p, steps }).catch(() => {}) },
      })
      if (offsite?.ok) steps.push({ step: 'offsite', bytes: offsite.bytes ?? 0, seconds: offsite.seconds })
      await progress({ step: 'offsite', percent: 100, steps }, true)
    }
    await finishJob(job.id, 'done', {
      stamp, bytes: mine?.bytes ?? 0, databaseBytes: dumped, uploadsBytes, hasEnv, seconds: secondsTaken, removed, kept: found.length,
      ...(offsite && { offsite: { ok: offsite.ok, bytes: offsite.bytes, seconds: offsite.seconds, reason: offsite.reason, message: offsite.message } }),
    }, null)
    return true
  } catch (err) {
    for (const c of children) c.kill('SIGTERM')
    await rm(work, { recursive: true, force: true }).catch(() => {})
    let failed = err instanceof Failed ? err : isFull(err) ? new Failed('room', FILLED) : new Failed('database', `It stopped with an error: ${err instanceof Error ? err.message : String(err)}`)
    if (!(err instanceof Failed)) await say(`error: ${isFull(err) ? 'no space left on the disk' : failed.message}`).catch(() => {})
    // pg_dump or tar killed because a stop was asked for: it stopped, it didn't fail
    if (failed.reason === 'database' || failed.reason === 'uploads') {
      if (interrupted.reason) failed = new Failed('stopped', interrupted.reason)
      else if (lost || (await stopAsked(job.id).catch(() => false))) failed = new Failed('stopped', STOPPED)
    }
    await finishJob(job.id, failed.reason === 'stopped' ? 'stopped' : 'failed', { reason: failed.reason }, failed.message).catch(() => {})
    options.print?.(failed.message)
    return false
  } finally {
    clearInterval(beat)
    clearInterval(watch)
  }
}

/** Remove the oldest beyond the number kept, by itself (the Creator lowered it): a job of its own. */
export async function runPrune(job: Job, keep: number, print?: (line: string) => void) {
  const say = async (line: string) => { print?.(line); await report(job.id, undefined, line) }
  try {
    await say(`${utc()}  keeping the newest ${keep}`)
    const removed = await prune(keep, say)
    const found = await syncBackups()
    if (!removed.length) await say('nothing to remove')
    await finishJob(job.id, 'done', { removed, kept: found.length }, null)
  } catch (err) {
    await finishJob(job.id, 'failed', null, `Old backups couldn’t be removed: ${err instanceof Error ? err.message : String(err)}`)
  }
}

const exists = (p: string) => lstat(p).then(() => true, () => false)

const seconds = (ms: number) => {
  const s = Math.round(ms / 1000)
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`
}

/** The connection's parts for pg_dump, by environment (the password never on its command line). */
function pgEnv() {
  const url = new URL(config.databaseUrl)
  return {
    ...process.env,
    PGHOST: url.hostname, PGPORT: url.port || '5432', PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: decodeURIComponent(url.pathname.replace(/^\//, '')),
  }
}

/** The last lines a program wrote to stderr, for the log. */
function tail(chunks: string[]) {
  return chunks.join('').trim().split('\n').slice(-3).join(' ').slice(0, 400)
}

/**
 * The whole database but two tables' rows: the jobs (this backup's own among them, running when it was dumped: a
 * restore would bring it back holding the lane) and the list of backups (the folders on the machine at the time, which
 * the service lists again from the folder as it starts). Both are the machine's running state, not the community's;
 * their tables are kept, empty.
 */
async function dumpDatabase(file: string, children: Set<ChildProcess>, onBytes: (bytes: number) => Promise<void>) {
  const child = spawn('pg_dump', ['--format=custom', '--no-password', '--exclude-table-data=instance_jobs', '--exclude-table-data=instance_backups'],
    { env: pgEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
  children.add(child)
  const errors: string[] = []
  child.stderr.setEncoding('utf8').on('data', (d: string) => errors.push(d))
  let bytes = 0
  const counter = new Transform({
    transform(chunk: Buffer, _enc, done) { bytes += chunk.length; onBytes(bytes).catch(() => {}); done(null, chunk) },
  })
  const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)))
  // A write that failed (the disk filling) is the answer, whatever pg_dump's exit says after its pipe closed
  let wrote: unknown = null
  try {
    await pipeline(child.stdout, counter, createWriteStream(file, { mode: 0o600 }))
  } catch (err) { wrote = err }
  const code = await exited
  children.delete(child)
  if (isFull(wrote)) throw new Failed('room', FILLED)
  if (code !== 0) {
    const said = tail(errors)
    // pg_dump refuses a newer server: the backup image moves with the database's (both postgres:16)
    const mismatch = /server version mismatch/i.test(said) ? ' The backup service’s pg_dump is older than the database: update Slandr so the two move together.' : ''
    throw new Failed('database', `The database couldn’t be read${said ? `: ${said}` : child.killed ? ' (stopped)' : ''}.${mismatch}`)
  }
  if (wrote) throw new Failed('database', `The database’s dump couldn’t be written: ${wrote instanceof Error ? wrote.message : String(wrote)}.`)
  return bytes
}

/** The database's size as Postgres counts it, for the first backup's room check. */
async function databaseSize() {
  const { rows } = await db().query(`select pg_database_size(current_database())::bigint as bytes`)
  return Number(rows[0]?.bytes ?? 0)
}

/**
 * What's to pack: every upload but archives waiting for an import (.imports), videos being worked on (.video, 0.9.18:
 * originals with their metadata still in, there for moments) and half-written files (*.tmp).
 */
async function uploadsSize(dir: string): Promise<number> {
  let total = 0
  const walk = async (d: string, top: boolean) => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (top && (e.name === '.imports' || e.name === '.video')) continue
      const p = path.join(d, e.name)
      if (e.isDirectory()) await walk(p, false)
      else if (e.isFile() && !e.name.endsWith('.tmp')) total += (await lstat(p).catch(() => null))?.size ?? 0
    }
  }
  await walk(dir, true)
  return total
}

/**
 * tar of the uploads (as deploy/backup.sh made it: `-C <uploads> … .`, so restore.sh unpacks it in place), counted as
 * it goes for the progress, gzipped here. GNU tar's "file changed as we read it" (exit 1: an upload arrived or went
 * while it was packed) keeps the backup, with a line; anything worse fails it.
 */
async function packUploads(file: string, total: number, children: Set<ChildProcess>, onDone: (done: number) => Promise<void>, say: (line: string) => Promise<void>) {
  const child = spawn('tar', ['-C', config.uploadsDir, '--exclude=./.imports', '--exclude=./.video', '--exclude=*.tmp', '-cf', '-', '.'], { stdio: ['ignore', 'pipe', 'pipe'] })
  children.add(child)
  const errors: string[] = []
  child.stderr.setEncoding('utf8').on('data', (d: string) => errors.push(d))
  let done = 0
  let written = 0
  const counter = new Transform({
    transform(chunk: Buffer, _enc, cb) { done += chunk.length; onDone(Math.min(done, total)).catch(() => {}); cb(null, chunk) },
  })
  const sizer = new Transform({ transform(chunk: Buffer, _enc, cb) { written += chunk.length; cb(null, chunk) } })
  const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)))
  // A write that failed (the disk filling as the last of the gzip went out) is the answer: a short file is no backup
  let wrote: unknown = null
  try {
    await pipeline(child.stdout, counter, createGzip(), sizer, createWriteStream(file, { mode: 0o600 }))
  } catch (err) { wrote = err }
  const code = await exited
  children.delete(child)
  if (isFull(wrote)) throw new Failed('room', FILLED)
  if (wrote && (code === 0 || code === 1)) throw new Failed('uploads', `The uploads couldn’t be written: ${wrote instanceof Error ? wrote.message : String(wrote)}.`)
  if (code === 1) await say(`some files changed while they were packed; the backup has them as they were then (${tail(errors)})`)
  else if (code !== 0) throw new Failed('uploads', `The uploads couldn’t be packed${errors.length ? `: ${tail(errors)}` : child.killed ? ' (stopped)' : ''}.`)
  return written
}
