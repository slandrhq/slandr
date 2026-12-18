/**
 * The nightly backup deploy/setup.sh chose (0.9.18: BACKUP_NIGHTLY on or off, BACKUP_TIME_UTC, in deploy/.env), as
 * what the schedule should become, or null for "leave it": when deploy/.env doesn't say (an instance set up before
 * 0.9.18, a template that leaves it out), or when the schedule has been set already, by this at an earlier start or
 * by anyone since (the page, deploy/backup.sh --schedule or --unschedule), so a change made before first-run setup
 * isn't undone at the next start. Apart from the database (lib/backups.ts applies it) so it can be tested alone.
 */
export function nightlyFromEnv(env: Record<string, string | undefined>, row: { timeUtc: string; scheduleSavedAt: Date | null }) {
  if (row.scheduleSavedAt) return null
  const nightly = env.BACKUP_NIGHTLY === 'on' ? true : env.BACKUP_NIGHTLY === 'off' ? false : null
  if (nightly === null) return null
  const timeUtc = env.BACKUP_TIME_UTC && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(env.BACKUP_TIME_UTC) ? env.BACKUP_TIME_UTC : row.timeUtc
  return { nightly, timeUtc }
}
