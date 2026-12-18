import type { FastifyInstance } from 'fastify'
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { tk, BACKUP_STALE_DAYS, type BackupFailure, type BackupItemView, type BackupOrigin, type BackupScheduleInput, type BackupsView, type HealthRow, type JobView, type OffsiteFailure, type OffsiteView } from '@slandr/shared'
import { backupSettings, instanceBackups, instanceJobs, user, type InstanceJob, type getDb } from '../db/index.js'
import { config } from '../config.js'
import { signingSecrets } from './secrets.js'
import { getInstanceSettings, instanceName } from './instance.js'
import { backupSettingsNudged, jobFinished, jobView, requestStop } from './jobs.js'
import { composeEmail, EmailOffError, sendEmail } from './mailer.js'
import { checkedPublic, linkKey, ownSavedSigned, replaySigned, scheduleSigned, signSaved, signSchedule, type ScheduleSigned } from './seal.js'
import { creators } from './mailServer.js'
import { nightlyFromEnv } from './nightlyFromEnv.js'
import { Refusal, languageOf, emailDateLocale, tFor } from './i18n.js'

type Db = ReturnType<typeof getDb>

/**
 * Backups (0.9.18, Instance admin → Backups, the Creator's alone). The backup container (apps/backup) does the work:
 * the server can't see deploy/backups, and has no Docker socket or host access to make a backup with. What the server
 * does is read what the container reports (backup_settings: that it's running, the room where backups go;
 * instance_backups: the folders it found), queue what the page asks for in the `backup` lane (lib/jobs.ts: a backup
 * now, or removing old ones after the number kept was lowered), and keep the schedule's settings, which the container
 * reads every half minute. Restoring stays on the command line (it stops this server): the page shows the command.
 *
 * Copies off the machine (restic to a bucket or over SSH) are the container's too (apps/backup/src/offsite.ts): it holds
 * where they go, their credentials and the repository's password in its own /state. The server passes on what the page
 * asks (a bucket's secret sealed to the container's key, lib/seal.ts), waits for the container's test, and shows the
 * new repository's password once, from a reply sealed to a key this request held in memory alone.
 */

/** The container reports every half minute: three missed and it isn't running. */
const SERVICE_FRESH_MS = 90_000
// …and gone quiet this long, Home's card says so
const SERVICE_GONE_MS = 10 * 60_000
const DAY = 86_400_000

/** A job's start, from its payload (the browser never sees a payload): the page, the schedule or the command line. */
const originOf = (payload: Record<string, unknown>): BackupOrigin => (payload.scheduled ? 'schedule' : payload.from === 'command line' ? 'command line' : 'page')

/** The one settings row (migration 0106 makes it; made again here if someone deleted it). */
export async function readBackupSettings(db: Db) {
  const [row] = await db.select().from(backupSettings).where(eq(backupSettings.id, 1)).limit(1)
  if (row) return row
  await db.insert(backupSettings).values({ id: 1 }).onConflictDoNothing()
  return (await db.select().from(backupSettings).where(eq(backupSettings.id, 1)).limit(1))[0]!
}

export const serviceRunning = (seenAt: Date | null) => !!seenAt && Date.now() - seenAt.getTime() < SERVICE_FRESH_MS

const iso = (d: Date) => d.toISOString()

/** A backup job with who asked, as the page sees it, and how it was started. */
async function backupJobs(db: Db, where: ReturnType<typeof and>, limit = 1) {
  const rows = await db.select({ job: instanceJobs, name: user.name }).from(instanceJobs)
    .leftJoin(user, eq(user.id, instanceJobs.requestedBy))
    .where(and(eq(instanceJobs.lane, 'backup'), eq(instanceJobs.kind, 'backup-now'), where))
    .orderBy(desc(instanceJobs.createdAt)).limit(limit)
  return rows.map((r) => ({ ...jobView(r.job, { name: r.name }), origin: originOf(r.job.payload) }))
}

/** Why a failed job failed, in a word (its result's reason, written by the container). */
const reasonOf = (job: JobView): BackupFailure => {
  const r = job.result?.reason
  return r === 'room' || r === 'database' || r === 'uploads' || r === 'env' || r === 'stopped' ? r : job.status === 'stopped' ? 'stopped' : null
}

/**
 * The last backup that didn't happen, when it's newer than the newest backup on the machine: a job that failed, or one
 * cut off before it finished (the container stopped or restarted under it) that nobody asked to stop.
 */
