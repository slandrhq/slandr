/**
 * pnpm --filter @slandr/server reset-link <email>
 *
 * Prints a one-time password reset link (valid for an hour) for any
 * account, including the Creator's. For whoever runs the server: the way
 * back in for the Creator when the instance has no email, since nobody
 * else can reset the Creator.
 */
import { eq } from 'drizzle-orm'
import { getDb, user } from '../db/index.js'
import { createResetLink } from '../lib/resetLinks.js'
import { shown } from '../lib/terminalText.js'

const email = process.argv[2]?.trim().toLowerCase()
if (!email) {
  console.error('Usage: pnpm --filter @slandr/server reset-link <email>')
  process.exit(1)
}

const [account] = await getDb().select({ id: user.id, name: user.name, role: user.role }).from(user).where(eq(user.email, email)).limit(1)
if (!account) {
  console.error(`No account uses ${email}.`)
  process.exit(1)
}

const url = await createResetLink(account.id)
// The name as the person chose it, but escaped (1.0.1)
console.log(`Reset link for ${shown(account.name)} (${account.role}), valid for one hour, works once:\n\n  ${url}\n`)
process.exit(0)
