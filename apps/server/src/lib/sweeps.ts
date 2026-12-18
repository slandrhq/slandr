import type { FastifyBaseLogger } from 'fastify'
import { sayFailed } from './stores.js'

/** A sweep skipped this many turns in a row (its last run still going) is said in the log, once for each run that long */
export const SKIPS_BEFORE_WARNING = 3

export interface Sweep {
  /** A turn now, unless one is going: resolves when that turn (or the one going) is over */
  now(): Promise<void>
  stop(): void
}

/**
 * A sweep run every `ms` (0.10.0, F7, S98): a turn that comes while the last is still going is skipped, so two runs of
 * one sweep never overlap. Before, each interval started a run whether or not the last had finished: a slow database or
 * LiveKit piled them up (the talk sweep, every 5 s, held 12 s by LiveKit, had three going at once). Three turns skipped
 * in a row are said in the log as a warning. `run`'s failure is said as "`what` failed", a store not answering at most
 * once a minute (lib/stores.ts).
 */
export function every(log: FastifyBaseLogger, what: string, ms: number, run: () => Promise<unknown>, { level = 'warn' as 'warn' | 'error' } = {}): Sweep {
  let going: Promise<void> | null = null
  let skipped = 0
  const turn = () => {
    if (going) {
      if (++skipped === SKIPS_BEFORE_WARNING) {
        log.warn(`${what}: a run is still going after ${SKIPS_BEFORE_WARNING} more turns came (every ${ms / 1000} s); they're skipped until it ends`)
      }
      return going
    }
    skipped = 0
    going = Promise.resolve()
      .then(run)
      .then(() => undefined, (err: unknown) => { sayFailed(log, what, err, level) })
      .finally(() => { going = null })
    return going
  }
  const timer = setInterval(turn, ms)
  timer.unref()
  return { now: turn, stop: () => clearInterval(timer) }
}