async function lastFailure(db: Db, newest: Date | null) {
  const [job] = await backupJobs(db, and(
    or(eq(instanceJobs.status, 'failed'), and(eq(instanceJobs.status, 'stopped'), isNull(instanceJobs.stopRequestedAt))),
    // Started after the newest backup was made: a later failure's folder doesn't exist, one cut off while its own
    // folder was being renamed into place does, and that one counts as made
    newest ? sql`coalesce(${instanceJobs.startedAt}, ${instanceJobs.createdAt}) > ${newest}` : undefined,
  ))
  if (!job) return null
  // A backup finished after it (by deploy/backup.sh's own way, say) answers it
  const [later] = await db.select({ id: instanceJobs.id }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'backup'), eq(instanceJobs.kind, 'backup-now'), eq(instanceJobs.status, 'done'), sql`${instanceJobs.createdAt} > ${new Date(job.createdAt)}`)).limit(1)
  return later ? null : { ...job, reason: reasonOf(job) }
}

const itemView = (b: typeof instanceBackups.$inferSelect): BackupItemView => ({
  stamp: b.stamp, at: iso(b.createdAt), bytes: b.bytes, databaseBytes: b.databaseBytes, uploadsBytes: b.uploadsBytes,
  hasEnv: b.hasEnv, complete: b.complete, version: b.version, seconds: b.seconds, offsite: b.offsiteState ?? null,
})

type Settings = typeof backupSettings.$inferSelect

/**
 * The backup service's X25519 key, as it published it, when its signature is the link's (lib/seal.ts): a key someone
 * swapped in through the database (to have the Creator's secret sealed to it) has none, and nothing is sealed to it.
 */
export const servicePublicKey = (s: Settings) => {
  // Signed with the current secret's link key, or an earlier one's still listed (0.10.0, S97: the service signs it again
  // with the current one every half minute, as it reads deploy/.env)
  for (const key of linkKeys()) {
    const checked = checkedPublic(key, s.servicePublicKey, s.serviceSshKey)
    if (checked) return checked
  }
  return null
}

/** The link's key under the current secret, then under each earlier one still listed, in the grace after a rotation (lib/secrets.ts). */
const linkKeys = () => signingSecrets().map(linkKey)

/** The schedule's signature (0.10.0, lib/seal.ts's signSchedule), under the key the server signs the service's jobs with. */
const scheduleSignature = (s: ScheduleSigned) => signSchedule(linkKey(config.BETTER_AUTH_SECRET), s)
// (under an earlier secret too, while it's listed: the server's start signs it again under the current one, lib/rootSecret.ts)
export const scheduleIsSigned = (s: Settings) =>
  linkKeys().some((key) => scheduleSigned(key, { nightly: s.nightly, timeUtc: s.timeUtc, keep: s.keep, savedAt: s.scheduleSavedAt }, s.scheduleSig))

/** What the backup service keeps at least while the schedule isn't signed (apps/backup/src/schedule.ts says the same). */
export const UNSIGNED_KEEP_MIN = 3
// One email a day for each schedule found changed outside Instance admin, and at most this many such emails a day
const OUTSIDE_DAY_S = 86_400
const OUTSIDE_PER_DAY = 3

/** Whether `word` is the backup service's, signed with the link's key, that this signed row is an old one put back. */
function replayedRow(word: string, s: Settings) {
  const m = /^replayed (\d{1,16}) ([A-Za-z0-9_-]{43})$/.exec(word)
  if (!m || !s.scheduleSig || Number(m[1]) !== (s.scheduleSavedAt?.getTime() ?? 0)) return false
  return linkKeys().some((key) => replaySigned(key, Number(m[1]), s.scheduleSig as string, m[2]))
}

/**
 * The backup service found the schedule changed outside Instance admin (NOTIFY slandr_backup_settings, 0.10.0): the
 * row isn't signed by the server, so someone wrote it to the database without deploy/.env's secret; or it is, but the
 * service says (signed with the link's key, `word`) it's older than one it went by before: put back from before. The
 * service's word is only a nudge: the row is read again here and checked, so a NOTIFY sent by anyone else, with the row
 * signed, emails no one. The Creators are emailed once a day for each schedule found (nightly, time, number kept), and
 * at most three such emails go in a day; past that, one more that day, of the schedule as it is then, saying it's the
 * last until the next day, and nothing is marked as told, so a schedule still in place the next day (the service says
 * it again each day) is emailed then, whatever was changed before it (read F8 S1). Returns whether they were told.
 */
