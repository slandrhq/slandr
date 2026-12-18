import { randomBytes } from 'node:crypto'
import { config } from '../config.js'
import { auth, RESET_LINK_SECONDS } from './auth.js'

/**
 * A one-time password reset link, the same kind Better Auth emails: a
 * reset-password verification value, valid for an hour, used up by
 * /reset-password. Made through Better Auth's own adapter so it's stored
 * the way it expects. For Admins answering a request, and the server command.
 */
export async function createResetLink(userId: string) {
  const ctx = await auth.$context
  const token = randomBytes(18).toString('base64url')
  await ctx.internalAdapter.createVerificationValue({
    value: userId,
    identifier: `reset-password:${token}`,
    expiresAt: new Date(Date.now() + RESET_LINK_SECONDS * 1000),
  })
  return `${config.CLIENT_URL}/reset-password?token=${encodeURIComponent(token)}`
}

/** Whose reset link this is, if it's still good. */
export async function resetLinkUser(token: string): Promise<string | null> {
  const ctx = await auth.$context
  const found = await ctx.internalAdapter.findVerificationValue(`reset-password:${token}`)
  return found && found.expiresAt > new Date() ? found.value : null
}
