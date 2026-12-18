/**
 * pnpm --filter @slandr/server earlier-secrets [--reseal]
 *
 * How many values are still sealed or signed under an earlier root secret (BETTER_AUTH_PREVIOUS_SECRETS, 0.10.0 S97):
 * deploy/slandr rotate-secret waits for 0, and its --finish refuses until then. With --reseal, writes them again under
 * the current secret first (as the server's start does). Only the number goes to stdout, so scripts can capture it.
 */
import { getDb } from '../db/index.js'
import { resealUnderCurrent, stillUnderEarlier } from '../lib/rootSecret.js'

const db = getDb()
if (process.argv.includes('--reseal')) {
  const r = await resealUnderCurrent(db)
  if (r.resealed) console.error(`Wrote ${r.resealed} value${r.resealed === 1 ? '' : 's'} again under the current BETTER_AUTH_SECRET.`)
}
console.log(String(await stillUnderEarlier(db)))
process.exit(0)