export async function scheduleChangedOutside(fastify: FastifyInstance, word = ''): Promise<boolean> {
  const s = await readBackupSettings(fastify.db)
  const replayed = replayedRow(word, s)
  if (scheduleIsSigned(s) && !replayed) return false
  const seen = `backup:schedule-outside:${s.nightly ? 'on' : 'off'}:${s.timeUtc}:${s.keep}${replayed ? `:old:${s.scheduleSavedAt?.getTime() ?? 0}` : ''}`
  if ((await fastify.redis.set(seen, '1', 'EX', OUTSIDE_DAY_S, 'NX')) !== 'OK') return false
  const day = `backup:schedule-outside:day:${new Date().toISOString().slice(0, 10)}`
  const count = await fastify.redis.incr(day)
  if (count === 1) await fastify.redis.expire(day, OUTSIDE_DAY_S * 2)
  const notice = { kind: 'schedule-outside' as const, nightly: s.nightly, timeUtc: s.timeUtc, keep: s.keep }
  if (count > OUTSIDE_PER_DAY) {
    // Not marked as told: emailed again once the cap allows (the next day)
    await fastify.redis.del(seen)
    if ((await fastify.redis.set(`${day}:last`, '1', 'EX', OUTSIDE_DAY_S * 2, 'NX')) !== 'OK') {
      fastify.log.warn({ nightly: s.nightly, timeUtc: s.timeUtc, keep: s.keep }, 'the backup schedule was changed outside the Control panel again; the Creators were emailed four times today already, and are again tomorrow if it stays')
      return false
    }
    fastify.log.warn({ nightly: s.nightly, timeUtc: s.timeUtc, keep: s.keep }, 'the backup schedule was changed outside the Control panel again: emailing the Creators the last time today, with the schedule as it is now')
    await tellCreators(fastify, { ...notice, last: true }, null)
    return true
  }
  fastify.log.warn({ nightly: s.nightly, timeUtc: s.timeUtc, keep: s.keep, replayed }, 'the backup schedule was changed outside the Control panel (not signed by this server, or an old one put back): emailing the Creators')
  await tellCreators(fastify, notice, null)
  return true
}

/** The backup service can make copies off the machine: it's running and has published, signed, the key secrets are sealed to. */
export const offsiteAvailable = (s: Settings) => !!servicePublicKey(s) && serviceRunning(s.serviceSeenAt)

const OFFSITE_FAILURES: OffsiteFailure[] = ['address', 'auth', 'host-key', 'bucket', 'tls', 'network', 'password', 'error']

/** Copies off the machine as the page sees them: never a secret (the container holds those). */
export function offsiteView(s: Settings, keyConfirmed = true): OffsiteView {
  const reason = OFFSITE_FAILURES.find((r) => r === s.offsiteLastReason) ?? null
  const signed = !!servicePublicKey(s)
  return {
    available: offsiteAvailable(s),
    kind: s.offsiteKind ?? null,
    label: s.offsiteKind ? s.offsiteLabel : null,
    keepDays: s.offsiteKeepDays,
    onMyNetwork: s.offsitePrivate,
    noDelete: s.offsiteNoDelete,
    testedAt: s.offsiteTestedAt ? iso(s.offsiteTestedAt) : null,
    settings: s.offsiteKind ? (s.offsiteSettings as OffsiteView['settings']) : null,
    // Shown for authorized_keys only when signed with the public key: one swapped in would let someone else in there
    sshPublicKey: signed ? s.serviceSshKey : null,
    keyConfirmed: !s.offsiteKind || keyConfirmed,
    last: s.offsiteKind && s.offsiteLastAt ? { at: iso(s.offsiteLastAt), ok: !!s.offsiteLastOk, bytes: s.offsiteLastBytes, reason, error: s.offsiteLastError } : null,
  }
}

/** Everything Instance admin → Backups shows. */
export async function backupsView(fastify: FastifyInstance): Promise<BackupsView> {
  const db = fastify.db
  const settings = await readBackupSettings(db)
  const backups = await db.select().from(instanceBackups).orderBy(desc(instanceBackups.createdAt)).limit(200)
  const [job] = await backupJobs(db, inArray(instanceJobs.status, ['queued', 'running']))
  // A removal of old backups holds the lane too: shown as the job running (the page waits for it)
  const [pruning] = job ? [] : await db.select().from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'backup'), inArray(instanceJobs.status, ['queued', 'running']))).limit(1)
  const newest = backups.find((b) => b.complete)?.createdAt ?? null
  const [lastDone] = await backupJobs(db, eq(instanceJobs.status, 'done'))
  return {
    service: { running: serviceRunning(settings.serviceSeenAt), seenAt: settings.serviceSeenAt ? iso(settings.serviceSeenAt) : null, version: settings.serviceVersion },
    backups: backups.map(itemView),
    disk: settings.diskFree !== null && settings.diskTotal !== null ? { free: settings.diskFree, total: settings.diskTotal } : null,
    schedule: { nightly: settings.nightly, timeUtc: settings.timeUtc, keep: settings.keep },
    job: job ?? (pruning ? { ...jobView(pruning), origin: originOf(pruning.payload) } : null),
    failed: await lastFailure(db, newest),
    lastDone: lastDone ?? null,
    offsite: offsiteView(settings, await keyConfirmed(db)),
  }
}

/**
 * Whether the Creator said they kept the newest key shown (the page's Done marks the job that showed it, `kept`). A
 * database restored without its jobs has no such job, and nothing to say.
 */
