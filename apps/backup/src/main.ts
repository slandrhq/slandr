import { stat } from 'node:fs/promises'
import path from 'node:path'
import { config } from './config.js'
import { closeDb, db, LaneBusy, readSettings, startJob } from './db.js'
import { link } from './offsite.js'
import { readSchedule, signRow, vouch } from './schedule.js'
import { interrupted, runBackup } from './backup.js'
import { serve } from './service.js'

/**
 * Slandr's backup service, and its commands (in the container: `slandr-backup <command>`; deploy/backup.sh runs them
 * through `docker compose exec`):
 *   slandr-backup run                  the service (the container's own command)
 *   slandr-backup now [--wait] [--keep N]
 *                                      back up now and wait for it, its log printed as it goes (exit 1 if it failed);
 *                                      --wait first waits for a backup already running (half an hour at most), as
 *                                      deploy/backup.sh and an update do; --keep keeps N (1 to 90) after this one
 *                                      instead of the page's number, this time only
 *   slandr-backup schedule             whether the nightly backup is on, and its time (UTC)
 *   slandr-backup schedule on [--at HH:MM] | off
 *   slandr-backup health               the container's healthcheck: it answered the database in the last 90 seconds
 */

const [command = 'run', ...args] = process.argv.slice(2)
const option = (name: string) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

async function now() {
  const keepArg = option('--keep')
  if (keepArg !== undefined && !(/^[1-9]\d?$/.test(keepArg) && Number(keepArg) <= 90)) {
    console.error('--keep takes how many backups to keep, 1 to 90.')
    return 1
  }
  const keep = keepArg ? Number(keepArg) : undefined
  // Ctrl-C, or the command's own container stopping: the backup ends stopped, nothing of it kept
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => { interrupted.reason = 'Stopped from the command line before it finished. Nothing was kept from this run; the backups before it are untouched.' })
  }
  const wait = args.includes('--wait')
  const until = Date.now() + WAIT_MS
  let said = false
  for (;;) {
    try {
      const job = await startJob('backup-now', { from: 'command line', ...(keep && { keep }) })
      return (await runBackup(job, { keep, by: 'command line', print: (line) => console.log(line) })) ? 0 : 1
    } catch (err) {
      if (!(err instanceof LaneBusy)) throw err
      const since = err.startedAt ? ` (started ${err.startedAt.toISOString().slice(11, 16)} UTC)` : ''
      if (!wait) {
        console.error(`Another backup is running${since}. Wait for it to finish (Control panel → Backups shows it), then run this again.`)
        return 1
      }
      if (Date.now() > until) {
        console.error(`Another backup has been running for over half an hour${since}. Look at Control panel → Backups (or deploy/slandr logs backup), then run this again.`)
        return 1
      }
      if (!said) console.log(`Waiting for the backup running now${since} to finish…`)
      said = true
      if (interrupted.reason) return 1
      await new Promise((r) => setTimeout(r, 5000))
    }
  }
}

// How long `now --wait` waits for the lane
const WAIT_MS = 30 * 60_000

async function schedule() {
  const [turn] = args
  if (turn === 'on' || turn === 'off') {
    const at = option('--at')
    if (at !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) {
      console.error('--at takes a time in UTC, like 03:15.')
      return 1
    }
    const before = await readSettings()
    const time = at ?? before.timeUtc
    // Turned on or moved: from its next time, never at once for a time already past today (as the page saves it), so
    // an update that just made its backup doesn't make another
    const moved = turn === 'on' && (!before.nightly || time !== before.timeUtc)
    // A person on the machine: signed here with deploy/.env's secret, as the server signs the page's save, when the row
    // was signed before (an unsigned number kept stays unsigned: only Instance admin's save signs it again)
    const signed = (await readSchedule()).signed
    await db().query(
      `update backup_settings set nightly = $1, time_utc = $2::text, updated_at = now(), schedule_saved_at = $4,
         last_scheduled_on = case when $3 and (now() at time zone 'utc')::time >= $2::text::time then (now() at time zone 'utc')::date else last_scheduled_on end
       where id = 1`,
      [turn === 'on', time, moved, new Date()])
    const key = await link()
    if (signed && key && await signRow(key, await readSettings())) await vouch((await readSettings()).savedAt)
  } else if (turn !== undefined) {
    console.error('slandr-backup schedule [on [--at HH:MM] | off]')
    return 1
  }
  const s = await readSchedule()
  const kept = s.keep === s.keepAsked ? `${s.keep}` : `${s.keep} (the settings ask for ${s.keepAsked}, but the server didn’t sign that)`
  console.log(s.nightly ? `on ${s.timeUtc} UTC, keeping ${kept}` : `off (keeping ${kept})`)
  return 0
}

async function health() {
  const at = await stat(path.join(config.stateDir, 'alive')).then((s) => s.mtimeMs, () => 0)
  if (Date.now() - at < 90_000) return 0
  console.error(`No word from the database since ${at ? new Date(at).toISOString() : 'the service started'}.`)
  return 1
}

const commands: Record<string, () => Promise<number | void>> = { run: serve, now, schedule, health }
const chosen = commands[command]
if (!chosen) {
  console.error(`Unknown command: ${command} (run, now, schedule, health)`)
  process.exit(2)
}
chosen().then(
  async (code) => { await closeDb(); process.exit(code ?? 0) },
  async (err) => { console.error(err instanceof Error ? err.message : String(err)); await closeDb(); process.exit(1) },
)
