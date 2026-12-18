import { chown, lstat, readFile, readdir, rm, stat, statfs } from 'node:fs/promises'
import path from 'node:path'
import { config } from './config.js'
import { db } from './db.js'

/**
 * deploy/backups as the container sees it (/backups). Each backup is a folder named by when it was made, in UTC
 * (2026-10-17T031500Z), holding exactly what deploy/restore.sh reads: database.dump (pg_dump's custom format),
 * uploads.tar.gz (with the disk driver), env (deploy/.env) and VERSION. A backup is written into <name>.partial and
 * renamed when it's whole, so a folder with the plain name is always a finished one. deploy/backup.sh makes the same
 * folders (it hands the work to this service when the service runs), so both are listed and kept the same way.
 */

export const STAMP = /^\d{4}-\d{2}-\d{2}T\d{6}Z$/

/** "2026-10-17T031500Z" for a time */
export const stampOf = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/^(\d{4})(\d{2})(\d{2})T(\d{6})\.\d+Z$/, '$1-$2-$3T$4Z')
/** The time a stamp names */
export const timeOf = (stamp: string) => new Date(stamp.replace(/^(\d{4}-\d{2}-\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1T$2:$3:$4Z'))

/** "6.8 GB", "220 MB": the page's way of saying a size (the client's storageSize) */
export function size(bytes: number) {
  const GB = 1024 ** 3, MB = 1024 ** 2
  if (bytes >= 100 * GB) return `${Math.round(bytes / GB).toLocaleString('en')} GB`
  if (bytes >= GB) return `${(bytes / GB).toFixed(1).replace(/\.0$/, '')} GB`
  if (bytes >= MB) return `${Math.round(bytes / MB)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

/** Every file's bytes under a folder (links not followed). */
export async function bytesUnder(dir: string): Promise<number> {
  let total = 0
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) total += await bytesUnder(p)
    else if (entry.isFile()) total += (await lstat(p).catch(() => null))?.size ?? 0
  }
  return total
}

export interface Found {
  stamp: string; bytes: number; databaseBytes: number | null; uploadsBytes: number | null
  hasEnv: boolean; complete: boolean; version: string | null
}

const fileSize = async (p: string) => (await stat(p).catch(() => null))?.size ?? null

/** The finished backups in deploy/backups, oldest first. */
export async function findBackups(): Promise<Found[]> {
  const names = (await readdir(config.backupsDir, { withFileTypes: true }).catch(() => []))
    .filter((e) => e.isDirectory() && STAMP.test(e.name)).map((e) => e.name).sort()
  const found: Found[] = []
  for (const stamp of names) {
    const dir = path.join(config.backupsDir, stamp)
    const databaseBytes = await fileSize(path.join(dir, 'database.dump'))
    const versionText = await readFile(path.join(dir, 'VERSION'), 'utf8').catch(() => null)
    found.push({
      stamp, bytes: await bytesUnder(dir), databaseBytes,
      uploadsBytes: await fileSize(path.join(dir, 'uploads.tar.gz')),
      hasEnv: (await fileSize(path.join(dir, 'env'))) !== null,
      complete: databaseBytes !== null && versionText !== null,
      // "Slandr 0.9.18, backed up 2026-10-17T031500Z"
      version: versionText?.match(/^Slandr (\S+?),/)?.[1] ?? null,
    })
  }
  return found
}

/**
 * The list the page reads (instance_backups), made to match the folder: a folder found is added or brought up to date
 * (what made it, when known, kept), a row whose folder is gone removed. `made` names the job and seconds of one just made.
 */
export async function syncBackups(made?: { stamp: string; jobId: string; seconds: number }) {
  const found = await findBackups()
  const client = await db().connect()
  try {
    await client.query('begin')
    for (const f of found) {
      const ours = made?.stamp === f.stamp
      await client.query(
        `insert into instance_backups (stamp, bytes, database_bytes, uploads_bytes, has_env, complete, version, job_id, seconds, created_at, seen_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())
         on conflict (stamp) do update set bytes = excluded.bytes, database_bytes = excluded.database_bytes, uploads_bytes = excluded.uploads_bytes,
           has_env = excluded.has_env, complete = excluded.complete, version = excluded.version, seen_at = now(),
           job_id = coalesce(excluded.job_id, instance_backups.job_id), seconds = coalesce(excluded.seconds, instance_backups.seconds)`,
        [f.stamp, f.bytes, f.databaseBytes, f.uploadsBytes, f.hasEnv, f.complete, f.version, ours ? made.jobId : null, ours ? made.seconds : null, timeOf(f.stamp)])
    }
    await client.query(`delete from instance_backups where not (stamp = any($1::text[]))`, [found.map((f) => f.stamp)])
    await client.query('commit')
  } catch (err) {
    await client.query('rollback').catch(() => {})
    throw err
  } finally {
    client.release()
  }
  return found
}

/** Free and total bytes where backups go. */
export async function room() {
  const s = await statfs(config.backupsDir)
  return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }
}

/** Keep the newest `keep` backups; the older ones are removed. Returns the names removed. */
export async function prune(keep: number, say: (line: string) => Promise<void>) {
  const all = (await readdir(config.backupsDir, { withFileTypes: true }).catch(() => []))
    .filter((e) => e.isDirectory() && STAMP.test(e.name)).map((e) => e.name).sort()
  const old = all.slice(0, Math.max(0, all.length - keep))
  for (const stamp of old) {
    await rm(path.join(config.backupsDir, stamp), { recursive: true, force: true })
    await say(`removed the old backup ${stamp}`)
  }
  return old
}

/**
 * A half-written backup left by a run that was cut off (the container killed mid-backup): removed once it's six hours
 * old, so one being written right now by deploy/backup.sh (when the service was down) is never touched.
 */
export async function removeLeftovers() {
  for (const e of await readdir(config.backupsDir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || !e.name.endsWith('.partial') || !STAMP.test(e.name.slice(0, -'.partial'.length))) continue
    const p = path.join(config.backupsDir, e.name)
    const at = (await stat(p).catch(() => null))?.mtimeMs ?? Date.now()
    if (Date.now() - at > 6 * 3600_000) {
      await rm(p, { recursive: true, force: true })
      console.log(`Removed ${e.name}, a backup cut off before it finished.`)
    }
  }
}

/**
 * Give a backup to whoever owns deploy/backups (the deploying user, on a machine set up by the guide): this
 * runs as root to read deploy/.env and the uploads, and deploy/backup.sh, deploy/restore.sh and the person at the
 * machine must be able to read and remove what it wrote.
 */
export async function giveToOwner(dir: string): Promise<true | string> {
  try {
    const owner = await stat(config.backupsDir)
    if (owner.uid === process.getuid?.() && owner.gid === process.getgid?.()) return true
    const walk = async (p: string) => {
      await chown(p, owner.uid, owner.gid)
      if ((await lstat(p)).isDirectory()) for (const name of await readdir(p)) await walk(path.join(p, name))
    }
    await walk(dir)
    return true
  } catch (err) {
    // Rootless Docker, a network share: the backup is whole all the same, only its owner differs (said in its log)
    return (err as { code?: string }).code ?? (err instanceof Error ? err.message : String(err))
  }
}