export async function keyConfirmed(db: Db) {
  const [job] = await db.select({ result: instanceJobs.result }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'backup'), inArray(instanceJobs.kind, ['set-offsite', 'new-offsite-key']), eq(instanceJobs.status, 'done'), sql`${instanceJobs.result}->>'newKey' = 'true'`))
    .orderBy(desc(instanceJobs.createdAt)).limit(1)
  return !job || (job.result as { kept?: boolean } | null)?.kept === true
}

/** The page's Done on the key dialog: the newest key shown is marked kept. */
export async function markKeyKept(db: Db) {
  await db.execute(sql`update ${instanceJobs} set result = result || '{"kept": true}'::jsonb where id = (
    select id from ${instanceJobs} where lane = 'backup' and kind in ('set-offsite', 'new-offsite-key') and status = 'done' and result->>'newKey' = 'true'
    order by created_at desc limit 1)`)
}

/** Back up now (the page's button): a job for the container, 409 while another holds the lane. */
export class ServiceDown extends Refusal {
  constructor(phrase: string = tk('The backup service isn’t running, so nothing would make the backup. On the machine: deploy/slandr update starts it (it came with 0.9.18), and deploy/slandr status shows whether it stopped.')) {
    super(phrase)
  }
}

/** Copies off the machine asked for while the backup service can't make them (503, as ServiceDown). */
export function offsiteServiceCheck(s: Settings) {
  if (!serviceRunning(s.serviceSeenAt)) throw new ServiceDown(tk('The backup service isn’t running, so nothing could test or keep this. On the machine: deploy/slandr update starts it, and deploy/slandr status shows whether it stopped.'))
  if (!s.servicePublicKey) throw new ServiceDown(tk('This backup service can’t make copies off the machine yet: its image has no restic, or it can’t read BETTER_AUTH_SECRET in deploy/.env. Update Slandr (deploy/slandr update), and check deploy/compose.yml mounts deploy/ for the backup service.'))
  if (!servicePublicKey(s)) throw new ServiceDown(tk('The backup service’s key isn’t signed with this instance’s secret, so nothing is sealed to it. The backup service and the server must read the same deploy/.env; if they do, something other than Slandr changed the key in the database.'))
}

/**
 * A job of the backup container's, waited for (the page's Save and test, a host key read): its row once it ended, or,
 * after `ms`, asked to stop and waited for a little longer (it ends stopped, or done if it got there first). Null when
 * it still hadn't ended.
 */
export async function settle(fastify: FastifyInstance, id: string, ms: number): Promise<InstanceJob | null> {
  const wait = async (until: number, marking: boolean) => {
    for (;;) {
      // Still waiting, said on the job: the container saves a setup only while this is fresh (a server restarted
      // mid-wait leaves it old, and nobody would be shown the key)
      if (marking) await fastify.db.execute(sql`update ${instanceJobs} set payload = payload || jsonb_build_object('waiting', now()) where id = ${id} and status in ('queued', 'running')`)
      const [job] = await fastify.db.select().from(instanceJobs).where(eq(instanceJobs.id, id)).limit(1)
      if (!job || !['queued', 'running'].includes(job.status)) return job ?? null
      if (Date.now() > until) return null
      await new Promise((r) => setTimeout(r, 400))
    }
  }
  const ended = await wait(Date.now() + ms, true)
  if (ended) return ended
  await requestStop(fastify, id)
  return wait(Date.now() + 15_000, false)
}

/**
 * Save the schedule (the page's switch, time and number kept). Lowering the number kept removes the oldest beyond it
 * now (a prune job, when the lane is free: a backup running takes the new number when it ends). Returns what it was.
 */
export async function saveSchedule(db: Db, input: BackupScheduleInput, redis?: Redis) {
  const before = await readBackupSettings(db)
  const savedAt = new Date()
  await db.update(backupSettings).set({
    nightly: input.nightly, timeUtc: input.timeUtc, keep: input.keep, scheduleSavedAt: savedAt,
    scheduleSig: scheduleSignature({ nightly: input.nightly, timeUtc: input.timeUtc, keep: input.keep, savedAt }),
    // A schedule turned on or moved runs from its next time, never at once for a time already past today
    ...((input.nightly && (!before.nightly || before.timeUtc !== input.timeUtc)) && { lastScheduledOn: sql`case when (now() at time zone 'utc')::time >= ${input.timeUtc}::time then (now() at time zone 'utc')::date else ${backupSettings.lastScheduledOn} end` }),
    updatedAt: new Date(),
  }).where(eq(backupSettings.id, 1))
  await toldSaved(db, savedAt, redis)
  return before
}

/**
 * The backup service told, signed, when the schedule was saved (0.10.0, read F8 S2): its mark of the newest one moves on
 * at once, so the row before it can't be put back in its place unnoticed (apps/backup/src/schedule.ts). The newest
 * saved-at is kept in Redis too, out of reach of the database's role (read F8 round 2 S1), and said again every minute
 * and whenever the service reports: someone who can write to the database can end the service's connection so it misses
 * this NOTIFY, but not keep it from hearing the next.
 */
