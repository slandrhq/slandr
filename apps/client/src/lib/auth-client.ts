import { createAuthClient } from 'better-auth/react'
import { twoFactorClient } from 'better-auth/client/plugins'
import { passkeyClient } from '@better-auth/passkey/client'
import { tk, type SignUpInput } from '@slandr/shared'
import { i18n } from './i18n'
import { CHECK_HEADER } from './signUpCheck/solve'
import { afterAuthAnswer, endSessionWith, holdForSignOut, pendingSignOut, type SignOutEnd } from './signOut'

/**
 * Better Auth client.
 *
 * Usage:
 *   const { data: session } = authClient.useSession()
 *   await authClient.signUp.email({ name, email, password })
 *   await authClient.signIn.email({ email, password })
 *   await endSession()   (signing out: lib/signOut.ts, not authClient.signOut())
 */
/**
 * Better Auth's own refusals, as it words them in English (0.9.20): drawn in the app's language, wherever a page shows
 * the message it was given. Slandr's own refusals (lib/auth.ts on the server) come back in the app's language already.
 * ("Email is the same" stays out: Profile matches it and says it its own way.)
 */
const BETTER_AUTH_WORDS: ReadonlySet<string> = new Set([
  tk('Invalid email or password'), tk('Invalid password'), tk('Invalid email'), tk('User not found'), tk('Password too short'), tk('Password too long'),
  tk('User already exists.'), tk('User already exists. Use another email.'), tk('Email not verified'), tk('Invalid token'), tk('Token expired'),
  tk('Session expired. Re-authenticate to perform this action.'), tk('You can\'t unlink your last account'), tk('Account not found'),
  tk('Email is already verified'), tk('Session is not fresh'), tk('Linked account already exists'), tk('Social account already linked'),
  tk('Credential account not found'), tk('User already has a password set'), tk('Change email is disabled'), tk('Email can not be updated'),
  tk('User already has a password. Provide that to delete the account.'), tk('Validation Error'), tk('Field is required'),
  tk('Failed to create user'), tk('Failed to create session'), tk('Failed to update user'), tk('Too many requests. Please try again later.'),
  // two-step sign-in
  tk('Invalid code'), tk('Invalid backup code'), tk('OTP has expired'), tk('Too many attempts. Please request a new code.'),
  tk('Too many failed verification attempts. Your account is temporarily locked. Please try again later.'), tk('Two factor isn\'t enabled'),
  tk('TOTP is already enabled'), tk('Invalid two factor cookie'),
  // passkeys (the client's own: a cancelled prompt is "Auth cancelled", in Firefox with another code)
  tk('Passkey not found'), tk('Authentication failed'), tk('Auth cancelled'), tk('You are not allowed to register this passkey'), tk('Failed to update passkey'),
])

/** A Better Auth error's words in the app's language: its own English mapped, Slandr's as the server said them */
export function authWords(error: { message?: string } | null | undefined): string | undefined
export function authWords(error: { message?: string } | null | undefined, fallback: string): string
export function authWords(error: { message?: string } | null | undefined, fallback?: string) {
  const message = error?.message
  return message ? (BETTER_AUTH_WORDS.has(message) ? i18n.t(message) : message) : fallback
}

export const authClient = createAuthClient({
  // Same site as the page in production (nginx sends /api on to the server);
  // the API directly in development.
  // The dev API only for Vite's dev server (0.10.0: a build made under NODE_ENV=test had DEV true and went there)
  baseURL: import.meta.env.VITE_API_URL ?? (import.meta.env.MODE === 'development' ? 'http://localhost:3000' : window.location.origin),
  // 2FA (5.13) and passkeys. Sign-in pages handle the step after the
  // password themselves (twoFactorRedirect), so no redirect here. OIDC
  // providers (0.6.0) need no client plugin since Better Auth 1.7: they
  // sign in and connect through the same routes as Google, Discord and GitHub.
  plugins: [twoFactorClient(), passkeyClient()],
  // No navigation on an answer's say-so (0.10.0 DA): Better Auth's own redirect plugin sends the page wherever any answer
  // with { redirect: true, url } points (get-session runs at every start), so an instance could send the desktop app's
  // window to one of its own pages. The three calls that leave for a provider follow their answer themselves (`follow`).
  disableDefaultFetchPlugins: true,
  // The app's language (0.9.20), as lib/api sends it: what the server says back is in it
  fetchOptions: {
    onRequest: async (context) => {
      context.headers.set('Accept-Language', i18n.language || 'en')
      // A request that starts a session waits for a sign-out on its way (0.10.0 K8, lib/signOut.ts), or that sign-out's
      // late answer would clear the new session's cookie; one kept from before that never had its answer is sent first
      await holdForSignOut(context.url, () => endSession(pendingSignOut()))
      return context
    },
    // Better Auth's own refusals in it too (above): every page shows res.error.message as it comes
    onResponse: async ({ response, request }) => {
      // (a provider's start answered: its way back is a sign-in, so a kept sign-out goes: lib/signOut.ts)
      afterAuthAnswer(request.url, response.ok)
      if (response.ok || !/json/.test(response.headers.get('content-type') ?? '')) return response
      const body = await response.clone().json().catch(() => null) as { message?: unknown } | null
      if (!body || typeof body.message !== 'string' || !BETTER_AUTH_WORDS.has(body.message)) return response
      return new Response(JSON.stringify({ ...body, message: i18n.t(body.message) }), { status: response.status, statusText: response.statusText, headers: response.headers })
    },
  },
})

export type Session = typeof authClient.$Infer.Session

