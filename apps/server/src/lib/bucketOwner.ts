import type { FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { FILLED_IN_LATER, tk, type BucketOwnerView } from '@slandr/shared'
import { Refusal } from './i18n.js'
import { config } from '../config.js'
import { instanceSettings } from '../db/index.js'
import { audit } from './audit.js'
import { getStorage, type StoredFile } from './storage.js'
import { STORAGE_REFS, type RefContext } from './storageRefs.js'

// ------------------------------------------------------------------
// Whose bucket this is (0.9.18). Every instance has an id of its own (instance_settings.instance_id, made by migration
// 0125, kept by a backup and its restore), and on its first start it writes it to its storage, at the root, as
// .slandr-instance. Every cleanup that removes files asks first, files nothing refers to most of all: a file only one
// instance's database names looks like an orphan to any other, so a staging copy pointed at production's bucket, or
// two instances sharing one, would sweep away each other's files. When the marker names another instance, is gone, or
// can't be read, those cleanups are off (Instance admin → Storage and Home's Instance health say so) until it's put
// right (docs/admins/storage.md); the audit log's, which removes rows alone, carries on.
// A restore onto a new machine brings the same id with its database, so the marker matches; a copy made for staging
// takes a new id (UPDATE instance_settings SET instance_id = gen_random_uuid()) and writes its own marker in its own
// bucket, and in production's it finds production's marker: refused.
// The marker also carries the instance's public address (CLIENT_URL): the same id at another address counts as another
// instance (a copy restored from production for staging, its id never changed), until the Creator says otherwise. The
// instance's own move to a domain (Instance admin → Health) writes the new address itself.
// Storage with no marker (an instance upgraded to 0.9.18, the file deleted) is marked at start only when nothing of
// Slandr's is in it. Storage with files is the Creator's to claim (Instance admin → Storage, "This storage is this
// instance's", which writes the marker whatever it said before), the page saying how many of its newest files this
// database names: first "check, then ask" (2026-10-22), then "ask whenever it has files" (2026-10-24), after the
// second reader showed a copy of production's database names production's files as well as production does, so no
// count can tell a staging copy pointed at production's bucket from production itself).
// ------------------------------------------------------------------

export const OWNER_KEY = '.slandr-instance'

// The look through storage with no marker, for the Creator: the newest files a day old (an upload's file is written
// before its row), at most this many, and how many of them this database names; with fewer than MIN_SAMPLE of those,
// the newest of any age
const SAMPLE = 200
const MIN_SAMPLE = 20
const DAY = 86_400_000

async function instanceIdOf(fastify: Pick<FastifyInstance, 'db'>) {
  const [row] = await fastify.db.select({ id: instanceSettings.instanceId }).from(instanceSettings).where(eq(instanceSettings.id, 1)).limit(1)
  return row?.id ?? null
}

/** An address as the marker keeps it and compares it: its origin, lower case ("https://chat.example.com"). */
export function addressOf(url: string) {
  try {
    const origin = new URL(url).origin
    if (origin !== 'null') return origin.toLowerCase()
  } catch {
    // not an address URL can read: compared as written
  }
  return url.trim().replace(/\/+$/, '').toLowerCase()
}
/** This instance's public address, as people open it */
export const ownAddress = () => addressOf(config.CLIENT_URL)

/** What a marker says: its instance id ('' when it can't be read as one) and the address it was written for (null in a 0.9.18 build's first markers, which had none). */
interface Marker { id: string; url: string | null }

/**
 * The marker: null only when storage says there's none (a disk's ENOENT, S3's NoSuchKey); undefined when it can't be
 * read (no access, the storage out of reach), which is never taken for "none".
 */
async function readMarker(): Promise<Marker | null | undefined> {
  let raw: Buffer | null
  try {
    raw = await getStorage().readSmall(OWNER_KEY)
  } catch {
    return undefined
  }
  if (raw === null) return null
  try {
    const m = JSON.parse(raw.toString('utf8')) as { instanceId?: unknown; url?: unknown }
    return { id: typeof m.instanceId === 'string' ? m.instanceId : '', url: typeof m.url === 'string' ? addressOf(m.url) : null }
  } catch {
    return { id: '', url: null }
  }
}

const marker = (instanceId: string, url = ownAddress()) => Buffer.from(JSON.stringify({ instanceId, url, writtenAt: new Date().toISOString(), note: 'Which Slandr instance this storage belongs to, and its address. Cleaning up files is off for any other: see docs/admins/storage.md.' }, null, 2) + '\n') // i18n-english: the marker file's own note, stored in the bucket

/**
 * Ours: this instance's id at its address. A marker with no address (a 0.9.18 development build's first, never released)
 * is this id at an address nobody knows: another's, as a copy's would be, until the Creator says otherwise.
 */
const isOurs = (m: Marker, id: string) => m.id === id && m.url === ownAddress()

/** The marker as it reads now, a moment allowed for another start's write in progress (an empty or half file). */
async function readBack() {
  let found = await readMarker()
  for (let i = 0; i < 5 && found?.id === ''; i++) {
    await new Promise((r) => setTimeout(r, 200))
    found = await readMarker()
  }
  return found
}

/** What the last check of storage with no marker found (shown on the Storage page while the Creator is asked) */
export interface UnmarkedCheck { decision: 'empty' | 'ask'; sampled: number; named: number }
let lastCheck: UnmarkedCheck | null = null

/**
 * Storage with no marker, looked at before it's claimed: nothing under Slandr's prefixes ('empty') is this instance's;
 * anything else ('ask') is the Creator's to decide, told how many of the newest files this database names (none counted
 * without a database to ask). The newest, because a copy of production's database names production's files up to the
 * day it was copied, so only what came after can show a copy.
 */
export async function checkUnmarked(db: Pick<FastifyInstance, 'db'>['db'] | null): Promise<UnmarkedCheck> {
  const storage = getStorage()
  const now = Date.now()
  let any = false
  // The newest SAMPLE a day old, and the newest SAMPLE of any age, kept by trimming as the walk goes
  let dayOld: StoredFile[] = []
  let all: StoredFile[] = []
  const trim = (list: StoredFile[]) => (list.length > SAMPLE * 2 ? list.sort((a, b) => b.modified.getTime() - a.modified.getTime()).slice(0, SAMPLE) : list)
  for (const prefix of Object.keys(STORAGE_REFS)) {
    for await (const f of storage.list(`${prefix}/`)) {
      // The disk driver's half-written files are never anyone's row
      if (/\.\d+\.tmp$/.test(f.key)) continue
      any = true
      all.push(f)
      all = trim(all)
      if (now - f.modified.getTime() >= DAY) {
        dayOld.push(f)
        dayOld = trim(dayOld)
      }
    }
  }
  if (!any) return { decision: 'empty', sampled: 0, named: 0 }
  if (!db) return { decision: 'ask', sampled: 0, named: 0 }
  const newest = (list: StoredFile[]) => list.sort((a, b) => b.modified.getTime() - a.modified.getTime()).slice(0, SAMPLE)
  const few = dayOld.length < MIN_SAMPLE
  const sample = newest(few ? all : dayOld)
  const byPrefix = new Map<string, string[]>()
  for (const f of sample) {
    const prefix = f.key.split('/')[0]!
    byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), f.key])
  }
  const refs: RefContext = {}
  let named = 0
  for (const [prefix, keys] of byPrefix) named += (await STORAGE_REFS[prefix]!.referenced(db, keys, refs)).size
  return { decision: 'ask', sampled: sample.length, named }
}