async function toldSaved(db: Db, savedAt: Date, redis?: Redis) {
  if (redis) await rememberSaved(redis, savedAt.getTime()).catch(() => {})
  await sayWord(db, savedAt.getTime())
}

type Redis = FastifyInstance['redis']
const SAVED_KEY = 'backup:schedule-saved-at'
// Kept only when newer than the one there (two saves at once, or the service's word of an older one put back)
const SET_IF_LATER = `local v = tonumber(redis.call('GET', KEYS[1]))
local n = tonumber(ARGV[1])
if v == nil or n > v then redis.call('SET', KEYS[1], ARGV[1]) return 1 end
return 0`
async function rememberSaved(redis: Redis, ms: number) {
  await redis.eval(SET_IF_LATER, 1, SAVED_KEY, String(Math.max(0, Math.min(Math.trunc(ms), Number.MAX_SAFE_INTEGER))))
}
async function sayWord(db: Db, ms: number) {
  const word = `schedule ${ms} ${signSaved(linkKey(config.BETTER_AUTH_SECRET), ms)}`
  await db.execute(sql`select pg_notify('instance_jobs', ${word})`).catch(() => {})
}

/** The newest saved-at this server's Redis holds, said again (signed) to the backup service; nothing before a save. */
export async function sayScheduleSaved(fastify: FastifyInstance) {
  const v = await fastify.redis.get(SAVED_KEY)
  if (v === null || !/^\d{1,16}$/.test(v)) return false
  await sayWord(fastify.db, Number(v))
  return true
}

// At most once in two seconds on this node (the service's word can be sent by anyone who can reach the database), the
// last one asked for said when the two seconds are up
const SAY_GAP_MS = 2000
let lastSaid = 0
let sayLater: NodeJS.Timeout | null = null
function sayAgain(fastify: FastifyInstance) {
  const wait = lastSaid + SAY_GAP_MS - Date.now()
  if (wait <= 0) {
    lastSaid = Date.now()
    return sayScheduleSaved(fastify)
  }
  sayLater ??= setTimeout(() => {
    sayLater = null
    lastSaid = Date.now()
    sayScheduleSaved(fastify).catch((err) => fastify.log.warn({ err }, 'telling the backup service when the schedule was saved failed'))
  }, wait)
  sayLater.unref()
  return Promise.resolve(false)
}

/** The backup service's word that it's listening (again), or of a schedule it signed itself: answered with the server's. */
async function serviceAsked(fastify: FastifyInstance, word: string) {
  const m = /^ask(?: (\d{1,16}) ([A-Za-z0-9_-]{43}))?$/.exec(word)
  if (!m) return false
  if (m[1] && m[2] && linkKeys().some((key) => ownSavedSigned(key, Number(m[1]), m[2] as string))) await rememberSaved(fastify.redis, Number(m[1]))
  await sayAgain(fastify)
  return true
}

/** Every minute, on each server node: the newest saved-at said again, for a backup service that missed it. */
export function sayScheduleEachMinute(fastify: FastifyInstance) {
  const every = setInterval(() => {
    sayScheduleSaved(fastify).catch((err) => fastify.log.warn({ err }, 'telling the backup service when the schedule was saved failed'))
  }, 60_000)
  every.unref()
  fastify.addHook('onClose', async () => { clearInterval(every); if (sayLater) clearTimeout(sayLater) })
}

/**
 * The nightly backup deploy/setup.sh chose (0.9.18, deploy/.env's BACKUP_NIGHTLY and BACKUP_TIME_UTC), put on the
 * schedule at start while first-run setup isn't done (app.ts), as the call sizes are: a new instance has it on from the
 * first start without anyone at the keyboard. Taken once (lib/nightlyFromEnv.ts says when): the row is marked saved,
 * guarded in the update itself, so a second server node starting beside this one can't take it twice. Returns what it
 * set.
 */
export async function applyNightlyFromEnv(db: Db, env: NodeJS.ProcessEnv = process.env, redis?: Redis) {
  const current = await readBackupSettings(db)
  const wanted = nightlyFromEnv(env, current)
  if (!wanted) return null
  const savedAt = new Date()
  const [row] = await db.update(backupSettings).set({
    nightly: wanted.nightly, timeUtc: wanted.timeUtc, scheduleSavedAt: savedAt, updatedAt: new Date(),
    // Signed as the page's save is (deploy/setup.sh's choice is the machine's own), over the number kept as it was read
    scheduleSig: scheduleSignature({ nightly: wanted.nightly, timeUtc: wanted.timeUtc, keep: current.keep, savedAt }),
    // As saveSchedule: from its next time, never at once for a time already past today
    ...(wanted.nightly && { lastScheduledOn: sql`case when (now() at time zone 'utc')::time >= ${wanted.timeUtc}::time then (now() at time zone 'utc')::date else ${backupSettings.lastScheduledOn} end` }),
  }).where(and(eq(backupSettings.id, 1), isNull(backupSettings.scheduleSavedAt), eq(backupSettings.keep, current.keep))).returning({ id: backupSettings.id })
  if (row) await toldSaved(db, savedAt, redis)
  return row ? wanted : null
}

