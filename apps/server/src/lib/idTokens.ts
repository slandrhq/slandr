import type { BetterAuthPlugin } from 'better-auth'
import { symmetricDecrypt, symmetricEncrypt, type SecretConfig } from 'better-auth/crypto'
import { and, eq, sql } from 'drizzle-orm'
import { account, type getDb } from '../db/index.js'

type Db = ReturnType<typeof getDb>

/**
 * The ID token an OpenID Connect provider (or Google) returns at sign-in (0.9.19, part ten): a signed token carrying
 * the person's email and name, which Better Auth keeps on their connection (account.id_token) as it came, while the
 * access and refresh tokens are sealed with the instance's secret (encryptOAuthTokens). Slandr reads it in one place:
 * signing out of an OpenID Connect provider that has an end-session page hands it back there as `id_token_hint`, so
 * the provider signs the person out without asking (Better Auth's sign-out). So it's sealed the same way as it's
 * written (a connection made or signed in through again), opened only for that hint, and the ones written before are
 * sealed as the server starts (sealStoredIdTokens).
 */

// A token as a provider gives it: three base64url parts. A sealed one is hex or Better Auth's $ba$ envelope.
const PLAIN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/
let key: string | SecretConfig | null = null

async function seal(token: string | null | undefined) {
  if (!token || !PLAIN.test(token) || !key) return token
  return symmetricEncrypt({ key, data: token })
}

async function open(token: string | null | undefined) {
  if (!token || PLAIN.test(token) || !key) return token ?? undefined
  try {
    return await symmetricDecrypt({ key, data: token })
  } catch {
    // Sealed with a secret the instance no longer has: no hint, and the provider asks the person instead
    return undefined
  }
}

/** The Better Auth plugin: after genericOAuth, whose providers' end-session pages it hands the opened token. */
export const sealedIdTokens = (): BetterAuthPlugin => ({
  id: 'slandr-sealed-id-tokens',
  init(ctx) {
    key = ctx.secretConfig
    for (const provider of ctx.socialProviders) {
      const endSession = provider.createEndSessionURL?.bind(provider)
      if (endSession) provider.createEndSessionURL = async (data) => endSession({ ...data, idToken: await open(data.idToken) })
    }
    return {
      options: {
        databaseHooks: {
          account: {
            create: { before: async (made) => ({ data: { ...made, idToken: await seal(made.idToken) } }) },
            update: { before: async (changes) => ('idToken' in changes ? { data: { ...changes, idToken: await seal(changes.idToken) } } : undefined) },
          },
        },
      },
    }
  },
})

/** As the server starts: the ID tokens kept as they came before 0.9.19, sealed. Returns how many. */
export async function sealStoredIdTokens(db: Db) {
  if (!key) return 0
  const plain = await db.select({ id: account.id, idToken: account.idToken }).from(account).where(sql`${account.idToken} like '%.%'`)
  let n = 0
  for (const row of plain) {
    const sealed = await seal(row.idToken)
    if (sealed === row.idToken) continue
    // Only if it's still the one read: a sign-in meanwhile wrote a sealed one of its own
    await db.update(account).set({ idToken: sealed }).where(and(eq(account.id, row.id), eq(account.idToken, row.idToken!)))
    n++
  }
  return n
}