/**
 * At start: storage with no marker is looked through (checkUnmarked) and marked only when nothing of Slandr's is in it (an
 * exclusive create, so two first starts at once can't both write: the second finds the first's); read back either way.
 * A marker naming another instance, or this one at another address, is said in the log and left as it is. Storage that
 * can't be read is never written to.
 */
export async function claimBucket(fastify: Pick<FastifyInstance, 'db' | 'log'>) {
  const id = await instanceIdOf(fastify)
  if (id) await claimAs(id, fastify.log, fastify.db)
}

/**
 * The claim itself, for this id (the integration tests start two at once; without a database, storage with files in it
 * is never claimed). Says what it found: 'marked', 'ours', 'other', 'asking' (no marker, and the check didn't find the
 * storage this instance's), 'unreadable'.
 */
export async function claimAs(id: string, log: Pick<FastifyInstance['log'], 'info' | 'warn'>, db: Pick<FastifyInstance, 'db'>['db'] | null = null): Promise<'marked' | 'ours' | 'other' | 'asking' | 'unreadable'> {
  const found = await readMarker()
  kept = null
  if (found === undefined) {
    log.warn(`Could not read ${OWNER_KEY} in storage: cleaning up stays off until it can be read (nothing was written)`)
    return 'unreadable'
  }
  if (found === null) {
    let check: UnmarkedCheck
    try {
      check = await checkUnmarked(db)
    } catch (err) {
      log.warn({ err }, `Could not look through storage that has no ${OWNER_KEY}: cleaning up stays off until it's marked (nothing was written)`)
      return 'unreadable'
    }
    lastCheck = check
    kept = null
    if (check.decision === 'ask') {
      log.warn(`Storage has files but no ${OWNER_KEY} (this database names ${check.named} of its newest ${check.sampled}): cleaning up stays off until the Creator says the storage is this instance's (Control panel → Storage). See docs/admins/storage.md, "Whose storage it is".`)
      return 'asking'
    }
    const wrote = await getStorage().putIfAbsent(OWNER_KEY, marker(id), 'application/json').catch((err) => {
      log.warn({ err }, `Could not write ${OWNER_KEY} to storage: cleaning up stays off until it can be`)
      return null
    })
    if (wrote === null) return 'unreadable'
    kept = null
    const now = await readBack()
    if (now && isOurs(now, id)) {
      if (wrote) log.info(`Storage marked as this instance's (${OWNER_KEY}, ${id}): nothing of Slandr's was in it`)
      return wrote ? 'marked' : 'ours'
    }
    log.warn(`Another instance marked this storage as it started (${OWNER_KEY} says ${now?.id || 'something unreadable'}, this one is ${id}): cleaning up stays off. See docs/admins/storage.md, "Whose storage it is".`)
    return 'other'
  }
  if (!isOurs(found, id)) {
    log.warn(found.id === id
      ? `This storage is marked for this instance at another address (${OWNER_KEY} says ${found.url ?? 'none'}, this one is ${ownAddress()}), so it may be a copy's: cleaning up stays off until the Creator says it's this one's (Control panel → Storage). See docs/admins/storage.md, "Whose storage it is".`
      : `This storage belongs to another instance (${OWNER_KEY} says ${found.id || 'something unreadable'}, this one is ${id}): cleaning up stays off. See docs/admins/storage.md, "Whose storage it is".`)
    return 'other'
  }
  log.info(`Storage is this instance's (${OWNER_KEY}, ${id})`)
  return 'ours'
}

