import { AsyncLocalStorage } from 'node:async_hooks'
import { asc } from 'drizzle-orm'
import { getOAuthState } from 'better-auth/api'
import { BUILTIN_PROVIDERS, FILLED_IN_LATER, tk, type SignInProvider, type SignInProviderKind } from '@slandr/shared'
import { Refusal } from './i18n.js'
import { signInProviders } from '../db/index.js'
import type { getDb } from '../db/index.js'
import { decryptSecret } from './secrets.js'
import { config } from '../config.js'
import { NotFetched, fetchPublic, hostKey, reachOf } from './outgoing.js'
import { errForLog } from './errorLog.js'

// Signing in with other accounts (0.6.0). The providers are read once, when
// the server starts (Better Auth builds them into its setup then), so saving
// one on the Sign-in page restarts Slandr (lib/restart.ts).

export const PROVIDER_SECRET = 'sign-in-provider'

export interface LoadedProvider extends SignInProvider {
  issuer: string | null
  clientId: string
  clientSecret: string
}

const KIND_ORDER: Record<SignInProviderKind, number> = { google: 0, discord: 1, github: 2, oidc: 3 }

/** Always listed as Google, Discord, GitHub, then OIDC ones oldest first. */
export function inProviderOrder<T extends { kind: string; createdAt?: Date | string }>(list: T[]) {
  return [...list].sort((a, b) =>
    (KIND_ORDER[a.kind as SignInProviderKind] ?? 9) - (KIND_ORDER[b.kind as SignInProviderKind] ?? 9)
    || String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')))
}

export const builtinName = (kind: string) => BUILTIN_PROVIDERS.find((p) => p.kind === kind)?.name ?? kind

/**
 * The providers that are on, with their secrets. One that can't be read
 * (the table isn't there yet, or BETTER_AUTH_SECRET changed) is left out
 * with a warning rather than keeping the server from starting.
 */
export async function loadSignInProviders(db: ReturnType<typeof getDb>): Promise<LoadedProvider[]> {
  let rows: (typeof signInProviders.$inferSelect)[]
  try {
    rows = await db.select().from(signInProviders).orderBy(asc(signInProviders.createdAt))
  } catch (err) {
    console.warn('Sign-in providers could not be read; only email and password work for now.', errForLog(err))
    return []
  }
  const loaded: LoadedProvider[] = []
  for (const row of inProviderOrder(rows)) {
    if (!row.enabled) continue
    const clientSecret = decryptSecret(row.clientSecret, PROVIDER_SECRET)
    if (!clientSecret) {
      console.warn(`The ${row.name} sign-in's client secret can't be read (did BETTER_AUTH_SECRET change?). Enter it again on the Sign-in page.`)
      continue
    }
    loaded.push({ id: row.id, kind: row.kind as SignInProviderKind, name: row.name, issuer: row.issuer, clientId: row.clientId, clientSecret })
  }
  return loaded
}

/** Where a provider sends people back after they allow Slandr. */
export function redirectUrlFor(id: string, _kind: string) {
  const base = config.BETTER_AUTH_URL.replace(/\/$/, '')
  return `${base}/api/auth/callback/${id}`
}

// ------------------------------------------------------------------
// Who came back from the provider. A sign-in that can't finish (nobody
// here uses that account, or its email already has one) only gets an
// error code from Better Auth, so the profile is noted while the callback
// runs (mapProfileToUser, inside oauthCapture.run in routes/auth) and kept
// for the page that asks what to do next (1.8, 1.9).
// ------------------------------------------------------------------

export interface CapturedProfile {
  login: string | null
  name: string
  email: string
  // null: the provider doesn't say before the account is made (GitHub)
  emailVerified: boolean | null
}

export const oauthCapture = new AsyncLocalStorage<{ profile?: CapturedProfile; inviteCode?: string | null }>()

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

/**
 * mapProfileToUser for every provider: notes the profile, and never takes
 * the provider's picture. Avatars are only ever uploaded here, so nobody's
 * picture points at another site that sees everyone who looks at it.
 */
export async function noteProfile(profile: Record<string, unknown>) {
  const store = oauthCapture.getStore()
  if (store) {
    const state = await getOAuthState().catch(() => null)
    store.inviteCode = typeof state?.inviteCode === 'string' ? state.inviteCode : null
    const login = text(profile.login) ?? text(profile.username) ?? text(profile.preferred_username)
    const verified = profile.email_verified ?? profile.emailVerified ?? profile.verified
    store.profile = {
      login,
      name: text(profile.name) ?? text(profile.global_name) ?? login ?? '',
      email: text(profile.email) ?? '',
      emailVerified: typeof verified === 'boolean' ? verified : verified === 'true' ? true : null,
    }
  }
  return { image: undefined }
}

// ------------------------------------------------------------------
// Checking an OIDC provider before saving it (6.10): its discovery document
// answers and names the same issuer. Anything else is refused, so a bad
// setting never restarts Slandr into a broken sign-in.
//
// On the open internet (0.10.0, S103): the issuer, each redirect on the way to
// its document, and each address the document names must be public, unless
// whoever runs the machine listed the name in OIDC_PRIVATE_ISSUERS (a
// university's own identity server). Otherwise the check would tell an Admin
// what any service on the machine's network answers. Only the check is
// pinned: Better Auth's own requests during a sign-in look the names up again.
// ------------------------------------------------------------------

/** Why an OpenID Connect issuer won't do (0.9.20: a Refusal, said in the Admin's language) */
export class ProviderCheckError extends Refusal {}

export function discoveryUrlFor(issuer: string) {
  return `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`
}

// A discovery document is a few kilobytes
const MAX_DISCOVERY = 512 * 1024
// The addresses a document names that are checked: where the browser is sent, and the three the server asks
const ENDPOINTS = ['authorization_endpoint', 'token_endpoint', 'userinfo_endpoint', 'jwks_uri'] as const

const onPrivateNetwork = (host: string) =>
  new ProviderCheckError(tk('{{host}} is on a private network. To use a sign-in provider on your own network, add its name to OIDC_PRIVATE_ISSUERS in deploy/.env.', FILLED_IN_LATER), { host: hostKey(host) })

export async function checkOidcIssuer(issuer: string) {
  const url = discoveryUrlFor(issuer)
  const privateHosts = config.OIDC_PRIVATE_ISSUERS
  // The whole check, the endpoints' lookups included (Codex F8 C-SHOULD 2)
  const deadline = Date.now() + 8000
  let got: Awaited<ReturnType<typeof fetchPublic>>
  try {
    got = await fetchPublic(url, { max: MAX_DISCOVERY, timeoutMs: 8000, accept: 'application/json', privateHosts })
  } catch (err) {
    if (err instanceof NotFetched && err.why === 'private') throw onPrivateNetwork(err.url.hostname)
    if (err instanceof NotFetched && err.why === 'size') throw new ProviderCheckError(tk('{{url}} didn’t answer with OpenID Connect settings.', FILLED_IN_LATER), { url })
    throw new ProviderCheckError(tk('Couldn’t reach {{url}}. Check the address, and that this server can reach it.', FILLED_IN_LATER), { url })
  }
  if (got.status < 200 || got.status >= 300) throw new ProviderCheckError(tk('{{url}} answered {{status}}. Check the issuer address.', FILLED_IN_LATER), { url, status: got.status })
  let doc: Record<string, unknown>
  try {
    doc = JSON.parse(got.body.toString('utf8')) as Record<string, unknown>
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('not an object')
  } catch {
    throw new ProviderCheckError(tk('{{url}} didn’t answer with OpenID Connect settings.', FILLED_IN_LATER), { url })
  }
  for (const key of ['issuer', 'authorization_endpoint', 'token_endpoint']) {
    if (typeof doc[key] !== 'string') throw new ProviderCheckError(tk('{{url}} doesn’t list its {{field}}.', FILLED_IN_LATER), { url, field: key.replace(/_/g, ' ') }) // (the field's OpenID Connect name)
  }
  const trim = (s: string) => s.replace(/\/+$/, '')
  if (trim(doc.issuer as string) !== trim(issuer)) {
    throw new ProviderCheckError(tk('That provider calls itself {{issuer}}. Use that as the issuer address.', FILLED_IN_LATER), { issuer: doc.issuer as string })
  }
  // Each address it names, judged as the issuer was, within the check's time: one whose lookup doesn't end in it is
  // refused (it can't be judged). A name that can't be found here passes: nothing is sent to it now, and a sign-in
  // through it fails as it did before.
  for (const key of ENDPOINTS) {
    if (typeof doc[key] !== 'string') continue
    let at: URL
    try { at = new URL(doc[key] as string) } catch { throw new ProviderCheckError(tk('{{url}} didn’t answer with OpenID Connect settings.', FILLED_IN_LATER), { url }) }
    if (at.protocol !== 'https:' && at.protocol !== 'http:') throw new ProviderCheckError(tk('{{url}} didn’t answer with OpenID Connect settings.', FILLED_IN_LATER), { url })
    const reach = await reachOf(at.hostname, privateHosts, deadline)
    if (!reach.ok && reach.why === 'private') throw onPrivateNetwork(at.hostname)
    if (!reach.ok && reach.why === 'timeout') throw new ProviderCheckError(tk('Couldn’t reach {{url}}. Check the address, and that this server can reach it.', FILLED_IN_LATER), { url: at.origin })
  }
}
