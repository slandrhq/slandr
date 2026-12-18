/**
 * Rows written in one statement, at most (0.9.20). Postgres takes at most 65,535 bind parameters a statement, so a bulk
 * insert of a row with a dozen columns fails past about 5,000 rows: writes that can reach every User of a large
 * instance (Earned turned on, New accounts start as Hosts with the Users already there) go in chunks of this many.
 */
export const ROWS_A_STATEMENT = 1000

/** The items in runs of at most `size`, in order (none for none). */
export function chunksOf<T>(items: readonly T[], size = ROWS_A_STATEMENT): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new RangeError('a chunk holds at least one item')
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}