/**
 * The Creator's "This storage is this instance's" (Instance admin → Storage): the marker written with this instance's
 * id and address whatever it said before, read back, and the change in the audit log. Refused while the storage (or this
 * instance's id) can't be read, since a write there would be a guess; 'unwritable' when the storage refuses the write.
 */
export async function claimByCreator(fastify: Pick<FastifyInstance, 'db'>, actorId: string): Promise<BucketOwnerView | 'unreadable' | 'unwritable'> {
  const before = await bucketOwner(fastify)
  if (before.state === 'unreadable' || !before.instanceId) return 'unreadable'
  if (before.state === 'ours') return before
  try {
    await getStorage().put(OWNER_KEY, marker(before.instanceId), 'application/json')
  } catch {
    return 'unwritable'
  }
  const after = await bucketOwner(fastify)
  lastCheck = null
  await audit(fastify.db, { actorId, category: 'access', action: 'storage.claimed', details: { before: { state: before.state, marker: before.marker, markerUrl: before.markerUrl }, url: ownAddress(), state: after.state } })
  return after
}

/**
 * After the instance's own move to a domain (Instance admin → Health): a marker that is this instance's at the address
 * it moved from is given the new one, so cleaning up carries on there (whichever process hears the move's end, the one
 * on the old address or the new). Anything else is left as it is.
 */
