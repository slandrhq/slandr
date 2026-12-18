import { PROBLEM_TRAIL_MAX, type ProblemPageKind, type ProblemTrail, type ProblemTrailKind } from '@slandr/shared'

/**
 * The last things you did in the app, for Report a problem (0.9.19, part eleven): a ring of the last 20, kept in this
 * tab's memory only (never stored, gone with a reload), each a kind of action and the kind of page it was on, never
 * what was written, whom or which channel. Recorded at a handful of places: a page opened (App's routes), Send pressed
 * (the message store), a file uploaded (lib/uploads.ts), a call joined or left (lib/callDiagnostic.ts), a reaction
 * (the message store).
 */

export interface Trail {
  record: (kind: ProblemTrailKind, page: ProblemPageKind, at?: Date) => void
  list: () => ProblemTrail
  clear: () => void
}

/** A ring of `size` entries, oldest first when listed. */
export function makeTrail(size = PROBLEM_TRAIL_MAX): Trail {
  let ring: ProblemTrail = []
  return {
    record(kind, page, at = new Date()) {
      ring.push({ at: at.toISOString(), kind, page })
      if (ring.length > size) ring = ring.slice(ring.length - size)
    },
    list: () => ring.map((e) => ({ ...e })),
    clear() { ring = [] },
  }
}

const trail = makeTrail()
// The page you're on, as App's route watcher last saw it
let currentPage: ProblemPageKind = 'other'

/** The page changed (App): the trail's later entries are on this kind of page. */
export function onPage(page: ProblemPageKind) { currentPage = page }

/** Something you did, on the page you're on. */
export function recordAction(kind: ProblemTrailKind, page: ProblemPageKind = currentPage) {
  trail.record(kind, page)
}

/** The trail as a report would send it, oldest first. */
export const actionTrail = () => trail.list()

/** Signing out empties it: the next person on this device doesn't send the last one's. */
export const clearActionTrail = () => trail.clear()
