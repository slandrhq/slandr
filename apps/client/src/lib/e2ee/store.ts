import { desktop, shellKeys } from '../desktop'

/*
 * What an earlier version of Slandr kept on this device for encrypted conversations (0.9.2 to 0.10.2): one record per
 * account in the browser's IndexedDB database `slandr-e2ee` (stores `devices`, `mls`, `groups`), or, in the desktop app,
 * in the shell's keys folder. Encrypted messages aren't in this version (1.0.0), so nothing here makes, opens or changes
 * those records: they're kept as they are for the version that brings encrypted messages back. This version only asks
 * whether a record is there, and deletes them when someone signing out ticks "Also remove this device's encryption keys".
 *
 * The database is opened at version 2 exactly, with the same upgrade as before, so a later version's open at 2 still
 * works; it's never deleted as a whole. A browser that never had it doesn't get it (fix round 1, N2): an open that would
 * make it new is stopped in its upgrade, which leaves no database, and reads as nothing held.
 */
const DB = 'slandr-e2ee', STORE = 'devices', MLS = 'mls', GROUPS = 'groups'

/** The database isn't in this browser: nothing was kept, and nothing is made */
class NotKept extends Error {}

/** Open `name` at `version`, as it is; a browser without it is answered NotKept, and isn't given one */
function openKept(name: string, version: number, upgrade: (d: IDBDatabase) => void): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, version)
    req.onupgradeneeded = (event) => {
      if (event.oldVersion === 0) { req.transaction?.abort(); return }
      upgrade(req.result)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error?.name === 'AbortError' ? new NotKept() : req.error)
  })
}

function db(): Promise<IDBDatabase> {
  return openKept(DB, 2, (d) => {
      if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE, { keyPath: 'userId' })
      if (!d.objectStoreNames.contains(MLS)) d.createObjectStore(MLS, { keyPath: 'userId' })
      if (!d.objectStoreNames.contains(GROUPS)) d.createObjectStore(GROUPS, { keyPath: 'key' })
  })
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>, name = STORE): Promise<T> {
  const d = await db()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = d.transaction(name, mode)
      const req = work(tx.objectStore(name))
      // (answered once the transaction has committed, so a reload right after a sign-out can't bring a record back)
      tx.oncomplete = () => resolve(req.result)
      tx.onerror = tx.onabort = () => reject(tx.error ?? req.error)
    })
  } finally {
    d.close()
  }
}

/** What this version reads of a kept record: whether it's there, and whether it holds the account's recovery key nobody saved yet */
export interface HeldHere { device: boolean; recovery: boolean }

/**
 * Whether this browser (or the desktop app) holds an earlier version's device record for the account, and whether that
 * record keeps a recovery key its person never said they saved (then this device may hold the only copy). Nothing in it
 * is opened. Nothing held when its storage can't be read. `recoveryCreatedAt` is the account's recovery key's, from GET
 * /api/e2ee/held (null: it has none; undefined: not known): a key kept from before the account's newest was made (on
 * another device) opens nothing, so it isn't warned of (fix round 1, N1; an earlier version deleted it on reading the
 * account, this one deletes nothing).
 */
export async function heldHere(userId: string, recoveryCreatedAt?: string | null): Promise<HeldHere> {
  try {
    type Kept = { recovery?: unknown; recoveryAt?: unknown } | null | undefined
    const record = shellKeys
      ? await desktop!.keys.get('devices', userId) as Kept
      : typeof indexedDB === 'undefined' ? undefined : await run<Kept>('readonly', (s) => s.get(userId))
    const current = recoveryCreatedAt === undefined || record?.recoveryAt === recoveryCreatedAt
    return { device: !!record, recovery: !!record?.recovery && current }
  } catch {
    return { device: false, recovery: false }
  }
}

/** Whether this browser (or the desktop app) holds a device record for the account; false when its storage can't be read */
export const holdsDevice = async (userId: string) => (await heldHere(userId)).device

/** A decrypted data export partway, from an earlier version: in a database of its own, by keys that start with the account's id */
async function forgetExports(prefix: string) {
  if (typeof indexedDB === 'undefined') return
  try {
    const d = await openKept('slandr-export', 1, (made) => { if (!made.objectStoreNames.contains('runs')) made.createObjectStore('runs') })
    try {
      await new Promise<void>((resolve, reject) => { const r = d.transaction('runs', 'readwrite').objectStore('runs').delete(IDBKeyRange.bound(prefix, `${prefix}￿`)); r.onsuccess = () => resolve(); r.onerror = () => reject(r.error) })
    } finally { d.close() }
  } catch {
    // None kept here, a private window, or storage turned off: nothing was kept
  }
}

/** Everything this browser holds for an account's encryption: deleted only when its person asks, signing out. */
export async function forgetAll(userId: string) {
  await forgetExports(`${userId}:`)
  if (shellKeys) {
    await desktop!.keys.remove('devices', userId)
    await desktop!.keys.remove('mls', userId)
    await desktop!.keys.removePrefix('groups', `${userId}:`)
    return
  }
  if (typeof indexedDB === 'undefined') return
  try {
    await run('readwrite', (s) => s.delete(userId))
    await run('readwrite', (s) => s.delete(userId), MLS)
    await run('readwrite', (s) => s.delete(IDBKeyRange.bound(`${userId}:`, `${userId}:￿`)), GROUPS)
  } catch (err) {
    if (!(err instanceof NotKept)) throw err
  }
}
