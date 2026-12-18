import { mkdir, readFile, rename, rmdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { config } from './config.js'
import { db, readSettings, type Settings } from './db.js'
import { link, links } from './offsite.js'
import { savedSigned, scheduleSigned, signOwnSaved, signReplay, signSchedule } from './seal.js'

/**
 * The schedule as the service goes by it (0.10.0, D12). Instance admin's save is signed by the server
 * (backup_settings.schedule_sig, under the link's key: seal.ts's signSchedule), so a row written straight to the
 * database by someone without deploy/.env's secret shows: the number kept is then at least 3 (a signed 1 or 2, chosen
 * on the page with the password, is obeyed), it's logged, and the server is told (NOTIFY slandr_backup_settings) once
 * for each such row; the server checks the row itself and emails the Creators. The settings aren't put back: that
 * would fight whoever can write to the database, and wouldn't stop them.
 *
 * An instance from before 0.10.0 has no signature: the first time the service reads the row it takes it as it finds
 * it, signs it, and marks that in /state (schedule.json), so an update emails no one. From then on, only the server's
 * signature (or this command line's, a person on the machine) counts.
 *
 * A signature covers the row's contents and when it was saved, so a row signed once could be put back later (keep 1,
 * or nightly off, chosen on the page once): the service keeps the newest saved-at it has gone by in schedule.json,
 * outside the database, and a signed row saved before it counts as unsigned, its server told with the link's key that
 * it's an old one put back (read F8 S2, Codex C-SHOULD 1). The server tells it, signed, when it saves one (NOTIFY
 * instance_jobs), so the mark moves on at once, not only at the next read. deploy/restore.sh removes schedule.json: a
 * restored database's row is older, and is taken as it is again.
 *
 * That NOTIFY can be missed: the database's role can end the service's connection that listens for it, then put the
 * older row back before the next read (read F8 round 2 S1). So the server keeps the newest saved-at in Redis, out of
 * the role's reach, and says it again every minute and whenever the service asks (it asks as it listens again); and a
 * signed row lowers what's kept, or turns the nightly backup off, only once the service has heard the server's word for
 * that row's saved-at since it last listened, within the last ten minutes. Until then the service keeps what it had (at
 * least 3), and says so in its log; a raise (more kept, the nightly backup on) is taken at once. The first read's row,
 * and `slandr-backup schedule`'s, are the service's own: it tells the server their saved-at (signed), and the server
 * takes it when it's newer than the one it holds.
 *
 * An unsigned row is said again each day it stays (in the log, and to the server), so the server's cap on emails a
 * day can't keep one hidden past the next (read F8 S1).
 */

export const UNSIGNED_KEEP_MIN = 3

export interface Schedule extends Settings {
  /** What the service keeps: the row's number, or at least UNSIGNED_KEEP_MIN when the row isn't signed. */
  keep: number
  /** The row's own number. */
  keepAsked: number
  signed: boolean
  /** Signed, but held back until the server's word for it is heard (holdBack). */
  waiting: boolean
}

const mark = () => path.join(config.stateDir, 'schedule.json')
// The last unsigned row said in the log and told to the server, and the day (UTC): each is said once a day (not every
// half minute)
let told: string | null = null

/** The server's word last heard: the saved-at it named, and when (ms). */
export interface Heard { savedAt: number; at: number }
/** What the service went by for a signed row (what it "had"). */
export interface Applied { nightly: boolean; timeUtc: string; keep: number }
interface Mark { adopted?: string; newest?: number; heard?: Heard | null; own?: number; applied?: Applied }
async function readMark(): Promise<Mark | null> {
  const text = await readFile(mark(), 'utf8').catch(() => null)
  if (text === null) return null
  try { const m = JSON.parse(text); return m && typeof m === 'object' ? m as Mark : {} } catch { return {} }
}
// Written whole to a file of its own, then renamed over the mark, so a reader never sees half of it
async function writeMark(m: Mark) {
  const temp = `${mark()}.${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(m) + '\n', { mode: 0o600 }).then(() => rename(temp, mark())).catch((err) => {
    console.error(`Couldn’t write ${mark()}: ${err instanceof Error ? err.message : String(err)}`)
  })
}

/**
 * The mark's lock across processes (read F8 round 3 S3): the service's tick and listener, and `slandr-backup schedule`
 * or `now` run beside it (docker exec, a process of its own, the same /state), each read the mark, change it and
 * write it back. A directory, as mkdir makes one or refuses at once, in /state (the backup_state volume, the one place
 * the read-only container can write). Held for a read and a write, milliseconds; one left by a process that was killed
 * holding it, or by a container stopped while it held it (the volume keeps it), is taken after 10 seconds.
 */
const LOCK_STALE_MS = 10_000
async function locked<T>(work: () => Promise<T>): Promise<T> {
  const lock = `${mark()}.lock`
  for (let tries = 0; ; tries++) {
    const took = await mkdir(lock, { mode: 0o700 }).then(() => true as const, (err: NodeJS.ErrnoException) => err.code === 'EEXIST' ? false : 'none' as const)
    // (no /state to lock in, as before it: the read and the write fail by themselves, quietly)
    if (took === 'none') return work()
    if (took) break
    const since = await stat(lock).then((st) => Date.now() - st.mtimeMs, () => 0)
    if (since > LOCK_STALE_MS) await rmdir(lock).catch(() => {})
    else await new Promise((r) => setTimeout(r, Math.min(2 + tries, 20)))
  }
  try {
    return await work()
  } finally {
    await rmdir(lock).catch(() => {})
  }
}

// One change to the mark at a time: in this process (the listener's and the tick's, in order), and across processes
// (locked). Exported for the unit test's two processes.
let marking: Promise<unknown> = Promise.resolve()
export function changeMark(change: (m: Mark | null) => Mark | null): Promise<Mark | null> {
  const next = marking.then(() => locked(async () => {
    const before = await readMark()
    const after = change(before)
    if (after && JSON.stringify(after) !== JSON.stringify(before)) await writeMark(after)
    return after ?? before
  }))
  marking = next.catch(() => {})
  return next
}

/** How long the server's word holds: it says it every minute, so ten without one means it isn't being heard. */
export const WORD_FRESH_MS = 10 * 60_000

/** The word just heard, against the one heard before: a newer saved-at replaces it, the same one is heard afresh, an older one changes nothing. Pure. */
export function hearWord(before: Heard | null | undefined, savedAt: number, now: number): Heard {
  if (!before || savedAt > before.savedAt) return { savedAt, at: now }
  return savedAt === before.savedAt ? { savedAt, at: Math.max(now, before.at) } : before
}

/** Whether the server's word names this row's saved-at, heard recently. Pure. */
export const wordFor = (savedAt: number, heard: Heard | null | undefined, now: number) =>
  !!heard && heard.savedAt === savedAt && now - heard.at >= 0 && now - heard.at < WORD_FRESH_MS

/**
 * What the service goes by for a signed row it hasn't heard the server's word for yet: no fewer kept than it had (and
 * at least UNSIGNED_KEEP_MIN), the nightly backup on if it was (at the time it had); a raise is taken as it is. Pure.
 */
export function holdBack(row: Applied, had: Applied | undefined): Applied & { held: boolean } {
  const keep = Math.max(row.keep, had?.keep ?? 0, UNSIGNED_KEEP_MIN)
  const nightly = row.nightly || !!had?.nightly
  const timeUtc = row.nightly || !had?.nightly ? row.timeUtc : had.timeUtc
  return { nightly, timeUtc, keep, held: keep !== row.keep || nightly !== row.nightly || timeUtc !== row.timeUtc }
}

/** The service's listener dropped: whatever it heard before, it may miss what comes now. */
export async function deaf() {
  await changeMark((m) => (m?.heard ? { ...m, heard: null } : m))
}

/** …and listens again: the server is asked for its word at once. */
export async function listening() {
  await deaf()
  await ask(true)
}

// The service's word asking the server for its own (NOTIFY slandr_backup_settings), at most once in 30 seconds unless
// the listener just connected; with the saved-at of a row the service signed itself, until the server says it back
let askedAt = 0
async function ask(now = false) {
  if (!now && Date.now() - askedAt < 30_000) return
  askedAt = Date.now()
  const m = await readMark()
  const key = await link()
  const word = key && typeof m?.own === 'number' ? `ask ${m.own} ${signOwnSaved(key, m.own)}` : 'ask'
  await db().query(`select pg_notify('slandr_backup_settings', $1)`, [word]).catch(() => {})
}

/** A row the service (or its command line) signed itself: its saved-at counts as heard, and the server is told. */
export async function vouch(savedAt: Date | null) {
  const at = savedAt?.getTime() ?? 0
  await changeMark((m) => ({ ...(m ?? {}), own: at, heard: hearWord(m?.heard, at, Date.now()), newest: Math.max(m?.newest ?? 0, at) }))
  await ask(true)
}

/**
 * A signed row judged against the newest saved-at the service has gone by: older is a row put back (replayed), newer
 * moves the mark on. Pure: the unit test's.
 */
export function judgeAge(savedAt: Date | null, newest: number | undefined): { replayed: boolean; newest: number } {
  const at = savedAt?.getTime() ?? 0
  if (typeof newest === 'number' && Number.isFinite(newest) && at < newest) return { replayed: true, newest }
  return { replayed: false, newest: typeof newest === 'number' && Number.isFinite(newest) ? Math.max(newest, at) : at }
}

const signable = (s: Settings) => ({ nightly: s.nightly, timeUtc: s.timeUtc, keep: s.keep, savedAt: s.savedAt })

/**
 * Whether `s` is signed with `key` (or any of them: the current secret's and each earlier one's still listed, 0.10.0
 * S97), and what the service keeps for it. Pure: the unit test's.
 */
export function judgeSchedule(s: Settings, key: Buffer | Buffer[] | null): { signed: boolean; keep: number } {
  const keys = key === null ? [] : Array.isArray(key) ? key : [key]
  const signed = keys.some((k) => scheduleSigned(k, signable(s), s.sig))
  return { signed, keep: signed ? s.keep : Math.max(s.keep, UNSIGNED_KEEP_MIN) }
}

/** Sign the row as it is now, when it still is (the command line's change, or the first read's), and not otherwise. */
export async function signRow(key: Buffer, s: Settings) {
  const sig = signSchedule(key, signable(s))
  const { rowCount } = await db().query(
    `update backup_settings set schedule_sig = $1 where id = 1 and nightly = $2 and time_utc = $3 and keep = $4
       and schedule_saved_at is not distinct from $5 and schedule_sig is not distinct from $6`,
    [sig, s.nightly, s.timeUtc, s.keep, s.savedAt, s.sig])
  return (rowCount ?? 0) > 0
}

/**
 * The server's word of when the schedule was last saved (service.ts's listener: as it saves, every minute, and when
 * asked): the mark of the newest moves on, and it's heard, when it's signed. Returns whether it named a saved-at not
 * heard before.
 */
export async function heardSaved(word: string) {
  const m = /^schedule (\d{1,16}) ([A-Za-z0-9_-]{43})$/.exec(word)
  if (!m) return false
  const at = Number(m[1])
  if (!(await links()).some((key) => savedSigned(key, at, m[2]))) return false
  let fresh = false
  await changeMark((mk) => {
    const heard = hearWord(mk?.heard, at, Date.now())
    fresh = heard.savedAt !== mk?.heard?.savedAt
    // (heard: the service's own row's saved-at said back, so it needn't be told again)
    const own = typeof mk?.own === 'number' && heard.savedAt >= mk.own ? undefined : mk?.own
    return { ...(mk ?? {}), newest: judgeAge(new Date(at), mk?.newest).newest, heard, own }
  })
  return fresh
}

// The words in order: the tick reads the schedule only after the words before it were taken in (a removal's job comes
// right after the server's word of the save that asked for it)
let hearing: Promise<unknown> = Promise.resolve()
export function hear(word: string): Promise<boolean> {
  const next = hearing.then(() => heardSaved(word)).catch(() => false)
  hearing = next
  return next
}

/** Whether the service has heard any word from the server since it last listened (service.ts waits a moment for it at start). */
export async function heardAny() {
  return !!(await readMark())?.heard
}

// The signed row said in the log as held back, waiting for the server's word, so that's said once
let held: string | null = null

export async function readSchedule(): Promise<Schedule> {
  await hearing
  let s = await readSettings()
  const key = await link()
  const keys = await links()
  let judged = judgeSchedule(s, keys)
  if (!judged.signed && key && !(await readMark())) {
    // The first read since 0.10.0 (or a new instance's): taken as it is, unless it carries a signature that isn't the
    // server's (that's someone's, not 0.9's)
    if (s.sig === null && await signRow(key, s)) {
      s = await readSettings()
      judged = judgeSchedule(s, keys)
      console.log(`The backup schedule is taken as it is (nightly ${s.nightly ? `on at ${s.timeUtc} UTC` : 'off'}, keeping ${s.keep}) and signed: from now on, a change made outside the Control panel keeps at least ${UNSIGNED_KEEP_MIN} backups and the Creators are emailed.`)
    }
    const taken = judged.signed ? { nightly: s.nightly, timeUtc: s.timeUtc, keep: s.keep } : undefined
    await changeMark(() => ({ adopted: new Date().toISOString(), applied: taken }))
    if (judged.signed) await vouch(s.savedAt)
  }
  // A signed row older than the newest one gone by: put back from before
  let replayed = false
  if (judged.signed) {
    const m = await readMark()
    const age = judgeAge(s.savedAt, m?.newest)
    if (age.replayed) {
      replayed = true
      judged = { signed: false, keep: Math.max(s.keep, UNSIGNED_KEEP_MIN) }
    } else if (age.newest !== m?.newest) {
      await changeMark((mk) => ({ ...(mk ?? {}), newest: judgeAge(s.savedAt, mk?.newest).newest }))
    }
  }
  // Signed, and not older: obeyed once the server's word for it was heard; until then, no fewer kept and the nightly
  // backup not turned off (read F8 round 2 S1)
  let goBy: Applied = { nightly: s.nightly, timeUtc: s.timeUtc, keep: judged.keep }
  let waiting = false
  if (judged.signed) {
    const m = await readMark()
    const row = { nightly: s.nightly, timeUtc: s.timeUtc, keep: s.keep }
    const at = s.savedAt?.getTime() ?? 0
    const sayRow = `nightly ${s.nightly ? `on at ${s.timeUtc} UTC` : 'off'}, keeping ${s.keep}`
    if (wordFor(at, m?.heard, Date.now())) {
      if (held !== null) console.log(`The server’s word for the backup schedule saved at ${new Date(at).toISOString()} came: going by it (${sayRow}).`)
      held = null
    } else {
      const back = holdBack(row, m?.applied)
      goBy = { nightly: back.nightly, timeUtc: back.timeUtc, keep: back.keep }
      waiting = back.held
      void ask()
      const line = `${at}|${row.nightly}|${row.timeUtc}|${row.keep}|${goBy.nightly}|${goBy.timeUtc}|${goBy.keep}`
      if (back.held && held !== line) {
        held = line
        console.error(`The backup schedule saved at ${new Date(at).toISOString()} (${sayRow}) is signed, but the backup service hasn’t heard the server’s word for it since it last listened (it may have been cut off from the database meanwhile): going by nightly ${goBy.nightly ? `on at ${goBy.timeUtc} UTC` : 'off'}, keeping ${goBy.keep}, until it does.`)
      }
    }
    if (JSON.stringify(m?.applied) !== JSON.stringify(goBy)) await changeMark((mk) => ({ ...(mk ?? {}), applied: goBy }))
  }
  if (judged.signed) {
    told = null
  } else {
    const row = `${s.nightly}|${s.timeUtc}|${s.keep}|${s.savedAt?.getTime() ?? ''}|${s.sig ?? ''}|${new Date().toISOString().slice(0, 10)}`
    if (told !== row) {
      told = row
      console.error(replayed
        ? `The backup schedule (nightly ${s.nightly ? `on at ${s.timeUtc} UTC` : 'off'}, keeping ${s.keep}) is signed by the server but older than one it went by before: put back from before, outside the Control panel. Keeping at least ${UNSIGNED_KEEP_MIN}; the server is told, and emails the Creators.`
        : s.keep < UNSIGNED_KEEP_MIN
          ? `The settings ask to keep ${s.keep}, but that change wasn’t signed by the server: keeping ${UNSIGNED_KEEP_MIN}.`
          : `The backup schedule (nightly ${s.nightly ? `on at ${s.timeUtc} UTC` : 'off'}, keeping ${s.keep}) wasn’t signed by the server: something other than the Control panel changed it. The server is told, and emails the Creators.`)
      if (!key) console.error('(The backup service can’t read BETTER_AUTH_SECRET in deploy/.env, so it can’t check the server’s signature.)')
      // A nudge: the server reads the row again and checks it itself; for an old row put back, the service's word,
      // signed with the link's key, since the row's own signature still checks
      const word = replayed && key && s.sig ? `replayed ${s.savedAt?.getTime() ?? 0} ${signReplay(key, s.savedAt?.getTime() ?? 0, s.sig)}` : ''
      await db().query(`select pg_notify('slandr_backup_settings', $1)`, [word]).catch(() => {})
    }
  }
  return { ...s, nightly: goBy.nightly, timeUtc: goBy.timeUtc, keep: goBy.keep, keepAsked: s.keep, signed: judged.signed, waiting }
}

/** The schedule once the server's word for it was heard (a removal of old ones waits for it), or after `ms` as it is. */
export async function settledSchedule(ms = 75_000): Promise<Schedule> {
  const until = Date.now() + ms
  for (;;) {
    const s = await readSchedule()
    if (!s.waiting || Date.now() > until) return s
    await new Promise((r) => setTimeout(r, 1000))
  }
}
