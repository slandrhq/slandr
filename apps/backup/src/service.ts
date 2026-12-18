import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import pg from 'pg'
import { config, VERSION } from './config.js'
import { busyKind, claimJob, db, finishJob, queueScheduled, type Job } from './db.js'
import { deaf, hear, heardAny, listening, readSchedule, settledSchedule } from './schedule.js'
import { removeLeftovers, room, syncBackups } from './folders.js'
import { interrupted, runBackup, runPrune } from './backup.js'
import { randomUUID } from 'node:crypto'
import { mayRun, prepare, published, reconcileOffsite, runNewKey, runScanHostKey, runSetOffsite, runTestOffsite, signedByServer, signOwn } from './offsite.js'

/**
 * The backup service: one process beside the server, with no Docker socket and no way into the host. Every half minute
 * (and at once when the server says NOTIFY instance_jobs) it tells the server it's running (backup_settings: when,
 * its version, the room where backups go, its public keys), queues the nightly backup when its time comes, and takes
 * a queued job of the backup lane: a backup, removing old ones after the Creator lowered how many are kept, or for
 * copies off the machine (offsite.ts) saving where they go, testing it, or reading an SSH server's host key. Every
 * five minutes, and after each job, it brings the list of backups the page reads up to date with deploy/backups.
 *
 * The schedule lives here, not in the host's cron (Debian's cloud images ship without cron; one-click platforms
 * allow no host jobs): the backup runs at its time in UTC, or within the hour after it if the service was down then
 * (an update, a reboot), once a day.
 */

const TICK_MS = 30_000
const SYNC_MS = 5 * 60_000
// A nightly backup missed by more than this (the service was down all that time) waits for the next night
const CATCH_UP_MS = 60 * 60_000

let busy: Promise<unknown> | null = null
let lastSync = 0

export async function serve() {
  console.log(`Slandr's backup service ${VERSION}: backups go to ${config.backupsDir}${config.storageDriver === 'disk' ? `, with the uploads from ${config.uploadsDir}` : ' (the uploads are in S3)'}.`)
  await mkdir(config.stateDir, { recursive: true, mode: 0o700 }).catch(() => {})
  // Its keys for copies off the machine (made the first time, kept in /state), and restic and ssh found
  await prepare()
  await removeLeftovers()
  listen()
  // The server's word of when the schedule was saved, asked for as the listener connects: a moment for it before the
  // first look at the schedule, so a start doesn't hold back what the server signed (schedule.ts)
  for (let i = 0; i < 15 && !(await heardAny()); i++) await new Promise((r) => setTimeout(r, 200))
  const stop = async (signal: string) => {
    console.log(`${signal}: stopping.`)
    if (busy) {
      // A backup in progress ends stopped, nothing of it kept, before the container goes (an update, a restart)
      interrupted.reason = 'The backup service was stopped (a restart or an update) before this finished. Nothing was kept from this run; the backups before it are untouched.'
      await Promise.race([busy, new Promise((r) => setTimeout(r, 8000))])
    }
    process.exit(0)
  }
  process.on('SIGTERM', () => void stop('SIGTERM'))
  process.on('SIGINT', () => void stop('SIGINT'))
  for (;;) {
    await tick()
    await new Promise((r) => { wake = r; setTimeout(r, TICK_MS) })
  }
}

let wake: ((v?: unknown) => void) | null = null

/**
 * NOTIFY instance_jobs: the server queued a job, or said when the schedule was saved. Its own connection, made again if
 * it drops (ended by anyone, the database's role included: what was heard before then no longer counts, schedule.ts).
 */
function listen() {
  const client = new pg.Client({ connectionString: config.databaseUrl })
  let dropped = false
  const again = () => {
    if (dropped) return
    dropped = true
    void deaf()
    client.end().catch(() => {})
    setTimeout(listen, 10_000)
  }
  client.on('error', again)
  client.on('end', again)
  // (the server's word of the schedule is taken in first, in order, and wakes the tick when it's new: schedule.ts)
  client.on('notification', (n) => {
    if (n.payload?.startsWith('schedule ')) void hear(n.payload).then((fresh) => { if (fresh) wake?.() })
    else wake?.()
  })
  client.connect().then(() => client.query('LISTEN instance_jobs')).then(() => listening()).catch(again)
}

let waitingSaid = false

async function tick() {
  try {
    await answer()
    if (waitingSaid) console.log('The server’s tables are there now.')
    waitingSaid = false
  } catch (err) {
    // Before the server's first start (or an update's migrations) the tables aren't there yet: wait for them
    // (42703: a column the server's next migration adds, while an update runs it)
    const missing = ['42P01', '42703'].includes((err as { code?: string }).code ?? '')
    if (missing && !waitingSaid) console.log('Waiting for the server to make its tables (its first start, or an update’s migrations).')
    else if (!missing) console.error(`The backup service couldn’t reach the database: ${err instanceof Error ? err.message : String(err)}`)
    waitingSaid ||= missing
    // Alive all the same while the database answers at all (the healthcheck): migrations can take a while
    if (missing) await alive()
  }
}

async function alive() {
  await writeFile(path.join(config.stateDir, 'alive'), new Date().toISOString()).catch(() => {})
}

// Whether the page's word on copies off the machine has been made to match /state since the service started
let reconciled = false