/** How many backups the machine has beyond `keep` (for the prune after the number kept was lowered). */
export async function beyond(db: Db, keep: number) {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(instanceBackups)
  return Math.max(0, (row?.n ?? 0) - keep)
}

/**
 * What a stolen session could use against the instance being recoverable, told to each Creator by email (when email is
 * on): the nightly backup turned off, or fewer kept so backups were removed. Never throws; waited for by nobody.
 */
export type CreatorNotice =
  | { kind: 'nightly-off' }
  | { kind: 'fewer'; keep: number; removed: number }
  // Copies off the machine (0.9.18): where they go set or changed, turned off, and (by nobody) the server's key changed
  | { kind: 'offsite-set'; label: string; before: string | null }
  | { kind: 'offsite-off'; label: string }
  | { kind: 'host-key'; label: string }
  | { kind: 'new-key'; label: string; oldKeyRemoved: boolean | null }
  // The schedule changed outside Instance admin (0.10.0): by nobody the server knows
  | { kind: 'schedule-outside'; nightly: boolean; timeUtc: string; keep: number; last?: boolean }

export async function tellCreators(fastify: FastifyInstance, what: CreatorNotice, by: string | null) {
  try {
    const instance = instanceName()
    // Each Creator in their own language (0.9.20): the email's words, and the time as their language writes it
    for (const c of await creators(fastify.db)) {
      const language = languageOf(c)
      const t = tFor(language)
      const time = t('{{time}} UTC', { time: new Intl.DateTimeFormat(emailDateLocale(language), { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(new Date()) })
      const v = { name: by, instance, time, place: 'label' in what ? what.label : '' }
            const mail = what.kind === 'nightly-off'
        ? { subject: t('The nightly backup of {{instance}} was turned off', { instance: v.instance }), heading: t('The nightly backup is off'), did: t('{{name}} turned off the nightly backup of {{instance}} on {{time}}. From now on a backup is made only when someone asks for one.', { name: v.name, instance: v.instance, time: v.time }), after: t('If that wasn’t you, someone else is using your account. Sign in, turn the nightly backup back on in Control panel → Backups, change your password, and look at the Audit log.'), footnote: t('Sent to the Creator whenever the nightly backup is turned off.') }
        : what.kind === 'fewer'
          ? {
              subject: t('Fewer backups of {{instance}} are kept', { instance: v.instance }), heading: t('Fewer backups are kept'),
              did: what.removed === 1
                ? t('{{name}} set {{instance}} to keep {{count}} backups on {{time}}, so the oldest one goes from the machine.', { name: v.name, instance: v.instance, time: v.time, count: what.keep, defaultValue_one: '{{name}} set {{instance}} to keep {{count}} backup on {{time}}, so the oldest one goes from the machine.' })
                : t('{{name}} set {{instance}} to keep {{count}} backups on {{time}}, so the oldest {{removed}} go from the machine.', { name: v.name, instance: v.instance, time: v.time, count: what.keep, removed: what.removed, defaultValue_one: '{{name}} set {{instance}} to keep {{count}} backup on {{time}}, so the oldest {{removed}} go from the machine.' }),
              after: t('If that wasn’t you, someone else is using your account. Sign in, set how many are kept in Control panel → Backups, change your password, and look at the Audit log.'),
              footnote: t('Sent to the Creator whenever fewer backups are kept and some are removed.'),
            }
          : what.kind === 'offsite-set'
            ? {
                subject: t('{{instance}}’s backups are now copied to {{place}}', { instance: v.instance, place: v.place }), heading: what.before ? t('Where backups are copied changed') : t('Backups are copied off the machine'),
                did: what.before && what.before !== what.label
                  ? t('{{name}} set {{instance}}’s backups to be copied to {{place}} (instead of {{before}}) on {{time}}. Each backup is encrypted before it leaves.', { name: v.name, instance: v.instance, place: v.place, before: what.before, time: v.time })
                  : t('{{name}} set {{instance}}’s backups to be copied to {{place}} on {{time}}. Each backup is encrypted before it leaves.', { name: v.name, instance: v.instance, place: v.place, time: v.time }),
                after: t('If that wasn’t you, someone else is using your account. Sign in, set where copies go in Control panel → Backups, change your password, and look at the Audit log.'),
                footnote: t('Sent to the Creator whenever where backups are copied changes.'),
              }
            : what.kind === 'offsite-off'
              ? { subject: t('{{instance}}’s backups are no longer copied off the machine', { instance: v.instance }), heading: t('Copies off the machine are off'), did: t('{{name}} turned off copying {{instance}}’s backups to {{place}} on {{time}}. New backups stay on the machine only; the copies already there are left as they are.', { name: v.name, instance: v.instance, place: v.place, time: v.time }), after: t('If that wasn’t you, someone else is using your account. Sign in, set the copy up again in Control panel → Backups, change your password, and look at the Audit log.'), footnote: t('Sent to the Creator whenever copies off the machine are turned off.') }
              : what.kind === 'new-key'
                ? {
                    subject: t('A new key for {{instance}}’s copies off the machine', { instance: v.instance }), heading: t('The copies have a new key'),
                    did: what.oldKeyRemoved === false
                      ? t('{{name}} made a new key for the copies of {{instance}}’s backups at {{place}} on {{time}}. The key shown before couldn’t be removed, so it still opens them too.', { name: v.name, instance: v.instance, place: v.place, time: v.time })
                      : t('{{name}} made a new key for the copies of {{instance}}’s backups at {{place}} on {{time}}. The key shown before no longer opens them; only the new one does.', { name: v.name, instance: v.instance, place: v.place, time: v.time }),
                    after: t('If that wasn’t you, someone else is using your account. Sign in, make another new key in Control panel → Backups, change your password, and look at the Audit log.'),
                    footnote: t('Sent to the Creator whenever a new key is made for the copies off the machine.'),
                  }
                : what.kind === 'schedule-outside'
                  ? {
                      subject: t('{{instance}}’s backup schedule was changed outside the Control panel', { instance: v.instance }), heading: t('The backup schedule changed outside the Control panel'),
                      did: what.nightly
                        ? t('On {{time}}, the backup service found {{instance}}’s backup schedule changed outside the Control panel: nightly backups on at {{at}} UTC, keeping {{count}} backups.', { instance: v.instance, time: v.time, at: what.timeUtc, count: what.keep, defaultValue_one: 'On {{time}}, the backup service found {{instance}}’s backup schedule changed outside the Control panel: nightly backups on at {{at}} UTC, keeping {{count}} backup.' })
                        : t('On {{time}}, the backup service found {{instance}}’s backup schedule changed outside the Control panel: nightly backups off, keeping {{count}} backups.', { instance: v.instance, time: v.time, count: what.keep, defaultValue_one: 'On {{time}}, the backup service found {{instance}}’s backup schedule changed outside the Control panel: nightly backups off, keeping {{count}} backup.' }),
                      after: (what.last ? `${t('It was changed outside the Control panel more than three times today. This is the last email about it today, with the schedule as it is now; if it still isn’t saved in the Control panel tomorrow, you’ll hear again.')} ` : '') + (what.keep < UNSIGNED_KEEP_MIN
                        ? t('Until the schedule is saved in the Control panel, the machine keeps at least {{min}} backups. If nobody on your team did this, someone may be able to write to your database: check Control panel → Backups, and who can reach Postgres.', { min: UNSIGNED_KEEP_MIN })
                        : t('If nobody on your team did this, someone may be able to write to your database: check Control panel → Backups, and who can reach Postgres.')),
                      footnote: t('Sent to the Creator when the backup schedule changes without being saved in the Control panel.'),
                    }
                : { subject: t('{{instance}}’s last backup wasn’t copied: the server’s key changed', { instance: v.instance }), heading: t('The server’s key changed'), did: v.place ? t('The last backup of {{instance}} wasn’t copied to {{place}} on {{time}}: that server’s key isn’t the one that was pinned, so nothing was sent, and nothing will be until someone looks.', { instance: v.instance, place: v.place, time: v.time }) : t('The last backup of {{instance}} wasn’t copied to the server copies go to on {{time}}: that server’s key isn’t the one that was pinned, so nothing was sent, and nothing will be until someone looks.', { instance: v.instance, time: v.time }), after: t('If that server was reinstalled, set the copy up again in Control panel → Backups and check its new key there. If it wasn’t, someone may be between this machine and it: don’t accept the new key until you know why.'), footnote: t('Sent to the Creator when the key of the server backups are copied to changes.') }
      const { text, html } = composeEmail({
        instanceName: instance,
        language,
        heading: mail.heading,
        paragraphs: [mail.did, mail.after],
        action: { label: t('Open Backups'), url: `${config.CLIENT_URL.replace(/\/$/, '')}/admin/backups` },
        footnote: mail.footnote,
      })
      await sendEmail(fastify.db, { to: c.email, subject: mail.subject, text, html })
    }
  } catch (err) {
    if (!(err instanceof EmailOffError)) fastify.log.warn({ err }, 'telling the Creator about the backups failed')
  }
}

/**
 * Home's Instance health rows for backups, the Creator's alone: one of the last backup failed, else no backup in 3
 * days (or none ever, once the instance is 3 days old), else the last copy off the machine failed; and beside it,
 * "Backups never leave this machine" while copies off the machine aren't set up (and the service, running, could
 * make them). Only once the backup service has reported here: before it, backups are deploy/backup.sh's on the host,
 * which the server can't see, and saying "none" would be a guess.
 */
export async function backupHealthRows(db: Db): Promise<HealthRow[]> {
  const settings = await readBackupSettings(db)
  if (!settings.serviceSeenAt) return []
  const first = await firstBackupRow(db, settings)
  const rows = first ? [first] : []
  if (!settings.offsiteKind && settings.servicePublicKey && Date.now() - settings.serviceSeenAt.getTime() <= SERVICE_GONE_MS) {
    rows.push({ kind: 'backup', state: 'local-only', at: null, reason: null })
  }
  return rows
}

async function firstBackupRow(db: Db, settings: Settings): Promise<HealthRow | null> {
  if (!settings.serviceSeenAt) return null
  const [newest] = await db.select({ at: instanceBackups.createdAt }).from(instanceBackups)
    .where(eq(instanceBackups.complete, true)).orderBy(desc(instanceBackups.createdAt)).limit(1)
  const failed = await lastFailure(db, newest?.at ?? null)
  if (failed) return { kind: 'backup', state: 'failed', at: failed.startedAt ?? failed.createdAt, reason: failed.reason }
  // Quiet for 10 minutes (an update's restart takes less): nothing backs up until it's back
  if (Date.now() - settings.serviceSeenAt.getTime() > SERVICE_GONE_MS) return { kind: 'backup', state: 'service', at: iso(settings.serviceSeenAt), reason: null }
  if (newest && Date.now() - newest.at.getTime() > BACKUP_STALE_DAYS * DAY) return { kind: 'backup', state: 'stale', at: iso(newest.at), reason: null }
  if (!newest) {
    const setUp = (await getInstanceSettings(db)).setupCompletedAt
    if (setUp && Date.now() - setUp.getTime() > BACKUP_STALE_DAYS * DAY) return { kind: 'backup', state: 'stale', at: null, reason: null }
  }
  // The backups are made, but the last copy off the machine didn't go (the server's key changed, the bucket refused)
  if (settings.offsiteKind && settings.offsiteLastOk === false && settings.offsiteLastAt) {
    return { kind: 'backup', state: 'copy-failed', at: iso(settings.offsiteLastAt), reason: settings.offsiteLastReason === 'host-key' ? 'host-key' : null }
  }
  return null
}

/**
 * A backup whose copy failed because the server's host key changed: every Creator is emailed, once for the change
 * (not every night it goes on failing), by one server node (the job's result marked `told` decides which).
 */
jobFinished.push(async (fastify, job) => {
  const offsite = (job.result as { offsite?: { reason?: string } } | null)?.offsite
  if (job.lane !== 'backup' || job.kind !== 'backup-now' || job.status !== 'done' || offsite?.reason !== 'host-key') return
  const [before] = await fastify.db.select({ result: instanceJobs.result }).from(instanceJobs)
    .where(and(eq(instanceJobs.lane, 'backup'), eq(instanceJobs.kind, 'backup-now'), eq(instanceJobs.status, 'done'), sql`${instanceJobs.result} ? 'offsite'`, sql`${instanceJobs.createdAt} < ${job.createdAt}`))
    .orderBy(desc(instanceJobs.createdAt)).limit(1)
  if ((before?.result as { offsite?: { reason?: string } } | null)?.offsite?.reason === 'host-key') return
  const mine = await fastify.db.execute(sql`update ${instanceJobs} set result = result || '{"told": true}'::jsonb where id = ${job.id} and not (result ? 'told') returning id`)
  if (!mine.rows.length) return
  const settings = await readBackupSettings(fastify.db)
  await tellCreators(fastify, { kind: 'host-key', label: settings.offsiteLabel ?? '' }, null)
})

/** What Instance admin → Storage says of the backups on the machine: how many, how big, the oldest; null before the service reported. */
export async function backupsOnDisk(db: Db) {
  const settings = await readBackupSettings(db)
  if (!settings.serviceSeenAt) return null
  const [row] = await db.select({ count: sql<number>`count(*)::int`, bytes: sql<string>`coalesce(sum(${instanceBackups.bytes}), 0)::bigint`, oldest: sql<Date | null>`min(${instanceBackups.createdAt})` }).from(instanceBackups)
  return { count: row?.count ?? 0, bytes: Number(row?.bytes ?? 0), oldest: row?.oldest ? new Date(row.oldest).toISOString() : null, keep: settings.keep }
}

// The service's word: it's listening again (answered with when the schedule was saved), or it found the schedule
// changed outside Instance admin (checked here, and answered the same way: whenever the service reports)
backupSettingsNudged.push(async (fastify, word) => {
  if (await serviceAsked(fastify, word)) return
  await scheduleChangedOutside(fastify, word)
  await sayAgain(fastify)
})