/**
 * End this browser's session on the server (0.10.0 K8): every sign-out goes through here, never authClient.signOut()
 * itself. Tried up to three times, each try given 8 seconds; resolves 'done' or 'unreached', never throws. With the
 * account it's leaving, it's sent only while this browser still keeps that sign-out (lib/signOut.ts, stillLeaving).
 */
export const endSession = (leaving?: string | null): Promise<SignOutEnd> =>
  endSessionWith(async (signal) => {
    const res = await authClient.signOut({ fetchOptions: { signal } })
    return { status: res.error ? (res.error.status ?? 0) : 200 }
  }, leaving === undefined ? {} : { leaving })

type SignUpBody = Parameters<typeof authClient.signUp.email>[0]

/**
 * Sign up with the fields our server adds (SignUpSchema in shared):
 * instanceName during first-run setup, inviteCode while registration is
 * invite-only. Better Auth passes extra body fields through, but its client
 * types don't know about them. The sign-up check's answer (0.10.0 k4c3), when
 * the instance asks one, goes in its header.
 */
export const signUpEmail = (body: SignUpInput, answer?: string | null) =>
  authClient.signUp.email({ ...(body as SignUpBody), ...(answer && { fetchOptions: { headers: { [CHECK_HEADER]: answer } } }) })
/** A reset link by email (Forgot password), with the sign-up check's answer when the instance asks one (0.10.0 k4c3) */
export const requestPasswordReset = (body: { email: string; redirectTo: string }, answer?: string | null) =>
  authClient.requestPasswordReset({ ...body, ...(answer && { fetchOptions: { headers: { [CHECK_HEADER]: answer } } }) })

/**
 * Leaves for the address a sign-in or connection answered with (a provider's page), as Better Auth's redirect plugin
 * did for every answer before 0.10.0 DA: only from the three calls below, only to a web address.
 */
function follow(data: unknown) {
  const { url, redirect } = (data ?? {}) as { url?: unknown; redirect?: unknown }
  if (!redirect || typeof url !== 'string') return
  try {
    if (!['https:', 'http:'].includes(new URL(url, window.location.href).protocol)) return
  } catch { return }
  window.location.href = url
}

/** Where a provider sends people back to: this site's pages, whatever the API's address. */
export const here = (path: string) => `${window.location.origin}${path}`

/**
 * Sign in (or, asked for, sign up) through a provider: Google, Discord and
 * GitHub by their own ids, OIDC ones by the id the Sign-in page gave them.
 * The page leaves for the provider and comes back to callbackURL, or to
 * /sign-in/provider with ?error= when it can't finish (1.8, 1.9).
 */
export async function signInWith(
  provider: { id: string; kind: string },
  opts: { callbackURL?: string; requestSignUp?: boolean; inviteCode?: string | null; name?: string; acceptAbout?: boolean; aboutRevision?: number; privacyRevision?: number; from?: string | null } = {},
) {
  const additionalData = {
    ...(opts.inviteCode && { inviteCode: opts.inviteCode }),
    ...(opts.name && { name: opts.name }),
    // Accepted About <instance> (0.7.2) on the way in
    ...(opts.acceptAbout && { acceptAbout: true }),
    // …and (1.0.0) the revisions of the front page and the privacy notice this page showed, checked on the way back
    ...(opts.acceptAbout && opts.aboutRevision && { aboutRevision: opts.aboutRevision }),
    ...(opts.privacyRevision != null && { privacyRevision: opts.privacyRevision }),
    // The public page that led here (0.9.19), from this page's address: kept with the sign-in's state on the server
    ...(opts.from && { from: opts.from }),
  }
  const common = {
    callbackURL: here(opts.callbackURL ?? '/'),
    errorCallbackURL: here('/sign-in/provider'),
    ...(opts.requestSignUp && { requestSignUp: true }),
    ...(Object.keys(additionalData).length > 0 && { additionalData }),
  }
  const res = await authClient.signIn.social({ provider: (provider.kind === 'oidc' ? provider.id : provider.kind) as 'google', ...common })
  if (!res.error) follow(res.data)
  return res.error ? res.error.message ?? i18n.t('That didn’t work. Try again.') : null
}

/**
 * Connect a provider to the account you're in (5.15). Needs your password
 * and code (when 2FA is on) unless you just signed in (1.9).
 */
export async function connectProvider(provider: { id: string; kind: string }, proof: { password?: string; code?: string } = {}) {
  const common = { callbackURL: here(`/settings/security?connected=${provider.id}`), errorCallbackURL: here(`/settings/security?connectFailed=${provider.id}`), ...proof }
  const res = await authClient.linkSocial({ provider: (provider.kind === 'oidc' ? provider.id : provider.kind) as 'google', ...common } as Parameters<typeof authClient.linkSocial>[0])
  if (!res.error) follow(res.data)
  return res.error ? { code: (res.error as { code?: string }).code ?? null, message: res.error.message ?? i18n.t('That didn’t work. Try again.') } : null
}

/**
 * Find my communities from Discord (0.9.10): Discord is asked, on this
 * button only, for the list of servers you're in. It's a connection
 * again with one more scope; the page comes back to `to` and asks.
 */
export async function askDiscordForServers(to: string) {
  const res = await authClient.linkSocial({ provider: 'discord', scopes: ['guilds'], callbackURL: here(to), errorCallbackURL: here('/settings/security?connectFailed=discord') } as Parameters<typeof authClient.linkSocial>[0])
  if (!res.error) follow(res.data)
  // 0.9.13: connecting it again asks you to confirm it's you unless you just signed in (the code says which)
  return res.error ? { code: (res.error as { code?: string }).code ?? null, message: res.error.message ?? i18n.t('That didn’t work. Try again.') } : null
}
