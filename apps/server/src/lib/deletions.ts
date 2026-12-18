import { emitSafely, type Deletion } from './events.js'

export type { Deletion, DeletionKind } from './events.js'

/**
 * A say before deleting (0.9.1): every path that deletes something asks
 * here first. A module (modules/index.ts) can add a guard that holds a
 * deletion (legal hold, retention), and every deletion that goes ahead is
 * announced on the event bus as `deleting`.
 *
 * The paths that ask: a message deleted (in a channel or a DM), a channel,
 * a server, a page, the sweep of unsent attachments, an account deleted or
 * deactivated, a bot deleted, the last person leaving a group DM, and the
 * Storage page's cleanup (0.9.18: files, avatars and audit entries).
 */

/** A guard answers nothing to let it go, or a reason (a string) to hold it. */
export type DeletionGuard = (deletion: Deletion) => Promise<string | void | null | undefined> | string | void | null | undefined

/** Thrown to the route when a guard holds a deletion: 423 Locked, with the reason. */
export class DeletionHeld extends Error {
  statusCode = 423
  code = 'DELETION_HELD'
  constructor(public readonly reason: string, public readonly deletion: Deletion) {
    super(reason)
    this.name = 'DeletionHeld'
  }
}

const guards: DeletionGuard[] = []

/** Add a guard (a module's). Returns a function that removes it. */
export function guardDeletions(guard: DeletionGuard) {
  guards.push(guard)
  return () => {
    const i = guards.indexOf(guard)
    if (i >= 0) guards.splice(i, 1)
  }
}

/** Why a deletion would be held, or null when it may go ahead. */
export async function heldFor(deletion: Deletion): Promise<string | null> {
  for (const guard of guards) {
    const reason = await guard(deletion)
    if (typeof reason === 'string' && reason) return reason
  }
  return null
}

/**
 * Ask before deleting. Throws DeletionHeld when a guard holds it (the
 * route answers 423 with the reason); otherwise tells the bus and returns.
 */
export async function beforeDeleting(deletion: Deletion) {
  const reason = await heldFor(deletion)
  if (reason) throw new DeletionHeld(reason, deletion)
  emitSafely('deleting', deletion)
}

/**
 * For sweeps, which have nobody to tell: the ids that may go, with the held
 * ones left out (and announced for the rest).
 */
export async function allowedToDelete<T extends { id: string }>(rows: T[], deletion: Omit<Deletion, 'ids'>): Promise<T[]> {
  if (rows.length === 0 || guards.length === 0) {
    if (rows.length) emitSafely('deleting', { ...deletion, ids: rows.map((r) => r.id) })
    return rows
  }
  const allowed: T[] = []
  for (const row of rows) {
    if (!(await heldFor({ ...deletion, ids: [row.id] }))) allowed.push(row)
  }
  if (allowed.length) emitSafely('deleting', { ...deletion, ids: allowed.map((r) => r.id) })
  return allowed
}

/**
 * For the Storage page's cleanup (0.9.18), which both previews and runs: the rows a guard holds and the rows that may
 * go, each row asked about on its own, as allowedToDelete does (a guard may hold only when asked about its exact ids,
 * so a group is never asked as one). In process, so cheap. `announce` tells the bus of what may go (a run, not a
 * preview). `reason` is the first hold's.
 */
export async function sortHeld<T extends { id: string }>(rows: T[], deletion: Omit<Deletion, 'ids'>, announce: boolean): Promise<{ allowed: T[]; held: T[]; reason: string | null }> {
  if (rows.length === 0) return { allowed: [], held: [], reason: null }
  if (!guards.length) {
    if (announce) emitSafely('deleting', { ...deletion, ids: rows.map((r) => r.id) })
    return { allowed: rows, held: [], reason: null }
  }
  const allowed: T[] = []
  const held: T[] = []
  let reason: string | null = null
  for (const row of rows) {
    const why = await heldFor({ ...deletion, ids: [row.id] })
    if (why) { held.push(row); reason ??= why } else allowed.push(row)
  }
  if (announce && allowed.length) emitSafely('deleting', { ...deletion, ids: allowed.map((r) => r.id) })
  return { allowed, held, reason }
}