async function answer() {
  const space = await room().catch(() => null)
  // With its public keys: the one the server seals a bucket's secret to, and its SSH key (null without restic)
  await db().query(
    `update backup_settings set service_seen_at = now(), service_version = $1, disk_free = $2, disk_total = $3,
       service_public_key = $4, service_ssh_key = $5 where id = 1`,
    [VERSION, space?.free ?? null, space?.total ?? null, ...Object.values(await published())])
  await alive()
  if (!reconciled) {
    await reconcileOffsite()
    reconciled = true
  }
  const settings = await readSchedule()
  if (settings.nightly) await schedule(settings.timeUtc, settings.lastScheduledOn)
  if (!busy) {
    const job = await claimJob()
    if (job) {
      busy = run(job).finally(() => { busy = null; lastSync = 0; wake?.() })
      return
    }
  }
  if (!busy && Date.now() - lastSync > SYNC_MS) {
    await removeLeftovers()
    await syncBackups()
    lastSync = Date.now()
  }
}

/** Queue tonight's backup when its time has come (or came within the hour), once a day. */
async function schedule(timeUtc: string, lastOn: string | null) {
  const [h, m] = timeUtc.split(':').map(Number)
  const now = new Date()
  // Today's time, and yesterday's (a time just before midnight, caught up just after it)
  for (const back of [0, 1]) {
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - back, h, m))
    const on = day.toISOString().slice(0, 10)
    if (lastOn !== null && lastOn >= on) continue
    if (now.getTime() < day.getTime() || now.getTime() - day.getTime() > CATCH_UP_MS) continue
    // Signed as the server signs the page's jobs: this service takes no job the link's key didn't sign
    const jobId = randomUUID()
    const id = await queueScheduled('backup-now', await signOwn(jobId, 'backup-now', { scheduled: true }), jobId)
    // An update is under way (it makes a backup of its own first): tried again at the next tick, within the hour
    if (id === 'updating') return
    // Queued, or another backup holds the lane right now (one made at that hour counts as tonight's). Old backups being
    // removed hold it too, but aren't a backup: tried again at the next tick.
    if (!id && (await busyKind()) !== 'backup-now') return
    await db().query(`update backup_settings set last_scheduled_on = $1 where id = 1`, [on])
    console.log(id ? `The nightly backup (${timeUtc} UTC) is queued.` : `The nightly backup (${timeUtc} UTC): another backup is running, so that one counts for tonight.`)
    return
  }
}

// Copies off the machine: what only the server, signing with the link's key, may ask for
const OFFSITE_KINDS = ['set-offsite', 'stop-offsite', 'test-offsite', 'scan-host-key', 'new-offsite-key']

async function run(job: Job) {
  const print = (line: string) => console.log(`[${job.kind} ${job.id.slice(0, 8)}] ${line}`)
  // A job the server didn't sign (someone who can write to the database, but hasn't deploy/.env's secret) is refused.
  // Without the secret here at all, backups still run as before; copies off the machine can't be set up
  const signed = await signedByServer(job)
  if (signed.key ? !signed.ok : OFFSITE_KINDS.includes(job.kind)) {
    const why = signed.key
      ? 'This job isn’t signed by the server, so the backup service refused it. Either deploy/.env’s BETTER_AUTH_SECRET changed and the server hasn’t restarted since (deploy/slandr update restarts both), or something other than Slandr wrote it to the database: look at who can reach Postgres.'
      : 'The backup service can’t read BETTER_AUTH_SECRET in deploy/.env, so it can’t check this came from the server, and refused it. Check deploy/compose.yml mounts deploy/ for the backup service.'
    console.error(`Refused ${job.kind} ${job.id}: ${signed.key ? 'not signed by the server' : 'no BETTER_AUTH_SECRET to check it with'}`)
    await finishJob(job.id, 'failed', { reason: 'unsigned' }, why)
    return
  }
  // Signed, but expired or run before (a finished job put back in the queue): refused too
  if (signed.key) {
    const may = await mayRun(job)
    if (may !== 'ok') {
      console.error(`Refused ${job.kind} ${job.id}: ${may}`)
      await finishJob(job.id, 'failed', { reason: may }, may === 'expired'
        ? 'This job waited longer than ten minutes to be run, so the backup service refused it. Ask again.'
        : 'This job was run before and put back in the queue, so the backup service refused it. Something other than Slandr changed it in the database: look at who can reach Postgres.')
      return
    }
  }
  if (job.kind === 'backup-now') {
    await runBackup(job, { by: job.payload.scheduled ? 'schedule' : 'you', print })
  } else if (job.kind === 'prune') {
    // (a lower number kept, signed, waits for the server's word for it a little: schedule.ts)
    await runPrune(job, (await settledSchedule()).keep, print)
  } else if (job.kind === 'set-offsite' || job.kind === 'stop-offsite') {
    // Where copies off the machine go (or none): tested before anything is kept
    await runSetOffsite(job, print)
  } else if (job.kind === 'new-offsite-key') {
    await runNewKey(job, print)
  } else if (job.kind === 'test-offsite') {
    await runTestOffsite(job, print)
  } else if (job.kind === 'scan-host-key') {
    // The key an SSH server says it has, for the Creator to check before it's pinned
    await runScanHostKey(job, print)
  } else {
    await finishJob(job.id, 'failed', null, `The backup service doesn’t know “${job.kind}”. It may be older than the server: update Slandr.`)
  }
}