export async function remarkAfterMove(fastify: Pick<FastifyInstance, 'db' | 'log'>, from: string | null, to: string) {
  try {
    const id = await instanceIdOf(fastify)
    const found = await readMarker()
    const next = addressOf(`https://${to}`)
    if (!id || !found || found.id !== id || found.url === next) return
    if (found.url === null || found.url !== (from ? addressOf(`https://${from}`) : ownAddress())) return
    await getStorage().put(OWNER_KEY, marker(id, next), 'application/json')
    kept = null
    fastify.log.info(`${OWNER_KEY} now carries this instance's new address (${next})`)
  } catch (err) {
    fastify.log.warn({ err }, `Could not write the new address to ${OWNER_KEY}`)
  }
}

/** Whose the storage is, asked again now (never kept: a delete waits on it). */
export async function bucketOwner(fastify: Pick<FastifyInstance, 'db'>): Promise<BucketOwnerView> {
  kept = null
  const id = await instanceIdOf(fastify)
  const found = await readMarker()
  const url = ownAddress()
  if (!id || found === undefined) return { state: 'unreadable', instanceId: id, marker: null, markerUrl: null, url }
  if (found === null) return { state: 'missing', instanceId: id, marker: null, markerUrl: null, url, check: lastCheck }
  if (isOurs(found, id)) return { state: 'ours', instanceId: id, marker: id, markerUrl: found.url, url }
  return { state: 'other', instanceId: id, marker: found.id || null, markerUrl: found.url, url, reason: found.id === id ? 'address' : 'instance' }
}

// What the Storage page and Home's Instance health show: asked again at most once a minute (the guard asks every time)
let kept: { at: number; view: BucketOwnerView } | null = null
export async function bucketOwnerKept(fastify: Pick<FastifyInstance, 'db'>) {
  if (kept && Date.now() - kept.at < 60_000) return kept.view
  const view = await bucketOwner(fastify)
  kept = { at: Date.now(), view }
  return view
}

/** Why cleaning up files (every cleanup but the audit log's) is off, or null when the storage is this instance's. */
/** Why cleaning up is off, or null (0.9.20: a Refusal, said in the asker's language where it's sent) */
export function ownerRefusal(owner: BucketOwnerView): Refusal | null {
  if (owner.state === 'ours') return null
  if (owner.state === 'other' && owner.reason === 'address') {
    return owner.markerUrl
      ? new Refusal(tk('This storage is marked for this instance at another address ({{address}}), so it may be a copy’s, and cleaning up files is off until the Creator says it’s this one’s. See “Whose storage it is” in the storage guide.', FILLED_IN_LATER), { address: owner.markerUrl })
      : new Refusal(tk('This storage is marked for this instance at another address (unknown), so it may be a copy’s, and cleaning up files is off until the Creator says it’s this one’s. See “Whose storage it is” in the storage guide.'))
  }
  if (owner.state === 'other') {
    return owner.marker
      ? new Refusal(tk('This storage belongs to another instance ({{marker}}), so cleaning up files is off: they may be that instance’s. See “Whose storage it is” in the storage guide.', FILLED_IN_LATER), { marker: owner.marker })
      : new Refusal(tk('This storage belongs to another instance (its marker can’t be read), so cleaning up files is off: they may be that instance’s. See “Whose storage it is” in the storage guide.'))
  }
  if (owner.state === 'missing') return new Refusal(tk('This storage has no mark saying it’s this instance’s ({{key}}), so cleaning up files is off until the Creator says it is.', FILLED_IN_LATER), { key: OWNER_KEY })
  return new Refusal(tk('Whose storage this is can’t be read right now, so cleaning up files is off until it can be.'))
}

export class BucketNotOurs extends Refusal {}

/** Before any orphan is removed: throws when the storage isn't this instance's. */
export async function assertBucketOurs(fastify: Pick<FastifyInstance, 'db'>) {
  const why = ownerRefusal(await bucketOwner(fastify))
  if (why) throw new BucketNotOurs(why.phrase, why.values)
}
